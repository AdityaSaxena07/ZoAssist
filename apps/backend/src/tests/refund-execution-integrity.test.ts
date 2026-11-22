/**
 * CDE-009 · Refund execution integrity (red on 0707b4f).
 * "Never automatically retry irreversible operations without provider-state verification."
 *  R1. Razorpay created the refund but the response was lost: we must not record FAILED and must not
 *      create a second refund on the customer's next tap; the reconciler adopts the provider's refund.
 *  R3. A refund already exists at the provider while our record says FAILED: adopt it, never re-create.
 *  R4. refund.created arriving after refund.processed must not downgrade COMPLETED.
 *  R5. A PROCESSING refund whose refund.processed webhook never arrives completes from provider state.
 * Refund policy (eligibility, amount) is unchanged: these tests use the existing customer route.
 */
import "dotenv/config";
import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createHmac } from "node:crypto";
import { createApp } from "../app.js";
import { connectMongo } from "../lib/mongodb.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { WebhookEvent } from "../models/WebhookEvent.js";

const app = createApp();
const PREFIX = "ZA-RFX-";
const CUST = "cust-rfx-001";
const WEBHOOK_SECRET = "rfx_test_webhook_secret_32_chars_xx";
const auth = `Bearer ${signSessionToken({ uid: CUST, role: "CUSTOMER", phone: "+919800000991" } as any)}`;
let seq = 0;

/** Fake Razorpay: provider-side refund state per payment, plus a programmable failure mode. */
type Mode = "ok-processed" | "ok-pending" | "lose-response" | "reject-400" | "http-502";
let mode: Mode = "ok-processed";
let provider: Map<string, any[]> = new Map();
let creates = 0;
const originalFetch = globalThis.fetch;

function installFakeGateway() {
  globalThis.fetch = (async (input: any, init: any = {}) => {
    const url = String(input);
    const m = url.match(/\/v1\/payments\/([^/]+)\/(refund|refunds)$/);
    if (!m) return originalFetch(input, init);
    const pid = m[1]!;
    const list = provider.get(pid) ?? [];
    if (m[2] === "refunds" && (init.method ?? "GET") === "GET") {
      return new Response(JSON.stringify({ entity: "collection", count: list.length, items: list }), { status: 200 });
    }
    creates += 1;
    if (mode === "reject-400") {
      return new Response(JSON.stringify({ error: { code: "BAD_REQUEST_ERROR", description: "rejected" } }), { status: 400 });
    }
    if (mode === "http-502") return new Response("bad gateway", { status: 502 });
    const body = JSON.parse(init.body || "{}");
    const refund = { id: `rfnd_${pid}_${list.length + 1}`, payment_id: pid, amount: body.amount, currency: "INR", status: mode === "ok-pending" ? "pending" : "processed" };
    provider.set(pid, [...list, refund]);
    if (mode === "lose-response") throw new TypeError("fetch failed (socket hang up)");
    return new Response(JSON.stringify(refund), { status: 200 });
  }) as any;
}

async function paidUnfulfillable(over: Record<string, unknown> = {}) {
  const bookingId = `${PREFIX}${Date.now().toString(36)}-${++seq}`;
  const providerPaymentId = `pay_rfx_${Date.now().toString(36)}_${seq}`;
  await Booking.create({
    bookingId, quoteId: `q-${bookingId}`, customerUid: CUST, serviceAreaId: "rfx-area",
    items: [{ serviceId: "cleaning", serviceName: "Cleaning", taskOptionId: "o", taskOptionName: "o", qty: 1, unitPaise: 59900, totalPaise: 59900 }],
    address: { label: "Home", flatOrHouse: "1", locality: "A", city: "C", state: "S", pinCode: "201310", latitude: 10.5, longitude: 76.5 },
    location: { type: "Point", coordinates: [76.5, 10.5] },
    scheduledDate: "2030-11-27", scheduledWindowStart: "09:00", scheduledWindowEnd: "11:00", availabilitySlotId: "slot-rfx",
    subtotalPaise: 59900, serviceFeePaise: 0, totalPaise: 59900, status: "ASSIGNMENT_FAILED", paymentStatus: "PAID",
  });
  const payment = await Payment.create({
    bookingId, customerUid: CUST, amountPaise: 59900, currency: "INR", status: "CAPTURED",
    providerOrderId: `order_rfx_${seq}_${Date.now().toString(36)}`, providerPaymentId, ...over,
  });
  return { bookingId, providerPaymentId, paymentId: payment._id };
}

const refund = (bookingId: string) => request(app).post(`/v1/payments/${bookingId}/refund`).set("Authorization", auth).send({});

async function webhook(payload: object, eventId: string) {
  const raw = JSON.stringify(payload);
  return request(app)
    .post("/v1/payments/webhook")
    .set("Content-Type", "application/json")
    .set("x-razorpay-signature", createHmac("sha256", WEBHOOK_SECRET).update(raw).digest("hex"))
    .set("x-razorpay-event-id", eventId)
    .send(raw);
}
const refundEvent = (event: string, pid: string, id: string) => ({
  event,
  payload: { refund: { entity: { id, payment_id: pid, amount: 59900, currency: "INR", status: event === "refund.processed" ? "processed" : "pending" } } },
});

async function reconcile() {
  const mod: any = await import("../services/refund-execution.js").catch(() => null);
  if (!mod?.reconcileInDoubtRefunds) throw new Error("no in-doubt refund reconciler exists");
  // Treat everything as older than the in-doubt grace period.
  return mod.reconcileInDoubtRefunds(new Date(Date.now() + 10 * 60_000));
}

describe("CDE-009 · refund execution integrity", () => {
  const originalEnv = { ...process.env };
  beforeAll(async () => {
    await connectMongo();
    expect(mongoose.connection.name).not.toBe("zoassist");
  });
  beforeEach(async () => {
    process.env = { ...originalEnv, NODE_ENV: "development", ZOASSIST_TEST_MODE: "true", RAZORPAY_KEY_ID: "rzp_test_rfx_key_0001", RAZORPAY_KEY_SECRET: "rfx_test_key_secret_32_characters_x", RAZORPAY_WEBHOOK_SECRET: WEBHOOK_SECRET };
    delete process.env["RAZORPAY_API_BASE_URL"];
    mode = "ok-processed";
    provider = new Map();
    creates = 0;
    installFakeGateway();
    await Booking.deleteMany({ bookingId: new RegExp(`^${PREFIX}`) });
    await Payment.deleteMany({ bookingId: new RegExp(`^${PREFIX}`) });
    await WebhookEvent.deleteMany({ eventId: /^evt_rfx_/ });
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
    process.env = { ...originalEnv };
  });
  afterAll(async () => {
    await Booking.deleteMany({ bookingId: new RegExp(`^${PREFIX}`) });
    await Payment.deleteMany({ bookingId: new RegExp(`^${PREFIX}`) });
    await WebhookEvent.deleteMany({ eventId: /^evt_rfx_/ });
  });

  it("R0. the normal path still refunds once (unchanged policy)", async () => {
    const { bookingId } = await paidUnfulfillable();
    const r = await refund(bookingId);
    expect(r.status).toBe(200);
    expect(creates).toBe(1);
    expect((await Payment.findOne({ bookingId }).lean())!.refundStatus).toBe("COMPLETED");
    expect((await Booking.findOne({ bookingId }).lean())!.status).toBe("REFUNDED");
  });

  it("R1. a lost gateway response is in doubt, never FAILED: no second refund, the reconciler adopts the provider's", async () => {
    const { bookingId } = await paidUnfulfillable();
    mode = "lose-response";
    const first = await refund(bookingId);
    expect(first.status).not.toBe(200);
    expect((await Payment.findOne({ bookingId }).lean())!.refundStatus).not.toBe("FAILED");

    mode = "ok-processed";
    const again = await refund(bookingId); // the customer taps again
    expect(again.status).toBe(409);
    expect(creates).toBe(1); // never a second refund

    await reconcile();
    const p: any = await Payment.findOne({ bookingId }).lean();
    expect([p.refundStatus, p.status]).toEqual(["COMPLETED", "REFUNDED"]);
    expect(p.refundId).toMatch(/^rfnd_/);
    expect((await Booking.findOne({ bookingId }).lean())!.status).toBe("REFUNDED");
  });

  it("R2. a definite gateway rejection is FAILED and may be retried (after a provider check)", async () => {
    const { bookingId } = await paidUnfulfillable();
    mode = "reject-400";
    expect((await refund(bookingId)).status).toBe(502);
    expect((await Payment.findOne({ bookingId }).lean())!.refundStatus).toBe("FAILED");
    mode = "ok-processed";
    expect((await refund(bookingId)).status).toBe(200);
    expect(creates).toBe(2);
  });

  it("R3. a refund that already exists at the provider is adopted, never created twice", async () => {
    const { bookingId, providerPaymentId } = await paidUnfulfillable({ refundStatus: "FAILED" });
    provider.set(providerPaymentId, [{ id: `rfnd_${providerPaymentId}_1`, payment_id: providerPaymentId, amount: 59900, currency: "INR", status: "processed" }]);
    const r = await refund(bookingId);
    expect(r.status).toBe(200);
    expect(creates).toBe(0);
    expect((await Payment.findOne({ bookingId }).lean())!.refundStatus).toBe("COMPLETED");
  });

  it("R4. refund.created arriving after refund.processed does not downgrade the refund", async () => {
    const { bookingId, providerPaymentId } = await paidUnfulfillable({ refundStatus: "PROCESSING", refundId: "rfnd_x" });
    await webhook(refundEvent("refund.processed", providerPaymentId, "rfnd_x"), `evt_rfx_${seq}_p`);
    await webhook(refundEvent("refund.created", providerPaymentId, "rfnd_x"), `evt_rfx_${seq}_c`);
    const p: any = await Payment.findOne({ bookingId }).lean();
    expect([p.refundStatus, p.status]).toEqual(["COMPLETED", "REFUNDED"]);
  });

  it("R5. a PROCESSING refund whose refund.processed webhook never arrives completes from provider state", async () => {
    const { bookingId } = await paidUnfulfillable();
    mode = "ok-pending";
    expect((await refund(bookingId)).status).toBe(200);
    expect((await Payment.findOne({ bookingId }).lean())!.refundStatus).toBe("PROCESSING");
    expect((await Booking.findOne({ bookingId }).lean())!.status).toBe("REFUND_PENDING");
    // The provider finishes the refund; the webhook is lost.
    for (const list of provider.values()) for (const r of list) r.status = "processed";
    await reconcile();
    expect((await Payment.findOne({ bookingId }).lean())!.refundStatus).toBe("COMPLETED");
    expect((await Booking.findOne({ bookingId }).lean())!.status).toBe("REFUNDED");
  });

  it("R7. the admin refund path is provider-verified too: in doubt → 202, no second claim, the reconciler adopts", async () => {
    process.env["ADMIN_API_KEY"] = "zoassist-super-admin-api-key-rfx-32chars!";
    process.env["ZOASSIST_TEST_MODE"] = "false"; // live (fake) gateway, not the local simulation
    const { bookingId } = await paidUnfulfillable();
    const admin = () =>
      request(app).post(`/v1/admin/payments/${bookingId}/refund`).set("x-admin-key", process.env["ADMIN_API_KEY"]!).set("x-admin-role", "FINANCE").send({ reason: "rfx" });
    mode = "lose-response";
    const first = await admin();
    expect(first.status).toBe(202);
    expect((await Payment.findOne({ bookingId }).lean())!.refundStatus).toBe("REQUESTED");
    mode = "ok-processed";
    // CDE-011 (review #1a): an in-doubt refund is never claimed a second time, not even by an admin;
    // the reconciler settles it from provider truth.
    const second = await admin();
    expect(second.status).toBe(409);
    expect(creates).toBe(1);
    await reconcile();
    expect(creates).toBe(1);
    expect((await Payment.findOne({ bookingId }).lean())!.refundStatus).toBe("COMPLETED");
  });

  it("R6. an HTTP 5xx is in doubt too, and when the provider has no refund the reconciler marks it FAILED (retry allowed)", async () => {
    const { bookingId } = await paidUnfulfillable();
    mode = "http-502";
    await refund(bookingId);
    expect((await Payment.findOne({ bookingId }).lean())!.refundStatus).toBe("REQUESTED");
    provider.clear(); // the 502 really did not create anything
    await reconcile();
    expect((await Payment.findOne({ bookingId }).lean())!.refundStatus).toBe("FAILED");
    mode = "ok-processed";
    expect((await refund(bookingId)).status).toBe(200);
  });
});
