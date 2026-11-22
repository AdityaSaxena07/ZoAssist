/**
 * CDE-011 · Remediation of the second independent review (of CDE-009 2887b19 and CDE-010 f00f462).
 * Red on f00f462. Each test reproduces one finding as a deterministic interleaving.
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
import { claimSlotReservation, confirmSlotReservation, rescheduleSlotReservation, sweepExpiredHeldSlots } from "../services/worker-slots.js";
import { settleCapturedPayment } from "../services/payment-settlement.js";
import { reconcileFulfilmentException, rescheduleFromException } from "../services/fulfilment-recovery.js";
import { reconcileInDoubtRefunds } from "../services/refund-execution.js";

const app = createApp();
const AREA = "cde011-area";
const W1 = "ptr-cde011-1";
const CUST = "usr-cde011-1";
const ADMIN_KEY = "zoassist-super-admin-api-key-cde011-32c!";
const WEBHOOK_SECRET = "cde011_test_webhook_secret_32_chars_x";
const LIVE = { $in: ["HELD", "CONFIRMED"] as ("HELD" | "CONFIRMED")[] };
function istDay(offset: number): string {
  const ist = new Date(Date.now() + 330 * 60_000);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + offset)).toISOString().slice(0, 10);
}
const D = istDay(2);
let seq = 0;
const uniq = (p: string) => `${p}-${Date.now().toString(36).toUpperCase()}-${++seq}`;
let slots: Record<string, any> = {};

// ── fake Razorpay ────────────────────────────────────────────────────────────
let provider = new Map<string, any[]>();
let creates = 0;
let createMode: "ok-processed" | "ok-pending" | "reject-400" = "ok-processed";
let onCreate: (() => Promise<void>) | null = null;
let listHook: ((pid: string, call: number) => any[] | null) | null = null;
let listCalls = 0;
const originalFetch = globalThis.fetch;
function installGateway() {
  globalThis.fetch = (async (input: any, init: any = {}) => {
    const url = String(input);
    const m = url.match(/\/v1\/payments\/([^/]+)\/(refund|refunds)$/);
    if (!m) return originalFetch(input, init);
    const pid = m[1]!;
    if (m[2] === "refunds") {
      listCalls += 1;
      const items = listHook?.(pid, listCalls) ?? provider.get(pid) ?? [];
      return new Response(JSON.stringify({ items }), { status: 200 });
    }
    creates += 1;
    if (onCreate) await onCreate();
    if (createMode === "reject-400") return new Response(JSON.stringify({ error: { description: "over-refund" } }), { status: 400 });
    const r = { id: `rfnd_${pid}_${creates}`, payment_id: pid, amount: JSON.parse(init.body || "{}").amount, currency: "INR", status: createMode === "ok-pending" ? "pending" : "processed" };
    provider.set(pid, [...(provider.get(pid) ?? []), r]);
    return new Response(JSON.stringify(r), { status: 200 });
  }) as any;
}

async function paidBooking(status: string, over: Record<string, unknown> = {}) {
  const bookingId = uniq("ZA-CDE011");
  await Booking.create({
    bookingId, quoteId: `q-${bookingId}`, customerUid: CUST, serviceAreaId: AREA,
    items: [{ serviceId: "cleaning", serviceName: "Cleaning", taskOptionId: "o", taskOptionName: "o", qty: 1, unitPaise: 59900, totalPaise: 59900 }],
    address: { label: "Home", flatOrHouse: "1", locality: "A", city: "C", state: "S", pinCode: "201310", latitude: 10.5, longitude: 76.5 },
    location: { type: "Point", coordinates: [76.5, 10.5] },
    scheduledDate: D, scheduledWindowStart: "09:00", scheduledWindowEnd: "11:00", availabilitySlotId: String(slots["D-09"]._id),
    subtotalPaise: 59900, serviceFeePaise: 0, totalPaise: 59900, status: status as any, paymentStatus: (status === "PENDING_PAYMENT" ? "PENDING" : "PAID") as any,
  });
  const providerPaymentId = uniq("pay_cde011");
  const payment = await Payment.create({
    bookingId, customerUid: CUST, amountPaise: 59900, currency: "INR",
    status: status === "PENDING_PAYMENT" ? "ORDER_CREATED" : "CAPTURED", providerOrderId: uniq("order_cde011"),
    ...(status === "PENDING_PAYMENT" ? {} : { providerPaymentId }), ...over,
  });
  return { bookingId, providerPaymentId, payment };
}

async function lostSlotCase() {
  const { bookingId, payment } = await paidBooking("PENDING_PAYMENT");
  await claimSlotReservation({ bookingId, serviceAreaId: AREA, date: D, windowStart: "09:00", windowEnd: "11:00" });
  await WorkerSlotReservation.updateMany({ bookingId, status: "HELD" }, { $set: { heldUntil: new Date(Date.now() - 60_000) } });
  await sweepExpiredHeldSlots();
  const rival = await claimSlotReservation({ bookingId: uniq("ZA-CDE011-RIVAL"), serviceAreaId: AREA, date: D, windowStart: "09:00", windowEnd: "11:00" });
  await confirmSlotReservation(rival.reservation.reservationId);
  const providerPaymentId = uniq("pay_cde011");
  await settleCapturedPayment({ providerOrderId: payment.providerOrderId!, providerPaymentId, source: "webhook", gatewayAmountPaise: 59900, gatewayCurrency: "INR" });
  expect((await Booking.findOne({ bookingId }).lean())!.status).toBe("ASSIGNMENT_FAILED");
  return { bookingId, providerPaymentId };
}

const adminRefund = (bookingId: string) =>
  request(app).post(`/v1/admin/payments/${bookingId}/refund`).set("x-admin-key", ADMIN_KEY).set("x-admin-role", "FINANCE").send({ reason: "cde011" });

function wrap<T>(p: Promise<T>) {
  return Object.assign(p, { lean: () => p });
}

describe("CDE-011 · second review remediation", () => {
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
    await WebhookEvent.deleteMany({ eventId: /^evt_cde011_/ });
    await Booking.deleteMany({ serviceAreaId: AREA });
    await AvailabilitySlot.deleteMany({ serviceAreaId: AREA });
    await PartnerProfile.deleteMany({ uid: /^ptr-cde011-/ });
    await WorkerSchedule.deleteMany({ partnerUid: /^ptr-cde011-/ });
    await WorkerSlotReservation.deleteMany({ serviceAreaId: AREA });
    await ServiceArea.deleteMany({ cityId: AREA });
  };
  beforeEach(async () => {
    await clean();
    process.env = {
      ...originalEnv, NODE_ENV: "development", ZOASSIST_TEST_MODE: "false", ADMIN_API_KEY: ADMIN_KEY,
      RAZORPAY_KEY_ID: "rzp_test_cde011_key_01", RAZORPAY_KEY_SECRET: "cde011_test_key_secret_32_characters", RAZORPAY_WEBHOOK_SECRET: WEBHOOK_SECRET,
    };
    delete process.env["RAZORPAY_API_BASE_URL"];
    provider = new Map(); creates = 0; createMode = "ok-processed"; onCreate = null; listHook = null; listCalls = 0;
    installGateway();
    await ServiceArea.create({ cityId: AREA, displayName: "CDE011", state: "UP", region: "NCR", isActive: true, isPaused: false, boundingBox: { swLat: 10, swLng: 76, neLat: 11, neLng: 77 }, serviceIds: ["cleaning"] });
    await PartnerProfile.create({ uid: W1, fullName: "W", phone: "+919800000011", primaryService: "cleaning", verificationStatus: "APPROVED", serviceAreaId: AREA, zones: [AREA] });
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
    vi.useRealTimers();
    globalThis.fetch = originalFetch;
    process.env = { ...originalEnv };
  });
  afterAll(clean);

  it("#1a an admin cannot claim a customer refund that is still in flight / in doubt", async () => {
    const { bookingId } = await paidBooking("ASSIGNMENT_FAILED", { refundStatus: "REQUESTED" });
    const r = await adminRefund(bookingId);
    expect(r.status).toBe(409);
    expect(creates).toBe(0);
  });

  it("#1b an admin refund never overwrites a COMPLETED refund recorded meanwhile (webhook/reconciler)", async () => {
    const { bookingId } = await paidBooking("ASSIGNMENT_FAILED");
    createMode = "ok-pending";
    onCreate = async () => {
      await Payment.updateOne({ bookingId }, { $set: { status: "REFUNDED", refundStatus: "COMPLETED", refundId: "rfnd_webhook" } });
    };
    await adminRefund(bookingId);
    const p: any = await Payment.findOne({ bookingId }).lean();
    expect([p.status, p.refundStatus]).toEqual(["REFUNDED", "COMPLETED"]);
  });

  it("#1c a refund claimed but never sent (crash before the gateway call) does not stay stuck", async () => {
    const { bookingId, payment } = await paidBooking("ASSIGNMENT_FAILED", { refundStatus: "PROCESSING" });
    await Payment.collection.updateOne({ _id: payment._id }, { $set: { updatedAt: new Date(Date.now() - 3600_000) } });
    await reconcileInDoubtRefunds();
    expect((await Payment.findOne({ bookingId }).lean())!.refundStatus).toBe("FAILED");
  });

  it("#2 an admin refund and a recovery reschedule can never both succeed (reschedule passes its pre-check first)", async () => {
    const { bookingId } = await lostSlotCase();
    let releaseGw!: () => void;
    const gate = new Promise<void>((r) => { releaseGw = r; });
    let reachedGw!: () => void;
    const atGw = new Promise<void>((r) => { reachedGw = r; });
    onCreate = async () => { reachedGw(); await gate; };
    const original = AvailabilitySlot.findOneAndUpdate.bind(AvailabilitySlot);
    let adminCall: Promise<any> | null = null;
    vi.spyOn(AvailabilitySlot, "findOneAndUpdate").mockImplementation(((...args: any[]) =>
      (async () => {
        if (!adminCall) {
          // The reschedule has passed its refund pre-check; an admin now starts a refund (stuck at the gateway).
          adminCall = adminRefund(bookingId).then((r) => r);
          await atGw;
        }
        return (original as any)(...args);
      })()) as any);
    const resched = await rescheduleFromException({ bookingId, customerUid: CUST, date: D, windowStart: "13:00" });
    vi.restoreAllMocks();
    releaseGw();
    const admin = await adminCall!;
    expect(admin.status).toBe(200);
    expect(resched.ok).toBe(false);
    expect((await Booking.findOne({ bookingId }).lean())!.status).toBe("REFUNDED");
    expect(await WorkerSlotReservation.countDocuments({ bookingId, status: LIVE })).toBe(0);
    expect((await AvailabilitySlot.findById(slots["D-13"]._id).lean())!.bookedCount).toBe(0);
  });

  it("#3 a stall between the lease renewal and the booking write still never lands the booking", async () => {
    const { bookingId } = await lostSlotCase();
    const original = FulfilmentException.findOneAndUpdate.bind(FulfilmentException);
    let hooked = false;
    vi.spyOn(FulfilmentException, "findOneAndUpdate").mockImplementation(((...args: any[]) => {
      const [filter, update] = args;
      const isRenew = filter?.leaseToken && !filter?.$or && update?.$set?.lockedUntil && !update?.$set?.status && !update?.$set?.leaseToken;
      return wrap((original as any)(...args).lean().then(async (doc: any) => {
        if (isRenew && !hooked) {
          hooked = true; // stall after renewing: the lease runs out and the sweeper takes over
          await FulfilmentException.collection.updateOne({ _id: doc._id }, { $set: { lockedUntil: new Date(Date.now() - 1000) } });
          await reconcileFulfilmentException(await FulfilmentException.findOne({ _id: doc._id }).lean());
        }
        return doc;
      }));
    }) as any);
    const r = await rescheduleFromException({ bookingId, customerUid: CUST, date: D, windowStart: "13:00" });
    vi.restoreAllMocks();
    expect(hooked).toBe(true);
    expect(r.ok).toBe(false);
    expect((await Booking.findOne({ bookingId }).lean())!.status).toBe("ASSIGNMENT_FAILED");
    expect((await AvailabilitySlot.findById(slots["D-13"]._id).lean())!.bookedCount).toBe(0);
    expect(await WorkerSlotReservation.countDocuments({ bookingId, status: LIVE })).toBe(0);
  });

  it("#4a a refund the reconciler marks FAILED tells the customer and flags the payment for admin triage", async () => {
    const { bookingId, payment } = await paidBooking("REFUND_PENDING", { refundStatus: "REQUESTED" });
    await Payment.collection.updateOne({ _id: payment._id }, { $set: { updatedAt: new Date(Date.now() - 3600_000) } });
    await reconcileInDoubtRefunds();
    const p: any = await Payment.findOne({ bookingId }).lean();
    expect(p.refundStatus).toBe("FAILED");
    expect(p.reconciliationNotes ?? "").toMatch(/triage/i);
    expect(await Notification.countDocuments({ recipientUid: CUST, "data.bookingId": bookingId })).toBe(1);
  });

  it("#4b a 4xx after a lost first create re-reads the provider and adopts the refund (no false FAILED)", async () => {
    const { bookingId, providerPaymentId } = await paidBooking("ASSIGNMENT_FAILED", { refundStatus: "FAILED" });
    const existing = { id: "rfnd_lost", payment_id: providerPaymentId, amount: 59900, currency: "INR", status: "processed" };
    listHook = (_pid, call) => (call === 1 ? [] : [existing]); // the first list is stale (eventual consistency)
    createMode = "reject-400"; // Razorpay: over-refund
    const r = await request(app).post(`/v1/payments/${bookingId}/refund`).set("Authorization", `Bearer ${signSessionToken({ uid: CUST, role: "CUSTOMER", phone: "+919811100011" } as any)}`).send({});
    expect(r.status).toBe(200);
    const p: any = await Payment.findOne({ bookingId }).lean();
    expect([p.refundStatus, p.refundId]).toEqual(["COMPLETED", "rfnd_lost"]);
  });

  it("#5 a refund.processed webhook for a PARTIAL amount is never recorded as a full refund", async () => {
    const { bookingId, providerPaymentId } = await paidBooking("CONFIRMED");
    const raw = JSON.stringify({ event: "refund.processed", payload: { refund: { entity: { id: "rfnd_partial", payment_id: providerPaymentId, amount: 20000, currency: "INR", status: "processed" } } } });
    await request(app).post("/v1/payments/webhook").set("Content-Type", "application/json")
      .set("x-razorpay-signature", createHmac("sha256", WEBHOOK_SECRET).update(raw).digest("hex"))
      .set("x-razorpay-event-id", `evt_cde011_${seq}`).send(raw);
    const p: any = await Payment.findOne({ bookingId }).lean();
    expect(p.status).toBe("CAPTURED");
    expect(p.refundStatus).not.toBe("COMPLETED");
    expect(p.reconciliationNotes ?? "").toMatch(/partial/i);
    expect((await Booking.findOne({ bookingId }).lean())!.status).toBe("CONFIRMED");
  });

  it("#6a two overlapping confirms never revert each other: the newer hold wins, the stale one yields", async () => {
    const a = await claimSlotReservation({ bookingId: "ZA-CDE011-A", serviceAreaId: AREA, date: D, windowStart: "13:00", windowEnd: "15:00" });
    const expiredAt = new Date(Date.now() - 1000);
    await WorkerSlotReservation.updateOne({ reservationId: a.reservation.reservationId }, { $set: { heldUntil: expiredAt } });
    const b = await claimSlotReservation({ bookingId: "ZA-CDE011-B", serviceAreaId: AREA, date: D, windowStart: "13:00", windowEnd: "15:00" });
    expect(b.success).toBe(true);
    const original = WorkerSlotReservation.findOneAndUpdate.bind(WorkerSlotReservation);
    let interleaved = false;
    vi.spyOn(WorkerSlotReservation, "findOneAndUpdate").mockImplementation(((...args: any[]) => {
      return wrap((original as any)(...args).lean().then(async (doc: any) => {
        if (!interleaved && doc?.reservationId === a.reservation.reservationId) {
          interleaved = true; // A's late confirm has written CONFIRMED; B confirms fully before A checks
          vi.useRealTimers();
          await confirmSlotReservation(b.reservation.reservationId);
        }
        return doc;
      }));
    }) as any);
    vi.useFakeTimers({ now: new Date(expiredAt.getTime() - 5000), toFake: ["Date"] }); // A's stale clock
    await confirmSlotReservation(a.reservation.reservationId);
    vi.useRealTimers();
    vi.restoreAllMocks();
    const live = await WorkerSlotReservation.find({ partnerUid: W1, date: D, windowStart: "13:00", status: LIVE }).lean();
    expect(live.map((x) => x.bookingId)).toEqual(["ZA-CDE011-B"]);
  });

  it("#6b a reschedule whose new hold could not be confirmed reports failure, not success", async () => {
    const bookingId = uniq("ZA-CDE011");
    const old = await claimSlotReservation({ bookingId, serviceAreaId: AREA, date: D, windowStart: "09:00", windowEnd: "11:00" });
    await confirmSlotReservation(old.reservation.reservationId);
    const original = WorkerSlotReservation.findOneAndUpdate.bind(WorkerSlotReservation);
    vi.spyOn(WorkerSlotReservation, "findOneAndUpdate").mockImplementation(((...args: any[]) => {
      return wrap((original as any)(...args).lean().then(async (doc: any) => {
        if (doc && doc.bookingId === bookingId && doc.windowStart === "13:00") {
          // A newer overlapping hold for another booking appears before the confirm's check.
          await WorkerSlotReservation.collection.insertOne({
            reservationId: "RES-CDE011-NEWER", bookingId: "ZA-CDE011-OTHER", partnerUid: W1, serviceAreaId: AREA, date: D,
            windowStart: "13:00", windowEnd: "15:00", startMinutes: 780, endMinutes: 900, bufferStartMinutes: 765, bufferEndMinutes: 915,
            status: "HELD", heldUntil: new Date(Date.now() + 600_000), createdAt: new Date(Date.now() + 1000), updatedAt: new Date(),
          });
        }
        return doc;
      }));
    }) as any);
    const r = await rescheduleSlotReservation(bookingId, D, "13:00", 120, AREA);
    vi.restoreAllMocks();
    expect(r.success).toBe(false);
    // the booking keeps its old hold
    expect((await WorkerSlotReservation.findOne({ reservationId: old.reservation.reservationId }).lean())!.status).toBe("CONFIRMED");
  });

  it("#7 a case is not closed as refunded while the refund is only requested (it could still fail)", async () => {
    const { bookingId } = await lostSlotCase();
    await Booking.updateOne({ bookingId }, { $set: { status: "REFUND_PENDING" } });
    await Payment.updateOne({ bookingId }, { $set: { refundStatus: "REQUESTED" } });
    await reconcileFulfilmentException(await FulfilmentException.findOne({ bookingId, isActive: true }).lean());
    expect(await FulfilmentException.countDocuments({ bookingId, isActive: true })).toBe(1);
    await Payment.updateOne({ bookingId }, { $set: { refundStatus: "PROCESSING", refundId: "rfnd_ok" } });
    await reconcileFulfilmentException(await FulfilmentException.findOne({ bookingId, isActive: true }).lean());
    const fx: any = await FulfilmentException.findOne({ bookingId }).sort({ createdAt: -1 }).lean();
    expect([fx.status, fx.resolution]).toEqual(["RESOLVED", "REFUNDED"]);
  });

  it("#10 the sweeper's rollback releases only the hold the interrupted request created", async () => {
    const { bookingId } = await lostSlotCase();
    const fx: any = await FulfilmentException.findOne({ bookingId, isActive: true }).lean();
    const mine = await claimSlotReservation({ bookingId, serviceAreaId: AREA, date: D, windowStart: "13:00", windowEnd: "15:00" });
    const theirs = await WorkerSlotReservation.create({
      reservationId: "RES-CDE011-THEIRS", bookingId, partnerUid: "ptr-cde011-2", serviceAreaId: AREA, date: D, windowStart: "13:00", windowEnd: "15:00",
      startMinutes: 780, endMinutes: 900, bufferStartMinutes: 765, bufferEndMinutes: 915, status: "CONFIRMED",
    });
    await AvailabilitySlot.updateOne({ _id: slots["D-13"]._id }, { $inc: { bookedCount: 1 } });
    await FulfilmentException.updateOne({ _id: fx._id }, {
      $set: {
        status: "RESCHEDULING", lockedUntil: new Date(Date.now() - 1000), leaseToken: "dead-request",
        pendingReschedule: { date: D, windowStart: "13:00", windowEnd: "15:00", catalogSlotId: String(slots["D-13"]._id), catalogIncremented: true, newReservationId: mine.reservation.reservationId, oldCatalogSlotId: String(slots["D-09"]._id), oldCatalogReleased: false, resumeStatus: "OPEN", startedAt: new Date() },
      },
    });
    await reconcileFulfilmentException(await FulfilmentException.findOne({ _id: fx._id }).lean());
    expect((await WorkerSlotReservation.findOne({ reservationId: mine.reservation.reservationId }).lean())!.status).toBe("RELEASED");
    expect((await WorkerSlotReservation.findOne({ reservationId: theirs.reservationId }).lean())!.status).toBe("CONFIRMED");
  });
});
