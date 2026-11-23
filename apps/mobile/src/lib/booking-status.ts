import type { BookingStatus } from "@zoassist/shared";

/**
 * Customer-facing presentation of booking statuses and schedules.
 * Display only: the server remains the authority on every status transition.
 */

export const IST_OFFSET_MS = 330 * 60 * 1000; // India: UTC+05:30, no DST

/** Today's calendar date string in IST (YYYY-MM-DD), independent of local host/device timezone. */
export function getTodayISTDateString(now: Date = new Date()): string {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  return ist.toISOString().slice(0, 10);
}

/** Extracts calendar date YYYY-MM-DD from an ISO string, date-only string or timestamp without day shift. */
export function normalizeDateString(rawDate?: string | null | undefined): string | null {
  if (!rawDate || typeof rawDate !== "string") return null;
  const trimmed = rawDate.trim();
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed);
  return (m && m[1]) ? m[1] : null;
}

/** Checks whether a scheduled calendar date is strictly prior to today in IST. */
export function isPastDate(rawDate?: string | null | undefined, now: Date = new Date()): boolean {
  const d = normalizeDateString(rawDate);
  if (!d) return false;
  const todayIST = getTodayISTDateString(now);
  return d < todayIST;
}

export interface BookingStatusInfo {
  label: string;
  bg: string;
  text: string;
}

export type PresentationBookingStatus =
  | BookingStatus
  | "SERVICE_MISSED"
  | "SERVICE_INCOMPLETE"
  | "EXPIRED";

export interface SchedulableBooking {
  status: string;
  paymentStatus?: string | null | undefined;
  scheduledDate?: string | null | undefined;
  scheduledWindowStart?: string | null | undefined;
  scheduledWindowEnd?: string | null | undefined;
  [key: string]: any;
}

/** Terminal lifecycle statuses: finished visits that belong in Past tab unconditionally. */
export const TERMINAL_STATUSES: ReadonlySet<string> = new Set<string>([
  "COMPLETED",
  "CANCELLED",
  "REFUNDED",
]);

/** Active in-visit statuses: started or checked in at doorstep. */
export const ACTIVE_SERVICE_STATUSES: ReadonlySet<string> = new Set<string>([
  "IN_PROGRESS",
  "PARTNER_ARRIVED",
  "PARTNER_EN_ROUTE",
]);

/** Unstarted lifecycle statuses that can expire if scheduled date passes. */
export const UNSTARTED_EXPIRABLE_STATUSES: ReadonlySet<string> = new Set<string>([
  "PENDING_PAYMENT",
  "CONFIRMED",
  "PARTNER_ASSIGNED",
  "ASSIGNMENT_FAILED",
]);

/**
 * Detects stale unfinished bookings:
 * Bookings whose scheduled service date is in the past (yesterday or older),
 * but whose service was started (IN_PROGRESS, PARTNER_ARRIVED, PARTNER_EN_ROUTE) and never completed.
 * Must be shown in Past tab with "Service Incomplete" status, no green LIVE badge, and support resolution.
 */
export function isStaleUnfinishedBooking(
  booking?: { status: string; scheduledDate?: string | null | undefined; [key: string]: any } | null,
  now: Date = new Date(),
): boolean {
  if (!booking || !booking.status) return false;
  if (!ACTIVE_SERVICE_STATUSES.has(booking.status)) return false;
  return isPastDate(booking.scheduledDate, now);
}

/**
 * Detects unstarted expired bookings:
 * Bookings scheduled for yesterday or older that were never started.
 * Completed, cancelled, refunded, or active visits in progress are NOT expired.
 */
export function isBookingExpired(
  booking?: { status: string; scheduledDate?: string | null | undefined; [key: string]: any } | null,
  now: Date = new Date(),
): boolean {
  if (!booking || !booking.status) return false;
  if (!UNSTARTED_EXPIRABLE_STATUSES.has(booking.status)) return false;
  return isPastDate(booking.scheduledDate, now);
}

/**
 * Detects whether a booking is genuinely active for live tracking, radar maps, and floating bottom bar.
 * A booking scheduled for yesterday or older is NEVER live.
 */
export function isLiveActiveBooking(
  booking?: { status: string; scheduledDate?: string | null | undefined; [key: string]: any } | null,
  now: Date = new Date(),
): boolean {
  if (!booking || !booking.status) return false;
  const isCandidateStatus =
    ACTIVE_SERVICE_STATUSES.has(booking.status) ||
    booking.status === "PARTNER_ASSIGNED" ||
    booking.status === "CONFIRMED";
  if (!isCandidateStatus) return false;
  if (isPastDate(booking.scheduledDate, now)) return false;
  return true;
}

/**
 * Resolves customer presentation status.
 * Terminal statuses keep their authoritative names.
 * Past unfinished bookings show SERVICE_INCOMPLETE.
 * Past unstarted bookings show SERVICE_MISSED.
 */
export function resolveBookingPresentationStatus(
  bookingOrStatus: string | SchedulableBooking,
  now: Date = new Date(),
): PresentationBookingStatus | string {
  if (typeof bookingOrStatus === "string") {
    if (bookingOrStatus === "EXPIRED") return "SERVICE_MISSED";
    return bookingOrStatus;
  }
  if (TERMINAL_STATUSES.has(bookingOrStatus.status)) {
    return bookingOrStatus.status;
  }
  if (isStaleUnfinishedBooking(bookingOrStatus, now)) {
    return "SERVICE_INCOMPLETE";
  }
  if (isBookingExpired(bookingOrStatus, now)) {
    return "SERVICE_MISSED";
  }
  return bookingOrStatus.status;
}

const STATUS_INFO: Record<PresentationBookingStatus, BookingStatusInfo> = {
  PENDING_PAYMENT: { bg: "#FEF9C3", text: "#854D0E", label: "Payment Pending" },
  CONFIRMED: { bg: "#DCFCE7", text: "#166534", label: "Confirmed" },
  PARTNER_ASSIGNED: { bg: "#E0E7FF", text: "#3730A3", label: "Specialist Assigned" },
  PARTNER_EN_ROUTE: { bg: "#FEF3C7", text: "#B45309", label: "On The Way" },
  PARTNER_ARRIVED: { bg: "#EDE9FE", text: "#6B21A8", label: "Arrived at Doorstep" },
  IN_PROGRESS: { bg: "#DBEAFE", text: "#1E40AF", label: "In Progress" },
  COMPLETED: { bg: "#F1F5F9", text: "#334155", label: "Completed" },
  CANCELLED: { bg: "#FEE2E2", text: "#991B1B", label: "Cancelled" },
  ASSIGNMENT_FAILED: { bg: "#FFEDD5", text: "#9A3412", label: "No Specialist Found" },
  REFUND_PENDING: { bg: "#FEF3C7", text: "#92400E", label: "Refund Processing" },
  REFUNDED: { bg: "#EDE9FE", text: "#4C1D95", label: "Refunded" },
  SERVICE_MISSED: { bg: "#F1F5F9", text: "#475569", label: "Service Missed" },
  SERVICE_INCOMPLETE: { bg: "#FEF3C7", text: "#92400E", label: "Service Incomplete" },
  EXPIRED: { bg: "#F1F5F9", text: "#475569", label: "Service Missed" },
};

export function getBookingStatusInfo(
  statusOrBooking: string | SchedulableBooking,
  now: Date = new Date(),
): BookingStatusInfo {
  if (typeof statusOrBooking !== "string") {
    if (TERMINAL_STATUSES.has(statusOrBooking.status)) {
      return (
        STATUS_INFO[statusOrBooking.status as PresentationBookingStatus] ?? {
          bg: "#F1F5F9",
          text: "#334155",
          label: humanizeStatus(statusOrBooking.status),
        }
      );
    }
    if (isStaleUnfinishedBooking(statusOrBooking, now)) {
      return STATUS_INFO.SERVICE_INCOMPLETE;
    }
    if (isBookingExpired(statusOrBooking, now)) {
      return STATUS_INFO.SERVICE_MISSED;
    }
    return (
      STATUS_INFO[statusOrBooking.status as PresentationBookingStatus] ?? {
        bg: "#F1F5F9",
        text: "#334155",
        label: humanizeStatus(statusOrBooking.status),
      }
    );
  }
  return (
    STATUS_INFO[statusOrBooking as PresentationBookingStatus] ?? {
      bg: "#F1F5F9",
      text: "#334155",
      label: humanizeStatus(statusOrBooking),
    }
  );
}

/** "WAITLISTED" -> "Waitlisted", "REFUND_PENDING" -> "Refund pending". */
export function humanizeStatus(status: string): string {
  const words = status.toLowerCase().split("_").filter(Boolean);
  if (words.length === 0) return "Unknown";
  return [words[0]!.charAt(0).toUpperCase() + words[0]!.slice(1), ...words.slice(1)].join(" ");
}

/** Bookings that still need something to happen: payment, a visit, or a resolution. */
const UPCOMING_STATUSES: ReadonlySet<string> = new Set<BookingStatus>([
  "PENDING_PAYMENT",
  "CONFIRMED",
  "PARTNER_ASSIGNED",
  "PARTNER_EN_ROUTE",
  "PARTNER_ARRIVED",
  "IN_PROGRESS",
  "ASSIGNMENT_FAILED",
]);

/**
 * Authoritative Upcoming vs Past tab classifier:
 * 1. Terminal bookings (COMPLETED, CANCELLED, REFUNDED) are ALWAYS Past.
 * 2. Bookings whose scheduled calendar date is in the past (strictly before today in IST) are ALWAYS Past.
 * 3. Expired or stale unstarted bookings are ALWAYS Past.
 * 4. Stale unfinished bookings are ALWAYS Past.
 * 5. Bookings scheduled for today or future in active lifecycle states are Upcoming.
 * 6. Rescheduled bookings use their new confirmed service date.
 */
export function isUpcomingBooking(
  bookingOrStatus: string | SchedulableBooking,
  now: Date = new Date(),
): boolean {
  if (typeof bookingOrStatus === "string") {
    if (TERMINAL_STATUSES.has(bookingOrStatus)) return false;
    return UPCOMING_STATUSES.has(bookingOrStatus as BookingStatus);
  }

  const { status, scheduledDate } = bookingOrStatus;
  if (!status) return false;

  // 1. Terminal bookings are ALWAYS Past
  if (TERMINAL_STATUSES.has(status)) return false;

  // 2. Past-date bookings are ALWAYS Past, regardless of lifecycle status
  if (isPastDate(scheduledDate, now)) return false;

  // 3. Expired or unstarted bookings are Past
  if (isBookingExpired(bookingOrStatus, now)) return false;

  // 4. Stale unfinished bookings are Past
  if (isStaleUnfinishedBooking(bookingOrStatus, now)) return false;

  // 5. Today or future bookings in active/upcoming lifecycle states are Upcoming
  return UPCOMING_STATUSES.has(status as BookingStatus);
}

/** Sortable "YYYY-MM-DD HH:mm" key; unscheduled bookings sort last among upcoming. */
function scheduleKey(b: SchedulableBooking): string {
  return `${b.scheduledDate || "9999-12-31"} ${b.scheduledWindowStart || "99:99"}`;
}

/**
 * Splits bookings into upcoming (soonest first) and past (most recent first).
 * Does not mutate the input. Expired bookings are placed into past.
 */
export function partitionBookings<T extends SchedulableBooking>(
  bookings: readonly T[],
  now: Date = new Date(),
): { upcoming: T[]; past: T[] } {
  const upcoming: T[] = [];
  const past: T[] = [];
  for (const b of bookings) {
    (isUpcomingBooking(b, now) ? upcoming : past).push(b);
  }
  upcoming.sort((a, b) => scheduleKey(a).localeCompare(scheduleKey(b)));
  past.sort((a, b) => scheduleKey(b).localeCompare(scheduleKey(a)));
  return { upcoming, past };
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "14:30" -> "2:30 PM"; returns the input unchanged if it is not HH:mm. */
export function formatTime12h(hhmm?: string | null): string {
  if (!hhmm || typeof hhmm !== "string") return "";
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return hhmm;
  const h = Number(m[1]);
  if (h > 23) return hhmm;
  const suffix = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${m[2]} ${suffix}`;
}

/**
 * "2026-11-29", "10:00", "11:00" -> "Sun, 29 Nov · 10:00 AM – 11:00 AM".
 * The date is a calendar date (no time zone shift); malformed input is shown as given.
 */
export function formatBookingSchedule(
  date?: string | null,
  windowStart?: string | null,
  windowEnd?: string | null,
): string {
  if (!date) return "Schedule to be confirmed";
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  let dayLabel = date;
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (!Number.isNaN(d.getTime()) && d.getMonth() === Number(m[2]) - 1) {
      dayLabel = `${WEEKDAYS[d.getDay()]}, ${d.getDate()} ${MONTHS[d.getMonth()]}`;
    }
  }
  if (!windowStart) return dayLabel;
  const window = windowEnd
    ? `${formatTime12h(windowStart)} – ${formatTime12h(windowEnd)}`
    : formatTime12h(windowStart);
  return `${dayLabel} · ${window}`;
}
