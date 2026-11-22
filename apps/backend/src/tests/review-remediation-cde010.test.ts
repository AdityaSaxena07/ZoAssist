/**
 * CDE-010 · Remediation of the independent review of CDE-002/006/007 (red on 2887b19).
 * Each test reproduces one reviewer finding as a concrete interleaving.
 */
import "dotenv/config";
import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll, vi } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { connectMongo } from "../lib/mongodb.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { PartnerProfile } from "../models/Other.js";
import { ServiceArea } from "../models/ServiceArea.js";
import { AvailabilitySlot } from "../models/Catalogue.js";
import { Notification } from "../models/Notification.js";
import { FulfilmentException } from "../models/FulfilmentException.js";
import { WorkerSchedule, WorkerSlotReservation } from "../models/WorkerSlot.js";
import { claimSlotReservation, confirmSlotReservation, sweepExpiredHeldSlots } from "../services/worker-slots.js";
import { settleCapturedPayment } from "../services/payment-settlement.js";
import {
  detectLapsedPaidHolds,
  reconcileFulfilmentException,
  rescheduleFromException,
  runFulfilmentRecoverySweep,
} from "../services/fulfilment-recovery.js";

const app = createApp();
const AREA = "cde010-area";
const W1 = "ptr-cde010-1";
const CUST = "usr-cde010-1";
const auth = `Bearer ${signSessionToken({ uid: CUST, role: "CUSTOMER", phone: "+919811100010" } as any)}`;
function istDay(offset: number): string {
  const ist = new Date(Date.now() + 330 * 60_000);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + offset)).toISOString().slice(0, 10);
}
const D = istDay(2);
const D2 = istDay(3);
let seq = 0;
const uniq = (p: string) => `${p}-${Date.now().toString(36).toUpperCase()}-${++seq}`;
let slots: Record<string, any> = {};
const LIVE = { $in: ["HELD", "CONFIRMED"] as ("HELD" | "CONFIRMED")[] };

async function pendingBooking(bookingId: string) {
  await Booking.create({
    bookingId, quoteId: `q-${bookingId}`, customerUid: CUST, serviceAreaId: AREA,
    items: [{ serviceId: "cleaning", serviceName: "Cleaning", taskOptionId: "o", taskOptionName: "o", qty: 1, unitPaise: 59900, totalPaise: 59900 }],
    address: { label: "Home", flatOrHouse: "1", locality: "A", city: "C", state: "S", pinCode: "201310", latitude: 10.5, longitude: 76.5 },
    location: { type: "Point", coordinates: [76.5, 10.5] },
    scheduledDate: D, scheduledWindowStart: "09:00", scheduledWindowEnd: "11:00", availabilitySlotId: String(slots["D-09"]._id),
    subtotalPaise: 59900, serviceFeePaise: 0, totalPaise: 59900, status: "PENDING_PAYMENT", paymentStatus: "PENDING",
  });
  const providerOrderId = uniq("order_cde010");
  await Payment.create({ bookingId, customerUid: CUST, amountPaise: 59900, currency: "INR", status: "ORDER_CREATED", providerOrderId });
  return providerOrderId;
}

async function lostSlotCase() {
  const bookingId = uniq("ZA-CDE010");
  const providerOrderId = await pendingBooking(bookingId);
  await claimSlotReservation({ bookingId, serviceAreaId: AREA, date: D, windowStart: "09:00", windowEnd: "11:00" });
  await WorkerSlotReservation.updateMany({ bookingId, status: "HELD" }, { $set: { heldUntil: new Date(Date.now() - 60_000) } });
  await sweepExpiredHeldSlots();
  const rival = await claimSlotReservation({ bookingId: uniq("ZA-CDE010-RIVAL"), serviceAreaId: AREA, date: D, windowStart: "09:00", windowEnd: "11:00" });
  await confirmSlotReservation(rival.reservation.reservationId);
  const providerPaymentId = uniq("pay_cde010");
  await settleCapturedPayment({ providerOrderId, providerPaymentId, source: "webhook", gatewayAmountPaise: 59900, gatewayCurrency: "INR" });
  expect((await Booking.findOne({ bookingId }).lean())!.status).toBe("ASSIGNMENT_FAILED");
  return { bookingId, providerPaymentId };
}

describe("CDE-010 · review remediation", () => {
  const originalEnv = { ...process.env };
  const originalFetch = globalThis.fetch;
  beforeAll(async () => {
    await connectMongo();
    expect(mongoose.connection.name).not.toBe("zoassist");
    await FulfilmentException.init();
  });
  const clean = async () => {
    const ids = (await Booking.find({ serviceAreaId: AREA }).select("bookingId").lean()).map((b) => b.bookingId);
    await Payment.deleteMany({ bookingId: { $in: ids } });
    await Notification.deleteMany({ recipientUid: CUST });
    await FulfilmentException.deleteMany({ $or: [{ bookingId: { $in: ids } }, { bookingId: /^ZA-CDE010-/ }] });
    await Booking.deleteMany({ serviceAreaId: AREA });
    await AvailabilitySlot.deleteMany({ serviceAreaId: AREA });
    await PartnerProfile.deleteMany({ uid: /^ptr-cde010-/ });
    await WorkerSchedule.deleteMany({ partnerUid: /^ptr-cde010-/ });
    await WorkerSlotReservation.deleteMany({ serviceAreaId: AREA });
    await ServiceArea.deleteMany({ cityId: AREA });
  };
  beforeEach(async () => {
    await clean();
    await ServiceArea.create({ cityId: AREA, displayName: "CDE010", state: "UP", region: "NCR", isActive: true, isPaused: false, boundingBox: { swLat: 10, swLng: 76, neLat: 11, neLng: 77 }, serviceIds: ["cleaning"] });
    await PartnerProfile.create({ uid: W1, fullName: "W", phone: "+919800000010", primaryService: "cleaning", verificationStatus: "APPROVED", serviceAreaId: AREA, zones: [AREA] });
    await WorkerSchedule.create({
      partnerUid: W1, serviceAreaId: AREA, isActive: true, bufferMinutes: 15, maxDailyBookings: 6, dateOverrides: [],
      weeklySchedule: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ dayOfWeek: d, isWorking: true, shifts: [{ start: "09:00", end: "19:00" }] })),
    });
    slots = {
      "D-09": await AvailabilitySlot.create({ serviceAreaId: AREA, date: D, windowStart: "09:00", windowEnd: "11:00", capacity: 5, bookedCount: 1, isActive: true }),
      "D-13": await AvailabilitySlot.create({ serviceAreaId: AREA, date: D, windowStart: "13:00", windowEnd: "15:00", capacity: 5, bookedCount: 0, isActive: true }),
      "D2-09": await AvailabilitySlot.create({ serviceAreaId: AREA, date: D2, windowStart: "09:00", windowEnd: "11:00", capacity: 5, bookedCount: 0, isActive: true }),
    };
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    globalThis.fetch = originalFetch;
    process.env = { ...originalEnv };
  });
  afterAll(clean);

  it("#2 a refund in flight and a recovery reschedule can never both succeed", async () => {
    const { bookingId, providerPaymentId } = await lostSlotCase();
    process.env = { ...originalEnv, NODE_ENV: "development", ZOASSIST_TEST_MODE: "true", RAZORPAY_KEY_ID: "rzp_test_cde010_key_01", RAZORPAY_KEY_SECRET: "cde010_test_key_secret_32_characters" };
    delete process.env["RAZORPAY_API_BASE_URL"];
    let releaseGateway!: () => void;
    const gate = new Promise<void>((r) => { releaseGateway = r; });
    let reachedGateway!: () => void;
    const atGateway = new Promise<void>((r) => { reachedGateway = r; });
    globalThis.fetch = (async (input: any, init: any = {}) => {
      const url = String(input);
      if (url.endsWith(`/v1/payments/${providerPaymentId}/refunds`)) return new Response(JSON.stringify({ items: [] }), { status: 200 });
      if (url.endsWith(`/v1/payments/${providerPaymentId}/refund`)) {
        reachedGateway();
        await gate;
        return new Response(JSON.stringify({ id: "rfnd_cde010", payment_id: providerPaymentId, amount: 59900, currency: "INR", status: "processed" }), { status: 200 });
      }
      return originalFetch(input, init);
    }) as any;

    const refundCall = request(app).post(`/v1/payments/${bookingId}/refund`).set("Authorization", auth).send({}).then((r) => r);
    await atGateway; // refund is between claim and gateway answer
    const resched = await rescheduleFromException({ bookingId, customerUid: CUST, date: D, windowStart: "13:00" });
    releaseGateway();
    const refundRes = await refundCall;

    expect(refundRes.status).toBe(200);
    expect(resched.ok).toBe(false);
    expect((await Booking.findOne({ bookingId }).lean())!.status).toBe("REFUNDED");
    expect(await WorkerSlotReservation.countDocuments({ bookingId, status: LIVE })).toBe(0);
    expect((await AvailabilitySlot.findById(slots["D-13"]._id).lean())!.bookedCount).toBe(0);
  });

  it("#3 a reschedule whose lease expired and was rolled back never lands the booking", async () => {
    const { bookingId } = await lostSlotCase();
    const original = WorkerSlotReservation.findOneAndUpdate.bind(WorkerSlotReservation);
    let stalled = false;
    vi.spyOn(WorkerSlotReservation, "findOneAndUpdate").mockImplementation(((...args: any[]) => {
      const p = (original as any)(...args).lean().then(async (doc: any) => {
        // Fires right after the new 13:00 hold's confirm write (before- or after-image, either way).
        if (!stalled && doc?.bookingId === bookingId && doc?.windowStart === "13:00") {
          stalled = true; // the request stalls past its lease; the sweeper takes over and rolls back
          await FulfilmentException.updateOne({ bookingId, isActive: true }, { $set: { lockedUntil: new Date(Date.now() - 1000) } });
          await reconcileFulfilmentException(await FulfilmentException.findOne({ bookingId, isActive: true }).lean());
        }
        return doc;
      });
      return Object.assign(p, { lean: () => p });
    }) as any);
    const r = await rescheduleFromException({ bookingId, customerUid: CUST, date: D, windowStart: "13:00" });
    vi.restoreAllMocks();
    expect(stalled).toBe(true);
    expect(r.ok).toBe(false);
    const b: any = await Booking.findOne({ bookingId }).lean();
    expect(b.status).toBe("ASSIGNMENT_FAILED");
    expect(b.scheduledWindowStart).toBe("09:00");
    expect((await FulfilmentException.findOne({ bookingId, isActive: true }).lean())!.status).toBe("OPEN");
    expect((await AvailabilitySlot.findById(slots["D-13"]._id).lean())!.bookedCount).toBe(0);
    expect(await WorkerSlotReservation.countDocuments({ bookingId, status: LIVE })).toBe(0);
  });

  it("#4 the sweeper rotates: a new case behind 100+ escalated ones still gets escalated", async () => {
    const past = new Date(Date.now() - 3600_000);
    await FulfilmentException.insertMany(Array.from({ length: 101 }, (_, i) => ({
      exceptionId: `FX-CDE010-OLD-${i}`, bookingId: `ZA-CDE010-OLD-${i}`, customerUid: "usr-cde010-old", reason: "SLOT_LOST",
      original: { date: D, windowStart: "09:00", windowEnd: "11:00", serviceAreaId: AREA }, status: "ESCALATED", isActive: true,
      deadlineAt: new Date(past.getTime() - 3600_000), escalatedAt: past, escalationNotifiedAt: past, customerNotifiedAt: past, bookingMarkedAt: past,
    })));
    const { bookingId } = await lostSlotCase();
    await FulfilmentException.updateOne({ bookingId, isActive: true }, { $set: { deadlineAt: past } });
    await runFulfilmentRecoverySweep();
    await runFulfilmentRecoverySweep();
    expect((await FulfilmentException.findOne({ bookingId, isActive: true }).lean())!.status).toBe("ESCALATED");
  });

  it("#5 a paid booking whose only live hold is at an OLD time is detected and re-secured at its current time", async () => {
    const bookingId = uniq("ZA-CDE010");
    await pendingBooking(bookingId);
    const old = await claimSlotReservation({ bookingId, serviceAreaId: AREA, date: D, windowStart: "09:00", windowEnd: "11:00" });
    await confirmSlotReservation(old.reservation.reservationId);
    await Booking.collection.updateOne({ bookingId }, { $set: { status: "CONFIRMED", paymentStatus: "PAID", scheduledDate: D2, scheduledWindowStart: "09:00", scheduledWindowEnd: "11:00", updatedAt: new Date(Date.now() - 10 * 60_000) } });
    await detectLapsedPaidHolds();
    const live = await WorkerSlotReservation.find({ bookingId, status: LIVE }).lean();
    expect(live.map((x) => `${x.date} ${x.windowStart}`)).toEqual([`${D2} 09:00`]);
  });

  it("#6 a confirm that lands after the hold was seen as expired and re-sold never leaves two live holds", async () => {
    const a = await claimSlotReservation({ bookingId: "ZA-CDE010-A", serviceAreaId: AREA, date: D, windowStart: "13:00", windowEnd: "15:00" });
    const heldUntil = new Date(Date.now() - 1000); // A's hold has just expired ...
    await WorkerSlotReservation.updateOne({ reservationId: a.reservation.reservationId }, { $set: { heldUntil } });
    const b = await claimSlotReservation({ bookingId: "ZA-CDE010-B", serviceAreaId: AREA, date: D, windowStart: "13:00", windowEnd: "15:00" });
    expect(b.success).toBe(true); // ... and the window was re-sold to B
    // A's confirm started before the expiry (its clock still says the hold is live) and lands now.
    vi.useFakeTimers({ now: new Date(heldUntil.getTime() - 5000), toFake: ["Date"] });
    const late = await confirmSlotReservation(a.reservation.reservationId);
    vi.useRealTimers();
    expect(late.success).toBe(false);
    const live = await WorkerSlotReservation.find({ partnerUid: W1, date: D, windowStart: "13:00", status: LIVE }).lean();
    expect(live.map((x) => x.bookingId)).toEqual(["ZA-CDE010-B"]);
  });

  it("#7 a recovery rollback releases only its own new hold, never one another path just acquired", async () => {
    const { bookingId } = await lostSlotCase();
    const original = Booking.findOneAndUpdate.bind(Booking);
    let otherHold: any = null;
    vi.spyOn(Booking, "findOneAndUpdate").mockImplementation(((...args: any[]) => {
      const p = (async () => {
        if (!otherHold) {
          // The generic reschedule route moved the booking and secured its own hold meanwhile.
          const c = await claimSlotReservation({ bookingId, serviceAreaId: AREA, date: D2, windowStart: "09:00", windowEnd: "11:00" });
          otherHold = c.reservation;
          await confirmSlotReservation(c.reservation.reservationId);
          await Booking.collection.updateOne({ bookingId }, { $set: { status: "CONFIRMED", scheduledDate: D2 } });
        }
        return (original as any)(...args).lean();
      })();
      return Object.assign(p, { lean: () => p });
    }) as any);
    const r = await rescheduleFromException({ bookingId, customerUid: CUST, date: D, windowStart: "13:00" });
    vi.restoreAllMocks();
    expect(r.ok).toBe(false);
    const live = await WorkerSlotReservation.find({ bookingId, status: LIVE }).lean();
    expect(live.map((x) => x.reservationId)).toEqual([otherHold.reservationId]);
  });

  it("#9 an escalation notice that failed to send is retried on the next sweep", async () => {
    const { bookingId } = await lostSlotCase();
    await FulfilmentException.updateOne({ bookingId, isActive: true }, { $set: { deadlineAt: new Date(Date.now() - 1000) } });
    const original = Notification.findOneAndUpdate.bind(Notification);
    let failOnce = true;
    vi.spyOn(Notification, "findOneAndUpdate").mockImplementation(((...args: any[]) => {
      if (failOnce && JSON.stringify(args[0]).includes("escalated")) {
        failOnce = false;
        throw new Error("push/db outage");
      }
      return (original as any)(...args);
    }) as any);
    await reconcileFulfilmentException(await FulfilmentException.findOne({ bookingId, isActive: true }).lean());
    expect((await FulfilmentException.findOne({ bookingId, isActive: true }).lean())!.escalationNotifiedAt).toBeNull();
    await reconcileFulfilmentException(await FulfilmentException.findOne({ bookingId, isActive: true }).lean());
    expect((await FulfilmentException.findOne({ bookingId, isActive: true }).lean())!.escalationNotifiedAt).toBeTruthy();
  });
});
