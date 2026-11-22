import { Schema, model } from "mongoose";

/**
 * A paid booking that ZoAssist cannot fulfil as sold (CDE-007): the recovery case.
 *
 * At most one ACTIVE case per booking (unique partial index on bookingId where isActive). The booking
 * itself sits in the existing ASSIGNMENT_FAILED state while the case is open, which already lets the
 * customer reschedule, retry dispatch, or take the existing full refund. The case records what happened,
 * what the customer was told and when, any in-flight reschedule intent (for crash rollback), escalation,
 * and how it was resolved.
 */
export const FULFILMENT_EXCEPTION_STATUSES = [
  "OPEN", // customer notified, awaiting their choice
  "RESCHEDULING", // a customer reschedule is in flight (leased)
  "ESCALATED", // deadline passed with no resolution: support queue + customer re-notified
  "RESOLVED", // see resolution
] as const;
export type FulfilmentExceptionStatus = (typeof FULFILMENT_EXCEPTION_STATUSES)[number];

export const FULFILMENT_RESOLUTIONS = [
  "RESCHEDULED", // customer moved to a genuinely available window
  "FULFILLED", // a worker was assigned / the visit went ahead (e.g. retry dispatch)
  "REFUNDED", // existing refund flow started or completed
  "CANCELLED", // booking cancelled through the existing cancel flow
] as const;
export type FulfilmentResolution = (typeof FULFILMENT_RESOLUTIONS)[number];

const pendingRescheduleSchema = new Schema(
  {
    date: { type: String, required: true },
    windowStart: { type: String, required: true },
    windowEnd: { type: String, required: true },
    catalogSlotId: { type: String, default: null },
    catalogIncremented: { type: Boolean, default: false },
    /** The worker hold this reschedule created (so a rollback releases exactly it, nothing else). */
    newReservationId: { type: String, default: null },
    /** The catalogue seat the booking held before; given back exactly once when the move lands. */
    oldCatalogSlotId: { type: String, default: null },
    oldCatalogReleased: { type: Boolean, default: false },
    /** Case status to return to if the reschedule is aborted. */
    resumeStatus: { type: String, enum: ["OPEN", "ESCALATED"], default: "OPEN" },
    startedAt: { type: Date, required: true },
  },
  { _id: false },
);

const fulfilmentExceptionSchema = new Schema(
  {
    exceptionId: { type: String, required: true, unique: true },
    bookingId: { type: String, required: true, index: true },
    customerUid: { type: String, required: true, index: true },
    paymentId: { type: String, default: null },
    reason: { type: String, enum: ["SLOT_LOST", "WINDOW_PASSED"], required: true },
    original: {
      date: { type: String, required: true },
      windowStart: { type: String, required: true },
      windowEnd: { type: String, required: true },
      serviceAreaId: { type: String, required: true },
      partnerUid: { type: String, default: null },
    },
    status: { type: String, enum: FULFILMENT_EXCEPTION_STATUSES, default: "OPEN", index: true },
    /** true while OPEN / RESCHEDULING / ESCALATED; the unique partial index keys on it. */
    isActive: { type: Boolean, default: true },
    bookingMarkedAt: { type: Date, default: null },
    customerNotifiedAt: { type: Date, default: null },
    deadlineAt: { type: Date, required: true, index: true },
    escalatedAt: { type: Date, default: null },
    escalationNotifiedAt: { type: Date, default: null },
    lockedUntil: { type: Date, default: null },
    /** Fencing token of whoever holds the reschedule lease (request or sweeper takeover). */
    leaseToken: { type: String, default: null },
    /** Sweeper rotation: least recently swept first, so no case starves behind old escalations. */
    lastSweptAt: { type: Date, default: null },
    pendingReschedule: { type: pendingRescheduleSchema, default: null },
    resolution: { type: String, enum: FULFILMENT_RESOLUTIONS, default: null },
    resolvedAt: { type: Date, default: null },
    resolvedBy: { type: String, default: null },
    events: [
      {
        _id: false,
        at: { type: Date, required: true },
        type: { type: String, required: true },
        detail: { type: String, default: "" },
      },
    ],
  },
  { timestamps: true },
);

fulfilmentExceptionSchema.index(
  { bookingId: 1 },
  { unique: true, partialFilterExpression: { isActive: true }, name: "uniq_active_fulfilment_exception" },
);
fulfilmentExceptionSchema.index({ isActive: 1, status: 1, deadlineAt: 1 });

export const FulfilmentException = model("FulfilmentException", fulfilmentExceptionSchema);
