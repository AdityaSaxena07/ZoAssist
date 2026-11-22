/**
 * TSK-PAYMENT-WORKER-UX-001 — Priority 0: Payment gateway integrity.
 *
 * Root cause under test: with the shipped local configuration (NODE_ENV=development,
 * ZOASSIST_TEST_MODE=true, no Razorpay keys) "Confirm & Pay" created a CONFIRMED/WAIVED booking
 * and the payment endpoints (orders / verify / reconcile) waived payment instead of failing.
 *
 * Invariants proven here:
 *  - No booking becomes paid/confirmed without a gateway-signed, server-verified capture.
 *  - Missing or mismatched-mode credentials fail closed with an explicit code (never a success).
 *  - The server computes the amount; order creation is idempotent under double taps.
 *  - Wrong signature / amount / currency / order-booking binding are rejected.
 *  - Webhook replay, webhook-vs-client races and out-of-order failures are idempotent and never
 *    regress state; money for a dead booking is flagged for refund, not attached.
 *  - Unpaid bookings are never dispatched; refunds are never simulated on the customer route.
 */
import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createHmac } from "node:crypto";
import { createApp } from "../app.js";
import { connectMongo } from "../lib/mongodb.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { signQuote } from "../lib/quote-token.js";
import { getPaymentGatewayStatus, getRazorpayApiBase } from "../lib/razorpay.js";
import { validateBootEnvironment } from "../lib/env-validator.js";
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { WebhookEvent } from "../models/WebhookEvent.js";
import { ServiceArea } from "../models/ServiceArea.js";
import { Assignment } from "../models/Assignment.js";
import { WorkerSlotReservation } from "../models/WorkerSlot.js";
import { autoAssignPartner, sweepExpiredPendingBookings } from "../services/partner-assignment.js";
import { PackOrder } from "../models/PackOrder.js";
import { UserPass } from "../models/VisitPack.js";

const app = createApp();

const PREFIX = "ZA-PGI-";
const AREA_ID = "pgi-test-area";
const CUSTOMER_UID = "cust-pgi-001";
const OTHER_UID = "cust-pgi-002";
const KEY_ID = "rzp_test_pgi_key_0001";
const KEY_SECRET = "pgi_test_key_secret_32_characters_x";
const WEBHOOK_SECRET = "pgi_test_webhook_secret_32_chars_x";
// No partner within 15 km: settlement's auto-dispatch cannot touch shared QA data.
const LAT = 10.5;
const LNG = 76.5;

const auth = (uid = CUSTOMER_UID) =>
  `Bearer ${signSessionToken({ uid, role: "CUSTOMER", phone: "+919800000001" } as any)}`;
const sign = (orderId: string, paymentId: string, secret = KEY_SECRET) =>
  createHmac("sha256", secret).update(`${orderId}|${paymentId}`).digest("hex");
const signWebhook = (raw: string) => createHmac("sha256", WEBHOOK_SECRET).update(raw).digest("hex");

type FetchCall = { url: string; method: string; body: any };
let fetchCalls: FetchCall[] = [];
let orderSeq = 0;
const originalFetch = globalThis.fetch;

/** Stands in for api.razorpay.com: echoes the requested amount, like the real Orders API. */
function installGatewayStub(): void {
  fetchCalls = [];
  globalThis.fetch = (async (url: any, init: any = {}) => {
    const u = String(url);
    const body = init.body ? JSON.parse(init.body) : null;
    fetchCalls.push({ url: u, method: init.method || "GET", body });
    if (u.endsWith("/v1/orders") && init.method === "POST") {
      orderSeq += 1;
      await new Promise((r) => setTimeout(r, 15)); // widen the double-tap race window
      return {
        ok: true,
        status: 200,
        json: async () => ({ id: `order_pgi_${Date.now()}_${orderSeq}`, amount: body.amount, currency: body.currency, receipt: body.receipt, status: "created" }),
      } as any;
    }
    const paymentMatch = /\/v1\/payments\/([^/]+)$/.exec(u);
    if (paymentMatch && (init.method || "GET") === "GET") {
      const pid = paymentMatch[1];
      const amt = pid === "pay_pgi_exp" ? 16800 : 52800;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: pid,
          amount: amt,
          currency: "INR",
          status: "captured",
          method: "card",
        }),
      } as any;
    }
    return { ok: false, status: 404, json: async () => ({}) } as any;
  }) as any;
}

function quoteFor(totalPaise = 52800) {
  const quoteId = `QT-PGI-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
  const subtotalPaise = totalPaise - 2900;
  const quoteToken = signQuote({
    quoteId,
    serviceAreaId: AREA_ID,
    customerUid: CUSTOMER_UID,
    subtotalPaise,
    discountPaise: 0,
    serviceFeePaise: 2900,
    totalPaise,
    expiresAt,
    items: [{ serviceId: "housekeeping-basic", taskOptionId: "opt-1", qty: 1, unitPaise: subtotalPaise, subtotalPaise }],
  } as any);
  return { quoteId, quoteToken, quoteExpiresAt: expiresAt, subtotalPaise, discountPaise: 0, serviceFeePaise: 2900, totalPaise };
}

async function createBookingViaApi(totalPaise = 52800) {
  const q = quoteFor(totalPaise);
  const res = await request(app)
    .post("/v1/bookings")
    .set("Authorization", auth())
    .send({
      serviceAreaId: AREA_ID,
      isInstant: true,
      bookingType: "INSTANT",
      availabilitySlotId: "instant",
      items: [
        { serviceId: "housekeeping-basic", serviceName: "Housekeeping", taskOptionId: "opt-1", taskOptionName: "Standard", qty: 1, unitPaise: q.subtotalPaise, totalPaise: q.subtotalPaise },
      ],
      address: { label: "Home", flatOrHouse: "1", locality: "Test", city: "Test", state: "Kerala", pinCode: "680001", latitude: LAT, longitude: LNG },
      scheduledDate: new Date().toISOString().slice(0, 10),
      ...q,
    });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

async function seedPendingBooking(bookingId: string, overrides: Record<string, unknown> = {}) {
  await Booking.deleteOne({ bookingId });
  await Payment.deleteMany({ bookingId });
  return Booking.create({
    bookingId,
    customerUid: CUSTOMER_UID,
    serviceAreaId: AREA_ID,
    items: [{ serviceId: "housekeeping-basic", serviceName: "Housekeeping", taskOptionId: "opt-1", taskOptionName: "Standard", qty: 1, unitPaise: 16800, totalPaise: 16800 }],
    address: { label: "Home", flatOrHouse: "1", locality: "Test", city: "Test", state: "Kerala", pinCode: "680001", latitude: LAT, longitude: LNG },
    location: { type: "Point", coordinates: [LNG, LAT] },
    scheduledDate: "2026-12-01",
    scheduledWindowStart: "10:00",
    scheduledWindowEnd: "11:00",
    availabilitySlotId: "instant",
    subtotalPaise: 14900,
    serviceFeePaise: 1900,
    totalPaise: 16800,
    status: "PENDING_PAYMENT",
    paymentStatus: "PENDING",
    quoteId: `quote-${bookingId}`,
    ...overrides,
  });
}

async function sendWebhook(payload: object, eventId?: string) {
  const raw = JSON.stringify(payload);
  const r = request(app)
    .post("/v1/payments/webhook")
    .set("Content-Type", "application/json")
    .set("x-razorpay-signature", signWebhook(raw));
  if (eventId) r.set("x-razorpay-event-id", eventId);
  return r.send(raw);
}

const capturedEvent = (orderId: string, paymentId: string, amount: number, currency = "INR") => ({
  event: "payment.captured",
  payload: { payment: { entity: { id: paymentId, order_id: orderId, amount, currency, method: "upi", status: "captured" } } },
});

describe("TSK-PAYMENT-WORKER-UX-001 · P0 payment gateway integrity", () => {
  const originalEnv = { ...process.env };

  beforeAll(async () => {
    await connectMongo();
    // Writes are confined to the dedicated QA/test database, never the live dev database.
    expect(mongoose.connection.name).not.toBe("zoassist");
    await ServiceArea.deleteMany({ cityId: AREA_ID });
    await ServiceArea.create({
      cityId: AREA_ID,
      displayName: "Payment Integrity Test Area",
      state: "Kerala",
      region: "South",
      isActive: true,
      isPaused: false,
      boundingBox: { swLat: 10.0, swLng: 76.0, neLat: 11.0, neLng: 77.0 },
      serviceIds: ["housekeeping-basic"],
    });
  });

  afterAll(async () => {
    process.env = { ...originalEnv };
    globalThis.fetch = originalFetch;
    const ids = (await Booking.find({ customerUid: { $in: [CUSTOMER_UID, OTHER_UID] } }, { bookingId: 1 }).lean()).map((b) => b.bookingId);
    await Booking.deleteMany({ customerUid: { $in: [CUSTOMER_UID, OTHER_UID] } });
    await Payment.deleteMany({ $or: [{ bookingId: { $in: ids } }, { customerUid: { $in: [CUSTOMER_UID, OTHER_UID] } }] });
    await Assignment.deleteMany({ bookingId: { $in: ids } });
    await WorkerSlotReservation.deleteMany({ customerUid: { $in: [CUSTOMER_UID, OTHER_UID] } });
    await WebhookEvent.deleteMany({ eventId: /^evt_pgi_/ });
    await PackOrder.deleteMany({ customerUid: { $in: [CUSTOMER_UID, OTHER_UID] } });
    await UserPass.deleteMany({ customerUid: { $in: [CUSTOMER_UID, OTHER_UID] } });
    await ServiceArea.deleteMany({ cityId: AREA_ID });
  });

  beforeEach(() => {
    process.env = { ...originalEnv };
    // The exact local configuration that produced the defect.
    process.env["NODE_ENV"] = "development";
    process.env["ZOASSIST_TEST_MODE"] = "true";
    delete process.env["RAZORPAY_KEY_ID"];
    delete process.env["RAZORPAY_KEY_SECRET"];
    delete process.env["RAZORPAY_WEBHOOK_SECRET"];
    globalThis.fetch = originalFetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  function withSandboxKeys() {
    process.env["RAZORPAY_KEY_ID"] = KEY_ID;
    process.env["RAZORPAY_KEY_SECRET"] = KEY_SECRET;
    process.env["RAZORPAY_WEBHOOK_SECRET"] = WEBHOOK_SECRET;
    installGatewayStub();
  }

  describe("1. Root cause: test mode never waives payment", () => {
    it("Confirm & Pay creates a PENDING_PAYMENT booking, not a CONFIRMED/WAIVED one", async () => {
      const bookingId = await createBookingViaApi();
      const booking = await Booking.findOne({ bookingId }).lean();
      expect(booking?.status).toBe("PENDING_PAYMENT");
      expect(booking?.paymentStatus).toBe("PENDING");
      expect(booking?.amountPaidPaise ?? 0).toBe(0);
    });

    it("POST /orders without credentials fails closed with an explicit 503 code and creates no payment", async () => {
      const bookingId = await createBookingViaApi();
      const res = await request(app).post("/v1/payments/orders").set("Authorization", auth()).send({ bookingId });
      expect(res.status).toBe(503);
      expect(res.body.code).toBe("PAYMENT_GATEWAY_NOT_CONFIGURED");
      expect(res.body.data?.testMode).toBeUndefined();
      expect(JSON.stringify(res.body)).not.toMatch(/test_order/);
      expect(await Payment.countDocuments({ bookingId })).toBe(0);
      expect((await Booking.findOne({ bookingId }).lean())?.status).toBe("PENDING_PAYMENT");
    });

    it("POST /verify with only a bookingId (the old waiver) cannot confirm", async () => {
      const bookingId = await createBookingViaApi();
      const res = await request(app).post("/v1/payments/verify").set("Authorization", auth()).send({ bookingId });
      expect(res.status).toBe(503);
      const booking = await Booking.findOne({ bookingId }).lean();
      expect(booking?.status).toBe("PENDING_PAYMENT");
      expect(booking?.paymentStatus).toBe("PENDING");
    });

    it("POST /reconcile in test mode cannot confirm", async () => {
      const bookingId = await createBookingViaApi();
      const res = await request(app).post(`/v1/payments/reconcile/${bookingId}`).set("Authorization", auth());
      expect(res.status).toBe(503);
      expect((await Booking.findOne({ bookingId }).lean())?.status).toBe("PENDING_PAYMENT");
    });

    it("GET /config tells checkout up front that payment is unavailable", async () => {
      const res = await request(app).get("/v1/payments/config");
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ enabled: false, mode: null, code: "PAYMENT_GATEWAY_NOT_CONFIGURED" });
      expect(JSON.stringify(res.body)).not.toContain(KEY_SECRET);
    });
  });

  describe("2. Sandbox vs live key gating", () => {
    it("refuses a live key outside production without calling the gateway", async () => {
      process.env["RAZORPAY_KEY_ID"] = "rzp_live_pgi_should_never_be_used";
      process.env["RAZORPAY_KEY_SECRET"] = KEY_SECRET;
      installGatewayStub();
      expect(getPaymentGatewayStatus()).toMatchObject({ configured: false, code: "PAYMENT_GATEWAY_LIVE_KEY_OUTSIDE_PRODUCTION" });
      const bookingId = await createBookingViaApi();
      const res = await request(app).post("/v1/payments/orders").set("Authorization", auth()).send({ bookingId });
      expect(res.status).toBe(503);
      expect(res.body.code).toBe("PAYMENT_GATEWAY_LIVE_KEY_OUTSIDE_PRODUCTION");
      expect(fetchCalls).toHaveLength(0);
    });

    it("refuses test keys in production, at runtime and at boot", () => {
      process.env["NODE_ENV"] = "production";
      process.env["ZOASSIST_TEST_MODE"] = "false";
      process.env["RAZORPAY_KEY_ID"] = KEY_ID;
      process.env["RAZORPAY_KEY_SECRET"] = KEY_SECRET;
      process.env["RAZORPAY_WEBHOOK_SECRET"] = WEBHOOK_SECRET;
      process.env["JWT_SECRET"] = "Jw7#kP2mQx9vL4tR8nZ3bY6cF1hD5gS0aEu";
      process.env["ADMIN_API_KEY"] = "Ad9$uN3qW7eR2tY6iO1pL5kJ8hG4fD0sXzv";
      process.env["QUOTE_SECRET"] = "Qt4@zX8cV2bN6mL1kJ9hG3fD7sA5pO0iUyw";
      process.env["MONGODB_URI"] = "mongodb://db.internal:27017/zoassist";
      expect(getPaymentGatewayStatus()).toMatchObject({ configured: false, code: "PAYMENT_GATEWAY_TEST_KEY_IN_PRODUCTION" });
      expect(validateBootEnvironment({ exitOnFailure: false })).toBe(false);
    });

    it("the local stub-gateway URL seam is loopback-only and ignored in production", () => {
      process.env["RAZORPAY_API_BASE_URL"] = "http://127.0.0.1:4199";
      expect(getRazorpayApiBase()).toBe("http://127.0.0.1:4199");
      process.env["RAZORPAY_API_BASE_URL"] = "http://evil.example.com";
      expect(getRazorpayApiBase()).toBe("https://api.razorpay.com");
      process.env["RAZORPAY_API_BASE_URL"] = "http://127.0.0.1.evil.example.com:80";
      expect(getRazorpayApiBase()).toBe("https://api.razorpay.com");
      process.env["RAZORPAY_API_BASE_URL"] = "http://127.0.0.1:4199";
      process.env["NODE_ENV"] = "production";
      expect(getRazorpayApiBase()).toBe("https://api.razorpay.com");
    });

    it("reports sandbox mode when rzp_test_ keys are configured locally", async () => {
      withSandboxKeys();
      const res = await request(app).get("/v1/payments/config");
      expect(res.body.data).toMatchObject({ enabled: true, mode: "test" });
    });
  });

  describe("3. Order creation", () => {
    it("uses the server-calculated booking total, ignoring any client-supplied amount", async () => {
      withSandboxKeys();
      const bookingId = await createBookingViaApi(52800);
      const res = await request(app)
        .post("/v1/payments/orders")
        .set("Authorization", auth())
        .send({ bookingId, amountPaise: 100 });
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ bookingId, amountPaise: 52800, currency: "INR", keyId: KEY_ID, mode: "test" });
      expect(fetchCalls[0]!.body).toMatchObject({ amount: 52800, currency: "INR", receipt: bookingId });
      expect(JSON.stringify(res.body)).not.toContain(KEY_SECRET);
    });

    it("double-tapping Confirm & Pay binds exactly one gateway order to the booking", async () => {
      withSandboxKeys();
      const bookingId = await createBookingViaApi();
      const [a, b, c] = await Promise.all([1, 2, 3].map(() =>
        request(app).post("/v1/payments/orders").set("Authorization", auth()).send({ bookingId }),
      ));
      for (const r of [a, b, c]) expect(r!.status).toBe(200);
      const ids = new Set([a!.body.data.orderId, b!.body.data.orderId, c!.body.data.orderId]);
      expect(ids.size).toBe(1);
      const payments = await Payment.find({ bookingId }).lean();
      expect(payments).toHaveLength(1);
      expect(payments[0]!.providerOrderId).toBe([...ids][0]);

      // A later retry reuses the order without another gateway call.
      const before = fetchCalls.length;
      const again = await request(app).post("/v1/payments/orders").set("Authorization", auth()).send({ bookingId });
      expect(again.body.data.orderId).toBe([...ids][0]);
      expect(fetchCalls.length).toBe(before);
    });

    it("another customer cannot create an order for someone else's booking", async () => {
      withSandboxKeys();
      const bookingId = await createBookingViaApi();
      const res = await request(app).post("/v1/payments/orders").set("Authorization", auth(OTHER_UID)).send({ bookingId });
      expect(res.status).toBe(404);
    });
  });

  describe("4. Client verification", () => {
    async function bookingWithOrder() {
      withSandboxKeys();
      const bookingId = await createBookingViaApi();
      const order = await request(app).post("/v1/payments/orders").set("Authorization", auth()).send({ bookingId });
      return { bookingId, orderId: order.body.data.orderId as string };
    }

    it("confirms only after a valid signature, and reports PAID", async () => {
      const { bookingId, orderId } = await bookingWithOrder();
      const res = await request(app).post("/v1/payments/verify").set("Authorization", auth()).send({
        bookingId, razorpayOrderId: orderId, razorpayPaymentId: "pay_pgi_ok_1", razorpaySignature: sign(orderId, "pay_pgi_ok_1"),
      });
      expect(res.status).toBe(200);
      expect(res.body.data.paymentStatus).toBe("PAID");
      const booking = await Booking.findOne({ bookingId }).lean();
      expect(["CONFIRMED", "PARTNER_ASSIGNED"]).toContain(booking?.status);
      expect(booking?.amountPaidPaise).toBe(52800);
    });

    it("rejects a wrong signature and leaves the booking unpaid", async () => {
      const { bookingId, orderId } = await bookingWithOrder();
      const res = await request(app).post("/v1/payments/verify").set("Authorization", auth()).send({
        bookingId, razorpayOrderId: orderId, razorpayPaymentId: "pay_pgi_bad", razorpaySignature: sign(orderId, "pay_pgi_bad", "attacker-secret"),
      });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("PAYMENT_SIGNATURE_INVALID");
      expect((await Booking.findOne({ bookingId }).lean())?.status).toBe("PENDING_PAYMENT");
    });

    it("rejects an order that belongs to a different booking", async () => {
      const first = await bookingWithOrder();
      const second = await createBookingViaApi();
      const res = await request(app).post("/v1/payments/verify").set("Authorization", auth()).send({
        bookingId: second, razorpayOrderId: first.orderId, razorpayPaymentId: "pay_pgi_x", razorpaySignature: sign(first.orderId, "pay_pgi_x"),
      });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("PAYMENT_BOOKING_MISMATCH");
      expect((await Booking.findOne({ bookingId: second }).lean())?.status).toBe("PENDING_PAYMENT");
    });

    it("rejects when the bound order amount does not match the booking total", async () => {
      withSandboxKeys();
      const bookingId = `${PREFIX}AMT-01`;
      await seedPendingBooking(bookingId);
      await Payment.create({ bookingId, customerUid: CUSTOMER_UID, providerOrderId: "order_pgi_amt_01", amountPaise: 100, status: "ORDER_CREATED" });
      const res = await request(app).post("/v1/payments/verify").set("Authorization", auth()).send({
        bookingId, razorpayOrderId: "order_pgi_amt_01", razorpayPaymentId: "pay_pgi_amt", razorpaySignature: sign("order_pgi_amt_01", "pay_pgi_amt"),
      });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("PAYMENT_AMOUNT_MISMATCH");
      expect((await Booking.findOne({ bookingId }).lean())?.status).toBe("PENDING_PAYMENT");
    });

    it("money captured after the checkout expired is flagged for refund, not attached", async () => {
      withSandboxKeys();
      const bookingId = `${PREFIX}EXPIRED-01`;
      await seedPendingBooking(bookingId, { status: "CANCELLED", paymentStatus: "FAILED" });
      await Payment.create({ bookingId, customerUid: CUSTOMER_UID, providerOrderId: "order_pgi_exp_01", amountPaise: 16800, status: "ORDER_CREATED" });
      const res = await request(app).post("/v1/payments/verify").set("Authorization", auth()).send({
        bookingId, razorpayOrderId: "order_pgi_exp_01", razorpayPaymentId: "pay_pgi_exp", razorpaySignature: sign("order_pgi_exp_01", "pay_pgi_exp"),
      });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("PAYMENT_CAPTURED_FOR_INACTIVE_BOOKING");
      expect((await Booking.findOne({ bookingId }).lean())?.status).toBe("CANCELLED");
      const payment = await Payment.findOne({ bookingId }).lean();
      expect(payment?.status).toBe("CAPTURED");
      expect(payment?.isOrphanReconciled).toBe(true);
      expect(payment?.reconciliationNotes).toMatch(/refund/i);
    });
  });

  describe("5. Webhook", () => {
    it("rejects a capture whose gateway amount differs from the booking total", async () => {
      withSandboxKeys();
      const bookingId = `${PREFIX}WH-AMT-01`;
      await seedPendingBooking(bookingId);
      await Payment.create({ bookingId, customerUid: CUSTOMER_UID, providerOrderId: "order_pgi_wh_amt", amountPaise: 16800, status: "ORDER_CREATED" });
      const res = await sendWebhook(capturedEvent("order_pgi_wh_amt", "pay_pgi_wh_amt", 100), "evt_pgi_wh_amt");
      expect(res.status).toBe(200);
      expect(res.body.status).toBe("REJECTED");
      expect((await Booking.findOne({ bookingId }).lean())?.status).toBe("PENDING_PAYMENT");
      expect((await Payment.findOne({ bookingId }).lean())?.isOrphanReconciled).toBe(true);
    });

    it("rejects a capture in a foreign currency", async () => {
      withSandboxKeys();
      const bookingId = `${PREFIX}WH-CUR-01`;
      await seedPendingBooking(bookingId);
      await Payment.create({ bookingId, customerUid: CUSTOMER_UID, providerOrderId: "order_pgi_wh_cur", amountPaise: 16800, status: "ORDER_CREATED" });
      const res = await sendWebhook(capturedEvent("order_pgi_wh_cur", "pay_pgi_wh_cur", 16800, "USD"), "evt_pgi_wh_cur");
      expect(res.body.status).toBe("REJECTED");
      expect((await Booking.findOne({ bookingId }).lean())?.status).toBe("PENDING_PAYMENT");
    });

    it("a replayed event is processed once", async () => {
      withSandboxKeys();
      const bookingId = `${PREFIX}WH-REPLAY-01`;
      await seedPendingBooking(bookingId);
      await Payment.create({ bookingId, customerUid: CUSTOMER_UID, providerOrderId: "order_pgi_replay", amountPaise: 16800, status: "ORDER_CREATED" });
      const evt = capturedEvent("order_pgi_replay", "pay_pgi_replay", 16800);
      const first = await sendWebhook(evt, "evt_pgi_replay");
      const second = await sendWebhook(evt, "evt_pgi_replay");
      // Without an event-id header the fallback key is deterministic, so this replay collides too.
      const third = await sendWebhook(evt);
      const fourth = await sendWebhook(evt);
      expect(first.body.status).toBe("CAPTURED");
      expect(second.body.duplicate).toBe(true);
      expect(fourth.body.duplicate).toBe(true);
      expect(third.status).toBe(200);
      const payment = await Payment.findOne({ bookingId }).lean();
      expect(payment?.status).toBe("CAPTURED");
      expect((await Booking.findOne({ bookingId }).lean())?.paymentStatus).toBe("PAID");
    });

    it("webhook and client verification racing confirm the booking exactly once", async () => {
      withSandboxKeys();
      const bookingId = await createBookingViaApi();
      const order = await request(app).post("/v1/payments/orders").set("Authorization", auth()).send({ bookingId });
      const orderId = order.body.data.orderId as string;
      const [wh, v1, v2] = await Promise.all([
        sendWebhook(capturedEvent(orderId, "pay_pgi_race", 52800), "evt_pgi_race"),
        request(app).post("/v1/payments/verify").set("Authorization", auth()).send({ bookingId, razorpayOrderId: orderId, razorpayPaymentId: "pay_pgi_race", razorpaySignature: sign(orderId, "pay_pgi_race") }),
        request(app).post("/v1/payments/verify").set("Authorization", auth()).send({ bookingId, razorpayOrderId: orderId, razorpayPaymentId: "pay_pgi_race", razorpaySignature: sign(orderId, "pay_pgi_race") }),
      ]);
      expect(wh!.status).toBe(200);
      expect(v1!.status).toBe(200);
      expect(v2!.status).toBe(200);
      const booking = await Booking.findOne({ bookingId }).lean();
      expect(["CONFIRMED", "PARTNER_ASSIGNED"]).toContain(booking?.status);
      expect(booking?.paymentStatus).toBe("PAID");
      expect(await Payment.countDocuments({ bookingId })).toBe(1);
      expect(await Assignment.countDocuments({ bookingId, status: { $nin: ["EXPIRED", "REJECTED", "CANCELLED"] } })).toBeLessThanOrEqual(1);
    });

    it("an out-of-order payment.failed never regresses a captured payment", async () => {
      withSandboxKeys();
      const bookingId = `${PREFIX}WH-ORDER-01`;
      await seedPendingBooking(bookingId);
      await Payment.create({ bookingId, customerUid: CUSTOMER_UID, providerOrderId: "order_pgi_ooo", amountPaise: 16800, status: "ORDER_CREATED" });
      await sendWebhook(capturedEvent("order_pgi_ooo", "pay_pgi_ooo", 16800), "evt_pgi_ooo_cap");
      await sendWebhook(
        { event: "payment.failed", payload: { payment: { entity: { id: "pay_pgi_ooo_attempt1", order_id: "order_pgi_ooo", amount: 16800 } } } },
        "evt_pgi_ooo_fail",
      );
      expect((await Payment.findOne({ bookingId }).lean())?.status).toBe("CAPTURED");
      expect((await Booking.findOne({ bookingId }).lean())?.paymentStatus).toBe("PAID");
    });

    it("a payment.failed (customer declined / cancelled) never marks the booking paid", async () => {
      withSandboxKeys();
      const bookingId = `${PREFIX}WH-FAIL-01`;
      await seedPendingBooking(bookingId);
      await Payment.create({ bookingId, customerUid: CUSTOMER_UID, providerOrderId: "order_pgi_fail", amountPaise: 16800, status: "ORDER_CREATED" });
      await sendWebhook(
        { event: "payment.failed", payload: { payment: { entity: { id: "pay_pgi_fail", order_id: "order_pgi_fail", amount: 16800 } } } },
        "evt_pgi_fail",
      );
      expect((await Payment.findOne({ bookingId }).lean())?.status).toBe("FAILED");
      const booking = await Booking.findOne({ bookingId }).lean();
      expect(booking?.status).toBe("PENDING_PAYMENT");
      expect(booking?.paymentStatus).toBe("PENDING");
    });

    it("rejects an unsigned webhook", async () => {
      withSandboxKeys();
      const res = await request(app).post("/v1/payments/webhook").set("Content-Type", "application/json").send(JSON.stringify(capturedEvent("o", "p", 1)));
      expect(res.status).toBe(400);
    });
  });

  describe("6. Dispatch, refund and status honesty", () => {
    it("an unpaid booking is never offered to a worker", async () => {
      const bookingId = `${PREFIX}DISPATCH-01`;
      await seedPendingBooking(bookingId, { status: "CONFIRMED", paymentStatus: "PENDING" });
      const result = await autoAssignPartner(bookingId);
      expect(result.success).toBe(false);
      expect(result.reason).toBe("PAYMENT_NOT_SETTLED");
      expect(await Assignment.countDocuments({ bookingId })).toBe(0);
    });

    it("admin manual dispatch refuses an unpaid booking", async () => {
      const bookingId = `${PREFIX}DISPATCH-02`;
      await seedPendingBooking(bookingId, { status: "CONFIRMED", paymentStatus: "PENDING" });
      const res = await request(app)
        .post(`/v1/admin/bookings/${bookingId}/assign`)
        .set("x-admin-key", process.env["ADMIN_API_KEY"]!)
        .send({ partnerUid: "any-partner" });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("PAYMENT_NOT_SETTLED");
    });

    it("the customer refund route never simulates a refund without a gateway", async () => {
      const bookingId = `${PREFIX}REFUND-01`;
      await seedPendingBooking(bookingId, { status: "CANCELLED", paymentStatus: "PAID" });
      await Payment.create({ bookingId, customerUid: CUSTOMER_UID, providerOrderId: "order_pgi_rf", providerPaymentId: "pay_pgi_rf", amountPaise: 16800, status: "CAPTURED" });
      const res = await request(app).post(`/v1/payments/${bookingId}/refund`).set("Authorization", auth());
      expect(res.status).toBe(503);
      const payment = await Payment.findOne({ bookingId }).lean();
      expect(payment?.status).toBe("CAPTURED");
      expect(payment?.refundId ?? null).toBeNull();
    });

    it("payment status is never reported as CAPTURED without a gateway record", async () => {
      const bookingId = `${PREFIX}STATUS-01`;
      await seedPendingBooking(bookingId, { status: "CONFIRMED", paymentStatus: "PASS_COVERED", totalPaise: 0 });
      const res = await request(app).get(`/v1/payments/${bookingId}`).set("Authorization", auth());
      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe("PASS_COVERED");
    });
  });
  describe("7. Visit pack purchases (same integrity as bookings)", () => {
    const PACK = "cleaning-5-pack";

    it("test mode no longer activates a pass without payment", async () => {
      const res = await request(app).post("/v1/subscriptions/packs/purchase").set("Authorization", auth()).send({ packId: PACK, paymentMethod: "upi" });
      expect(res.status).toBe(402);
      expect(await UserPass.countDocuments({ customerUid: CUSTOMER_UID })).toBe(0);
    });

    it("a booking's payment cannot be replayed to activate a pass", async () => {
      withSandboxKeys();
      const bookingId = await createBookingViaApi();
      const order = await request(app).post("/v1/payments/orders").set("Authorization", auth()).send({ bookingId });
      const orderId = order.body.data.orderId as string;
      const res = await request(app).post("/v1/subscriptions/packs/purchase").set("Authorization", auth()).send({
        packId: PACK, razorpayOrderId: orderId, razorpayPaymentId: "pay_pgi_replay_pack", razorpaySignature: sign(orderId, "pay_pgi_replay_pack"),
      });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("PAYMENT_ORDER_MISMATCH");
      expect(await UserPass.countDocuments({ customerUid: CUSTOMER_UID })).toBe(0);
    });

    it("a bound order at the server price activates exactly one pass", async () => {
      withSandboxKeys();
      const o = await request(app).post("/v1/subscriptions/packs/orders").set("Authorization", auth()).send({ packId: PACK, amountPaise: 100 });
      expect(o.status).toBe(200);
      const again = await request(app).post("/v1/subscriptions/packs/orders").set("Authorization", auth()).send({ packId: PACK });
      expect(again.body.data.orderId).toBe(o.body.data.orderId); // double tap reuses the order
      const orderId = o.body.data.orderId as string;
      expect(fetchCalls.find((c) => c.url.endsWith("/v1/orders"))!.body.amount).toBe(o.body.data.amountPaise);
      expect(o.body.data.amountPaise).toBeGreaterThan(100);

      const pay = (pid: string, uid = CUSTOMER_UID) =>
        request(app).post("/v1/subscriptions/packs/purchase").set("Authorization", auth(uid)).send({ packId: PACK, razorpayOrderId: orderId, razorpayPaymentId: pid, razorpaySignature: sign(orderId, pid) });

      const other = await pay("pay_pgi_pack_1", OTHER_UID);
      expect(other.status).toBe(400); // another customer's order
      const ok = await pay("pay_pgi_pack_1");
      expect(ok.status).toBe(201);
      expect(ok.body.data).toMatchObject({ packId: PACK, pricePaidPaise: o.body.data.amountPaise, isTestPass: true, status: "ACTIVE" });
      const repeat = await pay("pay_pgi_pack_1");
      expect(repeat.status).toBe(200);
      expect(repeat.body.data.userPassId).toBe(ok.body.data.userPassId);
      const reuse = await pay("pay_pgi_pack_2");
      expect(reuse.status).toBe(409);
      expect(reuse.body.code).toBe("PAYMENT_ALREADY_USED");
      expect(await UserPass.countDocuments({ customerUid: CUSTOMER_UID })).toBe(1);
    });

    it("pack orders fail closed without gateway credentials", async () => {
      const res = await request(app).post("/v1/subscriptions/packs/orders").set("Authorization", auth()).send({ packId: PACK });
      expect(res.status).toBe(503);
      expect(res.body.code).toBe("PAYMENT_GATEWAY_NOT_CONFIGURED");
    });
  });
  describe("8. Independent-review regressions", () => {
    it("#5 sandbox keys are refused when NODE_ENV is unset (possible production deploy)", () => {
      delete process.env["NODE_ENV"];
      process.env["RAZORPAY_KEY_ID"] = KEY_ID;
      process.env["RAZORPAY_KEY_SECRET"] = KEY_SECRET;
      expect(getPaymentGatewayStatus()).toMatchObject({ configured: false, code: "PAYMENT_GATEWAY_TEST_KEY_IN_PRODUCTION" });
      process.env["NODE_ENV"] = "staging";
      expect(getPaymentGatewayStatus()).toMatchObject({ configured: true, mode: "test" });
    });

    it("#10 the stub-gateway URL is ignored outside local development (staging included)", () => {
      process.env["RAZORPAY_API_BASE_URL"] = "http://127.0.0.1:4199";
      process.env["NODE_ENV"] = "staging";
      expect(getRazorpayApiBase()).toBe("https://api.razorpay.com");
    });

    it("#3 the expiry sweeper never overwrites a booking that was paid after it was read", async () => {
      const bookingId = `${PREFIX}SWEEP-RACE-01`;
      const paid = await seedPendingBooking(bookingId, { status: "CONFIRMED", paymentStatus: "PAID" });
      await Booking.collection.updateOne({ _id: paid._id }, { $set: { createdAt: new Date(Date.now() - 60 * 60 * 1000) } });
      const stale = await Booking.findById(paid._id);
      stale!.status = "PENDING_PAYMENT" as any; // the snapshot the sweeper read before payment landed
      const spy = vi.spyOn(Booking, "find").mockResolvedValueOnce([stale] as any);
      try {
        expect(await sweepExpiredPendingBookings(1000)).toBe(0);
      } finally {
        spy.mockRestore();
      }
      const after = await Booking.findById(paid._id).lean();
      expect(after).toMatchObject({ status: "CONFIRMED", paymentStatus: "PAID" });
    });

    it("#7 admin refunds are never simulated outside local development", async () => {
      const bookingId = `${PREFIX}ADMIN-REFUND-01`;
      await seedPendingBooking(bookingId, { status: "CANCELLED", paymentStatus: "PAID" });
      await Payment.create({ bookingId, customerUid: CUSTOMER_UID, providerOrderId: "order_pgi_arf", providerPaymentId: "pay_pgi_arf", amountPaise: 16800, status: "CAPTURED" });
      process.env["NODE_ENV"] = "staging";
      process.env["ZOASSIST_TEST_MODE"] = "false";
      const res = await request(app)
        .post(`/v1/admin/payments/${bookingId}/refund`)
        .set({ "x-admin-key": process.env["ADMIN_API_KEY"]!, "x-admin-role": "SUPER_ADMIN" })
        .send({ reason: "Customer cancelled" });
      expect(res.status).toBe(503);
      const p = await Payment.findOne({ bookingId }).lean();
      expect(p?.status).toBe("CAPTURED");
      expect(p?.refundId ?? null).toBeNull();
    });

    it("#4 a repeated capture after the booking moved on is a no-op, not a refund flag", async () => {
      withSandboxKeys();
      const bookingId = await createBookingViaApi();
      const order = await request(app).post("/v1/payments/orders").set("Authorization", auth()).send({ bookingId });
      const orderId = order.body.data.orderId as string;
      const v = await request(app).post("/v1/payments/verify").set("Authorization", auth()).send({ bookingId, razorpayOrderId: orderId, razorpayPaymentId: "pay_pgi_repeat", razorpaySignature: sign(orderId, "pay_pgi_repeat") });
      expect(v.status).toBe(200);
      await Booking.updateOne({ bookingId }, { $set: { status: "CANCELLED" } }); // e.g. customer cancelled afterwards
      const late = await sendWebhook(capturedEvent(orderId, "pay_pgi_repeat", 52800), "evt_pgi_repeat_late");
      expect(late.body.status).toBe("CAPTURED");
      const p = await Payment.findOne({ bookingId }).lean();
      expect(p?.isOrphanReconciled ?? false).toBe(false);
      expect((await Booking.findOne({ bookingId }).lean())?.status).toBe("CANCELLED");
    });
  });
});
