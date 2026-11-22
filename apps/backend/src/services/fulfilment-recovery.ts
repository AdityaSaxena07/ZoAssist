/**
 * CDE-007 · Recovery for paid bookings that ZoAssist cannot fulfil as sold.
 *
 * Owner decision (2026-11-22): never leave a paying customer in permanent manual triage.
 *   1. Settlement first tries to keep or safely re-acquire the original window (worker-slots, CDE-006).
 *   2. If that is impossible, a durable recovery case opens, the booking moves to the existing
 *      "cannot fulfil" state ASSIGNMENT_FAILED (no new lifecycle state), and the customer is told the
 *      truth together with genuinely available alternatives. The booking is never moved silently.
 *   3. The customer chooses: reschedule (gated here, all-or-nothing), the EXISTING refund flow
 *      (eligibility/amount/gateway verification unchanged), or the existing retry-dispatch.
 *   4. A sweeper resolves cases from booking truth, recovers interrupted reschedules, detects paid bookings
 *      whose hold silently lapsed, and escalates unresolved cases at a deadline.
 *
 * Policy gates (deliberately NOT decided here): refund rules are the existing ones; nothing is refunded
 * automatically; the escalation deadline is the admin setting `recovery.escalateAfterHours` (provisional).
 */
import { randomBytes } from "node:crypto";
import mongoose from "mongoose";
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { AvailabilitySlot } from "../models/Catalogue.js";
import { WorkerSlotReservation } from "../models/WorkerSlot.js";
import { FulfilmentException } from "../models/FulfilmentException.js";
import {
  availableWorkersForWindows,
  confirmOrReclaimSlotReservation,
  confirmSlotReservation,
  indiaClock,
  isWindowStartPast,
  releaseSlotReservation,
  repairOverlappingHolds,
  rescheduleSlotReservation,
  timeStringToMinutes,
} from "./worker-slots.js";
import { getSetting } from "./platform-settings.js";
import { dispatchLifecycleNotification } from "../lib/notification-service.js";

const FULFILLED_STATUSES = ["PARTNER_ASSIGNED", "PARTNER_EN_ROUTE", "PARTNER_ARRIVED", "IN_PROGRESS", "COMPLETED"];
const ACTIVE_CASE_STATUSES: ("OPEN" | "RESCHEDULING" | "ESCALATED")[] = ["OPEN", "RESCHEDULING", "ESCALATED"];
const RESCHEDULE_LEASE_MS = 2 * 60 * 1000;
/** Paid bookings younger than this are left to settlement itself (it may still be running). */
const LAPSE_DETECTION_GRACE_MS = 2 * 60 * 1000;
const OPTION_DAYS = 7;
const OPTION_LIMIT = 12;
const SWEEP_BATCH = 100;
/**
 * The lapse detector only looks at visits from this many days ago onward (IST). Older paid-but-unserved
 * bookings are historical data for a one-off admin report, never a burst of customer notifications
 * on the first sweep after deployment.
 */
const LAPSE_LOOKBACK_DAYS = 2;
let lapseCursor: any = null;

export type PaidSlotOutcome = "CONFIRMED" | "RECLAIMED" | "NO_RESERVATION" | "EXCEPTION_OPENED";

export interface RecoveryOption {
  date: string;
  windowStart: string;
  windowEnd: string;
  catalogSlotId: string;
  availableWorkers: number;
}

function newExceptionId(): string {
  return `FX-${randomBytes(5).toString("hex").toUpperCase()}`;
}

function event(type: string, detail = "") {
  return { at: new Date(), type, detail };
}

function prettyDate(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  return d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}

/** Window start as an absolute instant (IST wall-clock → UTC). */
function windowStartInstant(date: string, windowStart: string): Date {
  const minutes = timeStringToMinutes(windowStart);
  return new Date(Date.parse(`${date}T00:00:00Z`) + (minutes - 330) * 60 * 1000);
}

// ─── Opening a case ──────────────────────────────────────────────────────────

/** The booking's current schedule (falls back to the hold it was sold with for missing fields). */
function scheduleOf(booking: any, previous: any) {
  return {
    serviceAreaId: booking.serviceAreaId || previous?.serviceAreaId,
    date: booking.scheduledDate || previous?.date,
    windowStart: booking.scheduledWindowStart || previous?.windowStart,
    windowEnd: booking.scheduledWindowEnd || previous?.windowEnd,
  };
}

/**
 * Called once a booking has become PAID (settlement, or the lapse detector): keep the worker capacity it
 * was sold with, or open a recovery case. Never throws for business outcomes.
 */
export async function securePaidBookingSlot(booking: any, paymentId?: string | null): Promise<{ outcome: PaidSlotOutcome; exceptionId?: string }> {
  const bookingId: string = booking.bookingId;
  const previous: any = await WorkerSlotReservation.findOne({ bookingId }).sort({ createdAt: -1, _id: -1 }).lean();
  if (!previous) return { outcome: "NO_RESERVATION" }; // instant / on-demand area: nothing to keep

  // Always judged against the booking's CURRENT schedule: a live hold at another time is not healthy.
  const target = scheduleOf(booking, previous);
  let reason: "SLOT_LOST" | "WINDOW_PASSED";
  if (isWindowStartPast(target.date, target.windowStart)) {
    const atTarget: any = await WorkerSlotReservation.findOne({ bookingId, date: target.date, windowStart: target.windowStart, status: { $in: ["HELD", "CONFIRMED"] } }).lean();
    if (atTarget && (await confirmSlotReservation(atTarget.reservationId)).success) return { outcome: "CONFIRMED" };
    reason = "WINDOW_PASSED";
  } else {
    const r = await confirmOrReclaimSlotReservation(bookingId, target);
    if (r.outcome === "CONFIRMED") return { outcome: "CONFIRMED" };
    if (r.outcome === "RECLAIMED") return { outcome: "RECLAIMED" };
    if (r.outcome === "NO_RESERVATION") return { outcome: "NO_RESERVATION" };
    reason = "SLOT_LOST";
  }

  const fx = await openFulfilmentException({ booking, previous, reason, paymentId: paymentId ?? null });
  return { outcome: "EXCEPTION_OPENED", exceptionId: fx.exceptionId };
}

async function deadlineFor(previous: any, now: Date): Promise<Date> {
  const hours = await getSetting<number>("recovery.escalateAfterHours");
  const byPolicy = new Date(now.getTime() + Math.max(1, Number(hours) || 12) * 3600 * 1000);
  const visit = windowStartInstant(previous.date, previous.windowStart);
  return visit.getTime() > now.getTime() && visit.getTime() < byPolicy.getTime() ? visit : byPolicy;
}

/** Idempotent: at most one active case per booking (unique partial index). */
export async function openFulfilmentException(args: {
  booking: any;
  previous: any;
  reason: "SLOT_LOST" | "WINDOW_PASSED";
  paymentId: string | null;
}): Promise<any> {
  const { booking, previous, reason } = args;
  await FulfilmentException.init();
  const now = new Date();
  let fx: any;
  try {
    fx = (
      await FulfilmentException.create({
        exceptionId: newExceptionId(),
        bookingId: booking.bookingId,
        customerUid: booking.customerUid,
        paymentId: args.paymentId ? String(args.paymentId) : null,
        reason,
        original: {
          date: booking.scheduledDate || previous.date,
          windowStart: booking.scheduledWindowStart || previous.windowStart,
          windowEnd: booking.scheduledWindowEnd || previous.windowEnd,
          serviceAreaId: booking.serviceAreaId || previous.serviceAreaId,
          partnerUid: previous.partnerUid ?? null,
        },
        status: "OPEN",
        isActive: true,
        deadlineAt: await deadlineFor(previous, now),
        events: [event("OPENED", `${reason}: worker hold for ${previous.date} ${previous.windowStart} could not be kept`)],
      })
    ).toObject();
  } catch (err: any) {
    if (err?.code !== 11000) throw err;
    fx = await FulfilmentException.findOne({ bookingId: booking.bookingId, isActive: true }).lean();
    if (!fx) throw err;
  }
  await markBookingUnfulfillable(fx);
  await notifyCustomerOpened(fx);
  return fx;
}

/** CONFIRMED → ASSIGNMENT_FAILED (compare-and-set; never overrides a booking that moved on). */
async function markBookingUnfulfillable(fx: any): Promise<void> {
  if (fx.bookingMarkedAt) return;
  const moved = await Booking.updateOne(
    { bookingId: fx.bookingId, status: "CONFIRMED", "assignedPartner.partnerUid": null },
    { $set: { status: "ASSIGNMENT_FAILED" } },
  );
  const booking: any = moved.modifiedCount === 1 ? null : await Booking.findOne({ bookingId: fx.bookingId }).select("status").lean();
  if (moved.modifiedCount === 1 || booking?.status === "ASSIGNMENT_FAILED") {
    await FulfilmentException.updateOne(
      { _id: fx._id, bookingMarkedAt: null },
      { $set: { bookingMarkedAt: new Date() }, $push: { events: event("BOOKING_MARKED", "CONFIRMED → ASSIGNMENT_FAILED") } },
    );
    fx.bookingMarkedAt = new Date();
  }
  if (fx.paymentId) {
    await Payment.updateOne(
      { _id: fx.paymentId },
      {
        $set: {
          isOrphanReconciled: true,
          reconciledAt: new Date(),
          reconciliationNotes: `${fx.reason}: booking ${fx.bookingId} lost its time slot after payment. Recovery case ${fx.exceptionId} opened; customer offered reschedule or the standard refund.`,
        },
      },
    ).catch(() => undefined);
  }
}

async function notifyCustomerOpened(fx: any): Promise<void> {
  if (fx.customerNotifiedAt) return;
  const options = await getRecoveryOptions(fx.bookingId, { limit: 1 }).catch(() => [] as RecoveryOption[]);
  const when = `${prettyDate(fx.original.date)} at ${fx.original.windowStart}`;
  const earliest = options[0] ? ` Earliest available: ${prettyDate(options[0].date)} at ${options[0].windowStart}.` : "";
  const notif = await dispatchLifecycleNotification({
    type: "SYSTEM",
    recipientUid: fx.customerUid,
    bookingId: fx.bookingId,
    idSuffix: `fx-${fx.exceptionId}-opened`,
    customTitle: "Please choose a new time for your visit",
    customBody: `Your payment is safe, but we can no longer offer your visit on ${when}. Pick another time or request a full refund in the app.${earliest}`,
    data: { kind: "FULFILMENT_EXCEPTION", exceptionId: fx.exceptionId, action: "RECOVERY" },
  });
  if (notif) {
    await FulfilmentException.updateOne(
      { _id: fx._id, customerNotifiedAt: null },
      { $set: { customerNotifiedAt: new Date() }, $push: { events: event("CUSTOMER_NOTIFIED", notif.id) } },
    );
    fx.customerNotifiedAt = new Date();
  }
}

// ─── Options and customer actions ────────────────────────────────────────────

/**
 * Genuinely available alternatives: catalogue slots with remaining capacity AND at least one free area
 * worker for that exact window (same rules the booking flow enforces), over the next week.
 */
export async function getRecoveryOptions(bookingId: string, opts: { limit?: number } = {}): Promise<RecoveryOption[]> {
  const booking: any = await Booking.findOne({ bookingId }).select("serviceAreaId scheduledDate scheduledWindowStart").lean();
  if (!booking) return [];
  const india = indiaClock();
  const start = new Date(`${india.dateKey}T00:00:00Z`);
  const dates = Array.from({ length: OPTION_DAYS }, (_, i) => new Date(start.getTime() + i * 86400000).toISOString().slice(0, 10));
  const catalog: any[] = await AvailabilitySlot.find({
    serviceAreaId: booking.serviceAreaId,
    date: { $in: dates },
    isActive: true,
    $expr: { $lt: ["$bookedCount", "$capacity"] },
  })
    .sort({ date: 1, windowStart: 1 })
    .lean();

  const byDate = new Map<string, any[]>();
  for (const s of catalog) {
    if (s.date === booking.scheduledDate && s.windowStart === booking.scheduledWindowStart) continue; // the lost window
    byDate.set(s.date, [...(byDate.get(s.date) ?? []), s]);
  }
  const options: RecoveryOption[] = [];
  const limit = opts.limit ?? OPTION_LIMIT;
  for (const date of dates) {
    const slots = byDate.get(date);
    if (!slots?.length) continue;
    const free = await availableWorkersForWindows(booking.serviceAreaId, date, slots);
    slots.forEach((s, i) => {
      if ((free[i] ?? 0) > 0) {
        options.push({ date, windowStart: s.windowStart, windowEnd: s.windowEnd, catalogSlotId: String(s._id), availableWorkers: free[i]! });
      }
    });
    if (options.length >= limit) break;
  }
  return options.slice(0, limit);
}

export type RescheduleFailure =
  | "NO_ACTIVE_CASE"
  | "BOOKING_NOT_RECOVERABLE"
  | "RESCHEDULE_IN_PROGRESS"
  | "OPTION_UNAVAILABLE"
  | "BOOKING_CHANGED"
  | "REFUND_IN_PROGRESS"
  | "LEASE_LOST";

/**
 * Customer-chosen reschedule out of a recovery case. All-or-nothing: catalogue capacity, a worker hold
 * claimed through the ledger CAS, and the booking compare-and-set from ASSIGNMENT_FAILED. The intent is
 * recorded on the case first, so a crash at any step is rolled back or completed by the sweeper.
 */
export async function rescheduleFromException(args: {
  bookingId: string;
  customerUid: string;
  date: string;
  windowStart: string;
}): Promise<{ ok: true; booking: any } | { ok: false; code: RescheduleFailure; options?: RecoveryOption[] }> {
  const fx: any = await FulfilmentException.findOne({ bookingId: args.bookingId, customerUid: args.customerUid, isActive: true }).lean();
  if (!fx) return { ok: false, code: "NO_ACTIVE_CASE" };
  const booking: any = await Booking.findOne({ bookingId: args.bookingId, customerUid: args.customerUid }).lean();
  if (!booking || booking.status !== "ASSIGNMENT_FAILED") return { ok: false, code: "BOOKING_NOT_RECOVERABLE" };
  const pay: any = await Payment.findOne({ bookingId: args.bookingId, status: "CAPTURED" }).select("refundStatus").lean();
  if (pay && !["NONE", "FAILED", undefined, null].includes(pay.refundStatus)) return { ok: false, code: "REFUND_IN_PROGRESS" };

  const options = await getRecoveryOptions(args.bookingId);
  const choice = options.find((o) => o.date === args.date && o.windowStart === args.windowStart);
  if (!choice) return { ok: false, code: "OPTION_UNAVAILABLE", options };

  // Read the booking's version as late as possible (CDE-012, review #4): writes during the slow options
  // computation (e.g. the society-pass link) must not fail the reschedule; only a sweeper takeover should.
  const fresh: any = await Booking.findOne({ bookingId: args.bookingId, customerUid: args.customerUid }).select("status updatedAt availabilitySlotId").lean();
  if (!fresh || fresh.status !== "ASSIGNMENT_FAILED") return { ok: false, code: "BOOKING_NOT_RECOVERABLE" };

  const now = new Date();
  const token = randomBytes(8).toString("hex");
  const locked = await FulfilmentException.findOneAndUpdate(
    {
      _id: fx._id,
      isActive: true,
      status: { $in: ["OPEN", "ESCALATED"] },
      $or: [{ lockedUntil: null }, { lockedUntil: { $lt: now } }],
    },
    {
      $set: {
        status: "RESCHEDULING",
        lockedUntil: new Date(now.getTime() + RESCHEDULE_LEASE_MS),
        leaseToken: token,
        pendingReschedule: {
          date: choice.date,
          windowStart: choice.windowStart,
          windowEnd: choice.windowEnd,
          catalogSlotId: choice.catalogSlotId,
          catalogIncremented: false,
          oldCatalogSlotId: fresh.availabilitySlotId ?? null,
          oldCatalogReleased: false,
          resumeStatus: fx.status,
          startedAt: now,
        },
      },
      $push: { events: event("RESCHEDULE_STARTED", `${choice.date} ${choice.windowStart}`) },
    },
    { returnDocument: "after" },
  ).lean();
  if (!locked) return { ok: false, code: "RESCHEDULE_IN_PROGRESS" };

  // 1. Catalogue capacity (same guard as the booking flow).
  const slot = await AvailabilitySlot.findOneAndUpdate(
    { _id: choice.catalogSlotId, isActive: true, $expr: { $lt: ["$bookedCount", "$capacity"] } },
    { $inc: { bookedCount: 1 } },
    { returnDocument: "after" },
  );
  if (!slot) {
    await abortReschedule(locked, "catalogue slot filled");
    return { ok: false, code: "OPTION_UNAVAILABLE", options: await getRecoveryOptions(args.bookingId) };
  }
  await FulfilmentException.updateOne({ _id: fx._id }, { $set: { "pendingReschedule.catalogIncremented": true } });

  // 2. A worker for the new window (ledger CAS; confirmed on success).
  const duration = timeStringToMinutes(choice.windowEnd) - timeStringToMinutes(choice.windowStart);
  const claim = await rescheduleSlotReservation(args.bookingId, choice.date, choice.windowStart, duration, booking.serviceAreaId);
  if (!claim.success) {
    await abortReschedule(locked, "no worker free any more");
    return { ok: false, code: "OPTION_UNAVAILABLE", options: await getRecoveryOptions(args.bookingId) };
  }
  const newReservationId: string = claim.reservation.reservationId;
  await FulfilmentException.updateOne({ _id: fx._id, leaseToken: token }, { $set: { "pendingReschedule.newReservationId": newReservationId } });

  // Fence: renew the lease right before touching the booking. If the sweeper took over (this request
  // stalled past its lease and was rolled back), stop here; the booking is never moved without a hold.
  const renewed = await FulfilmentException.findOneAndUpdate(
    { _id: fx._id, status: "RESCHEDULING", leaseToken: token },
    { $set: { lockedUntil: new Date(Date.now() + RESCHEDULE_LEASE_MS) } },
    { returnDocument: "after" },
  ).lean();
  if (!renewed) {
    await releaseSlotReservation(newReservationId, "RECOVERY_RESCHEDULE_LEASE_LOST").catch(() => undefined);
    return { ok: false, code: "LEASE_LOST" };
  }

  // 3. The booking itself, only from the state the customer saw.
  const updated: any = await Booking.findOneAndUpdate(
    // Version fence (CDE-011, review #3): the booking must be exactly as read at the start. A sweeper that
    // takes this reschedule over bumps the booking's version first, so a stalled request can never land.
    { bookingId: args.bookingId, customerUid: args.customerUid, status: "ASSIGNMENT_FAILED", updatedAt: fresh.updatedAt },
    {
      $set: {
        status: "CONFIRMED",
        scheduledDate: choice.date,
        scheduledWindowStart: choice.windowStart,
        scheduledWindowEnd: choice.windowEnd,
        originalScheduledWindowEnd: choice.windowEnd,
        totalExtensionMinutes: 0,
        extensions: [],
        availabilitySlotId: choice.catalogSlotId,
        assignedPartner: null,
        rescheduledAt: new Date(),
      },
      $inc: { rescheduleCount: 1 },
    },
    { returnDocument: "after" },
  ).lean();
  if (!updated) {
    // Release only the hold this request created; another path may hold its own for this booking.
    await releaseSlotReservation(newReservationId, "RECOVERY_RESCHEDULE_ROLLBACK").catch(() => undefined);
    await abortReschedule(locked, "booking changed concurrently (refund, cancel or retry)");
    return { ok: false, code: "BOOKING_CHANGED" };
  }

  // Defence in depth: if something released the new hold mid-flight, re-secure the booking's new time
  // (the lapse detector reopens a case if even that fails).
  const stillLive = await WorkerSlotReservation.findOne({ reservationId: newReservationId, status: "CONFIRMED" }).lean();
  if (!stillLive) {
    await confirmOrReclaimSlotReservation(updated.bookingId, scheduleOf(updated, null)).catch(() => undefined);
  }

  await completeReschedule(locked, updated);
  return { ok: true, booking: updated };
}

async function releaseCatalogOnce(fxId: any, flagPath: "catalogIncremented" | "oldCatalogReleased", slotId: string | null, expect: boolean) {
  if (!slotId || !mongoose.isValidObjectId(slotId)) return;
  const flipped = await FulfilmentException.updateOne(
    { _id: fxId, [`pendingReschedule.${flagPath}`]: expect },
    { $set: { [`pendingReschedule.${flagPath}`]: !expect } },
  );
  if (flipped.modifiedCount === 1) {
    await AvailabilitySlot.updateOne({ _id: slotId, bookedCount: { $gt: 0 } }, { $inc: { bookedCount: -1 } });
  }
}

async function abortReschedule(fx: any, why: string): Promise<void> {
  const pr = fx.pendingReschedule;
  await releaseCatalogOnce(fx._id, "catalogIncremented", pr?.catalogSlotId ?? null, true);
  await FulfilmentException.updateOne(
    { _id: fx._id, status: "RESCHEDULING", ...(fx.leaseToken ? { leaseToken: fx.leaseToken } : {}) },
    {
      $set: { status: pr?.resumeStatus === "ESCALATED" ? "ESCALATED" : "OPEN", lockedUntil: null, leaseToken: null, pendingReschedule: null },
      $push: { events: event("RESCHEDULE_ABORTED", why) },
    },
  );
}

async function completeReschedule(fx: any, updated: any): Promise<void> {
  const pr = fx.pendingReschedule;
  // The old catalogue seat is given back exactly once (unless the customer re-picked the same slot).
  if (pr?.oldCatalogSlotId && String(pr.oldCatalogSlotId) !== String(pr.catalogSlotId)) {
    await releaseCatalogOnce(fx._id, "oldCatalogReleased", String(pr.oldCatalogSlotId), false);
  }
  await resolveCase(fx, "RESCHEDULED", "customer", `moved to ${updated.scheduledDate} ${updated.scheduledWindowStart}`);
  const { syncSocietyPassOnReschedule } = await import("./society-pass.js");
  const { autoAssignPartner } = await import("./partner-assignment.js");
  await syncSocietyPassOnReschedule(updated).catch(() => undefined);
  autoAssignPartner(updated.bookingId).catch(() => undefined);
  await dispatchLifecycleNotification({
    type: "BOOKING_CONFIRMED",
    recipientUid: updated.customerUid,
    bookingId: updated.bookingId,
    idSuffix: `fx-${fx.exceptionId}-rescheduled`,
    customTitle: "Your visit is rescheduled",
    customBody: `Your visit is now on ${prettyDate(updated.scheduledDate)} at ${updated.scheduledWindowStart}. We're assigning a specialist.`,
  });
}

async function resolveCase(fx: any, resolution: "RESCHEDULED" | "FULFILLED" | "REFUNDED" | "CANCELLED", by: string, detail: string) {
  await FulfilmentException.updateOne(
    { _id: fx._id, isActive: true },
    {
      $set: { status: "RESOLVED", isActive: false, resolution, resolvedAt: new Date(), resolvedBy: by, lockedUntil: null, leaseToken: null, pendingReschedule: null },
      $push: { events: event(`RESOLVED_${resolution}`, detail) },
    },
  );
}

// ─── Sweeper ─────────────────────────────────────────────────────────────────

/** Finishes or rolls back a reschedule whose lease expired (process crash mid-way). */
async function recoverInterruptedReschedule(staleFx: any, booking: any): Promise<void> {
  // Take the lease over (fencing token) so the stalled request can no longer move the booking.
  const now = new Date();
  const fx: any = await FulfilmentException.findOneAndUpdate(
    { _id: staleFx._id, status: "RESCHEDULING", $or: [{ lockedUntil: null }, { lockedUntil: { $lt: now } }] },
    { $set: { leaseToken: `sweeper-${randomBytes(6).toString("hex")}`, lockedUntil: new Date(now.getTime() + RESCHEDULE_LEASE_MS) } },
    { returnDocument: "after" },
  ).lean();
  if (!fx) return; // the request renewed its lease in time, or another sweeper took over
  // Fence the stalled request out: bump the booking's version (its write requires the version it read).
  await Booking.updateOne({ bookingId: fx.bookingId, status: "ASSIGNMENT_FAILED" }, { $set: { status: "ASSIGNMENT_FAILED" } });
  booking = (await Booking.findOne({ bookingId: fx.bookingId }).lean()) ?? booking;
  const pr = fx.pendingReschedule;
  if (!pr) {
    await FulfilmentException.updateOne({ _id: fx._id, status: "RESCHEDULING" }, { $set: { status: "OPEN", lockedUntil: null } });
    return;
  }
  const landed = booking && booking.status !== "ASSIGNMENT_FAILED" && booking.scheduledDate === pr.date && booking.scheduledWindowStart === pr.windowStart;
  if (landed) {
    await completeReschedule(fx, booking);
    return;
  }
  // Never reached the booking: give back the new worker hold and catalogue seat, reopen the case.
  await WorkerSlotReservation.updateMany(
    pr.newReservationId
      ? { reservationId: pr.newReservationId, status: { $in: ["HELD", "CONFIRMED"] } }
      : // crashed before recording it: only holds of this booking/window created by this attempt
        { bookingId: fx.bookingId, date: pr.date, windowStart: pr.windowStart, status: { $in: ["HELD", "CONFIRMED"] }, createdAt: { $gte: pr.startedAt } },
    { $set: { status: "RELEASED", releasedAt: new Date(), releaseReason: "RECOVERY_RESCHEDULE_INTERRUPTED" } },
  );
  await abortReschedule(fx, "interrupted; rolled back by sweeper");
}

/** Brings one active case in line with booking truth. Idempotent. */
export async function reconcileFulfilmentException(fx: any, now = new Date()): Promise<void> {
  const booking: any = await Booking.findOne({ bookingId: fx.bookingId }).lean();
  if (!booking) return;

  if (fx.status === "RESCHEDULING") {
    if (fx.lockedUntil && new Date(fx.lockedUntil) > now) return; // in flight
    await recoverInterruptedReschedule(fx, booking);
    return;
  }

  if (FULFILLED_STATUSES.includes(booking.status)) return resolveCase(fx, "FULFILLED", "system", `booking ${booking.status}`);
  if (booking.status === "REFUNDED") return resolveCase(fx, "REFUNDED", "system", "booking REFUNDED");
  if (booking.status === "REFUND_PENDING") {
    // Close only once the gateway has accepted the refund; a REQUESTED/FAILED refund can still fail, and the
    // customer must keep their options (and the escalation clock) until it is real (CDE-011, review #7).
    const pay: any = await Payment.findOne({ bookingId: fx.bookingId, status: { $in: ["CAPTURED", "REFUNDED"] } }).select("refundStatus refundId").lean();
    if (pay && (pay.refundStatus === "COMPLETED" || (pay.refundStatus === "PROCESSING" && pay.refundId))) {
      return resolveCase(fx, "REFUNDED", "system", `refund ${pay.refundStatus}`);
    }
  }
  if (booking.status === "CANCELLED") return resolveCase(fx, "CANCELLED", "system", "booking cancelled");

  if (booking.status === "CONFIRMED") {
    if (!fx.bookingMarkedAt) {
      await markBookingUnfulfillable(fx); // crashed between opening and marking
    } else {
      // The customer left ASSIGNMENT_FAILED another way (retry dispatch / generic reschedule).
      const live = await WorkerSlotReservation.findOne({
        bookingId: fx.bookingId,
        date: booking.scheduledDate,
        windowStart: booking.scheduledWindowStart,
        status: "CONFIRMED",
      }).lean();
      if (live) {
        const moved = booking.scheduledDate !== fx.original.date || booking.scheduledWindowStart !== fx.original.windowStart;
        return resolveCase(fx, moved ? "RESCHEDULED" : "FULFILLED", "system", "booking holds a confirmed worker slot");
      }
      // Dispatch owns the booking now; reacquire capacity for its CURRENT time without disturbing it.
      if (!isWindowStartPast(booking.scheduledDate, booking.scheduledWindowStart, now)) {
        await confirmOrReclaimSlotReservation(fx.bookingId, scheduleOf(booking, null)).catch(() => undefined);
      }
    }
  }

  if (!fx.customerNotifiedAt) await notifyCustomerOpened(fx);

  if (fx.status === "OPEN" && new Date(fx.deadlineAt) <= now) {
    const escalated = await FulfilmentException.findOneAndUpdate(
      { _id: fx._id, status: "OPEN" },
      { $set: { status: "ESCALATED", escalatedAt: now }, $push: { events: event("ESCALATED", "deadline passed without a resolution") } },
      { returnDocument: "after" },
    ).lean();
    if (escalated) {
      if (fx.paymentId) {
        await Payment.updateOne(
          { _id: fx.paymentId },
          { $set: { reconciliationNotes: `ESCALATED ${fx.reason}: booking ${fx.bookingId} (case ${fx.exceptionId}) still unresolved; customer has not rescheduled or taken a refund. Requires admin triage.` } },
        ).catch(() => undefined);
      }
      await notifyEscalated(escalated);
    }
  } else if (fx.status === "ESCALATED" && !fx.escalationNotifiedAt) {
    await notifyEscalated(fx); // the earlier attempt failed: retry (deterministic id → at most one notice)
  }
}

/**
 * Paid, confirmed bookings whose worker hold lapsed without a case (e.g. a crash inside settlement).
 * Pages through every candidate with an _id cursor (bounded per sweep), so healthy bookings at the
 * front can never starve a lapsed one behind them.
 */
export async function detectLapsedPaidHolds(now = new Date(), maxPages = 20): Promise<number> {
  const today = indiaClock(now).dateKey;
  const earliestDate = new Date(Date.parse(`${today}T00:00:00Z`) - LAPSE_LOOKBACK_DAYS * 86400000).toISOString().slice(0, 10);
  let opened = 0;
  let after: any = lapseCursor;
  let exhausted = false;
  for (let page = 0; page < maxPages; page++) {
    const candidates: any[] = await Booking.find({
      status: "CONFIRMED",
      paymentStatus: { $in: ["PAID", "PASS_COVERED", "WAIVED"] },
      "assignedPartner.partnerUid": null,
      scheduledDate: { $gte: earliestDate },
      updatedAt: { $lt: new Date(now.getTime() - LAPSE_DETECTION_GRACE_MS) },
      ...(after ? { _id: { $gt: after } } : {}),
    })
      .sort({ _id: 1 })
      .select("_id bookingId customerUid serviceAreaId scheduledDate scheduledWindowStart scheduledWindowEnd paymentId")
      .limit(SWEEP_BATCH)
      .lean();
    if (candidates.length === 0) {
      exhausted = true;
      break;
    }
    after = candidates[candidates.length - 1]._id;

    const ids = candidates.map((b) => b.bookingId);
    const [liveHolds, had, active] = await Promise.all([
      WorkerSlotReservation.find({
        bookingId: { $in: ids },
        $or: [{ status: "CONFIRMED" }, { status: "HELD", heldUntil: { $gt: now } }],
      })
        .select("bookingId date windowStart")
        .lean(),
      WorkerSlotReservation.distinct("bookingId", { bookingId: { $in: ids } }),
      FulfilmentException.distinct("bookingId", { bookingId: { $in: ids }, isActive: true }),
    ]);
    // Healthy only when a live hold sits at the booking's CURRENT time.
    const when = new Map(candidates.map((b) => [b.bookingId, `${b.scheduledDate} ${b.scheduledWindowStart}`]));
    const liveSet = new Set((liveHolds as any[]).filter((h) => when.get(h.bookingId) === `${h.date} ${h.windowStart}`).map((h) => h.bookingId));
    const hadSet = new Set(had.map(String));
    const activeSet = new Set(active.map(String));
    for (const b of candidates) {
      // Only bookings that were sold with a worker hold; instant/on-demand bookings never had one.
      if (liveSet.has(b.bookingId) || !hadSet.has(b.bookingId) || activeSet.has(b.bookingId)) continue;
      const r = await securePaidBookingSlot(b, b.paymentId ?? null).catch(() => null);
      if (r?.outcome === "EXCEPTION_OPENED") opened += 1;
    }
    if (candidates.length < SWEEP_BATCH) {
      exhausted = true;
      break;
    }
  }
  // Resume where this sweep stopped, so a large healthy backlog can never hide a lapsed booking.
  lapseCursor = exhausted ? null : after;
  return opened;
}

async function notifyEscalated(fx: any): Promise<void> {
  const notif = await dispatchLifecycleNotification({
    type: "SYSTEM",
    recipientUid: fx.customerUid,
    bookingId: fx.bookingId,
    idSuffix: `fx-${fx.exceptionId}-escalated`,
    customTitle: "We're here to help with your booking",
    customBody: "Our support team has been alerted and will contact you. You can still pick a new time or request a full refund in the app.",
    data: { kind: "FULFILMENT_EXCEPTION", exceptionId: fx.exceptionId, action: "RECOVERY" },
  });
  if (notif) await FulfilmentException.updateOne({ _id: fx._id, escalationNotifiedAt: null }, { $set: { escalationNotifiedAt: new Date() } });
}

export async function runFulfilmentRecoverySweep(now = new Date()): Promise<{ detected: number; reconciled: number }> {
  // Invariant first: no worker may hold two overlapping live holds (crash between confirm write and check).
  await repairOverlappingHolds(indiaClock(now).dateKey).catch((err) => console.warn("[fulfilment-recovery] overlap repair failed:", (err as Error)?.message));
  const detected = await detectLapsedPaidHolds(now);
  // Least recently swept first: escalated cases stay active, and must never starve newer ones.
  const cases: any[] = await FulfilmentException.find({ isActive: true, status: { $in: ACTIVE_CASE_STATUSES } })
    .sort({ lastSweptAt: 1, deadlineAt: 1 })
    .limit(SWEEP_BATCH)
    .lean();
  if (cases.length) {
    await FulfilmentException.updateMany({ _id: { $in: cases.map((c) => c._id) } }, { $set: { lastSweptAt: now } });
  }
  let reconciled = 0;
  for (const fx of cases) {
    try {
      await reconcileFulfilmentException(fx, now);
      reconciled += 1;
    } catch (err) {
      console.warn(`[fulfilment-recovery] case ${fx.exceptionId} not reconciled this cycle:`, (err as Error)?.message);
    }
  }
  return { detected, reconciled };
}

let sweepTimer: NodeJS.Timeout | null = null;
let sweeping = false;

export function startFulfilmentRecoverySweeper(intervalMs = 30_000): void {
  if (sweepTimer) return;
  const tick = () => {
    if (sweeping) return;
    sweeping = true;
    runFulfilmentRecoverySweep()
      .catch((err) => console.warn("[fulfilment-recovery] sweep failed:", (err as Error)?.message))
      .finally(() => {
        sweeping = false;
      });
  };
  tick();
  sweepTimer = setInterval(tick, intervalMs);
  sweepTimer.unref?.();
}

export function stopFulfilmentRecoverySweeper(): void {
  if (sweepTimer) clearInterval(sweepTimer);
  sweepTimer = null;
}

/** Customer/admin view of a case, with live options and the actions that are actually available. */
export async function getRecoveryView(bookingId: string) {
  const fx: any = await FulfilmentException.findOne({ bookingId }).sort({ createdAt: -1 }).lean();
  if (!fx) return null;
  const booking: any = await Booking.findOne({ bookingId }).select("status paymentStatus").lean();
  const payment: any = await Payment.findOne({ bookingId, status: "CAPTURED" }).select("refundStatus amountPaise").lean();
  const recoverable = fx.isActive && booking?.status === "ASSIGNMENT_FAILED";
  const refundRetryable = fx.isActive && ["ASSIGNMENT_FAILED", "REFUND_PENDING"].includes(booking?.status);
  return {
    exceptionId: fx.exceptionId,
    bookingId,
    status: fx.status,
    reason: fx.reason,
    resolution: fx.resolution,
    original: fx.original,
    deadlineAt: fx.deadlineAt,
    bookingStatus: booking?.status ?? null,
    options: recoverable ? await getRecoveryOptions(bookingId) : [],
    actions: {
      reschedule: recoverable && fx.status !== "RESCHEDULING" && ["NONE", "FAILED", undefined, null].includes(payment?.refundStatus),
      // The existing refund route decides eligibility; this only mirrors its preconditions.
      refund: refundRetryable && Boolean(payment) && ["NONE", "FAILED", undefined, null].includes(payment?.refundStatus),
      refundAmountPaise: payment?.amountPaise ?? null,
      retryDispatch: recoverable,
    },
    events: fx.events,
  };
}

export async function listFulfilmentExceptions(filter: { active?: boolean; status?: string } = {}) {
  const q: Record<string, unknown> = {};
  if (filter.active !== undefined) q["isActive"] = filter.active;
  if (filter.status) q["status"] = filter.status;
  return FulfilmentException.find(q).sort({ isActive: -1, deadlineAt: 1 }).limit(200).lean();
}
