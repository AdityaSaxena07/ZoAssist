/**
 * CDE-012 · Remediation of the third independent review (of c3ac66a). Red on c259262.
 */
import "dotenv/config";
import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll, vi } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createHmac } from "node:crypto";
import { createApp } from "../app.js";
import { connectMongo } from "../lib/mongodb.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { PartnerProfile } from "../models/Other.js";
import { ServiceArea } from "../models/ServiceArea.js";
import { AvailabilitySlot } from "../models/Catalogue.js";
import { Notification } from "../models/Notification.js";
import { WebhookEvent } from "../models/WebhookEvent.js";
import { FulfilmentException } from "../models/FulfilmentException.js";
import { WorkerSchedule, WorkerSlotReservation } from "../models/WorkerSlot.js";
import { claimSlotReservation, confirmSlotReservation, sweepExpiredHeldSlots } from "../services/worker-slots.js";
import { settleCapturedPayment } from "../services/payment-settlement.js";
import { rescheduleFromException, runFulfilmentRecoverySweep } from "../services/fulfilment-recovery.js";
import { reconcileInDoubtRefunds } from "../services/refund-execution.js";

const app = createApp();
const AREA = "cde012-area";
const W1 = "ptr-cde012-1";
const CUST = "usr-cde012-1";
const ADMIN_KEY = "zoassist-super-admin-api-key-cde012-32c!";
const WEBHOOK_SECRET = "cde012_test_webhook_secret_32_chars_x";
const LIVE = { $in: ["HELD", "CONFIRMED"] as ("HELD" | "CONFIRMED")[] };
const custAuth = `Bearer ${signSessionToken({ uid: CUST, role: "CUSTOMER", phone: "+919811100012" } as any)}`;
function istDay(offset: number): string {
  const ist = new Date(Date.now() + 330 * 60_000);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + offset)).toISOString().slice(0, 10);
}
const D = istDay(2);
let seq = 0;
const uniq = (p: string) => `${p}-${Date.now().toString(36).toUpperCase()}-${++seq}`;
let slots: Record<string, any> = {};

let provider = new Map<string, any[]>();
let creates: any[] = [];
let createMode: "ok-processed" | "lose-response" = "ok-processed";
const originalFetch = globalThis.fetch;
function installGateway() {
  globalThis.fetch = (async (input: any, init: any = {}) => {
    const url = String(input);
    const m = url.match(/\/v1\/payments\/([^/]+)\/(refund|refunds)$/);
    if (!m) return originalFetch(input, init);
    const pid = m[1]!;
    if (m[2] === "refunds") return new Response(JSON.stringify({ items: provider.get(pid) ?? [] }), { status: 200 });
    const body = JSON.parse(init.body || "{}");
    creates.push(body);
    if (createMode === "lose-response") throw new TypeError("socket hang up"); // nothing created
    const r = { id: `rfnd_${pid}_${creates.length}`, payment_id: pid, amount: body.amount, currency: "INR", status: "processed" };
    provider.set(pid, [...(provider.get(pid) ?? []), r]);
    return new Response(JSON.stringify(r), { status: 200 });
  }) as any;
}

async function paidBooking(status: string, over: Record<string, unknown> = {}) {
  const bookingId = uniq("ZA-CDE012");
  await Booking.create({
    bookingId, quoteId: `q-${bookingId}`, customerUid: CUST, serviceAreaId: AREA,
    items: [{ serviceId: "cleaning", serviceName: "Cleaning", taskOptionId: "o", taskOptionName: "o", qty: 1, unitPaise: 59900, totalPaise: 59900 }],
    address: { label: "Home", flatOrHouse: "1", locality: "A", city: "C", state: "S", pinCode: "201310", latitude: 10.5, longitude: 76.5 },
    location: { type: "Point", coordinates: [76.5, 10.5] },
    scheduledDate: D, scheduledWindowStart: "09:00", scheduledWindowEnd: "11:00", availabilitySlotId: String(slots["D-09"]._id),
    subtotalPaise: 59900, serviceFeePaise: 0, totalPaise: 59900, status: status as any,
    paymentStatus: (status === "PENDING_PAYMENT" ? "PENDING" : "PAID") as any,
  });
  const providerPaymentId = uniq("pay_cde012");
  const payment = await Payment.create({
    bookingId, customerUid: CUST, amountPaise: 59900, currency: "INR",
    status: status === "PENDING_PAYMENT" ? "ORDER_CREATED" : "CAPTURED", providerOrderId: uniq("order_cde012"),
    ...(status === "PENDING_PAYMENT" ? {} : { providerPaymentId }), ...over,
  });
  return { bookingId, providerPaymentId, payment };
}

async function lostSlotCase() {
  const { bookingId, payment } = await paidBooking("PENDING_PAYMENT");
  await claimSlotReservation({ bookingId, serviceAreaId: AREA, date: D, windowStart: "09:00", windowEnd: "11:00" });
  await WorkerSlotReservation.updateMany({ bookingId, status: "HELD" }, { $set: { heldUntil: new Date(Date.now() - 60_000) } });
  await sweepExpiredHeldSlots();
  const rival = await claimSlotReservation({ bookingId: uniq("ZA-CDE012-RIVAL"), serviceAreaId: AREA, date: D, windowStart: "09:00", windowEnd: "11:00" });
  await confirmSlotReservation(rival.reservation.reservationId);
  await settleCapturedPayment({ providerOrderId: String(payment.providerOrderId), providerPaymentId: uniq("pay_cde012"), source: "webhook", gatewayAmountPaise: 59900, gatewayCurrency: "INR" });
  expect((await Booking.findOne({ bookingId }).lean())!.status).toBe("ASSIGNMENT_FAILED");
  return { bookingId };
}

const age = (bookingId: string, minutes: number) =>
  Payment.collection.updateOne({ bookingId }, { $set: { updatedAt: new Date(Date.now() - minutes * 60_000) } });
const adminRefund = (bookingId: string, body: Record<string, unknown> = {}) =>
  request(app).post(`/v1/admin/payments/${bookingId}/refund`).set("x-admin-key", ADMIN_KEY).set("x-admin-role", "FINANCE").send({ reason: "cde012", ...body });

describe("CDE-012 · third review remediation", () => {
  const originalEnv = { ...process.env };
  beforeAll(async () => {
    await connectMongo();
    expect(mongoose.connection.name).not.toBe("zoassist");
    await FulfilmentException.init();
  });
  const clean = async () => {
    const ids = (await Booking.find({ serviceAreaId: AREA }).select("bookingId").lean()).map((b) => b.bookingId);
    await Payment.deleteMany({ bookingId: { $in: ids } });
    await Notification.deleteMany({ recipientUid: CUST });
    await FulfilmentException.deleteMany({ bookingId: { $in: ids } });
    await WebhookEvent.deleteMany({ eventId: /^evt_cde012_/ });
    await Booking.deleteMany({ serviceAreaId: AREA });
    await AvailabilitySlot.deleteMany({ serviceAreaId: AREA });
    await PartnerProfile.deleteMany({ uid: /^ptr-cde012-/ });
    await WorkerSchedule.deleteMany({ partnerUid: /^ptr-cde012-/ });
    await WorkerSlotReservation.deleteMany({ serviceAreaId: AREA });
    await ServiceArea.deleteMany({ cityId: AREA });
  };
  beforeEach(async () => {
    await clean();
    process.env = {
      ...originalEnv, NODE_ENV: "development", ZOASSIST_TEST_MODE: "false", ADMIN_API_KEY: ADMIN_KEY,
      RAZORPAY_KEY_ID: "rzp_test_cde012_key_01", RAZORPAY_KEY_SECRET: "cde012_test_key_secret_32_characters", RAZORPAY_WEBHOOK_SECRET: WEBHOOK_SECRET,
    };
    delete process.env["RAZORPAY_API_BASE_URL"];
    provider = new Map(); creates = []; createMode = "ok-processed";
    installGateway();
    await ServiceArea.create({ cityId: AREA, displayName: "CDE012", state: "UP", region: "NCR", isActive: true, isPaused: false, boundingBox: { swLat: 10, swLng: 76, neLat: 11, neLng: 77 }, serviceIds: ["cleaning"] });
    await PartnerProfile.create({ uid: W1, fullName: "W", phone: "+919800000012", primaryService: "cleaning", verificationStatus: "APPROVED", serviceAreaId: AREA, zones: [AREA] });
    await WorkerSchedule.create({
      partnerUid: W1, serviceAreaId: AREA, isActive: true, bufferMinutes: 15, maxDailyBookings: 6, dateOverrides: [],
      weeklySchedule: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ dayOfWeek: d, isWorking: true, shifts: [{ start: "09:00", end: "19:00" }] })),
    });
    slots = {
      "D-09": await AvailabilitySlot.create({ serviceAreaId: AREA, date: D, windowStart: "09:00", windowEnd: "11:00", capacity: 5, bookedCount: 1, isActive: true }),
      "D-13": await AvailabilitySlot.create({ serviceAreaId: AREA, date: D, windowStart: "13:00", windowEnd: "15:00", capacity: 5, bookedCount: 0, isActive: true }),
    };
  });
  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.fetch = originalFetch;
    process.env = { ...originalEnv };
  });
  afterAll(clean);

  it("#2a an in-doubt customer refund that turns out FAILED gives the booking back its previous state", async () => {
    const { bookingId } = await lostSlotCase();
    createMode = "lose-response";
    expect((await request(app).post(`/v1/payments/${bookingId}/refund`).set("Authorization", custAuth).send({})).status).toBe(202);
    expect((await Booking.findOne({ bookingId }).lean())!.status).toBe("REFUND_PENDING");
    await age(bookingId, 30);
    await reconcileInDoubtRefunds();
    expect((await Payment.findOne({ bookingId }).lean())!.refundStatus).toBe("FAILED");
    expect((await Booking.findOne({ bookingId }).lean())!.status).toBe("ASSIGNMENT_FAILED"); // reschedule/retry available again
  });

  it("#2b an admin goodwill refund on a COMPLETED booking that ends FAILED leaves it COMPLETED", async () => {
    const { bookingId } = await paidBooking("COMPLETED");
    createMode = "lose-response";
    expect((await adminRefund(bookingId)).status).toBe(202);
    await age(bookingId, 30);
    await reconcileInDoubtRefunds();
    expect((await Booking.findOne({ bookingId }).lean())!.status).toBe("COMPLETED");
  });

  it("#3a a refund.created webhook for a PARTIAL dashboard refund never freezes the payment in PROCESSING", async () => {
    const { bookingId, providerPaymentId } = await paidBooking("CONFIRMED");
    const raw = JSON.stringify({ event: "refund.created", payload: { refund: { entity: { id: "rfnd_part", payment_id: providerPaymentId, amount: 20000, currency: "INR", status: "pending" } } } });
    await request(app).post("/v1/payments/webhook").set("Content-Type", "application/json")
      .set("x-razorpay-signature", createHmac("sha256", WEBHOOK_SECRET).update(raw).digest("hex"))
      .set("x-razorpay-event-id", `evt_cde012_${seq}`).send(raw);
    const p: any = await Payment.findOne({ bookingId }).lean();
    expect(p.refundStatus).not.toBe("PROCESSING");
    expect(p.reconciliationNotes ?? "").toMatch(/partial/i);
  });

  it("#3b with a partial refund at the gateway, a customer refund is refused clearly and nothing is frozen", async () => {
    const { bookingId } = await lostSlotCase();
    const pid = (await Payment.findOne({ bookingId }).lean())!.providerPaymentId!;
    provider.set(pid, [{ id: "rfnd_part", payment_id: pid, amount: 20000, currency: "INR", status: "processed" }]);
    const r = await request(app).post(`/v1/payments/${bookingId}/refund`).set("Authorization", custAuth).send({});
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("PARTIAL_REFUND_EXISTS");
    expect(creates).toHaveLength(0);
    const p: any = await Payment.findOne({ bookingId }).lean();
    expect(["NONE", "FAILED"]).toContain(p.refundStatus); // claimable again by an admin
    expect((await Booking.findOne({ bookingId }).lean())!.status).toBe("ASSIGNMENT_FAILED");
  });

  it("#3c an admin may explicitly top up a partial refund to the full amount (a deliberate human decision)", async () => {
    const { bookingId, providerPaymentId } = await paidBooking("ASSIGNMENT_FAILED");
    provider.set(providerPaymentId, [{ id: "rfnd_part", payment_id: providerPaymentId, amount: 20000, currency: "INR", status: "processed" }]);
    expect((await adminRefund(bookingId)).status).toBe(409); // never automatic
    const r = await adminRefund(bookingId, { allowPartialTopUp: true });
    expect(r.status).toBe(200);
    expect(creates.map((c) => c.amount)).toEqual([39900]); // only the remainder
    const p: any = await Payment.findOne({ bookingId }).lean();
    expect([p.status, p.refundStatus]).toEqual(["REFUNDED", "COMPLETED"]);
  });

  it("#4 a benign booking write while the customer picks a time does not fail the recovery reschedule", async () => {
    const { bookingId } = await lostSlotCase();
    const original = WorkerSchedule.find.bind(WorkerSchedule);
    let touched = false;
    vi.spyOn(WorkerSchedule, "find").mockImplementation(((...args: any[]) => {
      const p = (async () => {
        if (!touched) {
          touched = true; // e.g. the society-pass link is written while the options are being computed
          await Booking.updateOne({ bookingId }, { $set: { specialInstructions: "gate code 1234" } });
        }
        return (original as any)(...args).lean();
      })();
      return Object.assign(p, { lean: () => p });
    }) as any);
    const r = await rescheduleFromException({ bookingId, customerUid: CUST, date: D, windowStart: "13:00" });
    vi.restoreAllMocks();
    expect(touched).toBe(true);
    expect(r.ok).toBe(true);
  });

  it("#5 two overlapping live holds left behind (crash between confirm write and check) are repaired: newer wins", async () => {
    // Real (live) bookings, so no orphan-hold reconciler could legitimately release these holds.
    const older = await paidBooking("CONFIRMED");
    const newer = await paidBooking("CONFIRMED");
    const base = { partnerUid: W1, serviceAreaId: AREA, date: D, windowStart: "13:00", windowEnd: "15:00", startMinutes: 780, endMinutes: 900, bufferStartMinutes: 765, bufferEndMinutes: 915, status: "CONFIRMED" };
    await WorkerSlotReservation.collection.insertMany([
      { ...base, reservationId: "RES-CDE012-OLD", bookingId: older.bookingId, createdAt: new Date(Date.now() - 3600_000), updatedAt: new Date() },
      { ...base, reservationId: "RES-CDE012-NEW", bookingId: newer.bookingId, createdAt: new Date(Date.now() - 60_000), updatedAt: new Date() },
    ]);
    await runFulfilmentRecoverySweep();
    const live = await WorkerSlotReservation.find({ partnerUid: W1, date: D, windowStart: "13:00", status: LIVE }).lean();
    expect(live.map((x) => x.reservationId)).toEqual(["RES-CDE012-NEW"]);
  });

  it("#6 a refund still in doubt after 5 minutes is not declared failed (provider listing may lag)", async () => {
    const { bookingId } = await paidBooking("REFUND_PENDING", { refundStatus: "REQUESTED" });
    await age(bookingId, 5);
    await reconcileInDoubtRefunds();
    expect((await Payment.findOne({ bookingId }).lean())!.refundStatus).toBe("REQUESTED");
    expect(await Notification.countDocuments({ recipientUid: CUST, "data.bookingId": bookingId })).toBe(0);
  });
});
