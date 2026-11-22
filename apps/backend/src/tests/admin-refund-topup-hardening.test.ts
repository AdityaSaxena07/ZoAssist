/**
 * CDE-013 · Admin partial-refund top-ups (owner constraint 2026-11-22): only with strict remaining-balance
 * enforcement, authorization, an explicit reason, idempotency and a full audit trail. Red on 335ad79.
 * The fake gateway enforces Razorpay's ceiling: total refunds can never exceed the captured amount.
 */
import "dotenv/config";
import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { connectMongo } from "../lib/mongodb.js";
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { AuditLog } from "../models/AuditLog.js";

const app = createApp();
const PREFIX = "ZA-TOPUP-";
const ADMIN_KEY = "zoassist-super-admin-api-key-topup-32ch!";
let seq = 0;
let provider = new Map<string, any[]>();
let creates: number[] = [];
let createDelay: Promise<void> | null = null;
const originalFetch = globalThis.fetch;

function installGateway() {
  globalThis.fetch = (async (input: any, init: any = {}) => {
    const url = String(input);
    const m = url.match(/\/v1\/payments\/([^/]+)\/(refund|refunds)$/);
    if (!m) return originalFetch(input, init);
    const pid = m[1]!;
    if (m[2] === "refunds") return new Response(JSON.stringify({ items: provider.get(pid) ?? [] }), { status: 200 });
    if (createDelay) await createDelay;
    const amount = JSON.parse(init.body || "{}").amount as number;
    const list = provider.get(pid) ?? [];
    const total = list.reduce((s, r) => s + r.amount, 0);
    if (total + amount > 59900) {
      return new Response(JSON.stringify({ error: { description: "The total refund amount is greater than the refund payment amount" } }), { status: 400 });
    }
    creates.push(amount);
    const r = { id: `rfnd_${pid}_${list.length + 1}`, payment_id: pid, amount, currency: "INR", status: "processed" };
    provider.set(pid, [...list, r]);
    return new Response(JSON.stringify(r), { status: 200 });
  }) as any;
}

async function capturedWithPartial(partialPaise: number) {
  const bookingId = `${PREFIX}${Date.now().toString(36)}-${++seq}`;
  const pid = `pay_topup_${Date.now().toString(36)}_${seq}`;
  await Booking.create({
    bookingId, quoteId: `q-${bookingId}`, customerUid: "cust-topup", serviceAreaId: "topup-area",
    items: [{ serviceId: "cleaning", serviceName: "Cleaning", taskOptionId: "o", taskOptionName: "o", qty: 1, unitPaise: 59900, totalPaise: 59900 }],
    address: { label: "Home", flatOrHouse: "1", locality: "A", city: "C", state: "S", pinCode: "201310", latitude: 10.5, longitude: 76.5 },
    location: { type: "Point", coordinates: [76.5, 10.5] },
    scheduledDate: "2030-11-27", scheduledWindowStart: "09:00", scheduledWindowEnd: "11:00", availabilitySlotId: "slot-topup",
    subtotalPaise: 59900, serviceFeePaise: 0, totalPaise: 59900, status: "ASSIGNMENT_FAILED", paymentStatus: "PAID",
  });
  await Payment.create({ bookingId, customerUid: "cust-topup", amountPaise: 59900, currency: "INR", status: "CAPTURED", providerOrderId: `order_topup_${seq}_${Date.now()}`, providerPaymentId: pid });
  if (partialPaise > 0) provider.set(pid, [{ id: `rfnd_dash_${seq}`, payment_id: pid, amount: partialPaise, currency: "INR", status: "processed" }]);
  return { bookingId, pid };
}

const adminRefund = (bookingId: string, body: Record<string, unknown>) =>
  request(app).post(`/v1/admin/payments/${bookingId}/refund`).set("x-admin-key", ADMIN_KEY).set("x-admin-role", "FINANCE").send(body);

describe("CDE-013 · admin partial-refund top-up hardening", () => {
  const originalEnv = { ...process.env };
  beforeAll(async () => {
    await connectMongo();
    expect(mongoose.connection.name).not.toBe("zoassist");
  });
  beforeEach(async () => {
    process.env = { ...originalEnv, NODE_ENV: "development", ZOASSIST_TEST_MODE: "false", ADMIN_API_KEY: ADMIN_KEY, RAZORPAY_KEY_ID: "rzp_test_topup_key_001", RAZORPAY_KEY_SECRET: "topup_test_key_secret_32_characters_" };
    delete process.env["RAZORPAY_API_BASE_URL"];
    provider = new Map(); creates = []; createDelay = null;
    installGateway();
    await Booking.deleteMany({ bookingId: new RegExp(`^${PREFIX}`) });
    await Payment.deleteMany({ bookingId: new RegExp(`^${PREFIX}`) });
    await AuditLog.deleteMany({ "details.bookingId": new RegExp(`^${PREFIX}`) });
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
    process.env = { ...originalEnv };
  });
  afterAll(async () => {
    await Booking.deleteMany({ bookingId: new RegExp(`^${PREFIX}`) });
    await Payment.deleteMany({ bookingId: new RegExp(`^${PREFIX}`) });
    await AuditLog.deleteMany({ "details.bookingId": new RegExp(`^${PREFIX}`) });
  });

  it("T1 a top-up without an explicit reason is refused before anything is claimed or sent", async () => {
    const { bookingId } = await capturedWithPartial(20000);
    const r = await adminRefund(bookingId, { allowPartialTopUp: true });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe("TOP_UP_REASON_REQUIRED");
    expect(creates).toHaveLength(0);
    expect((await Payment.findOne({ bookingId }).lean())!.refundStatus).toBe("NONE");
  });

  it("T2 a top-up refunds exactly the remainder and the audit record carries the reason and the arithmetic", async () => {
    const { bookingId } = await capturedWithPartial(20000);
    const r = await adminRefund(bookingId, { allowPartialTopUp: true, reason: "Dashboard partial; completing full refund for unfulfilled visit" });
    expect(r.status).toBe(200);
    expect(creates).toEqual([39900]);
    const audit: any = await AuditLog.findOne({ action: "PAYMENT_REFUNDED", "details.bookingId": bookingId }).lean();
    expect(audit.details.reason).toMatch(/Dashboard partial/);
    expect(audit.details.partialTopUp).toEqual({ alreadyRefundedPaise: 20000, topUpPaise: 39900, totalRefundedPaise: 59900 });
  });

  it("T3 a refused attempt (partial exists, no top-up flag) is audited too", async () => {
    const { bookingId } = await capturedWithPartial(20000);
    expect((await adminRefund(bookingId, { reason: "full refund" })).status).toBe(409);
    const audit: any = await AuditLog.findOne({ action: "PAYMENT_REFUND_ATTEMPT", "details.bookingId": bookingId }).lean();
    expect(audit?.details?.outcome).toBe("PARTIAL_EXISTS");
    expect(audit?.details?.alreadyRefundedPaise).toBe(20000);
  });

  it("T4 two concurrent top-ups: exactly one gateway refund, the total never exceeds the payment", async () => {
    const { bookingId, pid } = await capturedWithPartial(20000);
    let release!: () => void;
    createDelay = new Promise<void>((r) => { release = r; });
    const a = adminRefund(bookingId, { allowPartialTopUp: true, reason: "top-up A" }).then((r) => r);
    const b = adminRefund(bookingId, { allowPartialTopUp: true, reason: "top-up B" }).then((r) => r);
    await new Promise((r) => setTimeout(r, 150));
    release();
    const statuses = [(await a).status, (await b).status].sort();
    expect(statuses).toEqual([200, 409]);
    expect(creates).toEqual([39900]);
    expect((provider.get(pid) ?? []).reduce((s, r) => s + r.amount, 0)).toBe(59900);
  });

  it("T5 an in-doubt top-up is audited as such (so finance can see every attempt)", async () => {
    const { bookingId } = await capturedWithPartial(20000);
    globalThis.fetch = (async (input: any, init: any = {}) => {
      const url = String(input);
      if (url.endsWith("/refunds")) return new Response(JSON.stringify({ items: [{ id: "rfnd_dash", payment_id: "x", amount: 20000, currency: "INR", status: "processed" }] }), { status: 200 });
      if (url.endsWith("/refund")) throw new TypeError("socket hang up");
      return originalFetch(input, init);
    }) as any;
    expect((await adminRefund(bookingId, { allowPartialTopUp: true, reason: "top-up" })).status).toBe(202);
    const audit: any = await AuditLog.findOne({ action: "PAYMENT_REFUND_ATTEMPT", "details.bookingId": bookingId }).lean();
    expect(audit?.details?.outcome).toBe("IN_DOUBT");
  });
});
