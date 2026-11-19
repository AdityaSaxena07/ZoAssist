/**
 * Server-side rules for admin interventions in the booking lifecycle.
 *
 * The admin "status override" previously accepted any status, which let an operator:
 *   - confirm a PENDING_PAYMENT booking (payment bypass),
 *   - mark a job IN_PROGRESS or COMPLETED without the worker's start/end OTP (and thereby make
 *     it payout-eligible),
 *   - resurrect COMPLETED / CANCELLED / REFUNDED bookings.
 *
 * Admins may now only move a booking along operational recovery paths. Start and completion stay
 * with the worker's OTP-verified flow; payment confirmation stays with the payment flow; assigning a
 * partner uses the assign / auto-assign endpoints; releasing one uses unassign.
 */

export type BookingStatus =
  | "PENDING_PAYMENT"
  | "CONFIRMED"
  | "PARTNER_ASSIGNED"
  | "PARTNER_EN_ROUTE"
  | "PARTNER_ARRIVED"
  | "IN_PROGRESS"
  | "COMPLETED"
  | "CANCELLED"
  | "ASSIGNMENT_FAILED"
  | "REFUND_PENDING"
  | "REFUNDED";

export const ADMIN_BOOKING_TRANSITIONS: Readonly<Record<BookingStatus, readonly BookingStatus[]>> = Object.freeze({
  PENDING_PAYMENT: ["CANCELLED"],
  CONFIRMED: ["CANCELLED"],
  ASSIGNMENT_FAILED: ["CONFIRMED", "CANCELLED"],
  PARTNER_ASSIGNED: ["PARTNER_EN_ROUTE", "CANCELLED"],
  PARTNER_EN_ROUTE: ["PARTNER_ARRIVED", "CANCELLED"],
  PARTNER_ARRIVED: ["CANCELLED"],
  IN_PROGRESS: ["CANCELLED"],
  COMPLETED: [],
  CANCELLED: [],
  REFUND_PENDING: [],
  REFUNDED: [],
});

/** Statuses from which a booking may be (re)dispatched to a specific partner. */
export const ADMIN_ASSIGNABLE_STATUSES: readonly BookingStatus[] = Object.freeze(["CONFIRMED", "ASSIGNMENT_FAILED"]);

/** Statuses from which the assigned partner may be released back to the dispatch queue. */
export const ADMIN_RELEASABLE_STATUSES: readonly BookingStatus[] = Object.freeze([
  "PARTNER_ASSIGNED",
  "PARTNER_EN_ROUTE",
  "PARTNER_ARRIVED",
]);

/** Transitions that require the operator to record why (they abort work already under way). */
export function adminTransitionRequiresNote(from: string, to: string): boolean {
  return to === "CANCELLED" && (from === "PARTNER_ARRIVED" || from === "IN_PROGRESS");
}

export function allowedAdminTransitions(status: string): readonly BookingStatus[] {
  return (ADMIN_BOOKING_TRANSITIONS as Record<string, readonly BookingStatus[]>)[status] ?? [];
}

export function isAllowedAdminTransition(from: string, to: string): boolean {
  return allowedAdminTransitions(from).includes(to as BookingStatus);
}

export type ActiveAssignmentStatus =
  | "OFFERED"
  | "ASSIGNED"
  | "ACCEPTED"
  | "EN_ROUTE"
  | "ARRIVED"
  | "IN_PROGRESS"
  | "COMPLETION_REQUESTED";

/** Assignment statuses that represent live work (anything a cancel/release/refund must close). */
export const ACTIVE_ASSIGNMENT_STATUSES: ActiveAssignmentStatus[] = [
  "OFFERED",
  "ASSIGNED",
  "ACCEPTED",
  "EN_ROUTE",
  "ARRIVED",
  "IN_PROGRESS",
  "COMPLETION_REQUESTED",
];
