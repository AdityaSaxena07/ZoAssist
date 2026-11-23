import { useEffect, useState } from "react";
import { AppState, type AppStateStatus } from "react-native";
import { humanizeStatus, isBookingExpired, isStaleUnfinishedBooking } from "./booking-status";

/**
 * Customer booking-details presentation. Display only: booking status, payment
 * status, ETA, worker rating and location all come from the server; nothing here
 * changes them or fills in a value the server did not send.
 */

export type HeaderTone = "pending" | "confirmed" | "active" | "done" | "ended" | "neutral";

export interface BookingHeader {
  title: string;
  badge: string;
  tone: HeaderTone;
  icon: string;
}

const HEADERS: Record<string, BookingHeader> = {
  PENDING_PAYMENT: { title: "Payment Pending", badge: "PAYMENT PENDING", tone: "pending", icon: "card-outline" },
  CONFIRMED: { title: "Booking Confirmed", badge: "CONFIRMED", tone: "confirmed", icon: "checkmark-sharp" },
  PARTNER_ASSIGNED: { title: "Specialist Assigned", badge: "SPECIALIST ASSIGNED", tone: "confirmed", icon: "person-outline" },
  PARTNER_EN_ROUTE: { title: "Specialist On The Way", badge: "ON THE WAY", tone: "active", icon: "bicycle-outline" },
  PARTNER_ARRIVED: { title: "Specialist Arrived", badge: "ARRIVED", tone: "active", icon: "location-outline" },
  IN_PROGRESS: { title: "Service In Progress", badge: "IN PROGRESS", tone: "active", icon: "construct-outline" },
  COMPLETED: { title: "Service Completed", badge: "COMPLETED", tone: "done", icon: "ribbon-outline" },
  CANCELLED: { title: "Booking Cancelled", badge: "CANCELLED", tone: "ended", icon: "close-outline" },
  ASSIGNMENT_FAILED: { title: "No Specialist Found", badge: "NO SPECIALIST", tone: "ended", icon: "alert-circle-outline" },
  REFUND_PENDING: { title: "Refund Processing", badge: "REFUND PROCESSING", tone: "ended", icon: "time-outline" },
  REFUNDED: { title: "Booking Refunded", badge: "REFUNDED", tone: "ended", icon: "return-down-back-outline" },
};

/** Header for any status; an unknown status is shown as itself, never as "confirmed". */
export function bookingHeaderFor(
  status: string,
  paymentStatus?: string,
  schedule?: { scheduledDate?: string | null; scheduledWindowStart?: string | null; scheduledWindowEnd?: string | null },
  now: Date = new Date(),
): BookingHeader {
  if (
    (schedule && isStaleUnfinishedBooking({ status, scheduledDate: schedule.scheduledDate }, now)) ||
    status === "SERVICE_INCOMPLETE"
  ) {
    return {
      title: "Service Incomplete",
      badge: "NEEDS RESOLUTION",
      tone: "neutral",
      icon: "alert-circle-outline",
    };
  }
  if (
    (schedule && isBookingExpired({ status, scheduledDate: schedule.scheduledDate }, now)) ||
    status === "SERVICE_MISSED" ||
    status === "EXPIRED"
  ) {
    return {
      title: "Service Window Missed",
      badge: "SERVICE MISSED",
      tone: "neutral",
      icon: "calendar-outline",
    };
  }
  if (status === "ASSIGNMENT_FAILED" && (paymentStatus === "PAID" || paymentStatus === "PASS_COVERED")) {
    return {
      title: "Payment received – please choose a new time",
      badge: "RESCHEDULE NEEDED",
      tone: "pending",
      icon: "calendar-outline",
    };
  }
  return (
    HEADERS[status] ?? { title: humanizeStatus(status), badge: humanizeStatus(status).toUpperCase(), tone: "neutral", icon: "information-circle-outline" }
  );
}

const ENDED = new Set(["CANCELLED", "ASSIGNMENT_FAILED", "REFUND_PENDING", "REFUNDED"]);

/** Bookings that will not have a visit: no tracking, OTP, extension or worker card. */
export function isEndedBooking(
  status: string,
  schedule?: { scheduledDate?: string | null },
  now: Date = new Date(),
): boolean {
  if (
    (schedule &&
      (isBookingExpired({ status, scheduledDate: schedule.scheduledDate }, now) ||
        isStaleUnfinishedBooking({ status, scheduledDate: schedule.scheduledDate }, now))) ||
    status === "SERVICE_MISSED" ||
    status === "SERVICE_INCOMPLETE" ||
    status === "EXPIRED"
  ) {
    return true;
  }
  return ENDED.has(status);
}

/**
 * How often to refresh the booking. Live phases every 10 s; waiting phases every
 * 30 s; finished bookings not at all. (Previously every 4 s from CONFIRMED on,
 * which can be hours before the visit.)
 */
export function bookingPollIntervalMs(
  status: string | undefined,
  schedule?: { scheduledDate?: string | null },
  now: Date = new Date(),
): number | false {
  if (!status) return false;
  if (
    (schedule && (isBookingExpired({ status, scheduledDate: schedule.scheduledDate }, now) || isStaleUnfinishedBooking({ status, scheduledDate: schedule.scheduledDate }, now))) ||
    status === "SERVICE_MISSED" ||
    status === "SERVICE_INCOMPLETE" ||
    status === "EXPIRED"
  ) {
    return false;
  }
  if (status === "PARTNER_EN_ROUTE" || status === "PARTNER_ARRIVED" || status === "IN_PROGRESS") return 10_000;
  if (status === "CONFIRMED" || status === "PARTNER_ASSIGNED" || status === "PENDING_PAYMENT") return 30_000;
  return false;
}

export interface PaymentSummary {
  label: string;
  note: string;
  tone: "due" | "paid" | "ended" | "neutral";
}

/** What the customer paid or owes, from the booking and payment statuses only. */
export function paymentSummaryFor(status: string, paymentStatus?: string | null): PaymentSummary {
  if (status === "PENDING_PAYMENT") {
    return { label: "Amount Due", note: "Payment pending. Complete payment to confirm this booking.", tone: "due" };
  }
  if (status === "REFUNDED" || paymentStatus === "REFUNDED") {
    return { label: "Amount Refunded", note: "Refunded to your original payment method.", tone: "ended" };
  }
  if (status === "REFUND_PENDING") {
    return {
      label: "Refund Processing",
      note: "Your refund has been requested. It is complete only once the payment gateway confirms it.",
      tone: "ended",
    };
  }
  switch (paymentStatus) {
    case "PAID":
      return status === "CANCELLED"
        ? { label: "Amount Paid (Booking Cancelled)", note: "Booking cancelled. Any refund will show here once it is processed.", tone: "ended" }
        : { label: "Amount Paid", note: "Paid online.", tone: "paid" };
    case "PASS_COVERED":
      return { label: "Covered by Visit Pack", note: "This visit was covered by your visit pack; no payment was charged.", tone: status === "CANCELLED" ? "ended" : "paid" };
    case "WAIVED":
      return { label: "Booking Amount (Not Charged)", note: "Test booking: no payment was taken.", tone: "neutral" };
    case "FAILED":
      return { label: "Payment Failed", note: "The payment did not go through, so nothing was charged.", tone: "ended" };
    default:
      return {
        label: status === "CANCELLED" ? "Order Amount (Cancelled)" : "Booking Amount",
        note: paymentStatus ? `Payment status: ${humanizeStatus(paymentStatus)}.` : "Payment status not available.",
        tone: status === "CANCELLED" ? "ended" : "neutral",
      };
  }
}

/** Server-sent ETA only; null when the server has none (never a guessed value). */
export function arrivalEtaText(minutes?: number | null): string | null {
  return typeof minutes === "number" && Number.isFinite(minutes) && minutes > 0 ? `About ${Math.round(minutes)} min` : null;
}

/** Worker rating only when the server sent one. */
export function workerRatingText(rating?: number | null): string | null {
  return typeof rating === "number" && Number.isFinite(rating) && rating > 0 ? String(Math.floor(rating * 100) / 100) : null;
}

/** Usable coordinates, or null (never a default city). */
export function validCoords(loc?: { latitude?: number | null; longitude?: number | null } | null): { lat: number; lng: number } | null {
  const lat = loc?.latitude;
  const lng = loc?.longitude;
  if (typeof lat !== "number" || typeof lng !== "number" || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if ((lat === 0 && lng === 0) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng };
}

/** "Updated 10:42 AM" from the time the server data was last received. */
export function lastUpdatedText(updatedAtMs: number): string | null {
  if (!updatedAtMs) return null;
  const d = new Date(updatedAtMs);
  const h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, "0");
  return `Updated ${h % 12 === 0 ? 12 : h % 12}:${m} ${h >= 12 ? "PM" : "AM"}`;
}

/** True while the app is in the foreground; polling should stop otherwise. */
export function useAppActive(): boolean {
  const [active, setActive] = useState(AppState.currentState !== "background" && AppState.currentState !== "inactive");
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s: AppStateStatus) => setActive(s === "active"));
    return () => sub?.remove?.();
  }, []);
  return active;
}
