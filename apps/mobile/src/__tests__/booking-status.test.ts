import {
  formatBookingSchedule,
  formatTime12h,
  getBookingStatusInfo,
  humanizeStatus,
  isUpcomingBooking,
  partitionBookings,
} from "../lib/booking-status";

describe("booking-status presentation helpers", () => {
  it("labels every backend booking status, including the two the list used to show raw", () => {
    expect(getBookingStatusInfo("ASSIGNMENT_FAILED").label).toBe("No Specialist Found");
    expect(getBookingStatusInfo("REFUND_PENDING").label).toBe("Refund Processing");
    expect(getBookingStatusInfo("PARTNER_EN_ROUTE").label).toBe("On The Way");
  });

  it("falls back to a readable label for unknown statuses", () => {
    expect(getBookingStatusInfo("SOMETHING_NEW").label).toBe("Something new");
    expect(humanizeStatus("WAITLISTED")).toBe("Waitlisted");
    expect(humanizeStatus("")).toBe("Unknown");
  });

  it("treats unresolved bookings as upcoming and finished ones as past", () => {
    for (const s of ["PENDING_PAYMENT", "CONFIRMED", "PARTNER_ASSIGNED", "PARTNER_EN_ROUTE", "PARTNER_ARRIVED", "IN_PROGRESS", "ASSIGNMENT_FAILED"]) {
      expect(isUpcomingBooking(s)).toBe(true);
    }
    for (const s of ["COMPLETED", "CANCELLED", "REFUND_PENDING", "REFUNDED"]) {
      expect(isUpcomingBooking(s)).toBe(false);
    }
  });

  it("sorts upcoming soonest first and past most recent first, without mutating input", () => {
    const input = [
      { id: "a", status: "CONFIRMED", scheduledDate: "2026-12-05", scheduledWindowStart: "09:00" },
      { id: "b", status: "COMPLETED", scheduledDate: "2026-10-01", scheduledWindowStart: "09:00" },
      { id: "c", status: "PENDING_PAYMENT", scheduledDate: "2026-11-29", scheduledWindowStart: "18:00" },
      { id: "d", status: "CANCELLED", scheduledDate: "2026-11-02", scheduledWindowStart: "10:00" },
      { id: "e", status: "CONFIRMED", scheduledDate: "2026-11-29", scheduledWindowStart: "08:00" },
      { id: "f", status: "CONFIRMED", scheduledDate: null, scheduledWindowStart: null },
    ];
    const snapshot = input.map((b) => b.id);
    const { upcoming, past } = partitionBookings(input);
    expect(upcoming.map((b) => b.id)).toEqual(["e", "c", "a", "f"]);
    expect(past.map((b) => b.id)).toEqual(["d", "b"]);
    expect(input.map((b) => b.id)).toEqual(snapshot);
  });

  it("formats 24-hour times as 12-hour times", () => {
    expect(formatTime12h("00:15")).toBe("12:15 AM");
    expect(formatTime12h("09:00")).toBe("9:00 AM");
    expect(formatTime12h("12:00")).toBe("12:00 PM");
    expect(formatTime12h("18:30")).toBe("6:30 PM");
    expect(formatTime12h("not-a-time")).toBe("not-a-time");
  });

  it("formats a schedule as weekday, date and time window", () => {
    expect(formatBookingSchedule("2026-11-29", "10:00", "11:00")).toBe("Sun, 29 Nov · 10:00 AM – 11:00 AM");
    expect(formatBookingSchedule("2026-11-29", "10:00", null)).toBe("Sun, 29 Nov · 10:00 AM");
    expect(formatBookingSchedule("2026-11-29")).toBe("Sun, 29 Nov");
    expect(formatBookingSchedule(null)).toBe("Schedule to be confirmed");
    expect(formatBookingSchedule("29/11/2026", "10:00", "11:00")).toBe("29/11/2026 · 10:00 AM – 11:00 AM");
    expect(formatBookingSchedule("2026-02-31")).toBe("2026-02-31");
  });
});
