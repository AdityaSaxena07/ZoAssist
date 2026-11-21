import { Booking } from "../models/Booking.js";
import { PartnerProfile, SupportTicket, Review } from "../models/Other.js";

export type AnalyticsTimeframe = "day" | "week" | "month" | "all";

export interface AnalyticsQueryOptions {
  timeframe?: AnalyticsTimeframe | undefined;
  serviceAreaId?: string | null | undefined;
  bookingIdPrefix?: string | undefined;
  startDate?: Date | undefined;
  endDate?: Date | undefined;
  includeTestBookings?: boolean | undefined;
}

export interface ProductMetrics {
  timeframe: AnalyticsTimeframe;
  serviceAreaId: string | null;
  periodStart: string | null;
  periodEnd: string;
  // Domain 5.9 (Part 26) Authoritative Metrics
  gmvPaise: number;
  netPlatformRevenuePaise: number;
  platformTakeRatePercentage: number;
  partnerUtilizationRatePercentage: number;
  dispatchFulfillmentRatePercentage: number;
  cancellationRatePercentage: number;
  disputeRatePercentage: number;
  // Underlying Raw Quantities for Auditability
  totalConfirmedBookings: number;
  completedBookings: number;
  cancelledBookings: number;
  disputedBookings: number;
  activeServiceHours: number;
  onlineShiftHours: number;
  totalDiscountPaise: number;
  totalPlatformCommissionPaise: number;
}

export interface AnalyticsSummary {
  day: ProductMetrics;
  week: ProductMetrics;
  month: ProductMetrics;
  all: ProductMetrics;
}

/**
 * Returns the start of the current day in IST (UTC+05:30)
 */
export function getStartOfIstDay(now = new Date()): Date {
  const IST_OFFSET_MS = 330 * 60 * 1000;
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  ist.setUTCHours(0, 0, 0, 0);
  return new Date(ist.getTime() - IST_OFFSET_MS);
}

/**
 * Returns the start of the current week in IST (Monday 00:00:00)
 */
export function getStartOfIstWeek(now = new Date()): Date {
  const IST_OFFSET_MS = 330 * 60 * 1000;
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  ist.setUTCHours(0, 0, 0, 0);
  // Sunday is 0, Monday is 1, etc.
  const day = ist.getUTCDay();
  const diffToMonday = day === 0 ? 6 : day - 1;
  ist.setUTCDate(ist.getUTCDate() - diffToMonday);
  return new Date(ist.getTime() - IST_OFFSET_MS);
}

/**
 * Returns the start of the current month in IST (1st of month 00:00:00)
 */
export function getStartOfIstMonth(now = new Date()): Date {
  const IST_OFFSET_MS = 330 * 60 * 1000;
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  ist.setUTCDate(1);
  ist.setUTCHours(0, 0, 0, 0);
  return new Date(ist.getTime() - IST_OFFSET_MS);
}

/**
 * Resolves the timeframe window into concrete period boundaries.
 */
export function resolveTimeframeBoundaries(
  timeframe: AnalyticsTimeframe = "all",
  now = new Date(),
): { periodStart: Date | null; periodEnd: Date } {
  const periodEnd = now;
  switch (timeframe) {
    case "day":
      return { periodStart: getStartOfIstDay(now), periodEnd };
    case "week":
      return { periodStart: getStartOfIstWeek(now), periodEnd };
    case "month":
      return { periodStart: getStartOfIstMonth(now), periodEnd };
    case "all":
    default:
      return { periodStart: null, periodEnd };
  }
}

/**
 * Computes authoritative Product Analytics & Operational Metrics (Master Spec Domain 5.9 / Part 26)
 */
export async function computeProductMetrics(options: AnalyticsQueryOptions = {}): Promise<ProductMetrics> {
  const timeframe = options.timeframe || "all";
  const now = options.endDate || new Date();
  const { periodStart, periodEnd } = options.startDate
    ? { periodStart: options.startDate, periodEnd: options.endDate || now }
    : resolveTimeframeBoundaries(timeframe, now);

  const baseFilter: Record<string, any> = {};
  if (!options.includeTestBookings) {
    baseFilter["isTestBooking"] = { $ne: true };
  }
  if (options.serviceAreaId) {
    baseFilter["serviceAreaId"] = options.serviceAreaId;
  }
  if (options.bookingIdPrefix) {
    baseFilter["bookingId"] = { $regex: new RegExp(`^${options.bookingIdPrefix}`) };
  }

  // Time boundary filter for general booking events
  const bookingTimeFilter: Record<string, any> = { ...baseFilter };
  if (periodStart) {
    bookingTimeFilter["createdAt"] = { $gte: periodStart, $lte: periodEnd };
  }

  // Time boundary filter for completed bookings
  const completedFilter: Record<string, any> = {
    ...baseFilter,
    status: "COMPLETED",
  };
  if (periodStart) {
    completedFilter["$or"] = [
      { completedAt: { $gte: periodStart, $lte: periodEnd } },
      { completedAt: null, createdAt: { $gte: periodStart, $lte: periodEnd } },
    ];
  }

  // 1. Fetch completed bookings to compute GMV, Net Platform Revenue & Service Hours
  const completedBookingsList = await Booking.find(completedFilter, {
    bookingId: 1,
    totalPaise: 1,
    discountPaise: 1,
    startedAt: 1,
    completedAt: 1,
    totalExtensionMinutes: 1,
  }).lean();

  const completedCount = completedBookingsList.length;

  // 1.1 Gross Merchandise Value (GMV): SUM(Booking.totalPaise WHERE status = 'COMPLETED')
  const gmvPaise = completedBookingsList.reduce((acc, b) => acc + (b.totalPaise || 0), 0);

  // 1.2 Net Platform Revenue: SUM((Booking.totalPaise * 0.20) - platformDiscountsPaise WHERE status = 'COMPLETED')
  const totalCommissionPaise = Math.round(gmvPaise * 0.2);
  const totalDiscountPaise = completedBookingsList.reduce((acc, b) => acc + (b.discountPaise || 0), 0);
  const netPlatformRevenuePaise = Math.max(0, totalCommissionPaise - totalDiscountPaise);

  // 1.3 Platform Take Rate: (Net Platform Revenue / GMV) * 100
  const platformTakeRatePercentage =
    gmvPaise > 0 ? Number(((netPlatformRevenuePaise / gmvPaise) * 100).toFixed(2)) : 0;

  // 1.4 Active Service Hours calculation
  let totalActiveMs = 0;
  for (const b of completedBookingsList) {
    if (b.startedAt && b.completedAt) {
      const diff = new Date(b.completedAt).getTime() - new Date(b.startedAt).getTime();
      totalActiveMs += Math.max(0, diff);
    } else {
      // Standard service duration fallback (60 minutes standard + extensions)
      const durationMins = 60 + (b.totalExtensionMinutes || 0);
      totalActiveMs += durationMins * 60 * 1000;
    }
  }
  const activeServiceHours = Number((totalActiveMs / (1000 * 60 * 60)).toFixed(2));

  // 2. Fetch all confirmed booking requests within period to calculate Dispatch Fulfillment & Cancellation rates
  const confirmedStatuses = [
    "CONFIRMED",
    "PARTNER_ASSIGNED",
    "PARTNER_EN_ROUTE",
    "PARTNER_ARRIVED",
    "IN_PROGRESS",
    "COMPLETED",
    "CANCELLED",
    "ASSIGNMENT_FAILED",
    "REFUND_PENDING",
    "REFUNDED",
  ] as const;

  const confirmedFilter: Record<string, any> = {
    ...bookingTimeFilter,
    status: { $in: confirmedStatuses },
  };

  const cancelledFilter: Record<string, any> = {
    ...bookingTimeFilter,
    status: { $in: ["CANCELLED", "REFUNDED"] },
  };

  const [totalConfirmedBookings, cancelledBookings] = await Promise.all([
    Booking.countDocuments(confirmedFilter as any),
    Booking.countDocuments(cancelledFilter as any),
  ]);

  // 2.1 Dispatch Fulfillment Rate: (Completed Bookings / Total Confirmed Booking Requests) * 100
  const dispatchFulfillmentRatePercentage =
    totalConfirmedBookings > 0
      ? Number(((completedCount / totalConfirmedBookings) * 100).toFixed(2))
      : 0;

  // 2.2 Cancellation Rate: (Cancelled Bookings / Total Confirmed Bookings) * 100
  const cancellationRatePercentage =
    totalConfirmedBookings > 0
      ? Number(((cancelledBookings / totalConfirmedBookings) * 100).toFixed(2))
      : 0;

  // 3. Dispute Rate: (Disputed Bookings / Completed Bookings) * 100
  let disputedBookingsCount = 0;
  if (completedCount > 0) {
    const completedBookingIds = completedBookingsList.map((b) => b.bookingId);

    const [disputeTickets, negativeReviews] = await Promise.all([
      SupportTicket.find({
        bookingId: { $in: completedBookingIds },
      }).distinct("bookingId"),
      Review.find({
        bookingId: { $in: completedBookingIds },
        $or: [{ rating: { $lte: 2 } }, { issueCategories: { $exists: true, $ne: [] } }],
      }).distinct("bookingId"),
    ]);

    const uniqueDisputedIds = new Set<string>([
      ...disputeTickets.map(String),
      ...negativeReviews.map(String),
    ]);

    disputedBookingsCount = uniqueDisputedIds.size;
  }

  const disputeRatePercentage =
    completedCount > 0
      ? Number(((disputedBookingsCount / completedCount) * 100).toFixed(2))
      : 0;

  // 4. Partner Utilization Rate: (Total Active Service Hours / Total Online Shift Hours) * 100
  // Calculate total online shift hours for active approved partners in the timeframe
  const partnerFilter: Record<string, any> = {
    verificationStatus: "APPROVED",
  };
  if (options.serviceAreaId) {
    partnerFilter["zones"] = options.serviceAreaId;
  }

  const approvedPartners = await PartnerProfile.find(partnerFilter as any, {
    uid: 1,
    isOnline: 1,
    dutyState: 1,
    lastOnlineAt: 1,
    createdAt: 1,
  }).lean();

  // Shift duration model per timeframe:
  // Standard full-day shift: 8 hours per online partner per active calendar day
  let shiftHoursPerPartner = 8;
  if (timeframe === "week") {
    shiftHoursPerPartner = 40; // 5 days x 8h
  } else if (timeframe === "month") {
    shiftHoursPerPartner = 160; // 20 days x 8h
  } else if (timeframe === "all") {
    shiftHoursPerPartner = 160;
  }

  // Count partners that were online/on-duty
  const activePartnersCount = approvedPartners.filter(
    (p) => p.isOnline || p.dutyState === "AVAILABLE" || p.dutyState === "BUSY",
  ).length;

  const onlineShiftHours = Number((activePartnersCount * shiftHoursPerPartner).toFixed(2));

  let partnerUtilizationRatePercentage = 0;
  if (onlineShiftHours > 0) {
    const rawRate = (activeServiceHours / onlineShiftHours) * 100;
    partnerUtilizationRatePercentage = Number(Math.min(100, Math.max(0, rawRate)).toFixed(2));
  }

  return {
    timeframe,
    serviceAreaId: options.serviceAreaId || null,
    periodStart: periodStart ? periodStart.toISOString() : null,
    periodEnd: periodEnd.toISOString(),
    gmvPaise,
    netPlatformRevenuePaise,
    platformTakeRatePercentage,
    partnerUtilizationRatePercentage,
    dispatchFulfillmentRatePercentage,
    cancellationRatePercentage,
    disputeRatePercentage,
    totalConfirmedBookings,
    completedBookings: completedCount,
    cancelledBookings,
    disputedBookings: disputedBookingsCount,
    activeServiceHours,
    onlineShiftHours,
    totalDiscountPaise,
    totalPlatformCommissionPaise: totalCommissionPaise,
  };
}

/**
 * Computes an executive summary across day, week, month, and all timeframes
 */
export async function computeAnalyticsSummary(
  serviceAreaId?: string | null | undefined,
  bookingIdPrefix?: string | undefined,
): Promise<AnalyticsSummary> {
  const [day, week, month, all] = await Promise.all([
    computeProductMetrics({ timeframe: "day", serviceAreaId, bookingIdPrefix }),
    computeProductMetrics({ timeframe: "week", serviceAreaId, bookingIdPrefix }),
    computeProductMetrics({ timeframe: "month", serviceAreaId, bookingIdPrefix }),
    computeProductMetrics({ timeframe: "all", serviceAreaId, bookingIdPrefix }),
  ]);

  return { day, week, month, all };
}
