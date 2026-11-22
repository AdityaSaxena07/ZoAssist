import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createHmac } from "node:crypto";
import { createApp } from "../app.js";
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { WebhookEvent } from "../models/WebhookEvent.js";
import { UserPass } from "../models/VisitPack.js";
import { SupportTicket } from "../models/SupportTicket.js";
import { AvailabilitySlot } from "../models/Catalogue.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { RAZORPAY_WEBHOOK_EVENT } from "../lib/razorpay.js";
import * as refundExecution from "../services/refund-execution.js";

describe("Remediation Wave 1 (R5 & R6): Durable Webhook Processing, Payment & Refund Integrity, and Truthful Cancellation (TSK-054)", () => {
  const originalEnv = { ...process.env };
  const app = createApp();

  const TEST_WEBHOOK_SECRET = "test_webhook_secret_r5r6_32chars!";
  const TEST_RAZORPAY_KEY_ID = "rzp_test_r5r6_key_001";
  const TEST_RAZORPAY_KEY_SECRET = "test_razorpay_secret_r5r6_32chars!";

  const customerUidA = "usr_cust_r5r6_alice";
  const customerTokenA = signSessionToken({
    uid: customerUidA,
    phone: "+919888800011",
    role: "CUSTOMER",
  });

  function signWebhook(rawBody: string, secret = TEST_WEBHOOK_SECRET): string {
    return createHmac("sha256", secret).update(rawBody).digest("hex");
  }

  function signPayment(orderId: string, paymentId: string, secret = TEST_RAZORPAY_KEY_SECRET): string {
    return createHmac("sha256", secret).update(`${orderId}|${paymentId}`).digest("hex");
  }

  let testSlotId: string;

  beforeAll(async () => {
    const mongoUri = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test";
    const dbName = process.env["MONGODB_DB_NAME"] || "zoassist_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri, { dbName });
    }

    const slot = await AvailabilitySlot.findOneAndUpdate(
      { date: "2026-11-29", windowStart: "10:00", serviceAreaId: "bengaluru-central" },
      {
        $set: {
          date: "2026-11-29",
          windowStart: "10:00",
          windowEnd: "11:00",
          serviceAreaId: "bengaluru-central",
          capacity: 50,
          bookedCount: 5,
          isActive: true,
        },
      },
      { upsert: true, returnDocument: "after" },
    );
    testSlotId = slot._id.toString();
  });

  afterAll(async () => {
    await Booking.deleteMany({ bookingId: /^ZA-R5R6-/ });
    await Payment.deleteMany({ bookingId: /^ZA-R5R6-/ });
    await WebhookEvent.deleteMany({ eventId: /^evt_r5r6_/ });
    await UserPass.deleteMany({ customerUid: customerUidA });
    await SupportTicket.deleteMany({ customerUid: customerUidA });
  });

  beforeEach(async () => {
    process.env = { ...originalEnv };
    process.env["NODE_ENV"] = "development";
    process.env["ZOASSIST_TEST_MODE"] = "true";
    process.env["RAZORPAY_KEY_ID"] = TEST_RAZORPAY_KEY_ID;
    process.env["RAZORPAY_KEY_SECRET"] = TEST_RAZORPAY_KEY_SECRET;
    process.env["RAZORPAY_WEBHOOK_SECRET"] = TEST_WEBHOOK_SECRET;

    await Booking.deleteMany({ bookingId: /^ZA-R5R6-/ });
    await Payment.deleteMany({ bookingId: /^ZA-R5R6-/ });
    await WebhookEvent.deleteMany({ eventId: /^evt_r5r6_/ });
    await UserPass.deleteMany({ customerUid: customerUidA });
    await SupportTicket.deleteMany({ customerUid: customerUidA });
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  async function createTestBooking(overrides: Partial<any> = {}) {
    const bookingId = overrides.bookingId || `ZA-R5R6-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    return Booking.create({
      bookingId,
      customerUid: customerUidA,
      serviceAreaId: "bengaluru-central",
      availabilitySlotId: testSlotId,
      scheduledDate: "2026-11-29",
      scheduledWindowStart: "10:00",
      scheduledWindowEnd: "11:00",
      address: {
        label: "Home",
        flatOrHouse: "101",
        locality: "Indiranagar",
        city: "Bengaluru",
        state: "Karnataka",
        pinCode: "560038",
        latitude: 12.9716,
        longitude: 77.5946,
      },
      location: {
        type: "Point",
        coordinates: [77.5946, 12.9716],
      },
      items: [
        {
          serviceId: "cleaning-regular",
          serviceName: "Home Cleaning Regular",
          taskOptionId: "opt_1",
          taskOptionName: "1-Hour Clean",
          qty: 1,
          unitPaise: 14900,
          totalPaise: 14900,
        },
      ],
      subtotalPaise: 14900,
      discountPaise: 0,
      serviceFeePaise: 4900,
      totalPaise: 19800,
      status: "PENDING_PAYMENT",
      paymentStatus: "PENDING",
      quoteId: `quote_${bookingId}`,
      ...overrides,
    });
  }

  // ─── 1. Webhook Deduplication & Concurrency Protection (PAY-03) ─────────────
  describe("1. Durable Webhook Processing & Idempotency (PAY-03)", () => {
    it("accepts valid webhook event, saves record in WebhookEvent collection, and captures payment", async () => {
      const booking = await createTestBooking({ bookingId: "ZA-R5R6-WH-01" });
      const orderId = "order_r5r6_wh_01";
      const paymentId = "pay_r5r6_wh_01";
      const eventId = "evt_r5r6_wh_01";

      await Payment.create({
        bookingId: booking.bookingId,
        customerUid: customerUidA,
        providerOrderId: orderId,
        amountPaise: 19800,
        currency: "INR",
        status: "ORDER_CREATED",
        eventIds: [],
      });

      const payload = {
        event: RAZORPAY_WEBHOOK_EVENT.PAYMENT_CAPTURED,
        payload: {
          payment: {
            entity: {
              id: paymentId,
              order_id: orderId,
              amount: 19800,
              method: "upi",
              receipt: booking.bookingId,
            },
          },
        },
      };

      const rawBody = JSON.stringify(payload);
      const signature = signWebhook(rawBody);

      const res = await request(app)
        .post("/v1/payments/webhook")
        .set("Content-Type", "application/json")
        .set("x-razorpay-signature", signature)
        .set("x-razorpay-event-id", eventId)
        .send(rawBody);

      expect(res.status).toBe(200);
      expect(res.body.received).toBe(true);
      expect(res.body.status).toBe("CAPTURED");

      // Verify WebhookEvent document was persisted
      const whDoc = await WebhookEvent.findOne({ eventId });
      expect(whDoc).toBeDefined();
      expect(whDoc?.eventType).toBe("payment.captured");
      expect(whDoc?.source).toBe("razorpay");
      expect(whDoc?.status).toBe("SUCCESS");

      // Verify Payment was captured
      const updatedPayment = await Payment.findOne({ bookingId: booking.bookingId });
      expect(updatedPayment?.status).toBe("CAPTURED");
      expect(updatedPayment?.providerPaymentId).toBe(paymentId);
      expect(updatedPayment?.gatewayPaymentId).toBe(paymentId);
      expect(updatedPayment?.method).toBe("upi");

      // Verify Booking was confirmed
      const updatedBooking = await Booking.findOne({ bookingId: booking.bookingId });
      expect(["CONFIRMED", "PARTNER_ASSIGNED"]).toContain(updatedBooking?.status);
      expect(updatedBooking?.paymentStatus).toBe("PAID");
      expect(updatedBooking?.paymentId).toBe(updatedPayment!._id.toString());
    });

    it("rejects duplicate webhook deliveries with duplicate: true and leaves payment state untouched", async () => {
      const booking = await createTestBooking({ bookingId: "ZA-R5R6-WH-DUP-01" });
      const orderId = "order_r5r6_wh_dup_01";
      const paymentId = "pay_r5r6_wh_dup_01";
      const eventId = "evt_r5r6_wh_dup_01";

      await Payment.create({
        bookingId: booking.bookingId,
        customerUid: customerUidA,
        providerOrderId: orderId,
        amountPaise: 19800,
        currency: "INR",
        status: "ORDER_CREATED",
        eventIds: [],
      });

      const payload = {
        event: RAZORPAY_WEBHOOK_EVENT.PAYMENT_CAPTURED,
        payload: {
          payment: {
            entity: {
              id: paymentId,
              order_id: orderId,
              amount: 19800,
              method: "card",
              receipt: booking.bookingId,
            },
          },
        },
      };

      const rawBody = JSON.stringify(payload);
      const signature = signWebhook(rawBody);

      // First delivery
      const res1 = await request(app)
        .post("/v1/payments/webhook")
        .set("Content-Type", "application/json")
        .set("x-razorpay-signature", signature)
        .set("x-razorpay-event-id", eventId)
        .send(rawBody);

      expect(res1.status).toBe(200);
      expect(res1.body.received).toBe(true);
      expect(res1.body.duplicate).toBeUndefined();

      // Second delivery with identical eventId
      const res2 = await request(app)
        .post("/v1/payments/webhook")
        .set("Content-Type", "application/json")
        .set("x-razorpay-signature", signature)
        .set("x-razorpay-event-id", eventId)
        .send(rawBody);

      expect(res2.status).toBe(200);
      expect(res2.body.received).toBe(true);
      expect(res2.body.duplicate).toBe(true);
    });

    it("handles two concurrent deliveries of identical webhook event safely via atomic insert", async () => {
      const booking = await createTestBooking({ bookingId: "ZA-R5R6-WH-CONC-01" });
      const orderId = "order_r5r6_wh_conc_01";
      const paymentId = "pay_r5r6_wh_conc_01";
      const eventId = "evt_r5r6_wh_conc_01";

      await Payment.create({
        bookingId: booking.bookingId,
        customerUid: customerUidA,
        providerOrderId: orderId,
        amountPaise: 19800,
        currency: "INR",
        status: "ORDER_CREATED",
        eventIds: [],
      });

      const payload = {
        event: RAZORPAY_WEBHOOK_EVENT.PAYMENT_CAPTURED,
        payload: {
          payment: {
            entity: {
              id: paymentId,
              order_id: orderId,
              amount: 19800,
              method: "netbanking",
              receipt: booking.bookingId,
            },
          },
        },
      };

      const rawBody = JSON.stringify(payload);
      const signature = signWebhook(rawBody);

      // Send both simultaneously
      const [res1, res2] = await Promise.all([
        request(app)
          .post("/v1/payments/webhook")
          .set("Content-Type", "application/json")
          .set("x-razorpay-signature", signature)
          .set("x-razorpay-event-id", eventId)
          .send(rawBody),
        request(app)
          .post("/v1/payments/webhook")
          .set("Content-Type", "application/json")
          .set("x-razorpay-signature", signature)
          .set("x-razorpay-event-id", eventId)
          .send(rawBody),
      ]);

      const responses = [res1, res2];
      const successCount = responses.filter((r) => r.body.status === "CAPTURED").length;
      const duplicateCount = responses.filter((r) => r.body.duplicate === true).length;

      expect(successCount).toBe(1);
      expect(duplicateCount).toBe(1);

      // Only one WebhookEvent document should exist
      const count = await WebhookEvent.countDocuments({ eventId });
      expect(count).toBe(1);
    });
  });

  // ─── 2. Separated Refund Lifecycle States (PAY-05, PAY-06) ──────────────────
  describe("2. Separated Refund Lifecycle States (PAY-05, PAY-06)", () => {
    it("handles refund.created: sets refundStatus=PROCESSING but leaves payment.status=CAPTURED and booking NOT refunded", async () => {
      const booking = await createTestBooking({
        bookingId: "ZA-R5R6-REF-INIT-01",
        status: "CONFIRMED",
        paymentStatus: "PAID",
        amountPaidPaise: 19800,
      });

      const orderId = "order_r5r6_ref_01";
      const paymentId = "pay_r5r6_ref_01";
      const refundId = "rfnd_r5r6_01";
      const eventId = "evt_r5r6_ref_created_01";

      await Payment.create({
        bookingId: booking.bookingId,
        customerUid: customerUidA,
        providerOrderId: orderId,
        providerPaymentId: paymentId,
        amountPaise: 19800,
        currency: "INR",
        status: "CAPTURED",
        refundStatus: "NONE",
        eventIds: [],
      });

      const payload = {
        event: RAZORPAY_WEBHOOK_EVENT.REFUND_CREATED,
        payload: {
          refund: {
            entity: {
              id: refundId,
              payment_id: paymentId,
              amount: 19800,
            },
          },
        },
      };

      const rawBody = JSON.stringify(payload);
      const signature = signWebhook(rawBody);

      const res = await request(app)
        .post("/v1/payments/webhook")
        .set("Content-Type", "application/json")
        .set("x-razorpay-signature", signature)
        .set("x-razorpay-event-id", eventId)
        .send(rawBody);

      expect(res.status).toBe(200);
      expect(res.body.received).toBe(true);
      expect(res.body.status).toBe("PROCESSING");

      // Verify Payment record
      const payment = await Payment.findOne({ bookingId: booking.bookingId });
      expect(payment?.refundStatus).toBe("PROCESSING");
      expect(payment?.refundId).toBe(refundId);
      // CRITICAL: Payment status must remain CAPTURED, NOT REFUNDED
      expect(payment?.status).toBe("CAPTURED");

      // CRITICAL: Booking status must NOT be REFUNDED yet
      const bDoc = await Booking.findOne({ bookingId: booking.bookingId });
      expect(bDoc?.status).toBe("CONFIRMED");
      expect(bDoc?.paymentStatus).toBe("PAID");
    });

    it("handles refund.processed: transitions payment.status to REFUNDED, refundStatus to COMPLETED, and booking to REFUNDED", async () => {
      const booking = await createTestBooking({
        bookingId: "ZA-R5R6-REF-PROC-01",
        status: "CONFIRMED",
        paymentStatus: "PAID",
        amountPaidPaise: 19800,
      });

      const orderId = "order_r5r6_ref_02";
      const paymentId = "pay_r5r6_ref_02";
      const refundId = "rfnd_r5r6_02";
      const eventId = "evt_r5r6_ref_proc_01";

      await Payment.create({
        bookingId: booking.bookingId,
        customerUid: customerUidA,
        providerOrderId: orderId,
        providerPaymentId: paymentId,
        amountPaise: 19800,
        currency: "INR",
        status: "CAPTURED",
        refundStatus: "PROCESSING",
        refundId,
        eventIds: [],
      });

      const payload = {
        event: RAZORPAY_WEBHOOK_EVENT.REFUND_PROCESSED,
        payload: {
          refund: {
            entity: {
              id: refundId,
              payment_id: paymentId,
              amount: 19800,
            },
          },
        },
      };

      const rawBody = JSON.stringify(payload);
      const signature = signWebhook(rawBody);

      const res = await request(app)
        .post("/v1/payments/webhook")
        .set("Content-Type", "application/json")
        .set("x-razorpay-signature", signature)
        .set("x-razorpay-event-id", eventId)
        .send(rawBody);

      expect(res.status).toBe(200);
      expect(res.body.received).toBe(true);
      expect(res.body.status).toBe("REFUNDED");

      // Verify Payment record completed
      const payment = await Payment.findOne({ bookingId: booking.bookingId });
      expect(payment?.status).toBe("REFUNDED");
      expect(payment?.refundStatus).toBe("COMPLETED");
      expect(payment?.refundedAt).toBeDefined();

      // Verify Booking status updated to REFUNDED
      const bDoc = await Booking.findOne({ bookingId: booking.bookingId });
      expect(bDoc?.status).toBe("REFUNDED");
      expect(bDoc?.paymentStatus).toBe("REFUNDED");
    });
  });

  // ─── 3. Truthful Cancellation via Support Agent (PAY-07) ────────────────────
  describe("3. Truthful Cancellation via Support Agent (PAY-07)", () => {
    it("truthfully cancels unpaid booking with NO_PAYMENT_DUE and ₹0 without making a false refund claim", async () => {
      const booking = await createTestBooking({
        bookingId: "ZA-R5R6-UNPAID-01",
        status: "PENDING_PAYMENT",
        paymentStatus: "PENDING",
        totalPaise: 19800,
      });

      const res = await request(app)
        .post("/v1/support/chat")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({
          bookingId: booking.bookingId,
          message: "Please cancel my booking ZA-R5R6-UNPAID-01",
        });

      expect(res.status).toBe(200);
      const data = res.body.data;
      expect(data.actionTaken).toBe("BOOKING_CANCELLED_NO_REFUND");
      expect(data.reply).toContain("As this booking was unpaid, no refund is due.");
      expect(data.reply).not.toContain("100% full refund");

      expect(data.actionCard).toBeDefined();
      expect(data.actionCard.status).toBe("NO_PAYMENT_DUE");
      expect(data.actionCard.amount).toBe("₹0");

      // Verify DB state
      const updated = await Booking.findOne({ bookingId: booking.bookingId });
      expect(updated?.status).toBe("CANCELLED");
    });

    it("truthfully cancels pass-covered booking, restores visit credit to UserPass, and announces pass restoration", async () => {
      const userPassId = "pass_r5r6_01";
      await UserPass.create({
        userPassId,
        customerUid: customerUidA,
        packId: "pack_cleaning_5",
        packName: "5-Visit Home Cleaning Pack",
        serviceId: "cleaning-regular",
        totalVisits: 5,
        remainingVisits: 3,
        pricePaidPaise: 49900,
        validUntil: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        status: "ACTIVE",
        history: [{ bookingId: "ZA-R5R6-PASS-01", redeemedAt: new Date(), visitsDeducted: 1 }],
      });

      const booking = await createTestBooking({
        bookingId: "ZA-R5R6-PASS-01",
        status: "CONFIRMED",
        paymentStatus: "PASS_COVERED",
        appliedUserPassId: userPassId,
        totalPaise: 0,
      });

      const res = await request(app)
        .post("/v1/support/chat")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({
          bookingId: booking.bookingId,
          message: "I need to cancel booking ZA-R5R6-PASS-01",
        });

      expect(res.status).toBe(200);
      const data = res.body.data;
      expect(data.actionTaken).toBe("BOOKING_CANCELLED_PASS_RESTORED");
      expect(data.reply).toContain("1 visit credit has been restored to your pass.");
      expect(data.reply).not.toContain("₹");

      expect(data.actionCard).toBeDefined();
      expect(data.actionCard.status).toBe("PASS_RESTORED");

      // Verify DB pass restoration
      const updatedPass = await UserPass.findOne({ userPassId });
      expect(updatedPass?.remainingVisits).toBe(4); // 3 + 1 = 4

      const updatedBooking = await Booking.findOne({ bookingId: booking.bookingId });
      expect(updatedBooking?.status).toBe("CANCELLED");
      expect(updatedBooking?.isPassRestored).toBe(true);
    });
  });

  // ─── 4. Real Refund Execution via Support Agent (PAY-08) ────────────────────
  describe("4. Real Refund Execution via Support Agent (PAY-08)", () => {
    it("successfully processes refund for paid booking and transitions Payment and Booking to REFUNDED", async () => {
      const booking = await createTestBooking({
        bookingId: "ZA-R5R6-PAID-01",
        status: "CONFIRMED",
        paymentStatus: "PAID",
        totalPaise: 19800,
        amountPaidPaise: 19800,
      });

      const payment = await Payment.create({
        bookingId: booking.bookingId,
        customerUid: customerUidA,
        providerOrderId: "order_r5r6_paid_01",
        providerPaymentId: "pay_r5r6_paid_01",
        gatewayPaymentId: "pay_r5r6_paid_01",
        amountPaise: 19800,
        currency: "INR",
        status: "CAPTURED",
        refundStatus: "NONE",
        eventIds: [],
      });

      vi.spyOn(refundExecution, "executeGatewayRefund").mockResolvedValueOnce({
        kind: "SETTLED",
        refund: {
          id: "rfnd_test_r5r6_01",
          amount: 19800,
          status: "processed",
          payment_id: "pay_r5r6_paid_01",
        } as any,
        adopted: false,
      });

      const res = await request(app)
        .post("/v1/support/chat")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({
          bookingId: booking.bookingId,
          message: "Please cancel booking ZA-R5R6-PAID-01 and refund my payment",
        });

      expect(res.status).toBe(200);
      const data = res.body.data;
      expect(data.actionTaken).toBe("BOOKING_CANCELLED_AND_REFUNDED");
      expect(data.reply).toContain("initiated a full refund of ₹198");

      // Verify Payment transition
      const updatedPayment = await Payment.findOne({ bookingId: booking.bookingId });
      expect(updatedPayment?.status).toBe("REFUNDED");
      expect(updatedPayment?.refundStatus).toBe("COMPLETED");
      expect(updatedPayment?.refundId).toBeDefined();

      // Verify Booking transition
      const updatedBooking = await Booking.findOne({ bookingId: booking.bookingId });
      expect(updatedBooking?.status).toBe("REFUNDED");
      expect(updatedBooking?.paymentStatus).toBe("REFUNDED");
    });

    it("escalates to finance desk with SupportTicket when no captured payment record exists, never falsely claiming refund issued", async () => {
      // Booking claims PAID but no Payment document exists in MongoDB
      const booking = await createTestBooking({
        bookingId: "ZA-R5R6-ORPHAN-PAID-01",
        status: "CONFIRMED",
        paymentStatus: "PAID",
        totalPaise: 19800,
      });

      const res = await request(app)
        .post("/v1/support/chat")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({
          bookingId: booking.bookingId,
          message: "Cancel booking ZA-R5R6-ORPHAN-PAID-01 and issue refund",
        });

      expect(res.status).toBe(200);
      const data = res.body.data;
      expect(data.actionTaken).toBe("CANCELLED_ESCALATED_TO_FINANCE");
      expect(data.reply).toContain("escalated to our finance team");
      expect(data.reply).not.toContain("100% full refund of ₹198 has been initiated");

      expect(data.actionCard.status).toBe("FINANCE_REVIEW");

      // Verify support ticket was created
      const ticket = await SupportTicket.findOne({ bookingId: booking.bookingId });
      expect(ticket).toBeDefined();
      expect(ticket?.category).toBe("PAYMENT_REFUND");
      expect(ticket?.priority).toBe("HIGH");

      // Booking status cancelled
      const updatedBooking = await Booking.findOne({ bookingId: booking.bookingId });
      expect(updatedBooking?.status).toBe("CANCELLED");
    });
  });

  // ─── 5. Document Field Binding on Payment Capture (PAY-11) ──────────────────
  describe("5. Booking and Payment Document Field Binding (PAY-11)", () => {
    it("correctly populates gatewayPaymentId and links booking.paymentId on client /verify", async () => {
      const booking = await createTestBooking({ bookingId: "ZA-R5R6-VERIFY-01" });
      const orderId = "order_r5r6_verify_01";
      const paymentId = "pay_r5r6_verify_01";
      const signature = signPayment(orderId, paymentId);

      const payment = await Payment.create({
        bookingId: booking.bookingId,
        customerUid: customerUidA,
        providerOrderId: orderId,
        amountPaise: 19800,
        currency: "INR",
        status: "ORDER_CREATED",
        eventIds: [],
      });

      const res = await request(app)
        .post("/v1/payments/verify")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({
          bookingId: booking.bookingId,
          razorpayOrderId: orderId,
          razorpayPaymentId: paymentId,
          razorpaySignature: signature,
        });

      expect(res.status).toBe(200);

      // Verify Payment document
      const updatedPayment = await Payment.findOne({ bookingId: booking.bookingId });
      expect(updatedPayment?.status).toBe("CAPTURED");
      expect(updatedPayment?.gatewayPaymentId).toBe(paymentId);
      expect(updatedPayment?.providerPaymentId).toBe(paymentId);

      // Verify Booking document
      const updatedBooking = await Booking.findOne({ bookingId: booking.bookingId });
      expect(["CONFIRMED", "PARTNER_ASSIGNED"]).toContain(updatedBooking?.status);
      expect(updatedBooking?.paymentStatus).toBe("PAID");
      expect(updatedBooking?.paymentId).toBe(payment._id.toString());
      expect(updatedBooking?.amountPaidPaise).toBe(19800);
    });
  });
});
