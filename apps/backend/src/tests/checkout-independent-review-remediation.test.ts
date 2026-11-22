import "dotenv/config";
import { createHmac } from "node:crypto";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import { createApp } from "../app.js";
import { connectMongo } from "../lib/mongodb.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { signQuote } from "../lib/quote-token.js";
import { Booking } from "../models/Booking.js";
import { AvailabilitySlot } from "../models/Catalogue.js";
import { ServiceArea } from "../models/ServiceArea.js";
import { UserPass } from "../models/VisitPack.js";
import { Payment } from "../models/Payment.js";
import { settleCapturedPayment } from "../services/payment-settlement.js";

const app = createApp();
const TEST_AREA = "chk-remediation-area";
const FUTURE_DATE = "2030-12-15";
const CUST_UID = "cust-chk-remed-01";

function customerToken(uid: string) {
  return `Bearer ${signSessionToken({ uid, role: "CUSTOMER", phone: "+919876543210" } as any)}`;
}

function makeQuote(customerUid: string, quoteId: string, totalPaise: number = 49900) {
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
  const payload = {
    quoteId,
    serviceAreaId: TEST_AREA,
    customerUid,
    subtotalPaise: totalPaise,
    discountPaise: 0,
    serviceFeePaise: 0,
    totalPaise,
    expiresAt,
    items: [
      {
        serviceId: "cleaning",
        taskOptionId: "opt-1",
        qty: 1,
        unitPaise: totalPaise,
        subtotalPaise: totalPaise,
      },
    ],
  };
  const quoteToken = signQuote(payload);
  return { ...payload, quoteToken, quoteExpiresAt: expiresAt };
}

describe("Checkout Independent Review Remediation (CHK-03, CHK-04, CHK-05)", () => {
  let slotId: string;

  const clean = async () => {
    await Booking.deleteMany({ customerUid: CUST_UID });
    await Payment.deleteMany({ customerUid: CUST_UID });
    await AvailabilitySlot.deleteMany({ serviceAreaId: TEST_AREA });
    await ServiceArea.deleteMany({ cityId: TEST_AREA });
    await UserPass.deleteMany({ customerUid: CUST_UID });
  };

  beforeAll(async () => {
    process.env["RAZORPAY_KEY_ID"] = "rzp_test_mock_12345";
    process.env["RAZORPAY_KEY_SECRET"] = "mock_secret_12345";
    await connectMongo();
  });

  afterAll(clean);

  beforeEach(async () => {
    await clean();

    await ServiceArea.create({
      cityId: TEST_AREA,
      displayName: "Checkout Remediation Area",
      state: "Uttar Pradesh",
      region: "NCR",
      isActive: true,
      isPaused: false,
      boundingBox: { swLat: 28.4, swLng: 77.4, neLat: 28.6, neLng: 77.6 },
      serviceIds: ["cleaning"],
    });

    const slot = await AvailabilitySlot.create({
      date: FUTURE_DATE,
      windowStart: "10:00",
      windowEnd: "12:00",
      serviceAreaId: TEST_AREA,
      capacity: 10,
      bookedCount: 0,
      isActive: true,
    });
    slotId = slot._id.toString();
  });

  describe("CHK-03: Idempotency Key Alignment & Normalized Intent Defense", () => {
    it("rejects duplicate key with changed specialInstructions with 422 IDEMPOTENCY_KEY_PAYLOAD_MISMATCH", async () => {
      const quote = makeQuote(CUST_UID, "q-chk03-inst-1");
      const attemptKey = `chk_att_intent_test_${Date.now()}`;

      const basePayload = {
        serviceAreaId: TEST_AREA,
        availabilitySlotId: slotId,
        scheduledDate: FUTURE_DATE,
        isInstant: false,
        bookingType: "SCHEDULED",
        idempotencyKey: attemptKey,
        specialInstructions: "Ring bell twice, quiet baby sleeping",
        items: [
          {
            serviceId: "cleaning",
            serviceName: "House Cleaning",
            taskOptionId: "opt-1",
            taskOptionName: "Standard",
            qty: 1,
            unitPaise: 49900,
            totalPaise: 49900,
          },
        ],
        address: {
          label: "Home",
          flatOrHouse: "101",
          locality: "Sector 1",
          city: "Noida",
          state: "Uttar Pradesh",
          pinCode: "201310",
          latitude: 28.5,
          longitude: 77.5,
        },
        quoteId: quote.quoteId,
        quoteToken: quote.quoteToken,
        quoteExpiresAt: quote.quoteExpiresAt,
        subtotalPaise: quote.subtotalPaise,
        discountPaise: 0,
        serviceFeePaise: 0,
        totalPaise: quote.totalPaise,
      };

      // 1. Initial booking succeeds
      const res1 = await request(app)
        .post("/v1/bookings")
        .set("Authorization", customerToken(CUST_UID))
        .set("x-idempotency-key", attemptKey)
        .send(basePayload);

      expect(res1.status).toBe(201);
      const bookingId = res1.body.data.id;

      // 2. Exact identical replay returns cached response with same booking and replayed header
      const res2 = await request(app)
        .post("/v1/bookings")
        .set("Authorization", customerToken(CUST_UID))
        .set("x-idempotency-key", attemptKey)
        .send(basePayload);

      expect([200, 201]).toContain(res2.status);
      expect(res2.header["x-idempotency-replayed"]).toBe("true");
      expect(res2.body.data.id).toBe(bookingId);

      // 3. Same idempotency key with modified instructions must be REJECTED with 422
      const res3 = await request(app)
        .post("/v1/bookings")
        .set("Authorization", customerToken(CUST_UID))
        .set("x-idempotency-key", `new_hdr_${Date.now()}`)
        .send({
          ...basePayload,
          specialInstructions: "DO NOT ring bell, call on arrival instead",
        });

      expect(res3.status).toBe(422);
      expect(res3.body.error.code).toBe("IDEMPOTENCY_KEY_PAYLOAD_MISMATCH");
    });

    it("rejects idempotency keys exceeding 256 characters with 400 INVALID_IDEMPOTENCY_KEY", async () => {
      const oversizedKey = "chk_over_".repeat(35); // 350 chars
      expect(oversizedKey.length).toBeGreaterThan(256);

      const res = await request(app)
        .post("/v1/bookings")
        .set("Authorization", customerToken(CUST_UID))
        .set("x-idempotency-key", oversizedKey)
        .send({ idempotencyKey: oversizedKey });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("INVALID_IDEMPOTENCY_KEY");
    });
  });

  describe("CHK-04: Authoritative Gateway Availability Guard", () => {
    it("fails closed with 503 before holding slot capacity if payment gateway is unconfigured", async () => {
      const origKeyId = process.env["RAZORPAY_KEY_ID"];
      const origKeySec = process.env["RAZORPAY_KEY_SECRET"];
      process.env["ENFORCE_GATEWAY_AVAILABILITY"] = "true";
      try {
        // Temporarily clear Razorpay keys
        delete process.env["RAZORPAY_KEY_ID"];
        delete process.env["RAZORPAY_KEY_SECRET"];

        const quote = makeQuote(CUST_UID, "q-chk04-unavail-1");
        const slotBefore = await AvailabilitySlot.findById(slotId).lean();
        expect(slotBefore?.bookedCount).toBe(0);

        const res = await request(app)
          .post("/v1/bookings")
          .set("Authorization", customerToken(CUST_UID))
          .send({
            serviceAreaId: TEST_AREA,
            availabilitySlotId: slotId,
            scheduledDate: FUTURE_DATE,
            isInstant: false,
            bookingType: "SCHEDULED",
            items: [
              {
                serviceId: "cleaning",
                serviceName: "House Cleaning",
                taskOptionId: "opt-1",
                taskOptionName: "Standard",
                qty: 1,
                unitPaise: 49900,
                totalPaise: 49900,
              },
            ],
            address: {
              label: "Home",
              flatOrHouse: "101",
              locality: "Sector 1",
              city: "Noida",
              state: "Uttar Pradesh",
              pinCode: "201310",
              latitude: 28.5,
              longitude: 77.5,
            },
            quoteId: quote.quoteId,
            quoteToken: quote.quoteToken,
            quoteExpiresAt: quote.quoteExpiresAt,
            subtotalPaise: quote.subtotalPaise,
            discountPaise: 0,
            serviceFeePaise: 0,
            totalPaise: quote.totalPaise,
          });

        expect(res.status).toBe(503);
        expect(res.body.error.code).toBe("PAYMENT_GATEWAY_NOT_CONFIGURED");

        // Verify slot capacity was NOT held
        const slotAfter = await AvailabilitySlot.findById(slotId).lean();
        expect(slotAfter?.bookedCount).toBe(0);

        // Verify no pending booking was created
        const booking = await Booking.findOne({ quoteId: quote.quoteId }).lean();
        expect(booking).toBeNull();
      } finally {
        delete process.env["ENFORCE_GATEWAY_AVAILABILITY"];
        if (origKeyId) process.env["RAZORPAY_KEY_ID"] = origKeyId;
        if (origKeySec) process.env["RAZORPAY_KEY_SECRET"] = origKeySec;
      }
    });

    it("allows fully pass-covered bookings (totalPaise: 0) to confirm even if gateway is unconfigured", async () => {
      const origKeyId = process.env["RAZORPAY_KEY_ID"];
      const origKeySec = process.env["RAZORPAY_KEY_SECRET"];
      try {
        delete process.env["RAZORPAY_KEY_ID"];
        delete process.env["RAZORPAY_KEY_SECRET"];

        // Create active user pass
        const pass = await UserPass.create({
          userPassId: `pass-chk04-${Date.now()}`,
          customerUid: CUST_UID,
          packId: "pack-gold-01",
          packName: "Gold Cleaning Pack",
          serviceId: "all",
          totalVisits: 5,
          remainingVisits: 5,
          pricePaidPaise: 200000,
          validUntil: new Date(Date.now() + 30 * 86400 * 1000),
          status: "ACTIVE",
        });

        const quote = makeQuote(CUST_UID, "q-chk04-pass-1", 0);

        const res = await request(app)
          .post("/v1/bookings")
          .set("Authorization", customerToken(CUST_UID))
          .send({
            serviceAreaId: TEST_AREA,
            availabilitySlotId: slotId,
            scheduledDate: FUTURE_DATE,
            isInstant: false,
            bookingType: "SCHEDULED",
            appliedUserPassId: pass.userPassId,
            items: [
              {
                serviceId: "cleaning",
                serviceName: "House Cleaning",
                taskOptionId: "opt-1",
                taskOptionName: "Standard",
                qty: 1,
                unitPaise: 0,
                totalPaise: 0,
              },
            ],
            address: {
              label: "Home",
              flatOrHouse: "101",
              locality: "Sector 1",
              city: "Noida",
              state: "Uttar Pradesh",
              pinCode: "201310",
              latitude: 28.5,
              longitude: 77.5,
            },
            quoteId: quote.quoteId,
            quoteToken: quote.quoteToken,
            quoteExpiresAt: quote.quoteExpiresAt,
            subtotalPaise: 0,
            discountPaise: 0,
            serviceFeePaise: 0,
            totalPaise: 0,
          });

        expect(res.status).toBe(201);
        expect(res.body.data.status).toBe("CONFIRMED");
        expect(res.body.data.paymentStatus).toBe("PASS_COVERED");
      } finally {
        delete process.env["ENFORCE_GATEWAY_AVAILABILITY"];
        if (origKeyId) process.env["RAZORPAY_KEY_ID"] = origKeyId;
        if (origKeySec) process.env["RAZORPAY_KEY_SECRET"] = origKeySec;
      }
    });
  });

  describe("CHK-05: Order Initiation Expiry Fence & Late-Capture Auto-Refund", () => {
    it("rejects order creation with 409 BOOKING_HOLD_EXPIRED when booking hold has elapsed", async () => {
      // Create a booking with createdAt 15 minutes in the past
      const expiredBooking = await Booking.create({
        bookingId: `ZA-CHK05-EXP-${Date.now()}`,
        quoteId: `q-chk05-exp-${Date.now()}`,
        customerUid: CUST_UID,
        serviceAreaId: TEST_AREA,
        availabilitySlotId: slotId,
        scheduledDate: FUTURE_DATE,
        scheduledWindowStart: "10:00",
        scheduledWindowEnd: "12:00",
        status: "PENDING_PAYMENT",
        paymentStatus: "PENDING",
        totalPaise: 49900,
        subtotalPaise: 49900,
        serviceFeePaise: 0,
        discountPaise: 0,
        items: [
          {
            serviceId: "cleaning",
            serviceName: "House Cleaning",
            taskOptionId: "opt-1",
            taskOptionName: "Standard",
            qty: 1,
            unitPaise: 49900,
            totalPaise: 49900,
          },
        ],
        address: {
          label: "Home",
          flatOrHouse: "101",
          locality: "Sector 1",
          city: "Noida",
          state: "Uttar Pradesh",
          pinCode: "201310",
          latitude: 28.5,
          longitude: 77.5,
        },
        location: { type: "Point", coordinates: [77.5, 28.5] },
        createdAt: new Date(Date.now() - 20 * 60 * 1000), // 20 minutes ago
      });

      const res = await request(app)
        .post("/v1/payments/orders")
        .set("Authorization", customerToken(CUST_UID))
        .send({ bookingId: expiredBooking.bookingId });

      expect(res.status).toBe(409);
      expect(res.body.code).toBe("BOOKING_HOLD_EXPIRED");
    });

    it("settleCapturedPayment returns 409 and auto-refunds late captures for inactive bookings", async () => {
      const inactiveBooking = await Booking.create({
        bookingId: `ZA-CHK05-LATE-${Date.now()}`,
        quoteId: `q-chk05-late-${Date.now()}`,
        customerUid: CUST_UID,
        serviceAreaId: TEST_AREA,
        availabilitySlotId: slotId,
        scheduledDate: FUTURE_DATE,
        scheduledWindowStart: "10:00",
        scheduledWindowEnd: "12:00",
        status: "CANCELLED",
        paymentStatus: "FAILED",
        totalPaise: 49900,
        subtotalPaise: 49900,
        serviceFeePaise: 0,
        discountPaise: 0,
        items: [
          {
            serviceId: "cleaning",
            serviceName: "House Cleaning",
            taskOptionId: "opt-1",
            taskOptionName: "Standard",
            qty: 1,
            unitPaise: 49900,
            totalPaise: 49900,
          },
        ],
        address: {
          label: "Home",
          flatOrHouse: "101",
          locality: "Sector 1",
          city: "Noida",
          state: "Uttar Pradesh",
          pinCode: "201310",
          latitude: 28.5,
          longitude: 77.5,
        },
        location: { type: "Point", coordinates: [77.5, 28.5] },
      });

      const orderId = `order_late_${Date.now()}`;
      await Payment.create({
        bookingId: inactiveBooking.bookingId,
        customerUid: CUST_UID,
        providerOrderId: orderId,
        amountPaise: 49900,
        currency: "INR",
        status: "ORDER_CREATED",
      });

      const result = await settleCapturedPayment({
        providerOrderId: orderId,
        providerPaymentId: `pay_late_${Date.now()}`,
        gatewayAmountPaise: 49900,
        gatewayCurrency: "INR",
        source: "webhook",
      });

      expect(result.ok).toBe(false);
      expect((result as any).code).toBe("PAYMENT_CAPTURED_FOR_INACTIVE_BOOKING");

      // Verify payment was marked for triage / auto-refund
      const updatedPayment = await Payment.findOne({ providerOrderId: orderId }).lean();
      expect(updatedPayment?.isOrphanReconciled).toBe(true);
      expect(updatedPayment?.reconciliationNotes).toContain("Auto-refunding late capture");
    });
  });

  describe("CHK-09: Authoritative Provider Payment Capture Contract Verification", () => {
    const sign = (orderId: string, paymentId: string, secret = "mock_secret_12345") =>
      createHmac("sha256", secret).update(`${orderId}|${paymentId}`).digest("hex");

    async function seedPendingBookingForVerify(totalPaise = 49900) {
      const bookingId = `ZA-CHK09-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const orderId = `order_chk09_${Date.now()}`;
      await Booking.create({
        bookingId,
        quoteId: `q-chk09-${Date.now()}`,
        customerUid: CUST_UID,
        serviceAreaId: TEST_AREA,
        availabilitySlotId: slotId,
        scheduledDate: FUTURE_DATE,
        scheduledWindowStart: "10:00",
        scheduledWindowEnd: "12:00",
        status: "PENDING_PAYMENT",
        paymentStatus: "PENDING",
        totalPaise,
        subtotalPaise: totalPaise,
        serviceFeePaise: 0,
        discountPaise: 0,
        items: [
          {
            serviceId: "cleaning",
            serviceName: "House Cleaning",
            taskOptionId: "opt-1",
            taskOptionName: "Standard",
            qty: 1,
            unitPaise: totalPaise,
            totalPaise,
          },
        ],
        address: {
          label: "Home",
          flatOrHouse: "101",
          locality: "Sector 1",
          city: "Noida",
          state: "Uttar Pradesh",
          pinCode: "201310",
          latitude: 28.5,
          longitude: 77.5,
        },
        location: { type: "Point", coordinates: [77.5, 28.5] },
      });
      await Payment.create({
        bookingId,
        customerUid: CUST_UID,
        providerOrderId: orderId,
        amountPaise: totalPaise,
        currency: "INR",
        status: "ORDER_CREATED",
      });
      return { bookingId, orderId };
    }

    it("rejects authorized-only payment with 400 PAYMENT_NOT_CAPTURED and leaves booking unpaid", async () => {
      const { bookingId, orderId } = await seedPendingBookingForVerify();
      const paymentId = "pay_chk09_authorized";
      const signature = sign(orderId, paymentId);

      const originalFetch = globalThis.fetch;
      globalThis.fetch = async (url: any) => {
        if (String(url).includes(`/v1/payments/${paymentId}`)) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              id: paymentId,
              entity: "payment",
              order_id: orderId,
              amount: 49900,
              currency: "INR",
              status: "authorized", // NOT captured!
              method: "card",
            }),
          } as any;
        }
        return originalFetch(url);
      };

      try {
        const res = await request(app)
          .post("/v1/payments/verify")
          .set("Authorization", customerToken(CUST_UID))
          .send({
            bookingId,
            razorpayOrderId: orderId,
            razorpayPaymentId: paymentId,
            razorpaySignature: signature,
          });

        expect(res.status).toBe(400);
        expect(res.body.code).toBe("PAYMENT_NOT_CAPTURED");

        const booking = await Booking.findOne({ bookingId }).lean();
        expect(booking?.status).toBe("PENDING_PAYMENT");
        expect(booking?.paymentStatus).toBe("PENDING");
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it("rejects provider payment amount mismatch with 400 PAYMENT_AMOUNT_MISMATCH", async () => {
      const { bookingId, orderId } = await seedPendingBookingForVerify(49900);
      const paymentId = "pay_chk09_underpaid";
      const signature = sign(orderId, paymentId);

      const originalFetch = globalThis.fetch;
      globalThis.fetch = async (url: any) => {
        if (String(url).includes(`/v1/payments/${paymentId}`)) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              id: paymentId,
              entity: "payment",
              order_id: orderId,
              amount: 10000, // ₹100 instead of ₹499
              currency: "INR",
              status: "captured",
              method: "upi",
            }),
          } as any;
        }
        return originalFetch(url);
      };

      try {
        const res = await request(app)
          .post("/v1/payments/verify")
          .set("Authorization", customerToken(CUST_UID))
          .send({
            bookingId,
            razorpayOrderId: orderId,
            razorpayPaymentId: paymentId,
            razorpaySignature: signature,
          });

        expect(res.status).toBe(400);
        expect(res.body.code).toBe("PAYMENT_AMOUNT_MISMATCH");

        const booking = await Booking.findOne({ bookingId }).lean();
        expect(booking?.status).toBe("PENDING_PAYMENT");
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it("rejects provider payment currency mismatch with 400 PAYMENT_CURRENCY_MISMATCH", async () => {
      const { bookingId, orderId } = await seedPendingBookingForVerify();
      const paymentId = "pay_chk09_usd";
      const signature = sign(orderId, paymentId);

      const originalFetch = globalThis.fetch;
      globalThis.fetch = async (url: any) => {
        if (String(url).includes(`/v1/payments/${paymentId}`)) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              id: paymentId,
              entity: "payment",
              order_id: orderId,
              amount: 49900,
              currency: "USD", // Wrong currency!
              status: "captured",
              method: "card",
            }),
          } as any;
        }
        return originalFetch(url);
      };

      try {
        const res = await request(app)
          .post("/v1/payments/verify")
          .set("Authorization", customerToken(CUST_UID))
          .send({
            bookingId,
            razorpayOrderId: orderId,
            razorpayPaymentId: paymentId,
            razorpaySignature: signature,
          });

        expect(res.status).toBe(400);
        expect(res.body.code).toBe("PAYMENT_CURRENCY_MISMATCH");

        const booking = await Booking.findOne({ bookingId }).lean();
        expect(booking?.status).toBe("PENDING_PAYMENT");
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it("rejects provider payment order mismatch with 400 PAYMENT_ORDER_MISMATCH", async () => {
      const { bookingId, orderId } = await seedPendingBookingForVerify();
      const paymentId = "pay_chk09_other_order";
      const signature = sign(orderId, paymentId);

      const originalFetch = globalThis.fetch;
      globalThis.fetch = async (url: any) => {
        if (String(url).includes(`/v1/payments/${paymentId}`)) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              id: paymentId,
              entity: "payment",
              order_id: "order_different_999", // Bound to different order in Razorpay!
              amount: 49900,
              currency: "INR",
              status: "captured",
              method: "card",
            }),
          } as any;
        }
        return originalFetch(url);
      };

      try {
        const res = await request(app)
          .post("/v1/payments/verify")
          .set("Authorization", customerToken(CUST_UID))
          .send({
            bookingId,
            razorpayOrderId: orderId,
            razorpayPaymentId: paymentId,
            razorpaySignature: signature,
          });

        expect(res.status).toBe(400);
        expect(res.body.code).toBe("PAYMENT_ORDER_MISMATCH");

        const booking = await Booking.findOne({ bookingId }).lean();
        expect(booking?.status).toBe("PENDING_PAYMENT");
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it("confirms booking when provider reports status: captured with matching order, amount, and INR", async () => {
      const { bookingId, orderId } = await seedPendingBookingForVerify(49900);
      const paymentId = "pay_chk09_valid_captured";
      const signature = sign(orderId, paymentId);

      const originalFetch = globalThis.fetch;
      globalThis.fetch = async (url: any) => {
        if (String(url).includes(`/v1/payments/${paymentId}`)) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              id: paymentId,
              entity: "payment",
              order_id: orderId,
              amount: 49900,
              currency: "INR",
              status: "captured",
              method: "upi",
            }),
          } as any;
        }
        return originalFetch(url);
      };

      try {
        const res = await request(app)
          .post("/v1/payments/verify")
          .set("Authorization", customerToken(CUST_UID))
          .send({
            bookingId,
            razorpayOrderId: orderId,
            razorpayPaymentId: paymentId,
            razorpaySignature: signature,
          });

        expect(res.status).toBe(200);
        expect(res.body.data.paymentStatus).toBe("PAID");

        const booking = await Booking.findOne({ bookingId }).lean();
        expect(["CONFIRMED", "PARTNER_ASSIGNED"]).toContain(booking?.status);
        expect(booking?.paymentStatus).toBe("PAID");
        expect(booking?.amountPaidPaise).toBe(49900);

        const payment = await Payment.findOne({ providerOrderId: orderId }).lean();
        expect(payment?.status).toBe("CAPTURED");
        expect(payment?.providerPaymentId).toBe(paymentId);
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });
});
