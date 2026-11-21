/**
 * Partner active-job helpers. Display and flow only: the server owns every job
 * state transition, OTP check and timestamp.
 */

export type PartnerJobStatus = "ACCEPTED" | "EN_ROUTE" | "ARRIVED" | "IN_PROGRESS" | "COMPLETED";

/** Maps the server's booking or assignment status onto the partner app's job steps. */
export function toPartnerJobStatus(status?: string | null): PartnerJobStatus | null {
  switch (status) {
    case "ACCEPTED":
    case "ASSIGNED":
    case "PARTNER_ASSIGNED":
    case "CONFIRMED":
      return "ACCEPTED";
    case "EN_ROUTE":
    case "PARTNER_EN_ROUTE":
      return "EN_ROUTE";
    case "ARRIVED":
    case "PARTNER_ARRIVED":
      return "ARRIVED";
    case "IN_PROGRESS":
    case "COMPLETION_REQUESTED":
      return "IN_PROGRESS";
    case "COMPLETED":
      return "COMPLETED";
    default:
      return null;
  }
}

const ENDED_BOOKING_STATUSES = new Set(["CANCELLED", "REFUND_PENDING", "REFUNDED", "ASSIGNMENT_FAILED"]);
const ENDED_ASSIGNMENT_STATUSES = new Set(["CANCELLED", "REJECTED", "EXPIRED"]);

/**
 * Why this job is no longer the partner's to work, or null while it still is.
 * Covers customer cancellation and the assignment being withdrawn or reassigned.
 */
export function jobEndedReason(bookingStatus?: string | null, assignmentStatus?: string | null): string | null {
  if (bookingStatus && ENDED_BOOKING_STATUSES.has(bookingStatus)) {
    return "This booking was cancelled. You don't need to continue this visit.";
  }
  if (assignmentStatus && ENDED_ASSIGNMENT_STATUSES.has(assignmentStatus)) {
    return "This job is no longer assigned to you.";
  }
  return null;
}

/**
 * When accepting or declining an offer fails because the offer no longer exists
 * (expired 410, taken 409, withdrawn 404), returns what to tell the partner;
 * null for other errors, which the offer modal shows as usual.
 */
export function offerGoneMessage(status: number | undefined, action: "accept" | "reject", code?: string): string | null {
  if (status === 410) return "That offer expired before it could be accepted.";
  if (status === 409 && action === "accept") {
    if (code === "OFFER_TAKEN") return "Another specialist accepted this job first.";
    if (code === "ALREADY_ASSIGNED" || code === "PARTNER_ALREADY_BUSY") return "You already have an active job. Finish it before taking another.";
    if (code === "BOOKING_NOT_ACCEPTABLE") return "This booking was cancelled or changed, so it can't be accepted.";
  }
  if (status === 409) {
    return action === "accept"
      ? "That job is no longer available. It may have been taken by another specialist."
      : "That offer had already closed.";
  }
  if (status === 404) return "That offer is no longer available.";
  return null;
}

/**
 * Seconds of service so far, from the moment the service started. Recomputed from
 * the clock on each tick, so it stays right after backgrounding or reopening the
 * screen, unlike a counter that starts at zero.
 */
export function elapsedServiceSeconds(startedAtMs: number | null, nowMs: number): number {
  if (startedAtMs === null || !Number.isFinite(startedAtMs)) return 0;
  return Math.max(0, Math.floor((nowMs - startedAtMs) / 1000));
}

/**
 * Milliseconds to add to the phone's clock to get the server's clock, from a
 * response's `serverNow`. Zero when the server did not send one. Lets the service
 * timer stay correct on a phone whose clock is wrong.
 */
export function serverClockOffsetMs(serverNowIso: string | null | undefined, receivedAtMs: number): number {
  const serverNow = parseTimestamp(serverNowIso);
  return serverNow === null ? 0 : serverNow - receivedAtMs;
}

/** Parses an ISO timestamp; null when missing or invalid. */
export function parseTimestamp(iso?: string | null): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

/** "75" seconds -> "01:15"; hours shown once the visit passes 60 minutes. */
export function formatServiceTimer(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(sec).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}
