/**
 * CDE-007 · Paid bookings that lose their time slot get an automated, durable, honest recovery.
 * Owner decision 2026-11-22: no permanent manual triage; reuse the existing "cannot fulfil" state
 * (ASSIGNMENT_FAILED); offer only genuinely available times; never move a booking silently; refunds
 * stay on the existing, approved refund route.
 */
import "dotenv/config";
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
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
  runFulfilmentRecoverySweep,
} from "../services/fulfilment-recovery.js";

const app = createApp();
const AREA = "fx-recovery-area";
const W1 = "ptr-fxrec-1";
const CUST = "usr-fxrec-1";
const OTHER = "usr-fxrec-2";
const auth = (uid: string, role = "CUSTOMER") => `Bearer ${signSessionToken({ uid, role, phone: "+919811100777" } as any)}`;

function istDay(offset: number): string {
  const ist = new Date(Date.now() + 330 * 60_000);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + offset)).toISOString().slice(0, 10);
}
const D = istDay(2);
const D2 = istDay(3);
let seq = 0;
const uniq = (p: string) => `${p}-${Date.now().toString(36).toUpperCase()}-${++seq}`;

let slots: Record<string, any> = {};

async function catalog(date: string, start: string, end: string, capacity = 5, bookedCount = 0) {
  return AvailabilitySlot.create({ serviceAreaId: AREA, date, windowStart: start, windowEnd: end, capacity, bookedCount, isActive: true });
}

async function pendingBooking(bookingId: string, slotId: string) {
  await Booking.create({
    bookingId, quoteId: `q-${bookingId}`, customerUid: CUST, serviceAreaId: AREA,
    items: [{ serviceId: "cleaning", serviceName: "Cleaning", taskOptionId: "o", taskOptionName: "o", qty: 1, unitPaise: 59900, totalPaise: 59900 }],
    address: { label: "Home", flatOrHouse: "1", locality: "A", city: "C", state: "S", pinCode: "201310", latitude: 28.47, longitude: 77.5 },
    location: { type: "Point", coordinates: [77.5, 28.47] },
    scheduledDate: D, scheduledWindowStart: "09:00", scheduledWindowEnd: "11:00", availabilitySlotId: slotId,
    subtotalPaise: 59900, serviceFeePaise: 0, totalPaise: 59900, status: "PENDING_PAYMENT", paymentStatus: "PENDING",
  });
  const providerOrderId = uniq("order_fxrec");
  const payment = await Payment.create({ bookingId, customerUid: CUST, amountPaise: 59900, currency: "INR", status: "ORDER_CREATED", providerOrderId });
  return { providerOrderId, paymentId: String(payment._id) };
}

/** A paid booking whose 09:00 window on D was sold to a rival while its own hold lapsed. */
async function lostSlotCase() {
  const bookingId = uniq("ZA-FXREC");
  const { providerOrderId, paymentId } = await pendingBooking(bookingId, String(slots["D-09"]._id));
  expect((await claimSlotReservation({ bookingId, serviceAreaId: AREA, date: D, windowStart: "09:00", windowEnd: "11:00" })).success).toBe(true);
  await WorkerSlotReservation.updateMany({ bookingId, status: "HELD" }, { $set: { heldUntil: new Date(Date.now() - 60_000) } });
  await sweepExpiredHeldSlots();
  const rival = await claimSlotReservation({ bookingId: uniq("ZA-FXREC-RIVAL"), serviceAreaId: AREA, date: D, windowStart: "09:00", windowEnd: "11:00" });
  expect(rival.success).toBe(true);
  await confirmSlotReservation(rival.reservation.reservationId);
  const settled = await settleCapturedPayment({ providerOrderId, providerPaymentId: uniq("pay_fxrec"), source: "webhook", gatewayAmountPaise: 59900, gatewayCurrency: "INR" });
  return { bookingId, providerOrderId, paymentId, settled };
}

describe("CDE-007 · paid-booking fulfilment recovery", () => {
  beforeAll(async () => {
    await connectMongo();
    expect(mongoose.connection.name).not.toBe("zoassist");
    await FulfilmentException.init();
  });
  const clean = async () => {
    const ids = (await Booking.find({ serviceAreaId: AREA }).select("bookingId").lean()).map((b) => b.bookingId);
    await Payment.deleteMany({ bookingId: { $in: ids } });
    await Notification.deleteMany({ recipientUid: { $in: [CUST, OTHER] } });
    await FulfilmentException.deleteMany({ bookingId: { $in: ids } });
    await Booking.deleteMany({ serviceAreaId: AREA });
    await AvailabilitySlot.deleteMany({ serviceAreaId: AREA });
    await PartnerProfile.deleteMany({ uid: /^ptr-fxrec-/ });
    await WorkerSchedule.deleteMany({ partnerUid: /^ptr-fxrec-/ });
    await WorkerSlotReservation.deleteMany({ serviceAreaId: AREA });
    await ServiceArea.deleteMany({ cityId: AREA });
  };
  beforeEach(async () => {
    await clean();
    await ServiceArea.create({ cityId: AREA, displayName: "FX Area", state: "UP", region: "NCR", isActive: true, isPaused: false, boundingBox: { swLat: 28, swLng: 77, neLat: 29, neLng: 78 }, serviceIds: ["cleaning"] });
    await PartnerProfile.create({ uid: W1, fullName: "FX Worker", phone: "+919800000777", primaryService: "cleaning", verificationStatus: "APPROVED", serviceAreaId: AREA, zones: [AREA] });
    // Works every day, so the suite never depends on the weekday.
    await WorkerSchedule.create({
      partnerUid: W1, serviceAreaId: AREA, isActive: true, bufferMinutes: 15, maxDailyBookings: 6, dateOverrides: [],
      weeklySchedule: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ dayOfWeek: d, isWorking: true, shifts: [{ start: "09:00", end: "19:00" }] })),
    });
    slots = {
      "D-09": await catalog(D, "09:00", "11:00", 5, 1), // the booking's own (lost) window
      "D-11": await catalog(D, "11:00", "13:00"), // catalogue free, but worker inside the rival's buffer
      "D-13": await catalog(D, "13:00", "15:00"), // genuinely available
      "D-15": await catalog(D, "15:00", "17:00", 1, 1), // catalogue full
      "D2-09": await catalog(D2, "09:00", "11:00"), // genuinely available
    };
  });
  afterAll(clean);

  it("1. a lost slot opens one recovery case, marks the booking, and tells the customer the truth", async () => {
    const { bookingId, paymentId, settled } = await lostSlotCase();
    expect(settled.ok).toBe(true);
    expect(settled.ok && settled.bookingStatus).toBe("ASSIGNMENT_FAILED");

    const booking: any = await Booking.findOne({ bookingId }).lean();
    expect(booking.status).toBe("ASSIGNMENT_FAILED");
    expect(booking.paymentStatus).toBe("PAID");
    expect(booking.scheduledDate).toBe(D); // never moved silently
    expect(booking.scheduledWindowStart).toBe("09:00");

    const cases = await FulfilmentException.find({ bookingId }).lean();
    expect(cases).toHaveLength(1);
    expect(cases[0]!.status).toBe("OPEN");
    expect(cases[0]!.reason).toBe("SLOT_LOST");
    expect(cases[0]!.bookingMarkedAt).toBeTruthy();
    expect(cases[0]!.customerNotifiedAt).toBeTruthy();

    const notes = await Notification.find({ recipientUid: CUST, "data.bookingId": bookingId }).lean();
    expect(notes.map((n) => n.type)).toEqual(["SYSTEM"]); // no misleading "Booking confirmed"
    expect(notes[0]!.body).toMatch(/payment is safe/i);
    expect(notes[0]!.body).toMatch(/refund/i);
    const payment: any = await Payment.findById(paymentId).lean();
    expect(payment.reconciliationNotes).toContain(cases[0]!.exceptionId);
  });

  it("2. duplicate settlement (verify + webhook) never opens a second case or a second notice", async () => {
    const { bookingId, providerOrderId } = await lostSlotCase();
    const again = await settleCapturedPayment({ providerOrderId, providerPaymentId: (await Payment.findOne({ providerOrderId }).lean())!.providerPaymentId!, source: "client_verify" });
    expect(again.ok).toBe(true);
    await runFulfilmentRecoverySweep();
    expect(await FulfilmentException.countDocuments({ bookingId })).toBe(1);
    expect(await Notification.countDocuments({ recipientUid: CUST, "data.bookingId": bookingId })).toBe(1);
  });

  it("3. options are only times with catalogue capacity AND a free worker", async () => {
    const { bookingId } = await lostSlotCase();
    const r = await request(app).get(`/v1/fulfilment-recovery/${bookingId}`).set("Authorization", auth(CUST));
    expect(r.status).toBe(200);
    expect(r.body.data.options.map((o: any) => `${o.date} ${o.windowStart}`)).toEqual([`${D} 13:00`, `${D2} 09:00`]);
    expect(r.body.data.actions).toEqual(expect.objectContaining({ reschedule: true, refund: true, retryDispatch: true, refundAmountPaise: 59900 }));
  });

  it("4. the customer's chosen reschedule is all-or-nothing and resolves the case", async () => {
    const { bookingId } = await lostSlotCase();
    const r = await request(app).post(`/v1/fulfilment-recovery/${bookingId}/reschedule`).set("Authorization", auth(CUST)).send({ date: D, windowStart: "13:00" });
    expect(r.status).toBe(200);

    const booking: any = await Booking.findOne({ bookingId }).lean();
    expect(booking.status === "CONFIRMED" || booking.status === "PARTNER_ASSIGNED").toBe(true);
    expect([booking.scheduledDate, booking.scheduledWindowStart, booking.scheduledWindowEnd]).toEqual([D, "13:00", "15:00"]);
    expect(String(booking.availabilitySlotId)).toBe(String(slots["D-13"]._id));
    const live = await WorkerSlotReservation.find({ bookingId, status: "CONFIRMED" }).lean();
    expect(live.map((x) => `${x.date} ${x.windowStart}`)).toEqual([`${D} 13:00`]);
    expect((await AvailabilitySlot.findById(slots["D-13"]._id).lean())!.bookedCount).toBe(1);
    expect((await AvailabilitySlot.findById(slots["D-09"]._id).lean())!.bookedCount).toBe(0); // old seat returned once
    const fx: any = await FulfilmentException.findOne({ bookingId }).lean();
    expect([fx.status, fx.resolution, fx.isActive]).toEqual(["RESOLVED", "RESCHEDULED", false]);
  });

  it("5. an unavailable choice is refused with fresh options and changes nothing", async () => {
    const { bookingId } = await lostSlotCase();
    const r = await request(app).post(`/v1/fulfilment-recovery/${bookingId}/reschedule`).set("Authorization", auth(CUST)).send({ date: D, windowStart: "11:00" });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("OPTION_UNAVAILABLE");
    expect(r.body.options.length).toBe(2);
    expect((await Booking.findOne({ bookingId }).lean())!.status).toBe("ASSIGNMENT_FAILED");
    expect((await FulfilmentException.findOne({ bookingId }).lean())!.status).toBe("OPEN");
    expect((await AvailabilitySlot.findById(slots["D-11"]._id).lean())!.bookedCount).toBe(0);
  });

  it("6. two concurrent reschedules: exactly one lands, capacity is taken once", async () => {
    const { bookingId } = await lostSlotCase();
    const [a, b] = await Promise.all([
      request(app).post(`/v1/fulfilment-recovery/${bookingId}/reschedule`).set("Authorization", auth(CUST)).send({ date: D, windowStart: "13:00" }),
      request(app).post(`/v1/fulfilment-recovery/${bookingId}/reschedule`).set("Authorization", auth(CUST)).send({ date: D2, windowStart: "09:00" }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const seats = (await AvailabilitySlot.findById(slots["D-13"]._id).lean())!.bookedCount + (await AvailabilitySlot.findById(slots["D2-09"]._id).lean())!.bookedCount;
    expect(seats).toBe(1);
    expect(await WorkerSlotReservation.countDocuments({ bookingId, status: { $in: ["HELD", "CONFIRMED"] } })).toBe(1);
  });

  it("7. a refund that wins mid-reschedule rolls the reschedule back; the case resolves as refunded", async () => {
    const { bookingId } = await lostSlotCase();
    const original = AvailabilitySlot.findOneAndUpdate.bind(AvailabilitySlot);
    const spy = vi.spyOn(AvailabilitySlot, "findOneAndUpdate").mockImplementation(((...args: any[]) => {
      const q = (original as any)(...args);
      return q.then(async (doc: any) => {
        // The existing refund route ran and the gateway accepted the refund (CDE-011: a case closes as
        // refunded only once the refund is real, not merely requested).
        await Booking.updateOne({ bookingId }, { $set: { status: "REFUND_PENDING" } });
        await Payment.updateOne({ bookingId }, { $set: { refundStatus: "PROCESSING", refundId: "rfnd_fx7" } });
        return doc;
      });
    }) as any);
    let r;
    try {
      r = await request(app).post(`/v1/fulfilment-recovery/${bookingId}/reschedule`).set("Authorization", auth(CUST)).send({ date: D, windowStart: "13:00" });
    } finally {
      spy.mockRestore();
    }
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("BOOKING_CHANGED");
    expect((await AvailabilitySlot.findById(slots["D-13"]._id).lean())!.bookedCount).toBe(0);
    expect(await WorkerSlotReservation.countDocuments({ bookingId, status: { $in: ["HELD", "CONFIRMED"] } })).toBe(0);
    await reconcileFulfilmentException(await FulfilmentException.findOne({ bookingId }).lean());
    const fx: any = await FulfilmentException.findOne({ bookingId }).lean();
    expect([fx.status, fx.resolution]).toEqual(["RESOLVED", "REFUNDED"]);
  });

  it("8. a reschedule interrupted by a crash is rolled back by the sweeper", async () => {
    const { bookingId } = await lostSlotCase();
    const fx: any = await FulfilmentException.findOne({ bookingId }).lean();
    const startedAt = new Date(); // the real flow records the intent (lock) before claiming
    await AvailabilitySlot.updateOne({ _id: slots["D-13"]._id }, { $inc: { bookedCount: 1 } });
    const held = await claimSlotReservation({ bookingId, serviceAreaId: AREA, date: D, windowStart: "13:00", windowEnd: "15:00" });
    await confirmSlotReservation(held.reservation.reservationId);
    await FulfilmentException.updateOne({ _id: fx._id }, {
      $set: {
        status: "RESCHEDULING", lockedUntil: new Date(Date.now() - 1000),
        pendingReschedule: { date: D, windowStart: "13:00", windowEnd: "15:00", catalogSlotId: String(slots["D-13"]._id), catalogIncremented: true, newReservationId: held.reservation.reservationId, oldCatalogSlotId: String(slots["D-09"]._id), oldCatalogReleased: false, resumeStatus: "OPEN", startedAt },
      },
    });
    await reconcileFulfilmentException(await FulfilmentException.findOne({ bookingId }).lean());
    expect((await FulfilmentException.findOne({ bookingId }).lean())!.status).toBe("OPEN");
    expect((await AvailabilitySlot.findById(slots["D-13"]._id).lean())!.bookedCount).toBe(0);
    expect(await WorkerSlotReservation.countDocuments({ bookingId, status: { $in: ["HELD", "CONFIRMED"] } })).toBe(0);
    expect((await Booking.findOne({ bookingId }).lean())!.status).toBe("ASSIGNMENT_FAILED");
    // reconciling again is a no-op (no double give-back)
    await reconcileFulfilmentException(await FulfilmentException.findOne({ bookingId }).lean());
    expect((await AvailabilitySlot.findById(slots["D-13"]._id).lean())!.bookedCount).toBe(0);
  });

  it("9. cases resolve from booking truth: a worker assigned via retry dispatch closes it as fulfilled", async () => {
    const { bookingId } = await lostSlotCase();
    await Booking.updateOne({ bookingId }, { $set: { status: "PARTNER_ASSIGNED", assignedPartner: { partnerUid: "ptr-fxrec-9", name: "X", phone: "+919800000779" } } });
    await reconcileFulfilmentException(await FulfilmentException.findOne({ bookingId }).lean());
    const fx: any = await FulfilmentException.findOne({ bookingId }).lean();
    expect([fx.status, fx.resolution, fx.isActive]).toEqual(["RESOLVED", "FULFILLED", false]);
  });

  it("9b. leaving the case via the generic reschedule route re-acquires a worker for the NEW time, never the old one", async () => {
    const { bookingId } = await lostSlotCase();
    // The old 09:00 window frees up again (the rival cancelled) ...
    await WorkerSlotReservation.updateMany({ bookingId: /^ZA-FXREC-RIVAL/ }, { $set: { status: "RELEASED" } });
    // ... while the customer moved the booking through the generic route, which secured no worker.
    await Booking.updateOne({ bookingId }, { $set: { status: "CONFIRMED", scheduledDate: D2, scheduledWindowStart: "09:00", scheduledWindowEnd: "11:00" } });
    await reconcileFulfilmentException(await FulfilmentException.findOne({ bookingId }).lean());
    const live = await WorkerSlotReservation.find({ bookingId, status: "CONFIRMED" }).lean();
    expect(live.map((x) => `${x.date} ${x.windowStart}`)).toEqual([`${D2} 09:00`]);
    await reconcileFulfilmentException(await FulfilmentException.findOne({ bookingId }).lean());
    const fx: any = await FulfilmentException.findOne({ bookingId }).lean();
    expect([fx.status, fx.resolution]).toEqual(["RESOLVED", "RESCHEDULED"]);
  });

  it("9c. a hold left at the booking's OLD time (generic reschedule failed to move it) is released, not kept", async () => {
    const bookingId = uniq("ZA-FXREC");
    await pendingBooking(bookingId, String(slots["D-09"]._id));
    const old = await claimSlotReservation({ bookingId, serviceAreaId: AREA, date: D, windowStart: "09:00", windowEnd: "11:00" });
    await confirmSlotReservation(old.reservation.reservationId);
    // Booking moved to D2 09:00 by a route that did not move its worker hold.
    await Booking.updateOne({ bookingId }, { $set: { status: "CONFIRMED", paymentStatus: "PAID", scheduledDate: D2, scheduledWindowStart: "09:00", scheduledWindowEnd: "11:00" } });
    const { confirmOrReclaimSlotReservation } = await import("../services/worker-slots.js");
    const r = await confirmOrReclaimSlotReservation(bookingId, { serviceAreaId: AREA, date: D2, windowStart: "09:00", windowEnd: "11:00" });
    expect(r.outcome).toBe("RECLAIMED");
    const live = await WorkerSlotReservation.find({ bookingId, status: { $in: ["HELD", "CONFIRMED"] } }).lean();
    expect(live.map((x) => `${x.date} ${x.windowStart}`)).toEqual([`${D2} 09:00`]);
  });

  it("10. past the deadline the case escalates once (admin queue + customer told), and stays recoverable", async () => {
    const { bookingId, paymentId } = await lostSlotCase();
    await FulfilmentException.updateOne({ bookingId }, { $set: { deadlineAt: new Date(Date.now() - 1000) } });
    await reconcileFulfilmentException(await FulfilmentException.findOne({ bookingId }).lean());
    await reconcileFulfilmentException(await FulfilmentException.findOne({ bookingId }).lean());
    const fx: any = await FulfilmentException.findOne({ bookingId }).lean();
    expect(fx.status).toBe("ESCALATED");
    expect(fx.events.filter((e: any) => e.type === "ESCALATED")).toHaveLength(1);
    expect(await Notification.countDocuments({ recipientUid: CUST, "data.bookingId": bookingId })).toBe(2);
    expect((await Payment.findById(paymentId).lean() as any).reconciliationNotes).toMatch(/^ESCALATED .*requires admin triage/i);
    expect((await Booking.findOne({ bookingId }).lean())!.status).toBe("ASSIGNMENT_FAILED"); // no automatic refund

    const admin = await request(app).get("/v1/fulfilment-recovery/admin/cases?active=true").set("Authorization", auth("adm-fxrec", "ADMIN"));
    expect(admin.status).toBe(200);
    expect(admin.body.data.map((c: any) => c.bookingId)).toContain(bookingId);

    const r = await request(app).post(`/v1/fulfilment-recovery/${bookingId}/reschedule`).set("Authorization", auth(CUST)).send({ date: D2, windowStart: "09:00" });
    expect(r.status).toBe(200);
  });

  it("11. a paid booking whose hold lapsed without a case (crash in settlement) is detected", async () => {
    const bookingId = uniq("ZA-FXREC");
    await pendingBooking(bookingId, String(slots["D-09"]._id));
    await claimSlotReservation({ bookingId, serviceAreaId: AREA, date: D, windowStart: "09:00", windowEnd: "11:00" });
    await WorkerSlotReservation.updateMany({ bookingId }, { $set: { heldUntil: new Date(Date.now() - 60_000) } });
    await sweepExpiredHeldSlots();
    await claimSlotReservation({ bookingId: uniq("ZA-FXREC-RIVAL"), serviceAreaId: AREA, date: D, windowStart: "09:00", windowEnd: "11:00" });
    await Booking.collection.updateOne({ bookingId }, { $set: { status: "CONFIRMED", paymentStatus: "PAID", updatedAt: new Date(Date.now() - 10 * 60_000) } });

    expect(await detectLapsedPaidHolds()).toBeGreaterThanOrEqual(1);
    expect((await Booking.findOne({ bookingId }).lean())!.status).toBe("ASSIGNMENT_FAILED");
    expect(await FulfilmentException.countDocuments({ bookingId, isActive: true })).toBe(1);
  });

  it("11b. historical paid bookings (visit long past) never trigger a burst of cases or notices", async () => {
    const bookingId = uniq("ZA-FXREC");
    await pendingBooking(bookingId, String(slots["D-09"]._id));
    await claimSlotReservation({ bookingId, serviceAreaId: AREA, date: D, windowStart: "09:00", windowEnd: "11:00" });
    await WorkerSlotReservation.updateMany({ bookingId }, { $set: { heldUntil: new Date(Date.now() - 60_000), date: "2026-01-05" } });
    await sweepExpiredHeldSlots();
    await Booking.collection.updateOne({ bookingId }, { $set: { status: "CONFIRMED", paymentStatus: "PAID", scheduledDate: "2026-01-05", updatedAt: new Date(Date.now() - 10 * 60_000) } });
    await detectLapsedPaidHolds();
    expect(await FulfilmentException.countDocuments({ bookingId })).toBe(0);
    expect(await Notification.countDocuments({ recipientUid: CUST, "data.bookingId": bookingId })).toBe(0);
  });

  it("12. another customer can neither see nor act on the case; the admin queue is admin-only", async () => {
    const { bookingId } = await lostSlotCase();
    expect((await request(app).get(`/v1/fulfilment-recovery/${bookingId}`).set("Authorization", auth(OTHER))).status).toBe(404);
    const act = await request(app).post(`/v1/fulfilment-recovery/${bookingId}/reschedule`).set("Authorization", auth(OTHER)).send({ date: D, windowStart: "13:00" });
    expect(act.status).toBe(404);
    expect((await Booking.findOne({ bookingId }).lean())!.status).toBe("ASSIGNMENT_FAILED");
    expect((await request(app).get("/v1/fulfilment-recovery/admin/cases").set("Authorization", auth(CUST))).status).toBe(403);
    expect((await request(app).get(`/v1/fulfilment-recovery/${bookingId}`)).status).toBe(401);
  });

  it("13. a booking whose hold is still live is simply confirmed: no case, normal confirmation", async () => {
    const bookingId = uniq("ZA-FXREC");
    const { providerOrderId } = await pendingBooking(bookingId, String(slots["D-09"]._id));
    await claimSlotReservation({ bookingId, serviceAreaId: AREA, date: D, windowStart: "09:00", windowEnd: "11:00" });
    const r = await settleCapturedPayment({ providerOrderId, providerPaymentId: uniq("pay_fxrec"), source: "client_verify" });
    expect(r.ok).toBe(true);
    expect(await FulfilmentException.countDocuments({ bookingId })).toBe(0);
    expect(await WorkerSlotReservation.countDocuments({ bookingId, status: "CONFIRMED" })).toBe(1);
  });
});
