import {
  getTodayISTDateString,
  isBookingExpired,
  resolveBookingPresentationStatus,
  getBookingStatusInfo,
  isUpcomingBooking,
  partitionBookings,
} from "../lib/booking-status";
import {
  bookingHeaderFor,
  isEndedBooking,
  bookingPollIntervalMs,
} from "../lib/customer-booking";

describe("Booking Date-Aware Status & Expired Booking Presentation (P1)", () => {
  // Fixed reference instant: 2026-11-23 14:30:00 IST (UTC: 2026-11-23T09:00:00.000Z)
  const FIXED_NOW = new Date("2026-11-23T09:00:00.000Z");
  const TODAY_IST = "2026-11-23";
  const YESTERDAY_IST = "2026-11-22";
  const TOMORROW_IST = "2026-11-24";
  const PAST_DATE = "2026-11-15";

  describe("IST Date formatting & midnight boundary", () => {
    it("returns correct IST calendar date string (UTC+05:30)", () => {
      expect(getTodayISTDateString(FIXED_NOW)).toBe(TODAY_IST);
    });

    it("correctly handles cross-midnight UTC vs IST shift", () => {
      // 2026-11-22 20:00:00 UTC = 2026-11-23 01:30:00 IST (Next day in India)
      const lateUtc = new Date("2026-11-22T20:00:00.000Z");
      expect(getTodayISTDateString(lateUtc)).toBe("2026-11-23");

      // 2026-11-23 01:00:00 UTC = 2026-11-23 06:30:00 IST (Same day in India)
      const earlyUtc = new Date("2026-11-23T01:00:00.000Z");
      expect(getTodayISTDateString(earlyUtc)).toBe("2026-11-23");
    });
  });

  describe("Expiry Boundary Rule 1: Scheduled for yesterday or earlier, not started/completed", () => {
    it("marks CONFIRMED booking from yesterday as expired / service missed", () => {
      const booking = {
        bookingId: "ZA-MWQK2NE",
        status: "CONFIRMED",
        scheduledDate: YESTERDAY_IST,
        scheduledWindowStart: "10:00",
        scheduledWindowEnd: "11:00",
      };

      expect(isBookingExpired(booking, FIXED_NOW)).toBe(true);
      expect(resolveBookingPresentationStatus(booking, FIXED_NOW)).toBe("SERVICE_MISSED");

      const info = getBookingStatusInfo(booking, FIXED_NOW);
      expect(info.label).toBe("Service Missed");
      expect(info.bg).toBe("#F1F5F9");
      expect(info.text).toBe("#475569");
    });

    it("marks PARTNER_ASSIGNED booking from past date as expired", () => {
      const booking = {
        bookingId: "ZA-ASSIGNED-PAST",
        status: "PARTNER_ASSIGNED",
        scheduledDate: PAST_DATE,
      };

      expect(isBookingExpired(booking, FIXED_NOW)).toBe(true);
      expect(resolveBookingPresentationStatus(booking, FIXED_NOW)).toBe("SERVICE_MISSED");
    });

    it("marks PENDING_PAYMENT booking from yesterday as expired", () => {
      const booking = {
        bookingId: "ZA-UNPAID-PAST",
        status: "PENDING_PAYMENT",
        scheduledDate: YESTERDAY_IST,
      };

      expect(isBookingExpired(booking, FIXED_NOW)).toBe(true);
      expect(resolveBookingPresentationStatus(booking, FIXED_NOW)).toBe("SERVICE_MISSED");
    });

    it("classifies past unfinished visits (PARTNER_EN_ROUTE, PARTNER_ARRIVED) as stale incomplete in Past tab", () => {
      const enRoute = {
        bookingId: "ZA-ENROUTE-PAST",
        status: "PARTNER_EN_ROUTE",
        scheduledDate: YESTERDAY_IST,
      };
      const arrived = {
        bookingId: "ZA-ARRIVED-PAST",
        status: "PARTNER_ARRIVED",
        scheduledDate: YESTERDAY_IST,
      };

      expect(isBookingExpired(enRoute, FIXED_NOW)).toBe(false);
      expect(resolveBookingPresentationStatus(enRoute, FIXED_NOW)).toBe("SERVICE_INCOMPLETE");
      expect(isUpcomingBooking(enRoute, FIXED_NOW)).toBe(false);

      expect(isBookingExpired(arrived, FIXED_NOW)).toBe(false);
      expect(resolveBookingPresentationStatus(arrived, FIXED_NOW)).toBe("SERVICE_INCOMPLETE");
      expect(isUpcomingBooking(arrived, FIXED_NOW)).toBe(false);
    });
  });

  describe("Expiry Boundary Rule 2: Today's booking whose start time passed is NOT expired", () => {
    it("keeps CONFIRMED booking scheduled for today active even if start time passed", () => {
      const booking = {
        bookingId: "ZA-TODAY-EARLY",
        status: "CONFIRMED",
        scheduledDate: TODAY_IST,
        scheduledWindowStart: "08:00",
        scheduledWindowEnd: "09:00",
      };

      expect(isBookingExpired(booking, FIXED_NOW)).toBe(false);
      expect(resolveBookingPresentationStatus(booking, FIXED_NOW)).toBe("CONFIRMED");
      expect(isUpcomingBooking(booking, FIXED_NOW)).toBe(true);

      const info = getBookingStatusInfo(booking, FIXED_NOW);
      expect(info.label).toBe("Confirmed");
      expect(info.bg).toBe("#DCFCE7");
    });
  });

  describe("Expiry Boundary Rule 3: IN_PROGRESS booking today is NOT expired; past IN_PROGRESS is moved to Past as Incomplete", () => {
    it("keeps IN_PROGRESS booking scheduled for today active in Upcoming tab", () => {
      const todayBooking = {
        bookingId: "ZA-INPROGRESS-TODAY",
        status: "IN_PROGRESS",
        scheduledDate: TODAY_IST,
        scheduledWindowStart: "10:00",
      };

      expect(isBookingExpired(todayBooking, FIXED_NOW)).toBe(false);
      expect(resolveBookingPresentationStatus(todayBooking, FIXED_NOW)).toBe("IN_PROGRESS");
      expect(isUpcomingBooking(todayBooking, FIXED_NOW)).toBe(true);

      const info = getBookingStatusInfo(todayBooking, FIXED_NOW);
      expect(info.label).toBe("In Progress");
      expect(info.bg).toBe("#DBEAFE");
    });

    it("classifies past IN_PROGRESS booking (like BK-DEMO-INPROGRESS-02 from 2026-11-18) into Past tab as Service Incomplete", () => {
      const pastBooking = {
        bookingId: "BK-DEMO-INPROGRESS-02",
        status: "IN_PROGRESS",
        scheduledDate: "2026-11-18",
        scheduledWindowStart: "10:00",
        scheduledWindowEnd: "12:00",
      };

      expect(isBookingExpired(pastBooking, FIXED_NOW)).toBe(false);
      expect(isUpcomingBooking(pastBooking, FIXED_NOW)).toBe(false);
      expect(resolveBookingPresentationStatus(pastBooking, FIXED_NOW)).toBe("SERVICE_INCOMPLETE");

      const info = getBookingStatusInfo(pastBooking, FIXED_NOW);
      expect(info.label).toBe("Service Incomplete");
      expect(info.bg).toBe("#FEF3C7");
      expect(info.text).toBe("#92400E");
    });
  });

  describe("Expiry Boundary Rule 4: Protected statuses must NEVER be overwritten by EXPIRED", () => {
    it("does not overwrite COMPLETED booking with expired status", () => {
      const booking = {
        bookingId: "ZA-COMPLETED",
        status: "COMPLETED",
        scheduledDate: YESTERDAY_IST,
      };

      expect(isBookingExpired(booking, FIXED_NOW)).toBe(false);
      expect(resolveBookingPresentationStatus(booking, FIXED_NOW)).toBe("COMPLETED");
      expect(getBookingStatusInfo(booking, FIXED_NOW).label).toBe("Completed");
    });

    it("does not overwrite CANCELLED booking with expired status", () => {
      const booking = {
        bookingId: "ZA-CANCELLED",
        status: "CANCELLED",
        scheduledDate: YESTERDAY_IST,
      };

      expect(isBookingExpired(booking, FIXED_NOW)).toBe(false);
      expect(resolveBookingPresentationStatus(booking, FIXED_NOW)).toBe("CANCELLED");
      expect(getBookingStatusInfo(booking, FIXED_NOW).label).toBe("Cancelled");
    });

    it("does not overwrite REFUNDED or REFUND_PENDING booking with expired status", () => {
      const refunded = {
        bookingId: "ZA-REFUNDED",
        status: "REFUNDED",
        scheduledDate: YESTERDAY_IST,
      };
      const pending = {
        bookingId: "ZA-REFUND-PENDING",
        status: "REFUND_PENDING",
        scheduledDate: YESTERDAY_IST,
      };

      expect(isBookingExpired(refunded, FIXED_NOW)).toBe(false);
      expect(resolveBookingPresentationStatus(refunded, FIXED_NOW)).toBe("REFUNDED");

      expect(isBookingExpired(pending, FIXED_NOW)).toBe(false);
      expect(resolveBookingPresentationStatus(pending, FIXED_NOW)).toBe("REFUND_PENDING");
    });
  });

  describe("Expiry Boundary Rule 5: Rescheduled bookings use the new confirmed service date", () => {
    it("evaluates rescheduled booking against the updated future date", () => {
      const booking = {
        bookingId: "ZA-RESCHEDULED",
        status: "CONFIRMED",
        scheduledDate: TOMORROW_IST,
        rescheduledFrom: YESTERDAY_IST,
      };

      expect(isBookingExpired(booking, FIXED_NOW)).toBe(false);
      expect(resolveBookingPresentationStatus(booking, FIXED_NOW)).toBe("CONFIRMED");
      expect(isUpcomingBooking(booking, FIXED_NOW)).toBe(true);
    });
  });

  describe("Expiry Boundary Rule 7: Missing/invalid dates fail safe", () => {
    it("fails safe when scheduledDate is null or undefined", () => {
      expect(isBookingExpired({ status: "CONFIRMED", scheduledDate: null }, FIXED_NOW)).toBe(false);
      expect(isBookingExpired({ status: "CONFIRMED", scheduledDate: undefined }, FIXED_NOW)).toBe(false);
    });

    it("fails safe when scheduledDate is empty or malformed", () => {
      expect(isBookingExpired({ status: "CONFIRMED", scheduledDate: "" }, FIXED_NOW)).toBe(false);
      expect(isBookingExpired({ status: "CONFIRMED", scheduledDate: "invalid-date" }, FIXED_NOW)).toBe(false);
      expect(isBookingExpired({ status: "CONFIRMED", scheduledDate: "2026/11/22" }, FIXED_NOW)).toBe(false);
    });
  });

  describe("Partitioning & Tab Separation", () => {
    it("partitions expired bookings into 'past' and keeps active upcoming bookings in 'upcoming'", () => {
      const bookings = [
        { id: "1", status: "CONFIRMED", scheduledDate: TOMORROW_IST, scheduledWindowStart: "10:00" },
        { id: "2-expired", status: "CONFIRMED", scheduledDate: YESTERDAY_IST, scheduledWindowStart: "10:00" },
        { id: "3", status: "IN_PROGRESS", scheduledDate: TODAY_IST, scheduledWindowStart: "08:00" },
        { id: "4-done", status: "COMPLETED", scheduledDate: YESTERDAY_IST, scheduledWindowStart: "09:00" },
        { id: "BK-DEMO-INPROGRESS-02", status: "IN_PROGRESS", scheduledDate: "2026-11-18", scheduledWindowStart: "10:00" },
      ];

      const { upcoming, past } = partitionBookings(bookings, FIXED_NOW);

      // Upcoming should only contain non-expired, today/future non-terminal bookings
      expect(upcoming.map((b) => b.id)).toEqual(["3", "1"]);
      // Past must contain completed, expired, and the 5-day-old in-progress demo booking
      expect(past.map((b) => b.id)).toContain("2-expired");
      expect(past.map((b) => b.id)).toContain("4-done");
      expect(past.map((b) => b.id)).toContain("BK-DEMO-INPROGRESS-02");
    });

    it("verifies the exact date-boundary policy for all dates as of 23 November 2026", () => {
      const datesToTest = [
        { id: "b-nov18", scheduledDate: "2026-11-18", status: "IN_PROGRESS", expectedTab: "past" },
        { id: "b-nov22", scheduledDate: "2026-11-22", status: "CONFIRMED", expectedTab: "past" },
        { id: "b-nov23", scheduledDate: "2026-11-23", status: "IN_PROGRESS", expectedTab: "upcoming" },
        { id: "b-nov23-done", scheduledDate: "2026-11-23", status: "COMPLETED", expectedTab: "past" },
        { id: "b-nov24", scheduledDate: "2026-11-24", status: "CONFIRMED", expectedTab: "upcoming" },
        { id: "b-nov30", scheduledDate: "2026-11-30", status: "CONFIRMED", expectedTab: "upcoming" },
        { id: "b-resched-future", scheduledDate: "2026-11-25", status: "CONFIRMED", rescheduledFrom: "2026-11-18", expectedTab: "upcoming" },
        { id: "b-resched-past", scheduledDate: "2026-11-20", status: "CONFIRMED", rescheduledFrom: "2026-11-15", expectedTab: "past" },
      ];

      const { upcoming, past } = partitionBookings(datesToTest, FIXED_NOW);

      for (const item of datesToTest) {
        if (item.expectedTab === "upcoming") {
          expect(upcoming.some((b) => b.id === item.id)).toBe(true);
          expect(past.some((b) => b.id === item.id)).toBe(false);
        } else {
          expect(past.some((b) => b.id === item.id)).toBe(true);
          expect(upcoming.some((b) => b.id === item.id)).toBe(false);
        }
      }
    });
  });

  describe("Customer Booking Details Header & Ended Check", () => {
    it("returns neutral 'Service Window Missed' header for expired booking", () => {
      const header = bookingHeaderFor(
        "CONFIRMED",
        "PAID",
        { scheduledDate: YESTERDAY_IST },
        FIXED_NOW,
      );

      expect(header.title).toBe("Service Window Missed");
      expect(header.badge).toBe("SERVICE MISSED");
      expect(header.tone).toBe("neutral");
      expect(header.icon).toBe("calendar-outline");
    });

    it("returns amber 'Service Incomplete' header for past unfinished booking (BK-DEMO-INPROGRESS-02)", () => {
      const header = bookingHeaderFor(
        "IN_PROGRESS",
        "PAID",
        { scheduledDate: "2026-11-18" },
        FIXED_NOW,
      );

      expect(header.title).toBe("Service Incomplete");
      expect(header.badge).toBe("NEEDS RESOLUTION");
      expect(header.tone).toBe("neutral");
      expect(header.icon).toBe("alert-circle-outline");
    });

    it("treats past unfinished booking as ended (stops tracking, live maps, OTPs)", () => {
      expect(isEndedBooking("IN_PROGRESS", { scheduledDate: "2026-11-18" }, FIXED_NOW)).toBe(true);
      expect(isEndedBooking("IN_PROGRESS", { scheduledDate: TODAY_IST }, FIXED_NOW)).toBe(false);
    });

    it("disables status polling for past unfinished bookings", () => {
      expect(bookingPollIntervalMs("IN_PROGRESS", { scheduledDate: "2026-11-18" }, FIXED_NOW)).toBe(false);
      expect(bookingPollIntervalMs("IN_PROGRESS", { scheduledDate: TODAY_IST }, FIXED_NOW)).toBe(10_000);
    });

    it("treats expired booking as ended (stops tracking, live maps, OTPs)", () => {
      expect(isEndedBooking("CONFIRMED", { scheduledDate: YESTERDAY_IST }, FIXED_NOW)).toBe(true);
      expect(isEndedBooking("CONFIRMED", { scheduledDate: TOMORROW_IST }, FIXED_NOW)).toBe(false);
    });

    it("disables status polling for expired bookings", () => {
      expect(bookingPollIntervalMs("CONFIRMED", { scheduledDate: YESTERDAY_IST }, FIXED_NOW)).toBe(false);
      expect(bookingPollIntervalMs("CONFIRMED", { scheduledDate: TOMORROW_IST }, FIXED_NOW)).toBe(30_000);
    });
  });
});
