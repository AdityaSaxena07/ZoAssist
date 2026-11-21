import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createHmac } from "node:crypto";
import { createApp } from "../app.js";
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { DeviceSession } from "../models/DeviceSession.js";
import { signSessionToken } from "../lib/jwt-session.js";

describe("Remediation Wave 2 (R2): Payment Verification Integrity & Replay Defense (PAY-01)", () => {
  const originalEnv = { ...process.env };
  const app = createApp();

  const TEST_RAZORPAY_KEY_ID = "rzp_test_r2_key_001";
  const TEST_RAZORPAY_KEY_SECRET = "test_razorpay_secret_32_characters_long!";

  const customerUidA = "usr_cust_alpha_01";
  const customerUidB = "usr_cust_beta_02";

  const customerTokenA = signSessionToken({
    uid: customerUidA,
    phone: "+919999900001",
    role: "CUSTOMER",
  });

  const customerTokenB = signSessionToken({
    uid: customerUidB,
    phone: "+919999900002",
    role: "CUSTOMER",
  });

  function generateSignature(orderId: string, paymentId: string, secret = TEST_RAZORPAY_KEY_SECRET): string {
    return createHmac("sha256", secret).update(`${orderId}|${paymentId}`).digest("hex");
  }

  beforeAll(async () => {
    const mongoUri = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test";
    const dbName = process.env["MONGODB_DB_NAME"] || "zoassist_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri, { dbName });
    }
  });

  afterAll(async () => {
    // Clean up test data
    await Booking.deleteMany({ bookingId: /^ZA-R2TEST-/ });
    await Payment.deleteMany({ bookingId: /^ZA-R2TEST-/ });
    await DeviceSession.deleteMany({ sessionId: /^SES-R2TEST-/ });
    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.collection("assignments").deleteMany({ bookingId: /^ZA-R2TEST-/ });
    }
  });

  beforeEach(() => {
    process.env = { ...originalEnv };
    process.env["NODE_ENV"] = "development";
    process.env["ZOASSIST_TEST_MODE"] = "false";
    process.env["RAZORPAY_KEY_ID"] = TEST_RAZORPAY_KEY_ID;
    process.env["RAZORPAY_KEY_SECRET"] = TEST_RAZORPAY_KEY_SECRET;
  });

  afterEach(async () => {
    process.env = { ...originalEnv };
  });

  async function createTestBooking(props: {
    bookingId: string;
    customerUid: string;
    totalPaise?: number;
    status?: any;
    paymentStatus?: any;
  }) {
    await Booking.deleteOne({ bookingId: props.bookingId });
    await Payment.deleteOne({ bookingId: props.bookingId });

    return Booking.create({
      bookingId: props.bookingId,
      customerUid: props.customerUid,
      serviceAreaId: "bengaluru",
      items: [
        {
          serviceId: "cleaning-regular",
          serviceName: "House Cleaning",
          taskOptionId: "opt-1",
          taskOptionName: "Standard",
          qty: 1,
          unitPaise: props.totalPaise ?? 16800,
          totalPaise: props.totalPaise ?? 16800,
        },
      ],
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
      scheduledDate: "2026-11-20",
      scheduledWindowStart: "10:00",
      scheduledWindowEnd: "11:00",
      availabilitySlotId: "slot-r2-01",
      subtotalPaise: (props.totalPaise ?? 16800) - 1900,
      serviceFeePaise: 1900,
      totalPaise: props.totalPaise ?? 16800,
      status: props.status ?? "PENDING_PAYMENT",
      paymentStatus: props.paymentStatus ?? "PENDING",
      quoteId: `quote-${props.bookingId}`,
    });
  }

  // ─── 1. Signature Verification Invariants ──────────────────────────────────
  describe("1. Razorpay Signature Verification & Cryptographic Invariants", () => {
    it("accepts valid HMAC-SHA256 signature and captures payment", async () => {
      const bookingId = "ZA-R2TEST-SIG-01";
      await createTestBooking({ bookingId, customerUid: customerUidA });

      const orderId = "order_r2_sig_valid_01";
      const paymentId = "pay_r2_sig_valid_01";
      const signature = generateSignature(orderId, paymentId);

      await Payment.create({
        bookingId,
        customerUid: customerUidA,
        providerOrderId: orderId,
        amountPaise: 16800,
        status: "ORDER_CREATED",
      });

      const res = await request(app)
        .post("/v1/payments/verify")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({
          bookingId,
          razorpayOrderId: orderId,
          razorpayPaymentId: paymentId,
          razorpaySignature: signature,
        });

      expect(res.status).toBe(200);
      expect(["CONFIRMED", "PARTNER_ASSIGNED"]).toContain(res.body.data.status);

      const updatedBooking = await Booking.findOne({ bookingId });
      expect(["CONFIRMED", "PARTNER_ASSIGNED"]).toContain(updatedBooking?.status);
      expect(updatedBooking?.paymentStatus).toBe("PAID");
      expect(updatedBooking?.amountPaidPaise).toBe(16800);

      const updatedPayment = await Payment.findOne({ providerOrderId: orderId });
      expect(updatedPayment?.status).toBe("CAPTURED");
      expect(updatedPayment?.providerPaymentId).toBe(paymentId);
    });

    it("rejects forged / invalid signature with HTTP 400", async () => {
      const bookingId = "ZA-R2TEST-SIG-02";
      await createTestBooking({ bookingId, customerUid: customerUidA });

      const orderId = "order_r2_sig_bad_02";
      const paymentId = "pay_r2_sig_bad_02";
      const forgedSignature = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

      await Payment.create({
        bookingId,
        customerUid: customerUidA,
        providerOrderId: orderId,
        amountPaise: 16800,
        status: "ORDER_CREATED",
      });

      const res = await request(app)
        .post("/v1/payments/verify")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({
          bookingId,
          razorpayOrderId: orderId,
          razorpayPaymentId: paymentId,
          razorpaySignature: forgedSignature,
        });

      expect(res.status).toBe(400);
      expect(res.body.error).toContain("Invalid payment signature");

      const booking = await Booking.findOne({ bookingId });
      expect(booking?.status).toBe("PENDING_PAYMENT");
      expect(booking?.paymentStatus).toBe("PENDING");
    });
  });

  // ─── 2. Cross-Booking Payment Replay Defense (PAY-01) ──────────────────────
  describe("2. Cross-Booking Payment Replay Defense (PAY-01 Closed)", () => {
    it("strictly defeats replay attack: using Booking A payment to confirm Booking B fails with 400", async () => {
      const bookingA = "ZA-R2TEST-REPLAY-A";
      const bookingB = "ZA-R2TEST-REPLAY-B";

      await createTestBooking({ bookingId: bookingA, customerUid: customerUidA, totalPaise: 16800 });
      await createTestBooking({ bookingId: bookingB, customerUid: customerUidA, totalPaise: 16800 });

      const orderA = "order_r2_replay_legit_A";
      const paymentA = "pay_r2_replay_legit_A";
      const signatureA = generateSignature(orderA, paymentA);

      // Create and legitimately capture payment for Booking A
      await Payment.create({
        bookingId: bookingA,
        customerUid: customerUidA,
        providerOrderId: orderA,
        amountPaise: 16800,
        status: "ORDER_CREATED",
      });

      const verifyResA = await request(app)
        .post("/v1/payments/verify")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({
          bookingId: bookingA,
          razorpayOrderId: orderA,
          razorpayPaymentId: paymentA,
          razorpaySignature: signatureA,
        });

      expect(verifyResA.status).toBe(200);
      expect(verifyResA.body.data.status).toBe("CONFIRMED");

      // Attacker attempts to replay the same order/payment/signature against Booking B!
      const replayRes = await request(app)
        .post("/v1/payments/verify")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({
          bookingId: bookingB,
          razorpayOrderId: orderA, // REPLAY ATTEMPT
          razorpayPaymentId: paymentA,
          razorpaySignature: signatureA,
        });

      expect(replayRes.status).toBe(400);
      expect(replayRes.body.code).toBe("PAYMENT_BOOKING_MISMATCH");
      expect(replayRes.body.error).toContain("Payment order is not associated with this booking");

      // Verify Booking B remains strictly UNPAID
      const freshBookingB = await Booking.findOne({ bookingId: bookingB });
      expect(freshBookingB?.status).toBe("PENDING_PAYMENT");
      expect(freshBookingB?.paymentStatus).toBe("PENDING");
      expect(freshBookingB?.amountPaidPaise).toBe(0);
    });
  });

  // ─── 3. Amount Tampering Prevention ────────────────────────────────────────
  describe("3. Amount Integrity & Tamper Prevention", () => {
    it("rejects verification if payment order amount differs from booking totalPaise", async () => {
      const bookingId = "ZA-R2TEST-AMT-01";
      await createTestBooking({ bookingId, customerUid: customerUidA, totalPaise: 25000 }); // ₹250

      const orderId = "order_r2_tamper_amt_01";
      const paymentId = "pay_r2_tamper_amt_01";
      const signature = generateSignature(orderId, paymentId);

      // Order was created with only ₹100 instead of ₹250
      await Payment.create({
        bookingId,
        customerUid: customerUidA,
        providerOrderId: orderId,
        amountPaise: 10000,
        status: "ORDER_CREATED",
      });

      const res = await request(app)
        .post("/v1/payments/verify")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({
          bookingId,
          razorpayOrderId: orderId,
          razorpayPaymentId: paymentId,
          razorpaySignature: signature,
        });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("PAYMENT_AMOUNT_MISMATCH");
      expect(res.body.error).toContain("does not match booking total");

      const booking = await Booking.findOne({ bookingId });
      expect(booking?.status).toBe("PENDING_PAYMENT");
      expect(booking?.paymentStatus).toBe("PENDING");
    });
  });

  // ─── 4. Customer Ownership Verification ────────────────────────────────────
  describe("4. Customer Ownership Enforcement", () => {
    it("rejects verification if payment order belongs to a different customer", async () => {
      const bookingId = "ZA-R2TEST-OWNER-01";
      await createTestBooking({ bookingId, customerUid: customerUidA });

      const orderId = "order_r2_owner_diff_01";
      const paymentId = "pay_r2_owner_diff_01";
      const signature = generateSignature(orderId, paymentId);

      // Payment order created under customerUidB
      await Payment.create({
        bookingId,
        customerUid: customerUidB,
        providerOrderId: orderId,
        amountPaise: 16800,
        status: "ORDER_CREATED",
      });

      const res = await request(app)
        .post("/v1/payments/verify")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({
          bookingId,
          razorpayOrderId: orderId,
          razorpayPaymentId: paymentId,
          razorpaySignature: signature,
        });

      expect(res.status).toBe(403);
      expect(res.body.code).toBe("PAYMENT_CUSTOMER_MISMATCH");
    });
  });

  // ─── 5. Webhook-First Race Condition Handling ──────────────────────────────
  describe("5. Webhook-First Race Condition & Idempotent Verification", () => {
    it("returns idempotent 200 success when webhook captures payment before client /verify", async () => {
      const bookingId = "ZA-R2TEST-RACE-01";
      await createTestBooking({ bookingId, customerUid: customerUidA });

      const orderId = "order_r2_race_wh_first_01";
      const paymentId = "pay_r2_race_wh_first_01";
      const signature = generateSignature(orderId, paymentId);

      // Webhook arrives first and captures payment & confirms booking
      await Payment.create({
        bookingId,
        customerUid: customerUidA,
        providerOrderId: orderId,
        providerPaymentId: paymentId,
        amountPaise: 16800,
        status: "CAPTURED",
      });

      await Booking.updateOne(
        { bookingId },
        { status: "CONFIRMED", paymentStatus: "PAID", amountPaidPaise: 16800 },
      );

      // Client /verify arrives milliseconds later
      const res = await request(app)
        .post("/v1/payments/verify")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({
          bookingId,
          razorpayOrderId: orderId,
          razorpayPaymentId: paymentId,
          razorpaySignature: signature,
        });

      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe("CONFIRMED");
      expect(res.body.data.bookingId).toBe(bookingId);
    });

    it("handles double-verification idempotently without duplicate side-effects", async () => {
      const bookingId = "ZA-R2TEST-DOUBLE-01";
      await createTestBooking({ bookingId, customerUid: customerUidA });

      const orderId = "order_r2_double_01";
      const paymentId = "pay_r2_double_01";
      const signature = generateSignature(orderId, paymentId);

      await Payment.create({
        bookingId,
        customerUid: customerUidA,
        providerOrderId: orderId,
        amountPaise: 16800,
        status: "ORDER_CREATED",
      });

      const res1 = await request(app)
        .post("/v1/payments/verify")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({
          bookingId,
          razorpayOrderId: orderId,
          razorpayPaymentId: paymentId,
          razorpaySignature: signature,
        });

      expect(res1.status).toBe(200);
      expect(["CONFIRMED", "PARTNER_ASSIGNED"]).toContain(res1.body.data.status);

      // Immediate second call
      const res2 = await request(app)
        .post("/v1/payments/verify")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({
          bookingId,
          razorpayOrderId: orderId,
          razorpayPaymentId: paymentId,
          razorpaySignature: signature,
        });

      expect(res2.status).toBe(200);
      expect(["CONFIRMED", "PARTNER_ASSIGNED"]).toContain(res2.body.data.status);
    });
  });

  // ─── 6. Non-Payable Status & Order Protection ──────────────────────────────
  describe("6. Non-Payable Status Boundaries on POST /orders", () => {
    it("rejects order creation for CANCELLED booking with 409", async () => {
      const bookingId = "ZA-R2TEST-CANCELLED-01";
      await createTestBooking({ bookingId, customerUid: customerUidA, status: "CANCELLED" });

      const res = await request(app)
        .post("/v1/payments/orders")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({ bookingId });

      expect(res.status).toBe(409);
      expect(res.body.error).toContain("Cannot initiate payment for a booking with status \"CANCELLED\"");
    });

    it("rejects order creation for already CONFIRMED / paid booking with 409", async () => {
      const bookingId = "ZA-R2TEST-ALREADY-PAID-01";
      await createTestBooking({
        bookingId,
        customerUid: customerUidA,
        status: "CONFIRMED",
        paymentStatus: "PAID",
      });

      const res = await request(app)
        .post("/v1/payments/orders")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({ bookingId });

      expect(res.status).toBe(409);
      expect(res.body.error).toContain("Booking has already been paid");
    });
  });

  // ─── 7. Fail-Closed Gateway Configuration ──────────────────────────────────
  describe("7. Fail-Closed Gateway Safety", () => {
    it("POST /orders and POST /verify return 503 when gateway is not configured and test mode is false", async () => {
      delete process.env["RAZORPAY_KEY_ID"];
      delete process.env["RAZORPAY_KEY_SECRET"];
      process.env["ZOASSIST_TEST_MODE"] = "false";

      const bookingId = "ZA-R2TEST-FAILCLOSED-01";
      await createTestBooking({ bookingId, customerUid: customerUidA });

      const orderRes = await request(app)
        .post("/v1/payments/orders")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({ bookingId });

      expect(orderRes.status).toBe(503);
      expect(orderRes.body.error).toContain("Payment service is not configured");

      const verifyRes = await request(app)
        .post("/v1/payments/verify")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({
          bookingId,
          razorpayOrderId: "order_mock",
          razorpayPaymentId: "pay_mock",
          razorpaySignature: "sig_mock",
        });

      expect(verifyRes.status).toBe(503);
      expect(verifyRes.body.error).toContain("Payment gateway is not configured");
    });
  });

  // ─── 8. Reconciliation Security & Invariants (/reconcile/:bookingId) ────────
  describe("8. Reconciliation Security & Anti-Bypass (/reconcile/:bookingId)", () => {
    it("strictly rejects reconcile on CANCELLED booking with 409 (even in test mode)", async () => {
      process.env["ZOASSIST_TEST_MODE"] = "true";
      const bookingId = "ZA-R2TEST-RECON-CANCELLED-01";
      await createTestBooking({
        bookingId,
        customerUid: customerUidA,
        status: "CANCELLED",
      });

      await Payment.create({
        bookingId,
        customerUid: customerUidA,
        providerOrderId: "order_r2_recon_cancel_01",
        amountPaise: 16800,
        status: "ORDER_CREATED",
      });

      const res = await request(app)
        .post(`/v1/payments/reconcile/${bookingId}`)
        .set("Authorization", `Bearer ${customerTokenA}`);

      expect(res.status).toBe(409);
      expect(res.body.error).toContain("Cannot reconcile payment for a booking with status \"CANCELLED\"");

      const booking = await Booking.findOne({ bookingId });
      expect(booking?.status).toBe("CANCELLED"); // Must NOT be flipped to CONFIRMED!
    });

    it("rejects reconcile when captured payment amount does not match booking total", async () => {
      process.env["ZOASSIST_TEST_MODE"] = "false";
      const bookingId = "ZA-R2TEST-RECON-AMT-01";
      await createTestBooking({
        bookingId,
        customerUid: customerUidA,
        totalPaise: 25000, // ₹250
        status: "PENDING_PAYMENT",
      });

      const orderId = "order_r2_recon_amt_01";
      await Payment.create({
        bookingId,
        customerUid: customerUidA,
        providerOrderId: orderId,
        amountPaise: 10000, // ₹100 order created
        status: "ORDER_CREATED",
      });

      // Mock fetch global to simulate Razorpay returning captured payment of 10000 paise
      const originalFetch = globalThis.fetch;
      globalThis.fetch = async (url: any) => {
        if (String(url).includes("/payments")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              items: [{ id: "pay_captured_underpaid", status: "captured", amount: 10000 }],
            }),
          } as any;
        }
        return { ok: true, status: 200, json: async () => ({}) } as any;
      };

      try {
        const res = await request(app)
          .post(`/v1/payments/reconcile/${bookingId}`)
          .set("Authorization", `Bearer ${customerTokenA}`);

        expect(res.status).toBe(400);
        expect(res.body.code).toBe("PAYMENT_AMOUNT_MISMATCH");

        const booking = await Booking.findOne({ bookingId });
        expect(booking?.status).toBe("PENDING_PAYMENT");
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });

  // ─── 9. Terminal State Protection & Concurrent /verify Defense ──────────────
  describe("9. Terminal State Protection & Concurrent /verify Defense", () => {
    it("refuses to transition a REFUNDED payment back to CAPTURED", async () => {
      const bookingId = "ZA-R2TEST-TERMINAL-01";
      await createTestBooking({ bookingId, customerUid: customerUidA });

      const orderId = "order_r2_terminal_01";
      const paymentId = "pay_r2_terminal_01";
      const signature = generateSignature(orderId, paymentId);

      await Payment.create({
        bookingId,
        customerUid: customerUidA,
        providerOrderId: orderId,
        amountPaise: 16800,
        status: "REFUNDED", // Terminal: money already returned
      });

      const res = await request(app)
        .post("/v1/payments/verify")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({
          bookingId,
          razorpayOrderId: orderId,
          razorpayPaymentId: paymentId,
          razorpaySignature: signature,
        });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("PAYMENT_TERMINAL_STATE");

      const payment = await Payment.findOne({ providerOrderId: orderId });
      expect(payment?.status).toBe("REFUNDED");
      const booking = await Booking.findOne({ bookingId });
      expect(booking?.status).toBe("PENDING_PAYMENT");
    });

    // TSK-PAYMENT-WORKER-UX-001: Razorpay keeps an order payable after a failed attempt, so a
    // payment.failed webhook followed by a successful, correctly signed retry on the SAME order
    // must confirm. Refusing it (the previous behaviour) left customers charged but unconfirmed.
    it("accepts a correctly signed retry on an order whose earlier attempt FAILED", async () => {
      const bookingId = "ZA-R2TEST-RETRY-01";
      await createTestBooking({ bookingId, customerUid: customerUidA });

      const orderId = "order_r2_retry_01";
      const paymentId = "pay_r2_retry_second_attempt";
      await Payment.create({
        bookingId,
        customerUid: customerUidA,
        providerOrderId: orderId,
        amountPaise: 16800,
        status: "FAILED", // first attempt declined
      });

      const res = await request(app)
        .post("/v1/payments/verify")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({
          bookingId,
          razorpayOrderId: orderId,
          razorpayPaymentId: paymentId,
          razorpaySignature: generateSignature(orderId, paymentId),
        });

      expect(res.status).toBe(200);
      const payment = await Payment.findOne({ providerOrderId: orderId });
      expect(payment?.status).toBe("CAPTURED");
      expect(payment?.providerPaymentId).toBe(paymentId);
      const booking = await Booking.findOne({ bookingId });
      expect(booking?.paymentStatus).toBe("PAID");
    });

    it("handles two concurrent /verify calls safely without race condition", async () => {
      const bookingId = "ZA-R2TEST-CONCURRENT-01";
      await createTestBooking({ bookingId, customerUid: customerUidA });

      const orderId = "order_r2_concurrent_01";
      const paymentId = "pay_r2_concurrent_01";
      const signature = generateSignature(orderId, paymentId);

      await Payment.create({
        bookingId,
        customerUid: customerUidA,
        providerOrderId: orderId,
        amountPaise: 16800,
        status: "ORDER_CREATED",
      });

      // Execute two simultaneous /verify requests
      const [res1, res2] = await Promise.all([
        request(app)
          .post("/v1/payments/verify")
          .set("Authorization", `Bearer ${customerTokenA}`)
          .send({
            bookingId,
            razorpayOrderId: orderId,
            razorpayPaymentId: paymentId,
            razorpaySignature: signature,
          }),
        request(app)
          .post("/v1/payments/verify")
          .set("Authorization", `Bearer ${customerTokenA}`)
          .send({
            bookingId,
            razorpayOrderId: orderId,
            razorpayPaymentId: paymentId,
            razorpaySignature: signature,
          }),
      ]);

      expect(res1.status).toBe(200);
      expect(res2.status).toBe(200);

      const booking = await Booking.findOne({ bookingId });
      expect(["CONFIRMED", "PARTNER_ASSIGNED"]).toContain(booking?.status);
      expect(booking?.paymentStatus).toBe("PAID");
    });
  });

  // ─── 10. Production Immunity with Test Flag Enabled ─────────────────────────
  describe("10. Production Immunity with Test Flag Enabled", () => {
    it("POST /orders and POST /verify in production strictly ignore testMode flag", async () => {
      process.env["NODE_ENV"] = "production";
      process.env["ZOASSIST_TEST_MODE"] = "true"; // Dangerous attempt to enable test mode in production

      delete process.env["RAZORPAY_KEY_ID"];
      delete process.env["RAZORPAY_KEY_SECRET"];

      const bookingId = "ZA-R2TEST-PROD-IMMUNITY-01";
      await createTestBooking({ bookingId, customerUid: customerUidA });

      // Production refuses session tokens that are not bound to a DeviceSession (R9),
      // so this case signs in with a real session to reach the payment logic.
      const sessionId = `SES-R2TEST-PROD-${Date.now()}`;
      await DeviceSession.create({
        sessionId,
        userId: customerUidA,
        phone: "+919999900001",
        deviceId: "DEV-R2TEST-PROD",
        isActive: true,
        expiresAt: new Date(Date.now() + 3600 * 1000),
      });
      const prodTokenA = signSessionToken({
        uid: customerUidA,
        phone: "+919999900001",
        role: "CUSTOMER",
        sessionId,
      });

      const orderRes = await request(app)
        .post("/v1/payments/orders")
        .set("Authorization", `Bearer ${prodTokenA}`)
        .send({ bookingId });

      // Must NOT return test_order or auto-confirm! Must fail closed with 503
      expect(orderRes.status).toBe(503);
      expect(orderRes.body.data?.testMode).toBeUndefined();

      const verifyRes = await request(app)
        .post("/v1/payments/verify")
        .set("Authorization", `Bearer ${prodTokenA}`)
        .send({
          bookingId,
          razorpayOrderId: "order_mock",
          razorpayPaymentId: "pay_mock",
          razorpaySignature: "sig_mock",
        });

      expect(verifyRes.status).toBe(503);
    });
  });
});
