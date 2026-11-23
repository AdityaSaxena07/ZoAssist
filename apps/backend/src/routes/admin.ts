import { Router, type Request, type Response, type NextFunction } from "express";
import { timingSafeEqual, createHash } from "node:crypto";
import { isProduction, isExplicitDevOrTest, isTestModeEnabled } from "../lib/env-validator.js";
import { isRazorpayConfigured } from "../lib/razorpay.js";
import { executeGatewayRefund, recordGatewayRefund } from "../services/refund-execution.js";
import { connectMongo } from "../lib/mongodb.js";
import { getParam } from "../lib/params.js";
import {
  ServiceDefinition,
  ServiceCategory,
  TaskOption,
  AddOn,
  Bundle,
} from "../models/Catalogue.js";
import { ServiceArea } from "../models/ServiceArea.js";
import { AuditLog } from "../models/AuditLog.js";
import { Coupon, CouponRedemption, PromotionBanner } from "../models/Promotion.js";
import { PromotionalDeviceEligibility } from "../models/PromotionalDeviceEligibility.js";
import { DeviceSession } from "../models/DeviceSession.js";
import { reassignPromotionalDevice } from "../services/coupon-engine.js";
import { ServicePlan, Subscription } from "../models/Subscription.js";
import {
  SubscriptionLifecycleError,
  cancelSubscription,
  pauseSubscription,
  resumeSubscription,
  normalizeCancellationReason,
  type SubscriptionLifecycleAction,
} from "../services/subscription-lifecycle.js";
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { Assignment } from "../models/Assignment.js";
import { PartnerProfile, SupportTicket, Review, LocationSession } from "../models/Other.js";
import { PartnerKyc } from "../models/PartnerKyc.js";
import { PartnerPayout } from "../models/Payout.js";
import { UserProfile } from "../models/UserProfile.js";
import { SafetyIncident } from "../models/SafetyIncident.js";
import { Invoice } from "../models/Invoice.js";
import { CreditNote } from "../models/CreditNote.js";
import { generateInvoiceForBooking, renderInvoiceHtml } from "../services/invoice.js";
import { generateCreditNoteForRefund, renderCreditNoteHtml } from "../services/credit-note.js";
import { LifecycleRecoveryTask } from "../models/LifecycleRecoveryTask.js";
import { reconcileMarketplaceLifecycle, enqueueRecoveryTask } from "../services/lifecycle-reconciliation.js";
import { releaseSlotReservation } from "../services/worker-slots.js";
import { expireSocietyPass } from "../services/society-pass.js";
import { restorePassVisitOnce, releaseAvailabilitySlotCapacity } from "../services/pass-restoration.js";
import { revertCouponRedemption } from "../services/coupon-engine.js";
import { autoAssignPartner, getDispatchMetrics, isPaymentSettled } from "../services/partner-assignment.js";
import {
  SETTINGS_REGISTRY,
  SettingsConflictError,
  SettingsValidationError,
  getAllSettings,
  updateSettings,
} from "../services/platform-settings.js";
import { partnerReviewStats } from "../services/partner-metrics.js";
import {
  computeProductMetrics,
  computeAnalyticsSummary,
  type AnalyticsTimeframe,
} from "../services/analytics.js";
import { DemandPool, PoolCommitment } from "../models/DemandPool.js";
import { verifyBearerToken } from "../lib/firebase-admin.js";
import { invalidateSessionCache } from "../middleware/auth.js";
import { z } from "zod";
import { enforceAdminRoutePolicy } from "./admin-route-policy.js";
import { dispatchLifecycleNotification } from "../lib/notification-service.js";
import {
  ADMIN_ASSIGNABLE_STATUSES,
  ADMIN_RELEASABLE_STATUSES,
  ACTIVE_ASSIGNMENT_STATUSES,
  allowedAdminTransitions,
  isAllowedAdminTransition,
  adminTransitionRequiresNote,
} from "./admin-booking-transitions.js";
import { calculatePartnerJobEarnings } from "./partner.js";
import { generatePartnerPayouts, isPayableBooking } from "../services/partner-earnings.js";
import { maskAccountNumber, hasBankAccount } from "../lib/bank-crypto.js";
import mongoose from "mongoose";

const router = Router();

export const DEV_ADMIN_API_KEY_FALLBACK =
  "zoassist-dev-admin-api-key-do-not-use-in-production-min-32-chars";

/**
 * Timing-safe admin API key verification with production fail-closed security.
 */
export function verifyAdminApiKey(headerKey: string | string[] | undefined): boolean {
  if (typeof headerKey !== "string" || !headerKey) {
    return false;
  }

  const rawConfiguredKey = process.env["ADMIN_API_KEY"];
  const configuredKey = typeof rawConfiguredKey === "string" ? rawConfiguredKey.trim() : "";
  const prod = isProduction();
  const devOrTest = isExplicitDevOrTest();

  let targetKey: string | null = null;
  if (configuredKey.length >= 32) {
    targetKey = configuredKey;
  } else if (!prod && devOrTest) {
    targetKey = DEV_ADMIN_API_KEY_FALLBACK;
  } else {
    // In production or unrecognized env with missing/short key: reject all x-admin-key requests (fail-closed)
    return false;
  }

  const keyBuffer = Buffer.from(headerKey);
  const targetBuffer = Buffer.from(targetKey);

  if (keyBuffer.length !== targetBuffer.length) {
    return false;
  }

  return timingSafeEqual(keyBuffer, targetBuffer);
}

/**
 * Role-Based Access Control (RBAC) definitions matching Master Specification Part 5.2 (ZA-ADM-002)
 */
export type AdminRole =
  | "SUPER_ADMIN"
  | "OPERATIONS_MANAGER"
  | "DISPATCH_OPERATOR"
  | "CUSTOMER_SUPPORT"
  | "FINANCE"
  | "PARTNER_MANAGER"
  | "CATALOGUE_MANAGER"
  | "READONLY_ANALYST";

export type AdminPermission =
  | "admin:all"
  | "overview:read"
  | "catalogue:read"
  | "catalogue:write"
  | "service_areas:read"
  | "service_areas:write"
  | "promotions:read"
  | "promotions:write"
  | "subscriptions:read"
  | "subscriptions:write"
  | "demand_pools:read"
  | "demand_pools:write"
  | "support:read"
  | "support:write"
  | "finance:read"
  | "finance:refund"
  | "finance:payout"
  | "dispatch:read"
  | "dispatch:write"
  | "partners:read"
  | "partners:write"
  | "audit:read"
  | "settings:read"
  | "settings:write";

export const ADMIN_ROLE_PERMISSIONS: Record<AdminRole, AdminPermission[]> = {
  SUPER_ADMIN: ["admin:all"],
  OPERATIONS_MANAGER: [
    "overview:read",
    "dispatch:read",
    "dispatch:write",
    "partners:read",
    "partners:write",
    "service_areas:read",
    "service_areas:write",
    "support:read",
    "support:write",
    "audit:read",
    "finance:payout",
    "settings:read",
    "settings:write",
  ],
  DISPATCH_OPERATOR: [
    "overview:read",
    "dispatch:read",
    "dispatch:write",
    "partners:read",
    "service_areas:read",
  ],
  CUSTOMER_SUPPORT: [
    "overview:read",
    "support:read",
    "support:write",
    "partners:read",
    "dispatch:read",
  ],
  FINANCE: [
    "overview:read",
    "finance:read",
    "finance:refund",
    "finance:payout",
    "promotions:read",
    "subscriptions:read",
    "audit:read",
  ],
  PARTNER_MANAGER: [
    "overview:read",
    "partners:read",
    "partners:write",
    "service_areas:read",
    "support:read",
  ],
  CATALOGUE_MANAGER: [
    "overview:read",
    "catalogue:read",
    "catalogue:write",
    "service_areas:read",
    "promotions:read",
    "promotions:write",
    "subscriptions:read",
    "subscriptions:write",
    "settings:read",
  ],
  READONLY_ANALYST: [
    "overview:read",
    "catalogue:read",
    "service_areas:read",
    "promotions:read",
    "subscriptions:read",
    "demand_pools:read",
    "support:read",
    "finance:read",
    "dispatch:read",
    "partners:read",
    "audit:read",
    "settings:read",
  ],
};

export function hasAdminPermission(
  role: AdminRole | undefined,
  requiredPermission: AdminPermission,
): boolean {
  if (!role) return false;
  const permissions = ADMIN_ROLE_PERMISSIONS[role];
  if (!permissions) return false;
  if (permissions.includes("admin:all")) return true;
  return permissions.includes(requiredPermission);
}

/**
 * Checks whether candidateRole is a valid downgrade or identical to authoritativeRole.
 * A role downgrade is valid if every permission of candidateRole is covered by authoritativeRole.
 * SUPER_ADMIN has "admin:all", so any valid role is an allowed downgrade from SUPER_ADMIN.
 * Non-super admin can NEVER assume SUPER_ADMIN.
 */
export function isRoleDowngrade(
  authoritativeRole: AdminRole,
  candidateRole: AdminRole,
): boolean {
  if (authoritativeRole === candidateRole) return true;
  if (authoritativeRole === "SUPER_ADMIN") return true;
  if (candidateRole === "SUPER_ADMIN") return false;

  const authoritativePerms = ADMIN_ROLE_PERMISSIONS[authoritativeRole] || [];
  const candidatePerms = ADMIN_ROLE_PERMISSIONS[candidateRole] || [];

  return candidatePerms.every((perm) => authoritativePerms.includes(perm));
}

export function parseAdminRole(
  roleHeader: unknown,
  authoritativeRole?: AdminRole,
): AdminRole {
  const baseRole: AdminRole = authoritativeRole || "SUPER_ADMIN";

  if (typeof roleHeader === "string") {
    const normalized = roleHeader.trim().toUpperCase();
    if (normalized in ADMIN_ROLE_PERMISSIONS) {
      const candidate = normalized as AdminRole;
      if (isRoleDowngrade(baseRole, candidate)) {
        return candidate;
      }
      return baseRole;
    }
  }
  return baseRole;
}

/**
 * Admin authorization middleware:
 * Accepts valid Firebase token from an admin UID OR dev admin API key.
 * Resolves active role with least-privilege scoping via x-admin-role header.
 */
export interface AdminRequest extends Request {
  adminUser?: {
    uid: string;
    email?: string | undefined;
    role: AdminRole;
    permissions: AdminPermission[];
  };
}

export async function requireAdminAuth(
  req: AdminRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const adminKey = req.headers["x-admin-key"];

  // 1. If x-admin-key header is provided, strictly verify via timingSafeEqual
  if (adminKey !== undefined) {
    if (!verifyAdminApiKey(adminKey)) {
      res.status(401).json({ error: "Unauthorized. Invalid x-admin-key." });
      return;
    }

    const requestedRole = parseAdminRole(req.headers["x-admin-role"], "SUPER_ADMIN");
    req.adminUser = {
      uid: "admin-system",
      email: "admin@zoassist.com",
      role: requestedRole,
      permissions: ADMIN_ROLE_PERMISSIONS[requestedRole] || ["admin:all"],
    };
    next();
    return;
  }

  // 2. Otherwise authenticate via Firebase Bearer token
  try {
    const decoded = await verifyBearerToken(req);
    const adminUids = (process.env["ADMIN_UIDS"] ?? "")
      .split(",")
      .map((u) => u.trim())
      .filter(Boolean);

    if (!adminUids.includes(decoded.uid)) {
      res.status(403).json({ error: "Forbidden. Admin privileges required." });
      return;
    }

    // Authoritative role must come strictly from verified claims or assigned role record
    const tokenRoleRaw = (decoded as any).adminRole || (decoded as any).role;
    const authoritativeRole: AdminRole =
      tokenRoleRaw && tokenRoleRaw in ADMIN_ROLE_PERMISSIONS
        ? (tokenRoleRaw as AdminRole)
        : "SUPER_ADMIN";

    // If client supplied x-admin-role, verify it does not attempt privilege escalation
    if (req.headers["x-admin-role"]) {
      const requestedCandidate = String(req.headers["x-admin-role"]).trim().toUpperCase();
      if (requestedCandidate in ADMIN_ROLE_PERMISSIONS) {
        if (!isRoleDowngrade(authoritativeRole, requestedCandidate as AdminRole)) {
          res.status(403).json({
            error: `Forbidden. Role elevation rejected: '${authoritativeRole}' cannot elevate to '${requestedCandidate}'.`,
          });
          return;
        }
      }
    }

    const finalRole = parseAdminRole(req.headers["x-admin-role"], authoritativeRole);

    req.adminUser = {
      uid: decoded.uid,
      ...(decoded.email ? { email: decoded.email } : {}),
      role: finalRole,
      permissions: ADMIN_ROLE_PERMISSIONS[finalRole] || ["admin:all"],
    };
    next();
  } catch {
    res.status(401).json({ error: "Unauthorized. Admin token or valid x-admin-key required." });
  }
}

export function requireAdminPermission(permission: AdminPermission) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const adminReq = req as AdminRequest;
    const role = adminReq.adminUser?.role;
    if (!hasAdminPermission(role, permission)) {
      res.status(403).json({
        error: `Forbidden. Insufficient admin permissions for ${permission}.`,
        code: "INSUFFICIENT_ADMIN_PERMISSIONS",
        requiredPermission: permission,
        currentRole: role || null,
      });
      return;
    }
    next();
  };
}

router.use(requireAdminAuth as any);
// Fail-closed permission floor for every admin route (see admin-route-policy.ts).
router.use(enforceAdminRoutePolicy);

/** Start of the current calendar day in India (IST, UTC+05:30) — the marketplace's business day. */
function startOfIstDay(now = new Date()): Date {
  const IST_OFFSET_MS = 330 * 60 * 1000;
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  ist.setUTCHours(0, 0, 0, 0);
  return new Date(ist.getTime() - IST_OFFSET_MS);
}

function maskDocumentNumber(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  const tail = value.replace(/\s+/g, "").slice(-4);
  return `XXXX${tail}`;
}

// GET /v1/admin/me/permissions & /v1/admin/rbac/permissions — Introspect active admin identity & RBAC permissions (ZA-ADM-002)
function handleAdminPermissions(req: Request, res: Response): void {
  const adminReq = req as AdminRequest;
  const payload = {
    uid: adminReq.adminUser?.uid ?? "unknown",
    email: adminReq.adminUser?.email ?? null,
    role: adminReq.adminUser?.role ?? "SUPER_ADMIN",
    permissions: adminReq.adminUser?.permissions ?? ["admin:all"],
    roles: Object.keys(ADMIN_ROLE_PERMISSIONS),
  };
  res.json({
    ...payload,
    data: payload,
  });
}

router.get("/me/permissions", handleAdminPermissions);
router.get("/rbac/permissions", handleAdminPermissions);

async function overviewExtras() {
  const nonTest = { isTestBooking: { $ne: true } };
  const [totalPartners, pendingKyc, pendingPaymentBookings, confirmedBookings, waivedBookings, gbvRows, staleOffers] = await Promise.all([
    PartnerProfile.countDocuments({}),
    PartnerProfile.countDocuments({ verificationStatus: { $in: ["SUBMITTED", "UNDER_REVIEW", "ADDITIONAL_INFO_REQUIRED"] } }),
    Booking.countDocuments({ status: "PENDING_PAYMENT" }),
    Booking.countDocuments({ status: "CONFIRMED" }),
    Booking.countDocuments({ paymentStatus: "WAIVED" }),
    Booking.aggregate([{ $match: { ...nonTest, status: { $nin: ["PENDING_PAYMENT"] } } }, { $group: { _id: null, paise: { $sum: "$totalPaise" } } }]),
    // Offers whose 45 s window has passed but were never resolved by the sweeper.
    Assignment.countDocuments({ status: "OFFERED", assignmentExpiresAt: { $lte: new Date() } }),
  ]);
  return {
    totalPartnersCount: totalPartners,
    pendingKycCount: pendingKyc,
    pendingPaymentBookingsCount: pendingPaymentBookings,
    confirmedBookingsCount: confirmedBookings,
    waivedBookingsCount: waivedBookings,
    grossBookingValuePaise: gbvRows[0]?.paise ?? 0,
    staleOfferCount: staleOffers,
  };
}

// GET /v1/admin/overview — Operations Dashboard Summary & Telemetry (ZA-ADM-001)
router.get("/overview", requireAdminPermission("overview:read"), async (_req: Request, res: Response): Promise<void> => {
  await connectMongo();
  const todayStart = startOfIstDay();

  const [
    servicesCount,
    activeServicesCount,
    areasCount,
    logsCount,
    bookingsCount,
    newTodayBookingsCount,
    pendingPaymentsCount,
    activeBookingsCount,
    assignedBookingsCount,
    inProgressBookingsCount,
    completedBookingsCount,
    cancelledBookingsCount,
    unassignedBookingsCount,
    partnersCount,
    onlinePartnersCount,
    openTicketsCount,
    pendingRefundsCount,
  ] = await Promise.all([
    ServiceDefinition.countDocuments({}),
    ServiceDefinition.countDocuments({ isActive: true, isDraftOnly: false }),
    ServiceArea.countDocuments({}),
    AuditLog.countDocuments({}),
    Booking.countDocuments({}),
    Booking.countDocuments({ createdAt: { $gte: todayStart } }),
    Booking.countDocuments({ paymentStatus: "PENDING" }),
    Booking.countDocuments({
      status: { $in: ["CONFIRMED", "PARTNER_ASSIGNED", "PARTNER_EN_ROUTE", "PARTNER_ARRIVED", "IN_PROGRESS"] },
    }),
    Booking.countDocuments({ status: "PARTNER_ASSIGNED" }),
    Booking.countDocuments({ status: { $in: ["PARTNER_EN_ROUTE", "PARTNER_ARRIVED", "IN_PROGRESS"] } }),
    Booking.countDocuments({ status: "COMPLETED" }),
    Booking.countDocuments({ status: "CANCELLED" }),
    Booking.countDocuments({
      status: "CONFIRMED",
      $or: [
        { assignedPartner: null },
        { "assignedPartner.partnerUid": null },
        { "assignedPartner.partnerUid": { $exists: false } },
      ],
    }),
    PartnerProfile.countDocuments({ verificationStatus: "APPROVED" }),
    PartnerProfile.countDocuments({ verificationStatus: "APPROVED", isOnline: true }),
    SupportTicket.countDocuments({ status: { $in: ["OPEN", "IN_PROGRESS"] } }),
    Payment.countDocuments({ refundStatus: { $in: ["REQUESTED", "PROCESSING"] } }),
  ]);

  // Compute live available vs busy specialist distribution
  const busyPartnerUids = await Assignment.find({
    status: { $in: ["ACCEPTED", "EN_ROUTE", "ARRIVED", "IN_PROGRESS"] },
  }).distinct("partnerUid");

  const busyPartnersCount = await PartnerProfile.countDocuments({
    verificationStatus: "APPROVED",
    isOnline: true,
    uid: { $in: busyPartnerUids },
  });
  const availablePartnersCount = Math.max(0, onlinePartnersCount - busyPartnersCount);
  const offlinePartnersCount = await PartnerProfile.countDocuments({
    $or: [{ isOnline: false }, { isOnline: { $exists: false } }],
  });

  const [cashRevenueAgg, passRedeemedAgg, testBookingsAgg, refundAgg, areaBreakdownAgg, pendingPayoutsAgg] = await Promise.all([
    // 1. Actual Cash Collected (PAID only, excluding test bookings and waived amounts)
    Booking.aggregate([
      {
        $match: {
          status: { $in: ["CONFIRMED", "PARTNER_ASSIGNED", "PARTNER_EN_ROUTE", "PARTNER_ARRIVED", "IN_PROGRESS", "COMPLETED"] },
          isTestBooking: { $ne: true },
          paymentStatus: "PAID",
        },
      },
      { $group: { _id: null, total: { $sum: "$amountPaidPaise" } } },
    ]),

    // 2. Multi-Visit Pass Redemption Value (Reported separately)
    Booking.aggregate([
      {
        $match: {
          isTestBooking: { $ne: true },
          paymentStatus: "PASS_COVERED",
        },
      },
      { $group: { _id: null, total: { $sum: "$passAmountRedeemedPaise" } } },
    ]),

    // 3. Test Booking Value (Excluded from revenue, tracked separately)
    Booking.aggregate([
      {
        $match: {
          isTestBooking: true,
        },
      },
      { $group: { _id: null, total: { $sum: "$totalPaise" }, count: { $sum: 1 } } },
    ]),

    // 4. Processed Refunds (successful refunds only)
    Payment.aggregate([
      { $match: { status: "REFUNDED", refundAmountPaise: { $gt: 0 } } },
      { $group: { _id: null, total: { $sum: "$refundAmountPaise" }, count: { $sum: 1 } } },
    ]),

    // 5. Service Area Breakdown (Cash revenue only)
    Booking.aggregate([
      {
        $match: {
          isTestBooking: { $ne: true },
          paymentStatus: "PAID",
        },
      },
      { $group: { _id: "$serviceAreaId", bookingsCount: { $sum: 1 }, totalRevenuePaise: { $sum: "$amountPaidPaise" } } },
      { $sort: { bookingsCount: -1 } },
    ]),

    // 6. Pending Specialist Payouts
    PartnerPayout.aggregate([
      { $match: { status: "PENDING" } },
      { $group: { _id: null, totalPaise: { $sum: "$netPayoutPaise" }, count: { $sum: 1 } } },
    ]),
  ]);

  const totalCashCollectedPaise = cashRevenueAgg[0]?.total ?? 0;
  const passRedemptionValuePaise = passRedeemedAgg[0]?.total ?? 0;
  const testBookingValuePaise = testBookingsAgg[0]?.total ?? 0;
  const testBookingsCount = testBookingsAgg[0]?.count ?? 0;
  const totalRefundedPaise = refundAgg[0]?.total ?? 0;
  const refundsCount = refundAgg[0]?.count ?? 0;
  const netRevenuePaise = Math.max(0, totalCashCollectedPaise - totalRefundedPaise);
  const pendingPayoutsPaise = pendingPayoutsAgg[0]?.totalPaise ?? 0;
  const pendingPayoutsCount = pendingPayoutsAgg[0]?.count ?? 0;

  // Operational alerts (ZA-ADM-001)
  const operationalAlerts: string[] = [];
  if (unassignedBookingsCount > 0) {
    operationalAlerts.push(`${unassignedBookingsCount} confirmed booking(s) awaiting specialist assignment.`);
  }
  if (onlinePartnersCount === 0 && activeBookingsCount > 0) {
    operationalAlerts.push("Critical: Zero specialists currently online with active bookings in flight.");
  }
  if (openTicketsCount > 0) {
    operationalAlerts.push(`${openTicketsCount} customer support ticket(s) require operator attention.`);
  }
  if (pendingRefundsCount > 0) {
    operationalAlerts.push(`${pendingRefundsCount} customer refund(s) pending gateway settlement.`);
  }

  res.json({
    data: {
      servicesCount,
      activeServicesCount,
      areasCount,
      logsCount,
      bookingsCount,
      newTodayBookingsCount,
      pendingPaymentsCount,
      activeBookingsCount,
      assignedBookingsCount,
      inProgressBookingsCount,
      completedBookingsCount,
      cancelledBookingsCount,
      unassignedBookingsCount,
      partnersCount,
      onlinePartnersCount,
      availablePartnersCount,
      busyPartnersCount,
      offlinePartnersCount,
      totalRevenuePaise: totalCashCollectedPaise,
      totalRefundedPaise,
      refundsCount,
      netRevenuePaise,
      pendingRefundsCount,
      pendingPayoutsPaise,
      pendingPayoutsCount,
      passRedemptionValuePaise,
      testBookingValuePaise,
      testBookingsCount,
      openTicketsCount,
      ...(await overviewExtras()),
      todayStartsAt: todayStart.toISOString(),
      todayTimezone: "Asia/Kolkata",
      operationalAlerts,
      serviceAreaBreakdown: areaBreakdownAgg.map((a) => ({
        serviceAreaId: a._id || "unknown",
        bookingsCount: a.bookingsCount,
        totalRevenuePaise: a.totalRevenuePaise,
      })),
      timestamp: new Date().toISOString(),
    },
  });
});

// GET /v1/admin/analytics/metrics — Authoritative Product Analytics & Operational Metrics (Master Spec Domain 5.9 / Part 26)
router.get("/analytics/metrics", requireAdminPermission("overview:read"), async (req: Request, res: Response): Promise<void> => {
  await connectMongo();
  const { timeframe, serviceAreaId, bookingIdPrefix } = req.query as {
    timeframe?: string;
    serviceAreaId?: string;
    bookingIdPrefix?: string;
  };

  const validTimeframe = (["day", "week", "month", "all"].includes(timeframe || "")
    ? (timeframe as AnalyticsTimeframe)
    : "all");

  const metrics = await computeProductMetrics({
    timeframe: validTimeframe,
    serviceAreaId: serviceAreaId && serviceAreaId.trim() ? serviceAreaId.trim() : null,
    bookingIdPrefix: bookingIdPrefix && bookingIdPrefix.trim() ? bookingIdPrefix.trim() : undefined,
  });

  res.json({
    success: true,
    data: metrics,
  });
});

// GET /v1/admin/analytics/summary — Executive Analytics Summary across Day, Week, Month, and All Time (Domain 5.9)
router.get("/analytics/summary", requireAdminPermission("overview:read"), async (req: Request, res: Response): Promise<void> => {
  await connectMongo();
  const { serviceAreaId, bookingIdPrefix } = req.query as {
    serviceAreaId?: string;
    bookingIdPrefix?: string;
  };

  const summary = await computeAnalyticsSummary(
    serviceAreaId && serviceAreaId.trim() ? serviceAreaId.trim() : null,
    bookingIdPrefix && bookingIdPrefix.trim() ? bookingIdPrefix.trim() : undefined,
  );

  res.json({
    success: true,
    data: summary,
  });
});

// GET /v1/admin/dispatch/metrics — Live Dispatch Engine Metrics (Master Spec Domain 5.2 / Part 26)
router.get("/dispatch/metrics", requireAdminPermission("overview:read"), async (_req: Request, res: Response): Promise<void> => {
  await connectMongo();
  const metrics = await getDispatchMetrics();
  res.json({
    success: true,
    data: metrics,
  });
});

// GET /v1/admin/categories
router.get("/categories", async (_req: Request, res: Response): Promise<void> => {
  await connectMongo();
  const categories = await ServiceCategory.find({}).sort({ sortOrder: 1, displayName: 1 }).lean();
  res.json({
    data: categories.map((c) => ({
      ...c,
      id: c.slug,
    })),
  });
});

// GET /v1/admin/services
router.get("/services", async (req: Request, res: Response): Promise<void> => {
  await connectMongo();
  const { status, categoryId, search } = req.query as { status?: string; categoryId?: string; search?: string };

  const query: Record<string, unknown> = {};
  if (categoryId && categoryId !== "ALL") {
    query["categoryId"] = categoryId;
  }
  if (search && typeof search === "string" && search.trim().length > 0) {
    const term = search.trim();
    const safeRegex = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    query["$or"] = [{ name: safeRegex }, { slug: safeRegex }, { description: safeRegex }, { categoryId: safeRegex }];
  }

  const services = await ServiceDefinition.find(query).sort({ sortOrder: 1, name: 1 }).lean();
  const serviceIds = services.map((s) => s.slug);

  const [options, addOns, bookingStats] = await Promise.all([
    TaskOption.find({ serviceId: { $in: serviceIds } }).sort({ sortOrder: 1, name: 1 }).lean(),
    AddOn.find({ serviceId: { $in: serviceIds } }).sort({ name: 1 }).lean(),
    Booking.aggregate([
      { $unwind: "$items" },
      { $match: { "items.serviceId": { $in: serviceIds } } },
      {
        $group: {
          _id: "$items.serviceId",
          totalBookings: { $sum: 1 },
          activeBookings: {
            $sum: {
              $cond: [
                {
                  $in: [
                    "$status",
                    [
                      "PENDING_PAYMENT",
                      "CONFIRMED",
                      "PARTNER_ASSIGNED",
                      "PARTNER_EN_ROUTE",
                      "PARTNER_ARRIVED",
                      "IN_PROGRESS",
                    ],
                  ],
                },
                1,
                0,
              ],
            },
          },
        },
      },
    ]),
  ]);

  const statsMap = new Map<string, { totalBookings: number; activeBookings: number }>(
    bookingStats.map((b) => [String(b._id), { totalBookings: Number(b.totalBookings) || 0, activeBookings: Number(b.activeBookings) || 0 }])
  );

  let data = services.map((s) => {
    let opStatus = (s as any).operationalStatus;
    if (!opStatus) {
      if ((s as any).isRetired) opStatus = "RETIRED";
      else if (s.isActive && !s.isDraftOnly) opStatus = "ACTIVE";
      else if (s.isActive && s.isDraftOnly) opStatus = "DRAFT";
      else opStatus = "DRAFT";
    }

    const stats = statsMap.get(s.slug) || { totalBookings: 0, activeBookings: 0 };

    return {
      ...s,
      id: s.slug,
      operationalStatus: opStatus,
      isCustomerVisible: Boolean(s.isActive),
      isBookingAvailable: Boolean(s.isActive && !s.isDraftOnly && !(s as any).isRetired),
      totalBookingsCount: stats.totalBookings,
      activeBookingsCount: stats.activeBookings,
      taskOptions: options.filter((o) => o.serviceId === s.slug),
      addOns: addOns.filter((a) => a.serviceId === s.slug),
    };
  });

  if (status && status !== "ALL") {
    data = data.filter((s) => s.operationalStatus === status.toUpperCase());
  }

  res.json({ data });
});

// GET /v1/admin/services/:slug/impact
router.get("/services/:slug/impact", async (req: Request, res: Response): Promise<void> => {
  await connectMongo();
  const slug = getParam(req, "slug");
  const service = await ServiceDefinition.findOne({ slug }).lean();
  if (!service) {
    res.status(404).json({ error: "Service not found.", code: "SERVICE_NOT_FOUND" });
    return;
  }

  const activeStatuses = [
    "PENDING_PAYMENT",
    "CONFIRMED",
    "PARTNER_ASSIGNED",
    "PARTNER_EN_ROUTE",
    "PARTNER_ARRIVED",
    "IN_PROGRESS",
  ] as const;

  const [totalBookings, activeBookingsList] = await Promise.all([
    Booking.countDocuments({ "items.serviceId": slug }),
    Booking.find({ "items.serviceId": slug, status: { $in: activeStatuses as any } }, { bookingId: 1, status: 1 }).lean(),
  ]);

  res.json({
    data: {
      serviceSlug: slug,
      serviceName: service.name,
      totalBookings,
      historicalBookingsCount: totalBookings,
      activeBookings: activeBookingsList.length,
      activeBookingsCount: activeBookingsList.length,
      activeBookingIds: activeBookingsList.map((b) => b.bookingId),
      hasActiveBookings: activeBookingsList.length > 0,
      canSafelyRetire: true,
      canHardDelete: totalBookings === 0,
    },
  });
});

// POST /v1/admin/services
router.post("/services", async (req: Request & { adminUser?: any }, res: Response): Promise<void> => {
  await connectMongo();
  const {
    name,
    slug: rawSlug,
    categoryId,
    description = "",
    inclusions = [],
    exclusions = [],
    imageUrl = null,
    pricingModel = "FIXED_TASK",
    unitLabel = "task",
    badgeEmoji = "✨",
    scope = "",
    minUnits = 1,
    billingIncrementMinutes = 60,
    baseFeePaise = 0,
    durationMinutes = 60,
    sortOrder = 0,
    supplyInfo = "",
    cancellationPolicy = "",
    operationalStatus = "DRAFT",
  } = req.body;

  if (!name || typeof name !== "string" || !name.trim()) {
    res.status(400).json({ error: "Service name is required.", code: "INVALID_SERVICE_NAME" });
    return;
  }
  if (!categoryId || typeof categoryId !== "string" || !categoryId.trim()) {
    res.status(400).json({ error: "Category ID is required.", code: "INVALID_CATEGORY" });
    return;
  }

  const generatedSlug = (rawSlug && typeof rawSlug === "string" ? rawSlug.trim() : name.trim())
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  if (!generatedSlug) {
    res.status(400).json({ error: "Valid service slug could not be determined.", code: "INVALID_SLUG" });
    return;
  }

  const existing = await ServiceDefinition.findOne({ slug: generatedSlug }).lean();
  if (existing) {
    res.status(409).json({ error: `A service with slug "${generatedSlug}" already exists.`, code: "SLUG_EXISTS" });
    return;
  }

  const validStatus = ["DRAFT", "ACTIVE", "PAUSED", "UNAVAILABLE", "RETIRED"].includes(operationalStatus)
    ? operationalStatus
    : "DRAFT";

  const isLive = validStatus === "ACTIVE";
  const isRetired = validStatus === "RETIRED";

  const newService = await ServiceDefinition.create({
    slug: generatedSlug,
    categoryId: categoryId.trim(),
    name: name.trim(),
    description: typeof description === "string" ? description.trim() : "",
    inclusions: Array.isArray(inclusions) ? inclusions : [],
    exclusions: Array.isArray(exclusions) ? exclusions : [],
    imageUrl: typeof imageUrl === "string" ? imageUrl : null,
    pricingModel,
    unitLabel: typeof unitLabel === "string" ? unitLabel.trim() : "task",
    badgeEmoji: typeof badgeEmoji === "string" ? badgeEmoji : "✨",
    scope: typeof scope === "string" ? scope.trim() : "",
    minUnits: typeof minUnits === "number" && minUnits >= 1 ? minUnits : 1,
    billingIncrementMinutes: typeof billingIncrementMinutes === "number" ? billingIncrementMinutes : 60,
    baseFeePaise: typeof baseFeePaise === "number" && baseFeePaise >= 0 ? baseFeePaise : 0,
    durationMinutes: typeof durationMinutes === "number" && durationMinutes > 0 ? durationMinutes : 60,
    isActive: isLive || validStatus === "DRAFT" || validStatus === "PAUSED" || validStatus === "UNAVAILABLE",
    isDraftOnly: !isLive,
    operationalStatus: validStatus,
    isRetired,
    retiredAt: isRetired ? new Date() : null,
    sortOrder: typeof sortOrder === "number" ? sortOrder : 0,
    supplyInfo: typeof supplyInfo === "string" ? supplyInfo.trim() : "",
    cancellationPolicy: typeof cancellationPolicy === "string" ? cancellationPolicy.trim() : "",
  });

  await AuditLog.create({
    adminUid: req.adminUser?.uid ?? "unknown",
    adminEmail: req.adminUser?.email ?? null,
    action: "SERVICE_CREATED",
    entityType: "SERVICE",
    entityId: generatedSlug,
    after: newService.toObject(),
    ip: req.ip ? String(req.ip) : null,
  });

  res.status(201).json({
    data: {
      ...newService.toObject(),
      id: generatedSlug,
      operationalStatus: validStatus,
      isCustomerVisible: Boolean(newService.isActive),
      isBookingAvailable: Boolean(newService.isActive && !newService.isDraftOnly && !isRetired),
      totalBookingsCount: 0,
      activeBookingsCount: 0,
      taskOptions: [],
      addOns: [],
    },
  });
});

// POST /v1/admin/services/:slug/duplicate
router.post(
  "/services/:slug/duplicate",
  async (req: Request & { adminUser?: any }, res: Response): Promise<void> => {
    await connectMongo();
    const sourceSlug = getParam(req, "slug");
    const source = await ServiceDefinition.findOne({ slug: sourceSlug }).lean();
    if (!source) {
      res.status(404).json({ error: "Source service not found.", code: "SERVICE_NOT_FOUND" });
      return;
    }

    const requestedSlug = req.body.newSlug && typeof req.body.newSlug === "string"
      ? req.body.newSlug.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
      : "";
    const newName = req.body.newName && typeof req.body.newName === "string" && req.body.newName.trim()
      ? req.body.newName.trim()
      : `${source.name} (Copy)`;

    let targetSlug = requestedSlug;
    if (!targetSlug) {
      let candidate = `${sourceSlug}-copy`;
      let counter = 1;
      while (await ServiceDefinition.findOne({ slug: candidate }).lean()) {
        candidate = `${sourceSlug}-copy-${counter++}`;
      }
      targetSlug = candidate;
    } else {
      const exists = await ServiceDefinition.findOne({ slug: targetSlug }).lean();
      if (exists) {
        res.status(409).json({ error: `Service slug "${targetSlug}" already exists.`, code: "SLUG_EXISTS" });
        return;
      }
    }

    const { _id, createdAt, updatedAt, ...rest } = source;
    const duplicatedService = await ServiceDefinition.create({
      ...rest,
      slug: targetSlug,
      name: newName,
      isActive: true,
      isDraftOnly: true,
      operationalStatus: "DRAFT",
      isRetired: false,
      retiredAt: null,
      retiredReason: null,
    });

    const [sourceOptions, sourceAddOns] = await Promise.all([
      TaskOption.find({ serviceId: sourceSlug }).lean(),
      AddOn.find({ serviceId: sourceSlug }).lean(),
    ]);

    const clonedOptions = [];
    for (const opt of sourceOptions) {
      const { _id: optId, createdAt: c, updatedAt: u, ...optRest } = opt;
      const createdOpt = await TaskOption.create({
        ...optRest,
        serviceId: targetSlug,
      });
      clonedOptions.push(createdOpt.toObject());
    }

    const clonedAddOns = [];
    for (const add of sourceAddOns) {
      const { _id: addId, createdAt: c, updatedAt: u, ...addRest } = add;
      const createdAdd = await AddOn.create({
        ...addRest,
        serviceId: targetSlug,
      });
      clonedAddOns.push(createdAdd.toObject());
    }

    await AuditLog.create({
      adminUid: req.adminUser?.uid ?? "unknown",
      adminEmail: req.adminUser?.email ?? null,
      action: "SERVICE_CREATED",
      entityType: "SERVICE",
      entityId: targetSlug,
      details: { sourceSlug, optionsCloned: clonedOptions.length, addOnsCloned: clonedAddOns.length },
      after: duplicatedService.toObject(),
      ip: req.ip ? String(req.ip) : null,
    });

    res.status(201).json({
      data: {
        ...duplicatedService.toObject(),
        id: targetSlug,
        operationalStatus: "DRAFT",
        isCustomerVisible: true,
        isBookingAvailable: false,
        totalBookingsCount: 0,
        activeBookingsCount: 0,
        taskOptions: clonedOptions,
        addOns: clonedAddOns,
      },
    });
  },
);

// POST /v1/admin/services/:slug/status
router.post(
  "/services/:slug/status",
  async (req: Request & { adminUser?: any }, res: Response): Promise<void> => {
    await connectMongo();
    const slug = getParam(req, "slug");
    const before = await ServiceDefinition.findOne({ slug }).lean();
    if (!before) {
      res.status(404).json({ error: "Service not found.", code: "SERVICE_NOT_FOUND" });
      return;
    }

    const status = (req.body.status ?? req.body.operationalStatus) as string | undefined;
    const reason = req.body.reason as string | undefined;
    const allowed = ["DRAFT", "ACTIVE", "PAUSED", "UNAVAILABLE", "RETIRED"];
    if (!status || !allowed.includes(status)) {
      res.status(400).json({ error: `Status must be one of: ${allowed.join(", ")}`, code: "INVALID_STATUS" });
      return;
    }

    const updateSet: Record<string, unknown> = { operationalStatus: status };
    if (status === "ACTIVE") {
      updateSet["isActive"] = true;
      updateSet["isDraftOnly"] = false;
      updateSet["isRetired"] = false;
      updateSet["retiredAt"] = null;
    } else if (status === "DRAFT" || status === "PAUSED" || status === "UNAVAILABLE") {
      updateSet["isActive"] = true;
      updateSet["isDraftOnly"] = true;
      updateSet["isRetired"] = false;
      updateSet["retiredAt"] = null;
    } else if (status === "RETIRED") {
      updateSet["isActive"] = false;
      updateSet["isDraftOnly"] = true;
      updateSet["isRetired"] = true;
      updateSet["retiredAt"] = new Date();
      if (reason) updateSet["retiredReason"] = String(reason).trim();
    }

    const updated = await ServiceDefinition.findOneAndUpdate(
      { slug },
      { $set: updateSet },
      { returnDocument: "after" },
    ).lean();

    await AuditLog.create({
      adminUid: req.adminUser?.uid ?? "unknown",
      adminEmail: req.adminUser?.email ?? null,
      action: "SERVICE_UPDATED",
      entityType: "SERVICE",
      entityId: slug,
      details: { fromStatus: (before as any).operationalStatus, toStatus: status, reason },
      before,
      after: updated,
      ip: req.ip ? String(req.ip) : null,
    });

    res.json({
      data: {
        ...updated,
        id: slug,
        isCustomerVisible: Boolean(updated?.isActive),
        isBookingAvailable: Boolean(updated?.isActive && !updated?.isDraftOnly && !(updated as any)?.isRetired),
      },
    });
  },
);

// POST /v1/admin/services/:slug/visibility
router.post(
  "/services/:slug/visibility",
  async (req: Request & { adminUser?: any }, res: Response): Promise<void> => {
    await connectMongo();
    const slug = getParam(req, "slug");
    const before = await ServiceDefinition.findOne({ slug }).lean();
    if (!before) {
      res.status(404).json({ error: "Service not found.", code: "SERVICE_NOT_FOUND" });
      return;
    }

    const { isVisible } = req.body;
    if (typeof isVisible !== "boolean") {
      res.status(400).json({ error: "isVisible must be a boolean.", code: "INVALID_VISIBILITY" });
      return;
    }

    const updated = await ServiceDefinition.findOneAndUpdate(
      { slug },
      { $set: { isActive: isVisible } },
      { returnDocument: "after" },
    ).lean();

    await AuditLog.create({
      adminUid: req.adminUser?.uid ?? "unknown",
      adminEmail: req.adminUser?.email ?? null,
      action: "SERVICE_UPDATED",
      entityType: "SERVICE",
      entityId: slug,
      details: { isVisible },
      before,
      after: updated,
      ip: req.ip ? String(req.ip) : null,
    });

    res.json({
      data: {
        ...updated,
        id: slug,
        isCustomerVisible: isVisible,
        isBookingAvailable: Boolean(isVisible && !updated?.isDraftOnly && !(updated as any)?.isRetired),
      },
    });
  },
);

// POST /v1/admin/services/:slug/retire
router.post(
  "/services/:slug/retire",
  async (req: Request & { adminUser?: any }, res: Response): Promise<void> => {
    await connectMongo();
    const slug = getParam(req, "slug");
    const before = await ServiceDefinition.findOne({ slug }).lean();
    if (!before) {
      res.status(404).json({ error: "Service not found.", code: "SERVICE_NOT_FOUND" });
      return;
    }

    const reason = typeof req.body.reason === "string" ? req.body.reason.trim() : "Retired by administrator";

    const updated = await ServiceDefinition.findOneAndUpdate(
      { slug },
      {
        $set: {
          operationalStatus: "RETIRED",
          isRetired: true,
          retiredAt: new Date(),
          retiredReason: reason,
          isActive: false,
          isDraftOnly: true,
        },
      },
      { returnDocument: "after" },
    ).lean();

    await AuditLog.create({
      adminUid: req.adminUser?.uid ?? "unknown",
      adminEmail: req.adminUser?.email ?? null,
      action: "SERVICE_DEACTIVATED",
      entityType: "SERVICE",
      entityId: slug,
      details: { reason },
      before,
      after: updated,
      ip: req.ip ? String(req.ip) : null,
    });

    res.json({
      data: {
        ...updated,
        id: slug,
        isCustomerVisible: false,
        isBookingAvailable: false,
      },
    });
  },
);

// POST /v1/admin/services/:slug/restore
router.post(
  "/services/:slug/restore",
  async (req: Request & { adminUser?: any }, res: Response): Promise<void> => {
    await connectMongo();
    const slug = getParam(req, "slug");
    const before = await ServiceDefinition.findOne({ slug }).lean();
    if (!before) {
      res.status(404).json({ error: "Service not found.", code: "SERVICE_NOT_FOUND" });
      return;
    }

    const updated = await ServiceDefinition.findOneAndUpdate(
      { slug },
      {
        $set: {
          operationalStatus: "DRAFT",
          isRetired: false,
          retiredAt: null,
          retiredReason: null,
          isActive: true,
          isDraftOnly: true,
        },
      },
      { returnDocument: "after" },
    ).lean();

    await AuditLog.create({
      adminUid: req.adminUser?.uid ?? "unknown",
      adminEmail: req.adminUser?.email ?? null,
      action: "SERVICE_ACTIVATED",
      entityType: "SERVICE",
      entityId: slug,
      before,
      after: updated,
      ip: req.ip ? String(req.ip) : null,
    });

    res.json({
      data: {
        ...updated,
        id: slug,
        isCustomerVisible: true,
        isBookingAvailable: false,
      },
    });
  },
);

// PUT /v1/admin/services/:slug
router.put("/services/:slug", async (req: Request & { adminUser?: any }, res: Response): Promise<void> => {
  await connectMongo();
  const slug = getParam(req, "slug");
  const before = await ServiceDefinition.findOne({ slug }).lean();
  if (!before) {
    res.status(404).json({ error: "Service not found.", code: "SERVICE_NOT_FOUND" });
    return;
  }

  const allowedUpdates = [
    "name",
    "description",
    "categoryId",
    "inclusions",
    "exclusions",
    "pricingModel",
    "unitLabel",
    "badgeEmoji",
    "scope",
    "minUnits",
    "billingIncrementMinutes",
    "baseFeePaise",
    "durationMinutes",
    "imageUrl",
    "isActive",
    "isDraftOnly",
    "operationalStatus",
    "isRetired",
    "retiredReason",
    "sortOrder",
    "supplyInfo",
    "cancellationPolicy",
  ];

  const updateData: Record<string, unknown> = {};
  for (const field of allowedUpdates) {
    if (field in req.body) {
      updateData[field] = req.body[field];
    }
  }

  if (updateData["operationalStatus"]) {
    const st = String(updateData["operationalStatus"]);
    if (st === "ACTIVE") {
      updateData["isActive"] = true;
      updateData["isDraftOnly"] = false;
      updateData["isRetired"] = false;
      updateData["retiredAt"] = null;
    } else if (st === "DRAFT" || st === "PAUSED" || st === "UNAVAILABLE") {
      updateData["isActive"] = true;
      updateData["isDraftOnly"] = true;
      updateData["isRetired"] = false;
      updateData["retiredAt"] = null;
    } else if (st === "RETIRED") {
      updateData["isActive"] = false;
      updateData["isDraftOnly"] = true;
      updateData["isRetired"] = true;
      updateData["retiredAt"] = new Date();
    }
  } else if (updateData["isActive"] !== undefined || updateData["isDraftOnly"] !== undefined) {
    const nextActive = updateData["isActive"] !== undefined ? Boolean(updateData["isActive"]) : before.isActive;
    const nextDraft = updateData["isDraftOnly"] !== undefined ? Boolean(updateData["isDraftOnly"]) : before.isDraftOnly;
    const nextRetired = updateData["isRetired"] !== undefined ? Boolean(updateData["isRetired"]) : (before as any).isRetired;
    if (nextRetired) {
      updateData["operationalStatus"] = "RETIRED";
    } else if (nextActive && !nextDraft) {
      updateData["operationalStatus"] = "ACTIVE";
    } else {
      updateData["operationalStatus"] = "DRAFT";
    }
  }

  const updated = await ServiceDefinition.findOneAndUpdate(
    { slug },
    { $set: updateData },
    { returnDocument: "after" },
  ).lean();

  await AuditLog.create({
    adminUid: req.adminUser?.uid ?? "unknown",
    adminEmail: req.adminUser?.email ?? null,
    action: "SERVICE_UPDATED",
    entityType: "SERVICE",
    entityId: slug,
    before,
    after: updated,
    ip: req.ip ? String(req.ip) : null,
  });

  res.json({
    data: {
      ...updated,
      id: slug,
      isCustomerVisible: Boolean(updated?.isActive),
      isBookingAvailable: Boolean(updated?.isActive && !updated?.isDraftOnly && !(updated as any)?.isRetired),
    },
  });
});

// POST /v1/admin/services/:slug/options
router.post(
  "/services/:slug/options",
  async (req: Request & { adminUser?: any }, res: Response): Promise<void> => {
    await connectMongo();
    const slug = getParam(req, "slug");
    const service = await ServiceDefinition.findOne({ slug }).lean();
    if (!service) {
      res.status(404).json({ error: "Service not found.", code: "SERVICE_NOT_FOUND" });
      return;
    }

    const {
      name,
      description = "",
      unitPaise,
      optionType = "quantity",
      minQty = 1,
      maxQty = 1,
      durationMinutes = 60,
      sortOrder = 0,
      isActive = true,
    } = req.body;

    if (!name || typeof name !== "string" || !name.trim()) {
      res.status(400).json({ error: "Option name is required.", code: "INVALID_NAME" });
      return;
    }
    if (typeof unitPaise !== "number" || unitPaise < 0 || !Number.isInteger(unitPaise)) {
      res.status(400).json({ error: "unitPaise must be a non-negative integer.", code: "INVALID_UNIT_PAISE" });
      return;
    }

    const option = await TaskOption.create({
      serviceId: slug,
      name: name.trim(),
      description: typeof description === "string" ? description.trim() : "",
      unitPaise,
      optionType: ["size", "quantity", "boolean"].includes(optionType) ? optionType : "quantity",
      minQty: typeof minQty === "number" && minQty >= 1 ? minQty : 1,
      maxQty: typeof maxQty === "number" && maxQty >= 1 ? maxQty : 1,
      durationMinutes: typeof durationMinutes === "number" ? durationMinutes : 60,
      sortOrder: typeof sortOrder === "number" ? sortOrder : 0,
      isActive: Boolean(isActive),
    });

    await AuditLog.create({
      adminUid: req.adminUser?.uid ?? "unknown",
      adminEmail: req.adminUser?.email ?? null,
      action: "SERVICE_PRICING_UPDATED",
      entityType: "TASK_OPTION",
      entityId: String(option._id),
      details: { serviceId: slug },
      after: option.toObject(),
      ip: req.ip ? String(req.ip) : null,
    });

    res.status(201).json({ data: option.toObject() });
  },
);

// DELETE /v1/admin/services/:slug/options/:optionId
router.delete(
  "/services/:slug/options/:optionId",
  async (req: Request & { adminUser?: any }, res: Response): Promise<void> => {
    await connectMongo();
    const slug = String(req.params["slug"] || "");
    const optionId = String(req.params["optionId"] || "");
    const option = await TaskOption.findOne({ _id: optionId, serviceId: slug } as any).lean();
    if (!option) {
      res.status(404).json({ error: "Option not found.", code: "OPTION_NOT_FOUND" });
      return;
    }

    const bookingCount = await Booking.countDocuments({ "items.taskOptionId": optionId });
    if (bookingCount > 0) {
      await TaskOption.findByIdAndUpdate(optionId, { $set: { isActive: false } });
    } else {
      await TaskOption.findByIdAndDelete(optionId);
    }

    await AuditLog.create({
      adminUid: req.adminUser?.uid ?? "unknown",
      adminEmail: req.adminUser?.email ?? null,
      action: "SERVICE_PRICING_UPDATED",
      entityType: "TASK_OPTION",
      entityId: String(optionId),
      details: { serviceId: slug, softDeactivated: bookingCount > 0 },
      ip: req.ip ? String(req.ip) : null,
    });

    res.json({ data: { success: true, optionId, softDeactivated: bookingCount > 0 } });
  },
);

// POST /v1/admin/services/:slug/addons
router.post(
  "/services/:slug/addons",
  async (req: Request & { adminUser?: any }, res: Response): Promise<void> => {
    await connectMongo();
    const slug = getParam(req, "slug");
    const service = await ServiceDefinition.findOne({ slug }).lean();
    if (!service) {
      res.status(404).json({ error: "Service not found.", code: "SERVICE_NOT_FOUND" });
      return;
    }

    const { name, description = "", unitPaise, isActive = true } = req.body;
    if (!name || typeof name !== "string" || !name.trim()) {
      res.status(400).json({ error: "Add-on name is required.", code: "INVALID_NAME" });
      return;
    }
    if (typeof unitPaise !== "number" || unitPaise < 0 || !Number.isInteger(unitPaise)) {
      res.status(400).json({ error: "unitPaise must be a non-negative integer.", code: "INVALID_UNIT_PAISE" });
      return;
    }

    const addOn = await AddOn.create({
      serviceId: slug,
      name: name.trim(),
      description: typeof description === "string" ? description.trim() : "",
      unitPaise,
      isActive: Boolean(isActive),
    });

    await AuditLog.create({
      adminUid: req.adminUser?.uid ?? "unknown",
      adminEmail: req.adminUser?.email ?? null,
      action: "SERVICE_PRICING_UPDATED",
      entityType: "TASK_OPTION",
      entityId: String(addOn._id),
      details: { serviceId: slug },
      after: addOn.toObject(),
      ip: req.ip ? String(req.ip) : null,
    });

    res.status(201).json({ data: addOn.toObject() });
  },
);

// DELETE /v1/admin/services/:slug/addons/:addonId
router.delete(
  "/services/:slug/addons/:addonId",
  async (req: Request & { adminUser?: any }, res: Response): Promise<void> => {
    await connectMongo();
    const slug = String(req.params["slug"] || "");
    const addonId = String(req.params["addonId"] || "");
    const addOn = await AddOn.findOne({ _id: addonId, serviceId: slug } as any).lean();
    if (!addOn) {
      res.status(404).json({ error: "Add-on not found.", code: "ADDON_NOT_FOUND" });
      return;
    }

    const bookingCount = await Booking.countDocuments({ "items.addOns.id": addonId });
    if (bookingCount > 0) {
      await AddOn.findByIdAndUpdate(addonId, { $set: { isActive: false } });
    } else {
      await AddOn.findByIdAndDelete(addonId);
    }

    await AuditLog.create({
      adminUid: req.adminUser?.uid ?? "unknown",
      adminEmail: req.adminUser?.email ?? null,
      action: "SERVICE_PRICING_UPDATED",
      entityType: "TASK_OPTION",
      entityId: String(addonId),
      details: { serviceId: slug, softDeactivated: bookingCount > 0 },
      ip: req.ip ? String(req.ip) : null,
    });

    res.json({ data: { success: true, addonId, softDeactivated: bookingCount > 0 } });
  },
);

// PUT /v1/admin/services/:slug/options/:optionId
router.put(
  "/services/:slug/options/:optionId",
  async (req: Request & { adminUser?: any }, res: Response): Promise<void> => {
    await connectMongo();
    const { optionId, slug } = req.params;
    const before = await TaskOption.findById(optionId).lean();
    if (!before) {
      res.status(404).json({ error: "Task option not found." });
      return;
    }

    const { unitPaise, name, description, minQty, maxQty, isActive, optionType } = req.body;
    const updateData: Record<string, unknown> = {};
    if (typeof unitPaise === "number") updateData["unitPaise"] = unitPaise;
    if (name) updateData["name"] = name;
    if (description !== undefined) updateData["description"] = description;
    if (minQty !== undefined) updateData["minQty"] = minQty;
    if (maxQty !== undefined) updateData["maxQty"] = maxQty;
    if (isActive !== undefined) updateData["isActive"] = isActive;
    if (optionType) updateData["optionType"] = optionType;

    const updated = await TaskOption.findByIdAndUpdate(
      optionId,
      { $set: updateData },
      { returnDocument: "after" },
    ).lean();

    await AuditLog.create({
      adminUid: req.adminUser?.uid ?? "unknown",
      adminEmail: req.adminUser?.email ?? null,
      action: "SERVICE_PRICING_UPDATED",
      entityType: "TASK_OPTION",
      entityId: String(optionId),
      details: { serviceId: slug },
      before,
      after: updated,
      ip: req.ip ? String(req.ip) : null,
    });

    res.json({ data: updated });
  },
);

// PUT /v1/admin/services/:slug/addons/:addonId — update add-on price and details
router.put(
  "/services/:slug/addons/:addonId",
  async (req: Request & { adminUser?: any }, res: Response): Promise<void> => {
    await connectMongo();
    const { addonId, slug } = req.params;
    const before = await AddOn.findById(addonId).lean();
    if (!before) {
      res.status(404).json({ error: "Add-on not found." });
      return;
    }

    const { unitPaise, name, description, isActive } = req.body;
    const updateData: Record<string, unknown> = {};
    if (typeof unitPaise === "number") updateData["unitPaise"] = unitPaise;
    if (name) updateData["name"] = name;
    if (description !== undefined) updateData["description"] = description;
    if (isActive !== undefined) updateData["isActive"] = isActive;

    const updated = await AddOn.findByIdAndUpdate(
      addonId,
      { $set: updateData },
      { returnDocument: "after" },
    ).lean();

    await AuditLog.create({
      adminUid: req.adminUser?.uid ?? "unknown",
      adminEmail: req.adminUser?.email ?? null,
      action: "SERVICE_PRICING_UPDATED",
      entityType: "TASK_OPTION",
      entityId: String(addonId),
      details: { serviceId: slug },
      before,
      after: updated,
      ip: req.ip ? String(req.ip) : null,
    });

    res.json({ data: updated });
  },
);

// PUT /v1/admin/services/:slug/pricing — batch update all option & add-on prices for a service
router.put(
  "/services/:slug/pricing",
  async (req: Request & { adminUser?: any }, res: Response): Promise<void> => {
    await connectMongo();
    const { slug } = req.params;
    const { options, addOns } = req.body as {
      options?: Array<{ id: string; unitPaise: number }>;
      addOns?: Array<{ id: string; unitPaise: number }>;
    };

    const updatedOptions: any[] = [];
    const updatedAddOns: any[] = [];

    const validPaise = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 10_000_000;
    const all = [...(Array.isArray(options) ? options : []), ...(Array.isArray(addOns) ? addOns : [])];
    const invalid = all.find((x) => !x || typeof x.id !== "string" || !mongoose.isValidObjectId(x.id) || !validPaise(x.unitPaise));
    if (invalid) {
      res.status(400).json({ error: "Each price must be an id and an integer unitPaise between 0 and 10,000,000.", code: "INVALID_PRICE" });
      return;
    }

    if (Array.isArray(options)) {
      for (const opt of options) {
        // Scoped to this service so an option id from another service cannot be repriced here.
        const up = await TaskOption.findOneAndUpdate(
          { _id: opt.id, serviceId: String(slug) },
          { $set: { unitPaise: opt.unitPaise } },
          { returnDocument: "after" },
        ).lean();
        if (up) updatedOptions.push(up);
      }
    }

    if (Array.isArray(addOns)) {
      for (const add of addOns) {
        const up = await AddOn.findOneAndUpdate(
          { _id: add.id, serviceId: String(slug) },
          { $set: { unitPaise: add.unitPaise } },
          { returnDocument: "after" },
        ).lean();
        if (up) updatedAddOns.push(up);
      }
    }

    await AuditLog.create({
      adminUid: req.adminUser?.uid ?? "unknown",
      adminEmail: req.adminUser?.email ?? null,
      action: "SERVICE_PRICING_UPDATED",
      entityType: "SERVICE",
      entityId: String(slug),
      details: { optionsCount: updatedOptions.length, addOnsCount: updatedAddOns.length },
      after: { options: updatedOptions, addOns: updatedAddOns },
      ip: req.ip ? String(req.ip) : null,
    });

    res.json({
      data: {
        success: true,
        serviceSlug: slug,
        options: updatedOptions,
        addOns: updatedAddOns,
      },
    });
  },
);

// GET /v1/admin/service-areas
router.get("/service-areas", async (_req: Request, res: Response): Promise<void> => {
  await connectMongo();
  const areas = await ServiceArea.find({}).sort({ state: 1, region: 1, displayName: 1 }).lean();
  res.json({ data: areas });
});

// GET /v1/admin/service-areas/states — get aggregated states and regions with active toggles
router.get("/service-areas/states", async (_req: Request, res: Response): Promise<void> => {
  await connectMongo();
  const areas = await ServiceArea.find({}).lean();
  
  const stateMap: Record<
    string,
    {
      state: string;
      stateActive: boolean;
      regions: Record<string, { region: string; regionActive: boolean; areaCount: number }>;
    }
  > = {};

  for (const a of areas) {
    const state = a.state || "Default State";
    const region = a.region || "Default Region";
    if (!stateMap[state]) {
      stateMap[state] = {
        state,
        stateActive: a.stateActive !== false,
        regions: {},
      };
    }
    if (!stateMap[state]!.regions[region]) {
      stateMap[state]!.regions[region] = {
        region,
        regionActive: a.regionActive !== false,
        areaCount: 0,
      };
    }
    stateMap[state]!.regions[region]!.areaCount++;
  }

  const result = Object.values(stateMap).map((s) => ({
    state: s.state,
    stateActive: s.stateActive,
    regions: Object.values(s.regions),
  }));

  res.json({ data: result });
});

// PATCH /v1/admin/service-areas/state/:stateName — toggle state-wide active status
router.patch(
  "/service-areas/state/:stateName",
  async (req: Request & { adminUser?: any }, res: Response): Promise<void> => {
    await connectMongo();
    const stateName = decodeURIComponent(getParam(req, "stateName"));
    const { active } = req.body;
    if (typeof active !== "boolean") {
      res.status(400).json({ error: "Expected boolean 'active' field." });
      return;
    }

    const updateResult = await ServiceArea.updateMany(
      { state: stateName },
      { $set: { stateActive: active } },
    );

    await AuditLog.create({
      adminUid: req.adminUser?.uid ?? "unknown",
      adminEmail: req.adminUser?.email ?? null,
      action: "SERVICE_AREA_STATE_TOGGLED",
      entityType: "SERVICE_AREA",
      entityId: stateName,
      details: { state: stateName, stateActive: active, modifiedCount: updateResult.modifiedCount },
      ip: req.ip ? String(req.ip) : null,
    });

    res.json({
      data: {
        success: true,
        state: stateName,
        stateActive: active,
        modifiedCount: updateResult.modifiedCount,
      },
    });
  },
);

// PATCH /v1/admin/service-areas/region/:regionName — toggle region-wide active status
router.patch(
  "/service-areas/region/:regionName",
  async (req: Request & { adminUser?: any }, res: Response): Promise<void> => {
    await connectMongo();
    const regionName = decodeURIComponent(getParam(req, "regionName"));
    const { active } = req.body;
    if (typeof active !== "boolean") {
      res.status(400).json({ error: "Expected boolean 'active' field." });
      return;
    }

    const updateResult = await ServiceArea.updateMany(
      { region: regionName },
      { $set: { regionActive: active } },
    );

    await AuditLog.create({
      adminUid: req.adminUser?.uid ?? "unknown",
      adminEmail: req.adminUser?.email ?? null,
      action: "SERVICE_AREA_REGION_TOGGLED",
      entityType: "SERVICE_AREA",
      entityId: regionName,
      details: { region: regionName, regionActive: active, modifiedCount: updateResult.modifiedCount },
      ip: req.ip ? String(req.ip) : null,
    });

    res.json({
      data: {
        success: true,
        region: regionName,
        regionActive: active,
        modifiedCount: updateResult.modifiedCount,
      },
    });
  },
);

// POST /v1/admin/service-areas — create new service area dynamically
router.post(
  "/service-areas",
  async (req: Request & { adminUser?: any }, res: Response): Promise<void> => {
    await connectMongo();
    const {
      cityId,
      displayName,
      state,
      stateActive,
      region,
      regionActive,
      isActive,
      isPaused,
      boundingBox,
      serviceIds,
      localities,
      pricingOverrides,
    } = req.body;

    if (!cityId || !displayName || !boundingBox) {
      res.status(400).json({ error: "cityId, displayName, and boundingBox are required." });
      return;
    }

    const existing = await ServiceArea.findOne({ cityId }).lean();
    if (existing) {
      res.status(409).json({ error: "Service area with this cityId already exists." });
      return;
    }

    const created = await ServiceArea.create({
      cityId,
      displayName,
      state: state || "Default State",
      stateActive: stateActive ?? true,
      region: region || "Default Region",
      regionActive: regionActive ?? true,
      isActive: isActive ?? false,
      isPaused: isPaused ?? false,
      boundingBox,
      serviceIds: Array.isArray(serviceIds) ? serviceIds : [],
      localities: Array.isArray(localities) ? localities : [],
      pricingOverrides: Array.isArray(pricingOverrides) ? pricingOverrides : [],
      launchedAt: isActive ? new Date() : null,
    });

    await AuditLog.create({
      adminUid: req.adminUser?.uid ?? "unknown",
      adminEmail: req.adminUser?.email ?? null,
      action: "SERVICE_AREA_CREATED",
      entityType: "SERVICE_AREA",
      entityId: cityId,
      after: created.toObject(),
      ip: req.ip ? String(req.ip) : null,
    });

    res.status(201).json({ data: created });
  },
);

// PUT /v1/admin/service-areas/:cityId
router.put(
  "/service-areas/:cityId",
  async (req: Request & { adminUser?: any }, res: Response): Promise<void> => {
    await connectMongo();
    const cityId = getParam(req, "cityId");
    const before = await ServiceArea.findOne({ cityId }).lean();
    if (!before) {
      res.status(404).json({ error: "Service area not found." });
      return;
    }

    const {
      isActive,
      isPaused,
      state,
      stateActive,
      region,
      regionActive,
      serviceIds,
      displayName,
      boundingBox,
      localities,
      pricingOverrides,
    } = req.body;

    const updateData: Record<string, unknown> = {};
    if (isActive !== undefined) updateData["isActive"] = isActive;
    if (isPaused !== undefined) updateData["isPaused"] = isPaused;
    if (state !== undefined) updateData["state"] = state;
    if (stateActive !== undefined) updateData["stateActive"] = stateActive;
    if (region !== undefined) updateData["region"] = region;
    if (regionActive !== undefined) updateData["regionActive"] = regionActive;
    if (Array.isArray(serviceIds)) updateData["serviceIds"] = serviceIds;
    if (displayName) updateData["displayName"] = displayName;
    if (boundingBox) updateData["boundingBox"] = boundingBox;
    if (Array.isArray(localities)) updateData["localities"] = localities;
    if (Array.isArray(pricingOverrides)) updateData["pricingOverrides"] = pricingOverrides;

    const updated = await ServiceArea.findOneAndUpdate(
      { cityId },
      { $set: updateData },
      { returnDocument: "after" },
    ).lean();

    await AuditLog.create({
      adminUid: req.adminUser?.uid ?? "unknown",
      adminEmail: req.adminUser?.email ?? null,
      action: "SERVICE_AREA_UPDATED",
      entityType: "SERVICE_AREA",
      entityId: cityId,
      before,
      after: updated,
      ip: req.ip ? String(req.ip) : null,
    });

    res.json({ data: updated });
  },
);

// DELETE /v1/admin/service-areas/:cityId
router.delete(
  "/service-areas/:cityId",
  async (req: Request & { adminUser?: any }, res: Response): Promise<void> => {
    await connectMongo();
    const cityId = getParam(req, "cityId");
    const before = await ServiceArea.findOne({ cityId }).lean();
    if (!before) {
      res.status(404).json({ error: "Service area not found." });
      return;
    }

    await ServiceArea.deleteOne({ cityId });

    await AuditLog.create({
      adminUid: req.adminUser?.uid ?? "unknown",
      adminEmail: req.adminUser?.email ?? null,
      action: "SERVICE_AREA_DELETED",
      entityType: "SERVICE_AREA",
      entityId: cityId,
      before,
      ip: req.ip ? String(req.ip) : null,
    });

    res.json({ data: { success: true, deletedCityId: cityId } });
  },
);

// GET /v1/admin/bundles
router.get("/bundles", async (_req: Request, res: Response): Promise<void> => {
  await connectMongo();
  const bundles = await Bundle.find({}).lean();
  res.json({ data: bundles });
});

// PUT /v1/admin/bundles/:bundleId
router.put(
  "/bundles/:bundleId",
  async (req: Request & { adminUser?: any }, res: Response): Promise<void> => {
    await connectMongo();
    const { bundleId } = req.params;
    const before = await Bundle.findById(bundleId).lean();
    if (!before) {
      res.status(404).json({ error: "Bundle not found." });
      return;
    }

    const { name, description, serviceIds, discountPaise, pricePaise, originalPricePaise, badgeText, isActive } =
      req.body;
    const updateData: Record<string, unknown> = {};
    if (name) updateData["name"] = name;
    if (description !== undefined) updateData["description"] = description;
    if (Array.isArray(serviceIds)) updateData["serviceIds"] = serviceIds;
    if (typeof discountPaise === "number") updateData["discountPaise"] = discountPaise;
    if (typeof pricePaise === "number") updateData["pricePaise"] = pricePaise;
    if (typeof originalPricePaise === "number") updateData["originalPricePaise"] = originalPricePaise;
    if (badgeText !== undefined) updateData["badgeText"] = badgeText;
    if (isActive !== undefined) updateData["isActive"] = isActive;

    const updated = await Bundle.findByIdAndUpdate(bundleId, { $set: updateData }, { returnDocument: "after" }).lean();

    await AuditLog.create({
      adminUid: req.adminUser?.uid ?? "unknown",
      adminEmail: req.adminUser?.email ?? null,
      action: "BUNDLE_UPDATED",
      entityType: "BUNDLE",
      entityId: String(bundleId),
      before,
      after: updated,
      ip: req.ip ? String(req.ip) : null,
    });

    res.json({ data: updated });
  },
);

// GET /v1/admin/audit-logs
router.get("/audit-logs", requireAdminPermission("audit:read"), async (req: Request, res: Response): Promise<void> => {
  await connectMongo();
  const limit = Math.min(100, Math.max(1, parseInt(String(req.query["limit"] || 50), 10) || 50));
  const page = Math.max(1, parseInt(String(req.query["page"] || 1), 10) || 1);
  const filter: Record<string, unknown> = {};
  const action = typeof req.query["action"] === "string" ? req.query["action"].trim() : "";
  const entityType = typeof req.query["entityType"] === "string" ? req.query["entityType"].trim() : "";
  const entityId = typeof req.query["entityId"] === "string" ? req.query["entityId"].trim().slice(0, 120) : "";
  if (/^[A-Z_]{1,60}$/.test(action)) filter["action"] = action;
  if (/^[A-Z_]{1,40}$/.test(entityType)) filter["entityType"] = entityType;
  if (entityId) filter["entityId"] = entityId;
  const [total, logs] = await Promise.all([
    AuditLog.countDocuments(filter),
    AuditLog.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
  ]);
  res.json({ data: logs, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } });
});

// ─── Coupons Admin ────────────────────────────────────────────────────────────

// Coupon list/create live in the "Coupons & Anti-Abuse" section below (zod-validated, anti-abuse
// fields). An earlier simpler pair registered here shadowed them and silently dropped first-order,
// per-user/per-device and designated-device rules; it was removed. Permissions: admin-route-policy.ts.

// ─── Service Plans (Subscriptions) Admin ──────────────────────────────────────

router.get("/plans", requireAdminPermission("subscriptions:read"), async (_req: Request, res: Response): Promise<void> => {
  await connectMongo();
  const plans = await ServicePlan.find().sort({ sortOrder: 1, createdAt: -1 }).lean();
  res.json({ data: plans });
});

router.post("/plans", requireAdminPermission("subscriptions:write"), async (req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const { name, serviceId, description, billingFrequency, totalVisits, visitDurationMinutes, pricePaise, isActive } = req.body;
  if (!name || !serviceId || !billingFrequency || !totalVisits || !pricePaise) {
    res.status(400).json({ error: "Missing required plan fields." });
    return;
  }

  const plan = await ServicePlan.findOneAndUpdate(
    { name: String(name).trim() },
    {
      name: String(name).trim(),
      serviceId,
      description: description ?? "",
      billingFrequency,
      totalVisits: Number(totalVisits),
      visitDurationMinutes: Number(visitDurationMinutes ?? 60),
      pricePaise: Number(pricePaise),
      isActive: isActive !== false,
    },
    { upsert: true, returnDocument: "after" },
  ).lean();

  await AuditLog.create({
    adminUid: req.adminUser?.uid ?? "unknown",
    adminEmail: req.adminUser?.email ?? null,
    action: "PLAN_UPSERTED",
    entityType: "PLAN",
    entityId: plan.name,
    after: plan,
    ip: req.ip ? String(req.ip) : null,
  });

  res.status(201).json({ data: plan });
});

// ─── Subscriptions Admin ──────────────────────────────────────────────────────

router.get("/subscriptions", requireAdminAuth, async (_req: Request, res: Response): Promise<void> => {
  await connectMongo();
  const subs = await Subscription.find().sort({ createdAt: -1 }).limit(100).lean();
  res.json({ data: subs });
});

// Admin lifecycle controls (TSK-SUBSCRIPTION-EXTENSION-LIFECYCLE-001). Same CAS transitions as the
// customer routes (services/subscription-lifecycle.ts), without the owner scope, and audited.
const SUBSCRIPTION_AUDIT_ACTIONS: Record<
  SubscriptionLifecycleAction,
  "SUBSCRIPTION_CANCELLED" | "SUBSCRIPTION_PAUSED" | "SUBSCRIPTION_RESUMED"
> = {
  CANCEL: "SUBSCRIPTION_CANCELLED",
  PAUSE: "SUBSCRIPTION_PAUSED",
  RESUME: "SUBSCRIPTION_RESUMED",
};

function adminSubscriptionLifecycleHandler(action: SubscriptionLifecycleAction) {
  return async (req: AdminRequest, res: Response): Promise<void> => {
    const subscriptionId = getParam(req, "id");
    try {
      await connectMongo();
      const reason =
        action === "CANCEL" ? normalizeCancellationReason(req.body?.reason, "Cancelled by ZoAssist operations") : null;
      const result =
        action === "CANCEL"
          ? await cancelSubscription(subscriptionId, {}, reason!)
          : action === "PAUSE"
            ? await pauseSubscription(subscriptionId, {})
            : await resumeSubscription(subscriptionId, {});

      await AuditLog.create({
        adminUid: req.adminUser?.uid ?? "unknown",
        adminEmail: req.adminUser?.email ?? null,
        action: SUBSCRIPTION_AUDIT_ACTIONS[action],
        entityType: "SUBSCRIPTION",
        entityId: subscriptionId,
        details: {
          affectedVisitsCount: result.affectedVisitsCount,
          ...(result.skippedVisitsCount !== undefined ? { skippedVisitsCount: result.skippedVisitsCount } : {}),
          ...(reason ? { reason } : {}),
          customerUid: result.subscription["userId"] ?? null,
        },
        before: { status: result.before["status"] },
        after: {
          status: result.subscription["status"],
          ...(reason ? { cancellationReason: reason } : {}),
        },
        ip: req.ip ? String(req.ip) : null,
      });

      res.json({ data: result.subscription, affectedVisitsCount: result.affectedVisitsCount });
    } catch (err) {
      if (err instanceof SubscriptionLifecycleError) {
        res.status(err.httpStatus).json({ error: err.message, code: err.code, currentStatus: err.currentStatus });
        return;
      }
      res.status(500).json({ error: "Failed to update subscription." });
    }
  };
}

router.post("/subscriptions/:id/cancel", requireAdminPermission("subscriptions:write"), adminSubscriptionLifecycleHandler("CANCEL"));
router.post("/subscriptions/:id/pause", requireAdminPermission("subscriptions:write"), adminSubscriptionLifecycleHandler("PAUSE"));
router.post("/subscriptions/:id/resume", requireAdminPermission("subscriptions:write"), adminSubscriptionLifecycleHandler("RESUME"));

// ─── Promotion Banners Admin ──────────────────────────────────────────────────

router.get("/banners", requireAdminAuth, async (_req: Request, res: Response): Promise<void> => {
  await connectMongo();
  const banners = await PromotionBanner.find().sort({ sortOrder: 1, createdAt: -1 }).lean();
  res.json({ data: banners });
});

router.post("/banners", requireAdminAuth, async (req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const { title, subtitle, tagText, badgeColor, imageUrl, ctaText, actionType, targetId, isActive } = req.body;
  if (!title || !imageUrl) {
    res.status(400).json({ error: "Title and Image URL are required." });
    return;
  }
  if (typeof imageUrl !== "string" || !/^https:\/\/[^\s"'<>]+$/i.test(imageUrl.trim())) {
    res.status(400).json({ error: "Image URL must be an https:// URL.", code: "INVALID_IMAGE_URL" });
    return;
  }

  const banner = await PromotionBanner.findOneAndUpdate(
    { title: String(title).trim() },
    {
      title: String(title).trim(),
      subtitle: subtitle ?? "",
      tagText: tagText ?? "OFFER",
      badgeColor: badgeColor ?? "#0F5C44",
      imageUrl,
      ctaText: ctaText ?? "Book Now",
      actionType: actionType ?? "SERVICE",
      targetId: targetId ?? null,
      isActive: isActive !== false,
    },
    { upsert: true, returnDocument: "after" },
  ).lean();

  await AuditLog.create({
    adminUid: req.adminUser?.uid ?? "unknown",
    adminEmail: req.adminUser?.email ?? null,
    action: "BANNER_UPSERTED",
    entityType: "BANNER",
    entityId: banner.title,
    after: banner,
    ip: req.ip ? String(req.ip) : null,
  });

  res.status(201).json({ data: banner });
});

// ─── Bookings & Dispatch Admin ────────────────────────────────────────────────

// GET /v1/admin/bookings — list all customer bookings with search, filters & pagination (ZA-ADM-003)
router.get("/bookings", requireAdminAuth, async (req: Request, res: Response): Promise<void> => {
  await connectMongo();
  const status = req.query["status"] as string | undefined;
  const paymentStatus = req.query["paymentStatus"] as string | undefined;
  const serviceAreaId = req.query["serviceAreaId"] as string | undefined;
  const search = (req.query["search"] as string | undefined)?.trim();
  const page = Math.max(1, parseInt(String(req.query["page"] || 1), 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(String(req.query["limit"] || 25), 10) || 25));
  const SORTABLE = new Set(["createdAt", "updatedAt", "scheduledDate", "totalPaise", "status", "paymentStatus", "bookingId"]);
  const requestedSort = String(req.query["sortBy"] || "createdAt");
  const sortBy = SORTABLE.has(requestedSort) ? requestedSort : "createdAt";
  const sortOrder = req.query["sortOrder"] === "asc" ? 1 : -1;

  const filter: Record<string, unknown> = {};
  if (status && status !== "ALL") {
    filter["status"] = status;
  }
  if (paymentStatus && paymentStatus !== "ALL") {
    filter["paymentStatus"] = paymentStatus;
  }
  if (serviceAreaId && serviceAreaId !== "ALL") {
    filter["serviceAreaId"] = serviceAreaId;
  }
  if (search) {
    const escapedSearch = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    filter["$or"] = [
      { bookingId: { $regex: escapedSearch, $options: "i" } },
      { customerUid: { $regex: escapedSearch, $options: "i" } },
      { "address.contactPhone": { $regex: escapedSearch, $options: "i" } },
      { "address.contactName": { $regex: escapedSearch, $options: "i" } },
      { "address.societyOrBuilding": { $regex: escapedSearch, $options: "i" } },
      { "assignedPartner.name": { $regex: escapedSearch, $options: "i" } },
    ];
  }

  const [total, bookings] = await Promise.all([
    Booking.countDocuments(filter),
    Booking.find(filter)
      .sort({ [sortBy]: sortOrder })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
  ]);

  res.json({
    data: bookings.map(({ startOtp, endOtp, startOtpAttempts, endOtpAttempts, ...b }: any) => b),
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
    sort: { sortBy, sortOrder: sortOrder === 1 ? "asc" : "desc" },
    serverTime: new Date().toISOString(),
  });
});

// GET /v1/admin/bookings/:bookingId — 360-degree booking inspection dossier
router.get("/bookings/:bookingId", requireAdminAuth, async (req: Request, res: Response): Promise<void> => {
  await connectMongo();
  const bookingId = getParam(req, "bookingId");
  const booking = await Booking.findOne({ bookingId }).lean();
  if (!booking) {
    res.status(404).json({ error: "Booking not found." });
    return;
  }

  const [assignment, payment, supportTickets, auditLogs] = await Promise.all([
    Assignment.findOne({ bookingId }).sort({ createdAt: -1 }).lean(),
    Payment.findOne({ bookingId }).lean(),
    SupportTicket.find({ bookingId }).sort({ createdAt: -1 }).lean(),
    AuditLog.find({
      $or: [{ entityId: bookingId }, { "details.bookingId": bookingId }],
    })
      .sort({ createdAt: -1 })
      .limit(20)
      .lean(),
  ]);

  const { startOtp, endOtp, startOtpAttempts, endOtpAttempts, ...safeBooking } = booking as any;
  void startOtp; void endOtp; void startOtpAttempts; void endOtpAttempts;
  const status = String(booking.status);
  const assignedUid = (booking as any).assignedPartner?.partnerUid as string | undefined;
  const ratingStats = assignedUid ? (await partnerReviewStats([assignedUid])).get(assignedUid) : undefined;
  res.json({
    data: {
      booking: safeBooking,
      // Measured from reviews; the booking's stored assignedPartner.rating may be a schema default.
      partnerRating: ratingStats?.average ?? null,
      partnerReviewCount: ratingStats?.count ?? 0,
      assignment,
      payment,
      supportTickets,
      auditLogs,
      allowedActions: {
        statusTransitions: allowedAdminTransitions(status),
        canAssign: ADMIN_ASSIGNABLE_STATUSES.includes(status as any),
        canAutoAssign: status === "CONFIRMED",
        canRelease: ADMIN_RELEASABLE_STATUSES.includes(status as any),
        canRefund: Boolean(payment && payment.status === "CAPTURED" && !["PROCESSING", "COMPLETED"].includes(String(payment.refundStatus))),
      },
      serverTime: new Date().toISOString(),
    },
  });
});

// POST /v1/admin/bookings/:bookingId/assign — dispatch to a partner
router.post("/bookings/:bookingId/assign", requireAdminPermission("dispatch:write"), async (req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const bookingId = getParam(req, "bookingId");
  // Only the partner identity is accepted from the client; display fields come from the partner record.
  const partnerUid = typeof req.body?.partnerUid === "string" ? req.body.partnerUid.trim() : "";

  if (!partnerUid) {
    res.status(400).json({ error: "partnerUid is required." });
    return;
  }

  const booking = await Booking.findOne({ bookingId }).lean();
  if (!booking) {
    res.status(404).json({ error: "Booking not found." });
    return;
  }
  if (!ADMIN_ASSIGNABLE_STATUSES.includes(booking.status as any)) {
    res.status(409).json({
      error: `Cannot dispatch a booking in ${booking.status} status. Release the current specialist first, or check the booking is confirmed.`,
      code: "INVALID_BOOKING_STATUS",
      currentStatus: booking.status,
    });
    return;
  }
  if (!isPaymentSettled(booking.paymentStatus)) {
    res.status(409).json({
      error: "This booking has not been paid yet, so it can't be dispatched.",
      code: "PAYMENT_NOT_SETTLED",
      paymentStatus: booking.paymentStatus,
    });
    return;
  }

  const partner = await PartnerProfile.findOne({ uid: partnerUid }).lean();
  if (!partner) {
    res.status(404).json({ error: "Specialist profile not found." });
    return;
  }
  if (partner.verificationStatus !== "APPROVED") {
    res.status(403).json({
      error: `Cannot assign partner in ${partner.verificationStatus} status. Partner must be APPROVED.`,
      code: "PARTNER_NOT_APPROVED",
    });
    return;
  }
  const busyWith = await Assignment.findOne({
    partnerUid,
    bookingId: { $ne: bookingId },
    status: { $in: ["ASSIGNED", "ACCEPTED", "EN_ROUTE", "ARRIVED", "IN_PROGRESS"] },
  }).lean();
  if (busyWith) {
    res.status(409).json({
      error: `This specialist is already on booking #${busyWith.bookingId}.`,
      code: "PARTNER_BUSY",
    });
    return;
  }

  const stats = (await partnerReviewStats([partnerUid])).get(partnerUid);
  const assignedPartner = {
    partnerUid,
    name: partner.fullName || partnerUid,
    phone: partner.phone || "",
    rating: stats ? stats.average : null,
    avatarUrl: (partner as any).avatarUrl || null,
    verificationStatus: "VERIFIED",
  };

  // Compare-and-set on the booking status so a concurrent worker acceptance or second dispatcher
  // cannot produce two assignments for one booking.
  const updatedBooking = await Booking.findOneAndUpdate(
    { bookingId, status: booking.status },
    { $set: { assignedPartner, status: "PARTNER_ASSIGNED" } },
    { returnDocument: "after" },
  ).lean();
  if (!updatedBooking) {
    res.status(409).json({
      error: "The booking changed while dispatching. Reload and try again.",
      code: "BOOKING_STATE_CONFLICT",
    });
    return;
  }

  dispatchLifecycleNotification({
    type: "PARTNER_ASSIGNED",
    recipientUid: updatedBooking.customerUid,
    bookingId: updatedBooking.bookingId,
    partnerName: assignedPartner.name,
  });

  const assignmentId = `ASG-${bookingId}-${Date.now().toString(36).toUpperCase()}`;
  const assignment = await Assignment.findOneAndUpdate(
    { bookingId },
    {
      assignmentId,
      bookingId,
      partnerUid,
      status: "ASSIGNED",
      $push: {
        statusHistory: {
          status: "ASSIGNED",
          changedBy: req.adminUser?.uid ?? "admin-system",
          changedAt: new Date(),
          note: `Dispatched to partner ${partnerUid} by admin`,
        },
      },
    },
    { upsert: true, returnDocument: "after" }
  ).lean();

  await AuditLog.create({
    adminUid: req.adminUser?.uid ?? "unknown",
    adminEmail: req.adminUser?.email ?? null,
    action: "BOOKING_DISPATCHED",
    entityType: "BOOKING",
    entityId: bookingId,
    before: { status: booking.status, assignedPartner: booking.assignedPartner ?? null },
    after: { status: "PARTNER_ASSIGNED", assignedPartner, assignmentId: assignment?.assignmentId },
    ip: req.ip ? String(req.ip) : null,
  });

  res.json({ data: { booking: updatedBooking, assignment } });
});

// POST /v1/admin/bookings/:bookingId/auto-assign — trigger concentric auto-dispatch
router.post(
  "/bookings/:bookingId/auto-assign",
  requireAdminPermission("dispatch:write"),
  async (req: AdminRequest, res: Response): Promise<void> => {
    try {
      await connectMongo();
      const bookingId = getParam(req, "bookingId");
      const booking = await Booking.findOne({ bookingId });
      if (!booking) {
        res.status(404).json({ error: "Booking not found." });
        return;
      }

      if (booking.status !== "CONFIRMED") {
        res.status(409).json({
          error: `Cannot auto-dispatch booking in ${booking.status} status. Must be CONFIRMED.`,
          code: "INVALID_BOOKING_STATUS",
        });
        return;
      }

      const result = await autoAssignPartner(bookingId);
      if (!result.success || !result.partner) {
        res.status(422).json({
          error: result.reason || "No eligible specialist available for dispatch in coverage radius.",
          code: "DISPATCH_FAILED_NO_CANDIDATES",
        });
        return;
      }

      await AuditLog.create({
        adminUid: req.adminUser?.uid ?? "unknown",
        adminEmail: req.adminUser?.email ?? null,
        action: "DISPATCH_AUTO_ASSIGNED",
        entityType: "BOOKING",
        entityId: bookingId,
        details: {
          bookingId,
          partnerUid: result.partner.partnerUid,
          partnerName: result.partner.name,
          searchRing: result.partner.searchRing,
          distanceKm: result.partner.distanceKm,
        },
        ip: req.ip ? String(req.ip) : null,
      });

      res.json({
        data: {
          bookingId,
          assignedPartner: result.partner,
          message: "Specialist dispatched successfully via concentric search engine.",
        },
      });
    } catch (err) {
      res.status(500).json({ error: "Failed to auto-assign booking." });
    }
  },
);

// POST /v1/admin/bookings/:bookingId/unassign — release specialist back to available pool
router.post(
  "/bookings/:bookingId/unassign",
  requireAdminPermission("dispatch:write"),
  async (req: AdminRequest, res: Response): Promise<void> => {
    try {
      await connectMongo();
      const bookingId = getParam(req, "bookingId");
      const { reason } = req.body || {};

      const booking = await Booking.findOne({ bookingId });
      if (!booking) {
        res.status(404).json({ error: "Booking not found." });
        return;
      }

      // A specialist can be released only before work starts. PENDING_PAYMENT must never become
      // CONFIRMED here (payment bypass) and IN_PROGRESS work must be cancelled, not silently reset.
      if (!ADMIN_RELEASABLE_STATUSES.includes(booking.status as any)) {
        res.status(409).json({
          error: `Cannot release a specialist from a booking in ${booking.status} status.`,
          code: booking.status === "COMPLETED" || booking.status === "CANCELLED" || booking.status === "REFUNDED"
            ? "BOOKING_IN_TERMINAL_STATE"
            : "INVALID_BOOKING_STATUS",
          currentStatus: booking.status,
        });
        return;
      }

      const previousPartnerUid = booking.assignedPartner?.partnerUid;

      const released = await Booking.findOneAndUpdate(
        { bookingId, status: booking.status },
        { $set: { status: "CONFIRMED" }, $unset: { assignedPartner: 1 } },
        { returnDocument: "after" },
      ).lean();
      if (!released) {
        res.status(409).json({
          error: "The booking changed while releasing the specialist. Reload and try again.",
          code: "BOOKING_STATE_CONFLICT",
        });
        return;
      }

      const activeAsgs = await Assignment.find({ bookingId, status: { $in: ACTIVE_ASSIGNMENT_STATUSES } }).lean();
      await Assignment.updateMany(
        { bookingId, status: { $in: ACTIVE_ASSIGNMENT_STATUSES } },
        {
          $set: { status: "CANCELLED", rejectionReason: reason || "Admin unassigned specialist" },
          $push: {
            statusHistory: {
              status: "CANCELLED",
              changedBy: req.adminUser?.uid ?? "admin-system",
              changedAt: new Date(),
              note: reason || "Released by admin",
            },
          },
        },
      );
      const pUids = [...new Set([previousPartnerUid, ...activeAsgs.map((a) => a.partnerUid)].filter(Boolean))] as string[];
      if (pUids.length > 0) {
        await PartnerProfile.updateMany(
          { $or: [{ uid: { $in: pUids } }, { partnerUid: { $in: pUids } }] },
          { $set: { activeAssignment: null, dutyState: "AVAILABLE" } },
        );
      }

      await AuditLog.create({
        adminUid: req.adminUser?.uid ?? "unknown",
        adminEmail: req.adminUser?.email ?? null,
        action: "DISPATCH_UNASSIGNED",
        entityType: "BOOKING",
        entityId: bookingId,
        details: {
          bookingId,
          previousPartnerUid,
          reason: reason || "Manual admin unassignment",
        },
        ip: req.ip ? String(req.ip) : null,
      });

      res.json({
        data: {
          bookingId,
          status: "CONFIRMED",
          message: "Specialist unassigned successfully. Booking returned to unassigned queue.",
        },
      });
    } catch (err) {
      res.status(500).json({ error: "Failed to unassign booking." });
    }
  },
);

// GET /v1/admin/dispatch/overview — live telemetry into dispatch engine (Section 5.D)
router.get(
  "/dispatch/overview",
  requireAdminPermission("dispatch:read"),
  async (_req: AdminRequest, res: Response): Promise<void> => {
    try {
      await connectMongo();

      // 1. Unassigned bookings needing dispatch
      const unassignedBookings = await Booking.find({
        status: "CONFIRMED",
        $or: [
          { assignedPartner: null },
          { "assignedPartner.partnerUid": null },
          { "assignedPartner.partnerUid": { $exists: false } },
        ],
      })
        .sort({ scheduledDate: 1, scheduledWindowStart: 1 })
        .limit(25)
        .lean();

      // 2. Pending 45s offers in flight
      const now = new Date();
      const pendingOffers = await Assignment.find({
        status: "OFFERED",
        assignmentExpiresAt: { $gt: now },
      })
        .sort({ assignmentExpiresAt: 1 })
        .limit(20)
        .lean();

      const offerPartnerUids = pendingOffers.map((o) => o.partnerUid);
      const offerPartners = await PartnerProfile.find({ uid: { $in: offerPartnerUids } }).lean();
      const offerPartnerMap = new Map(offerPartners.map((p) => [p.uid, p]));
      const offerRatings = await partnerReviewStats(offerPartnerUids);

      const enrichedOffers = pendingOffers.map((o) => {
        const p = offerPartnerMap.get(o.partnerUid);
        const msRemaining = o.assignmentExpiresAt ? Math.max(0, o.assignmentExpiresAt.getTime() - now.getTime()) : 0;
        return {
          ...o,
          partnerName: p?.fullName || "Specialist",
          partnerPhone: p?.phone || "",
          // Real review-based rating or null; the profile default (4.9) is not a measurement.
          partnerRating: offerRatings.get(o.partnerUid)?.average ?? null,
          partnerRatingCount: offerRatings.get(o.partnerUid)?.count ?? 0,
          secondsRemaining: Math.ceil(msRemaining / 1000),
        };
      });

      // 3. Active jobs across the system
      const activeJobs = await Booking.find({
        status: { $in: ["PARTNER_ASSIGNED", "PARTNER_EN_ROUTE", "PARTNER_ARRIVED", "IN_PROGRESS"] },
      })
        .sort({ updatedAt: -1 })
        .limit(25)
        .lean();

      // 4. Recent expired / rejected offers
      const recentRejections = await Assignment.find({
        status: { $in: ["REJECTED", "EXPIRED"] },
      })
        .sort({ updatedAt: -1 })
        .limit(10)
        .lean();

      res.json({
        data: {
          unassignedBookings,
          pendingOffers: enrichedOffers,
          activeJobs,
          recentRejections,
        },
      });
    } catch (err) {
      res.status(500).json({ error: "Failed to fetch dispatch overview." });
    }
  },
);

// POST /v1/admin/bookings/:bookingId/status — constrained admin lifecycle intervention
// Allowed moves come from ADMIN_BOOKING_TRANSITIONS; start/completion remain OTP-verified worker
// actions and payment confirmation remains with the payment flow.
router.post("/bookings/:bookingId/status", requireAdminPermission("dispatch:write"), async (req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const bookingId = getParam(req, "bookingId");
  const status = typeof req.body?.status === "string" ? req.body.status : "";
  const note = typeof req.body?.note === "string" ? req.body.note.trim().slice(0, 500) : "";

  const booking = await Booking.findOne({ bookingId }).lean();
  if (!booking) {
    res.status(404).json({ error: "Booking not found." });
    return;
  }

  const prevStatus = String(booking.status);
  if (!isAllowedAdminTransition(prevStatus, status)) {
    res.status(409).json({
      error: `Admin cannot move a booking from ${prevStatus} to ${status || "(none)"}.`,
      code: "ADMIN_TRANSITION_NOT_ALLOWED",
      currentStatus: prevStatus,
      allowedTransitions: allowedAdminTransitions(prevStatus),
    });
    return;
  }
  if (adminTransitionRequiresNote(prevStatus, status) && !note) {
    res.status(400).json({
      error: `A reason is required to cancel a booking that is ${prevStatus}.`,
      code: "ADMIN_NOTE_REQUIRED",
    });
    return;
  }

  // Compare-and-set: only applies if nobody (worker, customer, sweeper) changed the status meanwhile.
  const updated = await Booking.findOneAndUpdate(
    { bookingId, status: prevStatus as any },
    { $set: { status: status as any } },
    { returnDocument: "after" },
  ).lean();
  if (!updated) {
    res.status(409).json({
      error: "The booking changed while you were editing it. Reload and try again.",
      code: "BOOKING_STATE_CONFLICT",
    });
    return;
  }

  const assignmentStatusMap: Record<string, string> = {
    PARTNER_EN_ROUTE: "EN_ROUTE",
    PARTNER_ARRIVED: "ARRIVED",
    CONFIRMED: "CANCELLED",
    CANCELLED: "CANCELLED",
  };
  const nextAssignmentStatus = assignmentStatusMap[status];
  if (nextAssignmentStatus) {
    const activeAsgs = await Assignment.find({ bookingId, status: { $in: ACTIVE_ASSIGNMENT_STATUSES } }).lean();
    // Only live assignments move; historical REJECTED/EXPIRED records keep their outcome.
    await Assignment.updateMany(
      { bookingId, status: { $in: ACTIVE_ASSIGNMENT_STATUSES } },
      {
        $set: { status: nextAssignmentStatus },
        $push: {
          statusHistory: {
            status: nextAssignmentStatus,
            changedBy: req.adminUser?.uid ?? "admin-system",
            changedAt: new Date(),
            note: note || `Status transitioned from ${prevStatus} to ${status} via admin portal`,
          },
        },
      },
    );
    if (nextAssignmentStatus === "CANCELLED") {
      const pUids = [...new Set(activeAsgs.map((a) => a.partnerUid).filter(Boolean))];
      if (pUids.length > 0) {
        await PartnerProfile.updateMany(
          { $or: [{ uid: { $in: pUids } }, { partnerUid: { $in: pUids } }] },
          { $set: { activeAssignment: null, dutyState: "AVAILABLE" } },
        );
      }
    }
  }

  if (status === "CANCELLED") {
    // 1. Enqueue durable recovery outbox tasks for crash-resilience
    await Promise.allSettled([
      enqueueRecoveryTask({
        taskType: "SLOT_RELEASE",
        entityId: bookingId,
        payload: { availabilitySlotId: (updated as any).availabilitySlotId },
      }),
      (updated as any).appliedUserPassId
        ? enqueueRecoveryTask({
            taskType: "PASS_RESTORATION",
            entityId: bookingId,
          })
        : Promise.resolve(),
      enqueueRecoveryTask({
        taskType: "SOCIETY_PASS_SYNC",
        entityId: bookingId,
      }),
      enqueueRecoveryTask({
        taskType: "COUPON_REVERT",
        entityId: bookingId,
      }),
    ]);

    // 2. Fast-path execution
    await releaseSlotReservation(bookingId, "ADMIN_STATUS_CANCELLED").catch(() => {});
    if ((updated as any).availabilitySlotId) {
      await releaseAvailabilitySlotCapacity((updated as any).availabilitySlotId).catch(() => {});
    }
    await restorePassVisitOnce(bookingId).catch(() => {});
    await expireSocietyPass(bookingId).catch(() => {});
    await revertCouponRedemption(bookingId).catch(() => {});
  }

  await AuditLog.create({
    adminUid: req.adminUser?.uid ?? "unknown",
    adminEmail: req.adminUser?.email ?? null,
    action: "BOOKING_STATUS_CHANGED",
    entityType: "BOOKING",
    entityId: bookingId,
    before: { status: prevStatus },
    after: { status, note: note || null },
    ip: req.ip ? String(req.ip) : null,
  });

  res.json({ data: { bookingId, status, previousStatus: prevStatus, allowedTransitions: allowedAdminTransitions(status) } });
});

// ─── Lifecycle Recovery & Durable Outbox (TSK-LIFECYCLE-RECOVERY-001) ───────────

// GET /v1/admin/recovery/tasks — list outbox recovery tasks with filtering & pagination
router.get(
  "/recovery/tasks",
  requireAdminPermission("dispatch:read"),
  async (req: Request, res: Response): Promise<void> => {
    await connectMongo();
    const status = req.query["status"] as string | undefined;
    const taskType = req.query["taskType"] as string | undefined;
    const page = Math.max(1, parseInt(String(req.query["page"] || 1), 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(String(req.query["limit"] || 50), 10) || 50));

    const filter: Record<string, unknown> = {};
    if (status && status !== "ALL") {
      filter["status"] = status;
    }
    if (taskType && taskType !== "ALL") {
      filter["taskType"] = taskType;
    }

    const [tasks, total] = await Promise.all([
      LifecycleRecoveryTask.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      LifecycleRecoveryTask.countDocuments(filter),
    ]);

    res.json({
      success: true,
      data: {
        tasks,
        total,
        page,
        limit,
        pages: Math.ceil(total / limit),
      },
    });
  },
);

// GET /v1/admin/recovery/summary — summary metrics of outbox tasks by status
router.get(
  "/recovery/summary",
  requireAdminPermission("dispatch:read"),
  async (_req: Request, res: Response): Promise<void> => {
    await connectMongo();
    const [pending, processing, completed, deadLetter, total] = await Promise.all([
      LifecycleRecoveryTask.countDocuments({ status: "PENDING" }),
      LifecycleRecoveryTask.countDocuments({ status: "PROCESSING" }),
      LifecycleRecoveryTask.countDocuments({ status: "COMPLETED" }),
      LifecycleRecoveryTask.countDocuments({ status: "DEAD_LETTER" }),
      LifecycleRecoveryTask.countDocuments({}),
    ]);

    res.json({
      success: true,
      data: {
        pending,
        processing,
        completed,
        deadLetter,
        total,
      },
    });
  },
);

// POST /v1/admin/recovery/reconcile-now — trigger on-demand lifecycle reconciliation & outbox cycle
router.post(
  "/recovery/reconcile-now",
  requireAdminPermission("dispatch:write"),
  async (req: AdminRequest, res: Response): Promise<void> => {
    await connectMongo();
    const result = await reconcileMarketplaceLifecycle();

    await AuditLog.create({
      adminUid: req.adminUser?.uid ?? "unknown",
      adminEmail: req.adminUser?.email ?? null,
      action: "RECOVERY_RECONCILIATION_TRIGGERED",
      entityType: "DISPATCH",
      entityId: "marketplace-recovery",
      after: result,
      ip: req.ip ? String(req.ip) : null,
    }).catch(() => {});

    res.json({
      success: true,
      data: result,
    });
  },
);

// POST /v1/admin/recovery/tasks/:taskId/retry — retry a dead-lettered or failed recovery task
router.post(
  "/recovery/tasks/:taskId/retry",
  requireAdminPermission("dispatch:write"),
  async (req: AdminRequest, res: Response): Promise<void> => {
    await connectMongo();
    const taskId = getParam(req, "taskId");

    const existing = await LifecycleRecoveryTask.findOne({ taskId }).lean();
    if (!existing) {
      res.status(404).json({
        error: "Recovery task not found.",
        code: "RECOVERY_TASK_NOT_FOUND",
      });
      return;
    }

    if (existing.status === "PROCESSING") {
      res.status(409).json({
        error: "Task is currently being processed by an active worker.",
        code: "TASK_CURRENTLY_PROCESSING",
      });
      return;
    }

    if (existing.status === "COMPLETED") {
      res.status(409).json({
        error: "Task has already completed successfully and cannot be retried.",
        code: "TASK_ALREADY_COMPLETED",
      });
      return;
    }

    const task = await LifecycleRecoveryTask.findOneAndUpdate(
      { taskId, status: { $in: ["DEAD_LETTER", "PENDING"] } },
      {
        $set: {
          status: "PENDING",
          attempts: 0,
          nextRunAt: new Date(),
          lockedAt: null,
          lockedBy: null,
          lastError: null,
        },
      },
      { returnDocument: "after" },
    ).lean();

    if (!task) {
      res.status(409).json({
        error: "Task status changed concurrently. Please reload.",
        code: "TASK_STATE_CONFLICT",
      });
      return;
    }

    await AuditLog.create({
      adminUid: req.adminUser?.uid ?? "unknown",
      adminEmail: req.adminUser?.email ?? null,
      action: "RECOVERY_TASK_RETRIED",
      entityType: "LIFECYCLE_RECOVERY_TASK",
      entityId: taskId,
      after: { taskId, status: "PENDING" },
      ip: req.ip ? String(req.ip) : null,
    }).catch(() => {});

    res.json({
      success: true,
      data: task,
    });
  },
);

// ─── Partners Roster Admin ────────────────────────────────────────────────────

// GET /v1/admin/partners — comprehensive specialist operations directory (ZA-ADM-002, Section 5.C)
router.get("/partners", requireAdminAuth, async (req: Request, res: Response): Promise<void> => {
  await connectMongo();
  const status = req.query["status"] as string | undefined;
  const dutyStatus = req.query["dutyStatus"] as string | undefined;
  const search = (req.query["search"] as string | undefined)?.trim();
  const page = Math.max(1, parseInt(String(req.query["page"] || 1), 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(String(req.query["limit"] || 50), 10) || 50));

  const filter: Record<string, unknown> = {};
  if (status && status !== "ALL") {
    filter["verificationStatus"] = status;
  }
  if (search) {
    const escapedSearch = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    filter["$or"] = [
      { uid: { $regex: escapedSearch, $options: "i" } },
      { fullName: { $regex: escapedSearch, $options: "i" } },
      { phone: { $regex: escapedSearch, $options: "i" } },
      { primaryService: { $regex: escapedSearch, $options: "i" } },
    ];
  }

  const partners = await PartnerProfile.find(filter).sort({ createdAt: -1 }).lean();

  // Fetch active assignments for all these partners in batch
  const partnerUids = partners.map((p) => p.uid);
  const activeAssignments = await Assignment.find({
    partnerUid: { $in: partnerUids },
    status: { $in: ["OFFERED", "ASSIGNED", "ACCEPTED", "EN_ROUTE", "ARRIVED", "IN_PROGRESS"] },
  }).lean();

  const activeAssignmentMap = new Map<string, any>();
  for (const asg of activeAssignments) {
    activeAssignmentMap.set(asg.partnerUid, asg);
  }

  // Fetch pending payouts for these partners in batch
  const pendingPayouts = await PartnerPayout.aggregate([
    { $match: { partnerUid: { $in: partnerUids }, status: "PENDING" } },
    { $group: { _id: "$partnerUid", totalPendingPaise: { $sum: "$netPayoutPaise" } } },
  ]);
  const pendingPayoutMap = new Map<string, number>();
  for (const p of pendingPayouts) {
    pendingPayoutMap.set(p._id, p.totalPendingPaise);
  }

  const reviewStats = await partnerReviewStats(partnerUids);
  const enrichedPartners = partners.map((p) => {
    const activeAsg = activeAssignmentMap.get(p.uid);
    let computedDutyState: "OFFLINE" | "AVAILABLE" | "BUSY" = "OFFLINE";
    if (p.isOnline) {
      computedDutyState = activeAsg ? "BUSY" : "AVAILABLE";
    }

    let isEligible = true;
    let ineligibilityReason: string | null = null;
    if (p.verificationStatus !== "APPROVED") {
      isEligible = false;
      ineligibilityReason = `KYC_${p.verificationStatus}`;
    } else if (!p.isOnline) {
      isEligible = false;
      ineligibilityReason = "WORKER_OFFLINE";
    } else if (activeAsg) {
      isEligible = false;
      ineligibilityReason = "ACTIVE_JOB_IN_PROGRESS";
    }

    return {
      ...p,
      dutyState: computedDutyState,
      isBusy: Boolean(activeAsg),
      activeAssignment: activeAsg
        ? {
            bookingId: activeAsg.bookingId,
            status: activeAsg.status,
            acceptedAt: activeAsg.acceptedAt,
          }
        : null,
      eligibility: {
        isEligible,
        reason: ineligibilityReason,
      },
      pendingPayoutPaise: pendingPayoutMap.get(p.uid) ?? 0,
      // The profile `rating` field defaults to 4.9 without any reviews; expose the measured value.
      rating: reviewStats.get(p.uid)?.average ?? null,
      reviewCount: reviewStats.get(p.uid)?.count ?? 0,
    };
  });

  const filteredEnriched =
    dutyStatus && dutyStatus !== "ALL"
      ? enrichedPartners.filter((p) => p.dutyState === dutyStatus)
      : enrichedPartners;

  res.json({
    data: filteredEnriched.slice((page - 1) * limit, page * limit),
    pagination: {
      page,
      limit,
      total: filteredEnriched.length,
      totalPages: Math.ceil(filteredEnriched.length / limit),
    },
  });
});

// POST /v1/admin/partners — add or update partner profile
router.post("/partners", requireAdminPermission("partners:write"), async (req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const { uid, fullName, phone, primaryService, zones, verificationStatus } = req.body;

  if (!fullName || !phone || !primaryService) {
    res.status(400).json({ error: "fullName, phone, and primaryService are required." });
    return;
  }

  const partnerUid = uid || `partner-${Date.now().toString(36)}`;
  // Onboarding never grants APPROVED directly: new partners enter KYC review and are approved
  // through the verification state machine. Existing partners keep their current status.
  void verificationStatus;
  const cleanZones = Array.isArray(zones) ? zones.map((z: unknown) => String(z).trim()).filter(Boolean).slice(0, 50) : [];
  const partner = await PartnerProfile.findOneAndUpdate(
    { uid: partnerUid },
    {
      $set: {
        uid: partnerUid,
        fullName: String(fullName).trim(),
        phone: String(phone).trim(),
        primaryService: String(primaryService),
        zones: cleanZones,
      },
      $setOnInsert: {
        verificationStatus: "UNDER_REVIEW",
        isOnline: false,
        reviewNote: "Onboarded via admin console; awaiting KYC review",
      },
    },
    { upsert: true, returnDocument: "after" }
  ).lean();

  await AuditLog.create({
    adminUid: req.adminUser?.uid ?? "unknown",
    adminEmail: req.adminUser?.email ?? null,
    action: "PARTNER_UPSERTED",
    entityType: "PARTNER",
    entityId: partner.uid,
    after: partner,
    ip: req.ip ? String(req.ip) : null,
  });

  res.status(201).json({ data: partner });
});

// PUT /v1/admin/partners/:uid/verify — quick approve/suspend, bound to the KYC state machine
// (ALLOWED_PARTNER_TRANSITIONS is declared below; it is read at request time.)
router.put("/partners/:uid/verify", requireAdminPermission("partners:write"), async (req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const uid = getParam(req, "uid");
  const target = typeof req.body?.verificationStatus === "string" ? req.body.verificationStatus.trim().toUpperCase() : "";

  const existing = await PartnerProfile.findOne({ uid }).lean();
  if (!existing) {
    res.status(404).json({ error: "Partner not found." });
    return;
  }
  const from = String(existing.verificationStatus || "DRAFT");
  const allowed = ALLOWED_PARTNER_TRANSITIONS[from] || [];
  if (!allowed.includes(target)) {
    res.status(409).json({
      error: `Cannot change a partner from ${from} to ${target || "(none)"}. Use the KYC dossier for review decisions.`,
      code: "INVALID_STATE_TRANSITION",
      currentStatus: from,
      allowedTransitions: allowed,
    });
    return;
  }

  const updateFields: Record<string, unknown> = {
    verificationStatus: target,
    reviewedAt: new Date(),
    reviewerUid: req.adminUser?.uid ?? "admin-system",
  };
  if (target === "SUSPENDED" || target === "REJECTED") {
    updateFields["isOnline"] = false;
    updateFields["availabilityStatus"] = "OFFLINE";
  }
  const partner = await PartnerProfile.findOneAndUpdate(
    { uid, verificationStatus: existing.verificationStatus },
    { $set: updateFields },
    { returnDocument: "after" }
  ).lean();
  if (!partner) {
    res.status(409).json({ error: "Partner status changed concurrently. Reload and try again.", code: "PARTNER_STATE_CONFLICT" });
    return;
  }

  await AuditLog.create({
    adminUid: req.adminUser?.uid ?? "unknown",
    adminEmail: req.adminUser?.email ?? null,
    action: "PARTNER_STATUS_CHANGED",
    entityType: "PARTNER",
    entityId: uid,
    before: { verificationStatus: from },
    after: { verificationStatus: target },
    ip: req.ip ? String(req.ip) : null,
  });

  res.json({ data: partner });
});

// ─── Partner KYC Review & Lifecycle State Machine (Part 5.4 / 7.5 / TSK-063) ──

/** Strip full bank account and identity document numbers; the admin console sees masked values only. */
export function redactKycForAdmin(kyc: any): any {
  if (!kyc) return kyc;
  const bank = kyc.bankAccount ? { ...kyc.bankAccount } : undefined;
  if (bank) {
    if (bank.accountNumber && !bank.maskedAccountNumber) bank.maskedAccountNumber = maskAccountNumber(bank.accountNumber);
    delete bank.accountNumber;
    delete bank.accountNumberCiphertext;
    delete bank.accountNumberIv;
    delete bank.accountNumberTag;
    delete bank.accountNumberFingerprint;
    delete bank.accountNumberKeyVersion;
  }
  const documents = Array.isArray(kyc.documents)
    ? kyc.documents.map((d: any) => ({ ...d, documentNumber: maskDocumentNumber(d?.documentNumber) }))
    : kyc.documents;
  return { ...kyc, bankAccount: bank, documents };
}

const ALLOWED_PARTNER_TRANSITIONS: Record<string, string[]> = {
  DRAFT: ["UNDER_REVIEW", "SUBMITTED"],
  SUBMITTED: ["UNDER_REVIEW", "APPROVED", "REJECTED", "ADDITIONAL_INFO_REQUIRED"],
  UNDER_REVIEW: ["APPROVED", "REJECTED", "ADDITIONAL_INFO_REQUIRED"],
  ADDITIONAL_INFO_REQUIRED: ["SUBMITTED", "UNDER_REVIEW"],
  APPROVED: ["SUSPENDED"],
  SUSPENDED: ["APPROVED"],
  REJECTED: [],
};

// GET /v1/admin/partners/:uid/kyc — inspect partner KYC dossier
router.get(
  "/partners/:uid/kyc",
  requireAdminPermission("partners:read"),
  async (req: AdminRequest, res: Response): Promise<void> => {
    try {
      await connectMongo();
      const uid = getParam(req, "uid");

      const partner = await PartnerProfile.findOne({ uid }).lean();
      if (!partner) {
        res.status(404).json({ error: "Partner not found." });
        return;
      }

      let kyc = await PartnerKyc.findOne({ partnerUid: uid }).lean();
      if (!kyc) {
        kyc = {
          partnerUid: uid,
          bankAccount: {
            verificationStatus: "NOT_SUBMITTED",
          },
          documents: [],
          backgroundCheck: {
            status: "NOT_SUBMITTED",
            policeVerificationStatus: "NOT_SUBMITTED",
          },
          onboardingStep: "PROFILE_DETAILS",
          auditTrail: [],
        } as any;
      }

      const redacted = redactKycForAdmin(kyc);
      const [stats] = [(await partnerReviewStats([uid])).get(uid)];
      res.json({
        data: {
          ...redacted,
          partner: { ...partner, rating: stats?.average ?? null, reviewCount: stats?.count ?? 0 },
          kyc: redacted,
          allowedTransitions: ALLOWED_PARTNER_TRANSITIONS[String(partner.verificationStatus || "DRAFT")] || [],
        },
      });
    } catch (err) {
      res.status(500).json({ error: "Failed to fetch partner KYC dossier." });
    }
  },
);

// POST /v1/admin/partners/:uid/kyc/verify-document — approve or reject partner KYC document
router.post(
  "/partners/:uid/kyc/verify-document",
  requireAdminPermission("partners:write"),
  async (req: AdminRequest, res: Response): Promise<void> => {
    try {
      await connectMongo();
      const uid = getParam(req, "uid");
      const { documentType, status, rejectionReason, notes } = req.body;

      if (!documentType || !status || !["VERIFIED", "REJECTED"].includes(status)) {
        res.status(400).json({
          error: "documentType and valid status ('VERIFIED' | 'REJECTED') are required.",
        });
        return;
      }

      const kyc = await PartnerKyc.findOne({ partnerUid: uid });
      if (!kyc) {
        res.status(404).json({ error: "Partner KYC record not found." });
        return;
      }

      const docIndex = kyc.documents.findIndex((d) => d.documentType === documentType);
      if (docIndex < 0) {
        res.status(404).json({ error: `Document type '${documentType}' not found in KYC dossier.` });
        return;
      }

      const now = new Date();
      const adminUid = req.adminUser?.uid ?? "admin-system";
      const doc = kyc.documents[docIndex]!;
      doc.verificationStatus = status;
      doc.verifiedAt = now;
      doc.verifiedBy = adminUid;
      doc.rejectionReason = status === "REJECTED" ? (rejectionReason || notes || "Rejected by admin") : null;

      kyc.auditTrail.push({
        action: `DOCUMENT_${status}`,
        actorUid: adminUid,
        actorRole: "ADMIN",
        toStatus: status,
        timestamp: now,
        notes: notes || `Document ${documentType} marked as ${status}.`,
      });

      await kyc.save();

      await AuditLog.create({
        adminUid,
        adminEmail: req.adminUser?.email ?? null,
        action: status === "VERIFIED" ? "PARTNER_DOCUMENT_VERIFIED" : "PARTNER_DOCUMENT_REJECTED",
        entityType: "PARTNER",
        entityId: uid,
        after: doc,
        ip: req.ip ? String(req.ip) : null,
      });

      res.json({
        data: {
          document: doc,
          kyc,
        },
      });
    } catch (err) {
      res.status(500).json({ error: "Failed to verify partner document." });
    }
  },
);

// POST /v1/admin/partners/:uid/kyc/verify-bank — approve or reject partner bank account
router.post(
  "/partners/:uid/kyc/verify-bank",
  requireAdminPermission("partners:write"),
  async (req: AdminRequest, res: Response): Promise<void> => {
    try {
      await connectMongo();
      const uid = getParam(req, "uid");
      const { status, rejectionReason, notes } = req.body;

      if (!status || !["VERIFIED", "REJECTED"].includes(status)) {
        res.status(400).json({ error: "Valid status ('VERIFIED' | 'REJECTED') is required." });
        return;
      }

      const kyc = await PartnerKyc.findOne({ partnerUid: uid });
      if (!kyc || !kyc.bankAccount || !hasBankAccount(kyc.bankAccount)) {
        res.status(404).json({ error: "Partner bank account details not found." });
        return;
      }

      const now = new Date();
      const adminUid = req.adminUser?.uid ?? "admin-system";
      kyc.bankAccount.verificationStatus = status;
      kyc.bankAccount.verifiedAt = now;
      kyc.bankAccount.verifiedBy = adminUid;
      kyc.bankAccount.rejectionReason =
        status === "REJECTED" ? (rejectionReason || notes || "Rejected by admin") : null;

      kyc.auditTrail.push({
        action: `BANK_${status}`,
        actorUid: adminUid,
        actorRole: "ADMIN",
        toStatus: status,
        timestamp: now,
        notes: notes || `Bank account marked as ${status}.`,
      });

      await kyc.save();

      await AuditLog.create({
        adminUid,
        adminEmail: req.adminUser?.email ?? null,
        action: status === "VERIFIED" ? "PARTNER_BANK_VERIFIED" : "PARTNER_BANK_REJECTED",
        entityType: "PARTNER",
        entityId: uid,
        after: kyc.bankAccount,
        ip: req.ip ? String(req.ip) : null,
      });

      res.json({
        data: {
          bankAccount: kyc.bankAccount,
          kyc,
        },
      });
    } catch (err) {
      res.status(500).json({ error: "Failed to verify partner bank account." });
    }
  },
);

// POST /v1/admin/partners/:uid/kyc/background-check — record background/police verification
router.post(
  "/partners/:uid/kyc/background-check",
  requireAdminPermission("partners:write"),
  async (req: AdminRequest, res: Response): Promise<void> => {
    try {
      await connectMongo();
      const uid = getParam(req, "uid");
      const { status, policeVerificationStatus, agencyName, reportUrl, notes } = req.body;

      let kyc = await PartnerKyc.findOne({ partnerUid: uid });
      if (!kyc) {
        kyc = new PartnerKyc({ partnerUid: uid });
      }

      const now = new Date();
      const adminUid = req.adminUser?.uid ?? "admin-system";

      if (status) {
        kyc.backgroundCheck.status = status;
      }
      if (policeVerificationStatus) {
        kyc.backgroundCheck.policeVerificationStatus = policeVerificationStatus;
      }
      if (agencyName !== undefined) {
        kyc.backgroundCheck.agencyName = agencyName;
      }
      if (reportUrl !== undefined) {
        kyc.backgroundCheck.reportUrl = reportUrl;
      }
      if (notes !== undefined) {
        kyc.backgroundCheck.notes = notes;
      }
      kyc.backgroundCheck.verifiedAt = now;
      kyc.backgroundCheck.verifiedBy = adminUid;

      kyc.auditTrail.push({
        action: "BACKGROUND_CHECK_UPDATED",
        actorUid: adminUid,
        actorRole: "ADMIN",
        toStatus: kyc.backgroundCheck.status,
        timestamp: now,
        notes: notes || "Background check updated by admin.",
      });

      await kyc.save();

      await AuditLog.create({
        adminUid,
        adminEmail: req.adminUser?.email ?? null,
        action: "PARTNER_BACKGROUND_CHECK_UPDATED",
        entityType: "PARTNER",
        entityId: uid,
        after: kyc.backgroundCheck,
        ip: req.ip ? String(req.ip) : null,
      });

      res.json({
        data: {
          backgroundCheck: kyc.backgroundCheck,
          kyc,
        },
      });
    } catch (err) {
      res.status(500).json({ error: "Failed to update background check." });
    }
  },
);

// POST & PUT /v1/admin/partners/:uid/verification-status — partner lifecycle state machine transition
const handlePartnerVerificationStatusTransition = async (req: AdminRequest, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const uid = getParam(req, "uid");
    const targetStatus = req.body.status || req.body.verificationStatus;
    const notes = req.body.notes || req.body.reason || "";

    if (!targetStatus) {
      res.status(400).json({ error: "Target verification status is required." });
      return;
    }

    const partner = await PartnerProfile.findOne({ uid });
    if (!partner) {
      res.status(404).json({ error: "Partner not found." });
      return;
    }

    const currentStatus = partner.verificationStatus || "DRAFT";

    if (currentStatus !== targetStatus) {
      const allowed = ALLOWED_PARTNER_TRANSITIONS[currentStatus] || [];
      if (!allowed.includes(targetStatus)) {
        res.status(422).json({
          error: `Invalid verification status transition from ${currentStatus} to ${targetStatus}.`,
          code: "INVALID_STATE_TRANSITION",
          currentStatus,
          targetStatus,
          allowedTransitions: allowed,
        });
        return;
      }
    }

    const now = new Date();
    const adminUid = req.adminUser?.uid ?? "admin-system";

    partner.verificationStatus = targetStatus;
    partner.reviewedAt = now;
    partner.reviewerUid = adminUid;
    partner.reviewNote = notes;

    if (targetStatus === "SUSPENDED" || targetStatus === "REJECTED") {
      partner.isOnline = false;
      partner.availabilityStatus = "OFFLINE";
    }

    await partner.save();

    const kyc = await PartnerKyc.findOne({ partnerUid: uid });
    if (kyc) {
      if (targetStatus === "APPROVED") {
        kyc.onboardingStep = "ONBOARDED";
      }
      kyc.auditTrail.push({
        action: `STATUS_TRANSITION_${targetStatus}`,
        actorUid: adminUid,
        actorRole: "ADMIN",
        fromStatus: currentStatus,
        toStatus: targetStatus,
        timestamp: now,
        notes: notes || `Admin transitioned partner status from ${currentStatus} to ${targetStatus}`,
      });
      await kyc.save();
    }

    await AuditLog.create({
      adminUid,
      adminEmail: req.adminUser?.email ?? null,
      action: "PARTNER_STATUS_CHANGED",
      entityType: "PARTNER",
      entityId: uid,
      before: { verificationStatus: currentStatus },
      after: { verificationStatus: targetStatus },
      ip: req.ip ? String(req.ip) : null,
    });

    res.json({
      data: partner,
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to update partner verification status." });
  }
};

router.post(
  "/partners/:uid/verification-status",
  requireAdminPermission("partners:write"),
  handlePartnerVerificationStatusTransition,
);
router.put(
  "/partners/:uid/verification-status",
  requireAdminPermission("partners:write"),
  handlePartnerVerificationStatusTransition,
);

// ─── Support Tickets & Reviews Management ─────────────────────────────────────

// GET /v1/admin/support/tickets — list all tickets with booking context & search (ZA-ADM-009)
router.get("/support/tickets", requireAdminAuth, async (req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const status = typeof req.query["status"] === "string" ? req.query["status"] : undefined;
  const search = typeof req.query["search"] === "string" ? req.query["search"].trim() : undefined;
  const filter: Record<string, unknown> = {};

  if (status && status !== "ALL") {
    filter["status"] = status;
  }
  if (search) {
    const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    filter["$or"] = [
      { ticketId: { $regex: escaped, $options: "i" } },
      { customerUid: { $regex: escaped, $options: "i" } },
      { bookingId: { $regex: escaped, $options: "i" } },
      { subject: { $regex: escaped, $options: "i" } },
      { description: { $regex: escaped, $options: "i" } },
    ];
  }

  const tickets = await SupportTicket.find(filter).sort({ createdAt: -1 }).limit(100).lean();

  // Enrich with booking status & payment status where bookingId is linked
  const linkedBookingIds = tickets
    .map((t) => t.bookingId)
    .filter((id): id is string => typeof id === "string" && Boolean(id));

  const bookings = await Booking.find({ bookingId: { $in: linkedBookingIds } }).lean();
  const bookingMap = new Map<string, any>(bookings.map((b: any) => [b.bookingId, b]));

  const enrichedTickets = tickets.map((t) => {
    const b = t.bookingId ? (bookingMap.get(t.bookingId) as any) : null;
    return {
      ...t,
      linkedBooking: b
        ? {
            bookingId: b.bookingId,
            status: b.status,
            paymentStatus: b.paymentStatus,
            totalPaise: b.totalPaise,
            scheduledDate: b.scheduledDate,
            assignedPartnerName: b.assignedPartner?.name || null,
          }
        : null,
    };
  });

  res.json({ data: enrichedTickets });
});

// POST /v1/admin/support/tickets/:ticketId/status — update ticket status
router.post("/support/tickets/:ticketId/status", requireAdminAuth, async (req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const ticketId = getParam(req, "ticketId");
  const { status, resolutionNote } = req.body;

  const validStatuses = ["OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"];
  if (!status || !validStatuses.includes(status)) {
    res.status(400).json({ error: `Status must be one of: ${validStatuses.join(", ")}` });
    return;
  }

  const ticket = await SupportTicket.findOne({ ticketId });
  if (!ticket) {
    res.status(404).json({ error: "Support ticket not found." });
    return;
  }

  ticket.status = status;
  if (resolutionNote) ticket.resolutionNote = resolutionNote;
  if (status === "RESOLVED" || status === "CLOSED") {
    ticket.resolvedBy = req.adminUser?.uid || "admin-system";
    ticket.resolvedAt = new Date();
  }
  await ticket.save();

  await AuditLog.create({
    adminUid: req.adminUser?.uid ?? "unknown",
    adminEmail: req.adminUser?.email ?? null,
    action: "SUPPORT_TICKET_UPDATED",
    entityType: "SUPPORT_TICKET",
    entityId: ticketId,
    after: { status, resolutionNote },
    ip: req.ip ? String(req.ip) : null,
  });

  res.json({ data: ticket });
});

// GET /v1/admin/reviews — list customer reviews
router.get("/reviews", requireAdminAuth, async (_req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const reviews = await Review.find().sort({ createdAt: -1 }).limit(100).lean();
  res.json({ data: reviews });
});

// ─── Demand Pools Admin Endpoints ──────────────────────────────────────────

// GET /v1/admin/demand-pools — list all pools
router.get("/demand-pools", requireAdminAuth, async (_req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const pools = await DemandPool.find().sort({ createdAt: -1 }).lean();
  res.json({ data: pools });
});

// POST /v1/admin/demand-pools — create pool
router.post("/demand-pools", requireAdminAuth, async (req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const pool = await DemandPool.create(req.body);

  await AuditLog.create({
    adminUid: req.adminUser?.uid ?? "unknown",
    adminEmail: req.adminUser?.email ?? null,
    action: "DEMAND_POOL_CREATED",
    entityType: "DEMAND_POOL",
    entityId: pool._id.toString(),
    after: pool.toObject(),
    ip: req.ip ? String(req.ip) : null,
  });

  res.status(201).json({ data: pool });
});

// PATCH /v1/admin/demand-pools/:poolId — update pool
router.patch("/demand-pools/:poolId", requireAdminAuth, async (req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const poolId = getParam(req, "poolId");
  const pool = await DemandPool.findByIdAndUpdate(poolId, { $set: req.body }, { returnDocument: "after" });
  if (!pool) {
    res.status(404).json({ error: "Demand pool not found." });
    return;
  }

  await AuditLog.create({
    adminUid: req.adminUser?.uid ?? "unknown",
    adminEmail: req.adminUser?.email ?? null,
    action: "DEMAND_POOL_UPDATED",
    entityType: "DEMAND_POOL",
    entityId: poolId,
    after: req.body,
    ip: req.ip ? String(req.ip) : null,
  });

  res.json({ data: pool });
});

// GET /v1/admin/demand-pools/:poolId/commitments — view commitments
router.get("/demand-pools/:poolId/commitments", requireAdminAuth, async (req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const poolId = getParam(req, "poolId");
  const commitments = await PoolCommitment.find({ poolId }).sort({ createdAt: -1 }).lean();
  res.json({ data: commitments });
});

// ─── Coupons & Promotions Admin ────────────────────────────────────────────────

// GET /v1/admin/coupons — list all coupons with redemption metrics
router.get("/coupons", async (_req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const coupons = await Coupon.find({}).sort({ createdAt: -1 }).lean();
  res.json({ data: coupons });
});

const adminCreateCouponSchema = z.object({
  code: z.string().min(2).max(20).trim(),
  description: z.string().min(1).trim(),
  discountType: z.enum(["PERCENTAGE", "FIXED_AMOUNT"]),
  discountValue: z.number().min(1),
  maxDiscountPaise: z.number().nullable().optional(),
  minOrderPaise: z.number().min(0).default(0),
  allowedServiceIds: z.array(z.string()).default([]),
  allowedAreaIds: z.array(z.string()).default([]),
  firstTimeUserOnly: z.boolean().default(false),
  totalMaxRedemptions: z.number().nullable().optional(),
  perUserLimit: z.number().min(1).default(1),
  perDeviceLimit: z.number().min(1).default(1),
  perPhoneLimit: z.number().min(1).default(1),
  requiresDesignatedDevice: z.boolean().default(false),
  eligibilityScope: z.enum(["ACCOUNT", "HOUSEHOLD", "CAMPAIGN"]).default("ACCOUNT"),
  deviceSelectionPolicy: z.enum(["FIRST_ELIGIBLE_DEVICE", "ACTIVITY_BASED"]).default("FIRST_ELIGIBLE_DEVICE"),
  allowDeviceReassignment: z.boolean().default(false),
  reassignmentCooldownDays: z.number().default(30),
  maxDeviceReassignments: z.number().default(2),
  requireSupportApprovalForReassignment: z.boolean().default(false),
  startsAt: z.string().optional(),
  expiresAt: z.string().optional(),
  isActive: z.boolean().default(true),
});

// POST /v1/admin/coupons — create or update coupon
router.post("/coupons", async (req: AdminRequest, res: Response): Promise<void> => {
  const parsed = adminCreateCouponSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid coupon data.", details: parsed.error.flatten().fieldErrors });
    return;
  }

  await connectMongo();
  const code = parsed.data.code.toUpperCase().trim();
  const expiresAt = parsed.data.expiresAt
    ? new Date(parsed.data.expiresAt)
    : new Date(Date.now() + 365 * 24 * 3600 * 1000); // 1-year default
  const startsAt = parsed.data.startsAt ? new Date(parsed.data.startsAt) : new Date();

  const coupon = await Coupon.findOneAndUpdate(
    { code },
    {
      ...parsed.data,
      code,
      startsAt,
      expiresAt,
    },
    { upsert: true, returnDocument: "after" },
  );

  await AuditLog.create({
    adminUid: req.adminUser?.uid ?? "unknown",
    adminEmail: req.adminUser?.email ?? null,
    action: "COUPON_UPSERTED",
    entityType: "COUPON",
    entityId: coupon._id.toString(),
    after: coupon.toObject(),
    ip: req.ip ? String(req.ip) : null,
  });

  res.status(201).json({ data: coupon });
});

// PUT /v1/admin/coupons/:id/toggle-active
router.put("/coupons/:id/toggle-active", async (req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const id = getParam(req, "id");
  const coupon = await Coupon.findById(id);
  if (!coupon) {
    res.status(404).json({ error: "Coupon not found." });
    return;
  }

  coupon.isActive = !coupon.isActive;
  await coupon.save();

  await AuditLog.create({
    adminUid: req.adminUser?.uid ?? "unknown",
    adminEmail: req.adminUser?.email ?? null,
    action: "COUPON_TOGGLED",
    entityType: "COUPON",
    entityId: coupon._id.toString(),
    after: { isActive: coupon.isActive },
    ip: req.ip ? String(req.ip) : null,
  });

  res.json({ data: coupon });
});

// GET /v1/admin/coupons/:id/redemptions — audit redemptions for a coupon
router.get("/coupons/:id/redemptions", async (req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const id = getParam(req, "id");
  const coupon = await Coupon.findById(id).lean();
  if (!coupon) {
    res.status(404).json({ error: "Coupon not found." });
    return;
  }

  const redemptions = await CouponRedemption.find({ couponId: coupon._id })
    .sort({ redeemedAt: -1 })
    .limit(200)
    .lean();

  res.json({
    data: {
      coupon,
      redemptions,
      totalCount: redemptions.length,
    },
  });
});

// ─── Device Sessions & Security Admin ──────────────────────────────────────────

// GET /v1/admin/sessions — list active device sessions across the system
router.get("/sessions", async (req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const { userId, deviceId, status } = req.query;

  const query: Record<string, unknown> = {};
  if (userId) query["userId"] = userId;
  if (deviceId) query["deviceId"] = deviceId;
  if (status === "ACTIVE") query["isActive"] = true;
  else if (status === "REVOKED") query["isActive"] = false;

  const sessions = await DeviceSession.find(query)
    .sort({ lastActiveAt: -1, createdAt: -1 })
    .limit(100)
    .lean();

  const totalActive = await DeviceSession.countDocuments({ isActive: true });

  res.json({
    data: {
      sessions,
      totalActive,
    },
  });
});

// GET /v1/admin/users/:uid/sessions — list sessions for specific user
router.get("/users/:uid/sessions", async (req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const uid = getParam(req, "uid");
  const sessions = await DeviceSession.find({ userId: uid })
    .sort({ lastActiveAt: -1 })
    .lean();

  res.json({ data: sessions });
});

// POST /v1/admin/sessions/:sessionId/revoke — force-revoke compromised or suspicious session
router.post("/sessions/:sessionId/revoke", async (req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const sessionId = getParam(req, "sessionId");
  const session = await DeviceSession.findOne({ sessionId });
  if (!session) {
    res.status(404).json({ error: "Session not found." });
    return;
  }

  session.isActive = false;
  session.revokedAt = new Date();
  session.revocationReason = "ADMIN_FORCE_REVOKE";
  await session.save();
  invalidateSessionCache(sessionId);

  await AuditLog.create({
    adminUid: req.adminUser?.uid ?? "unknown",
    adminEmail: req.adminUser?.email ?? null,
    action: "SESSION_FORCE_REVOKED",
    entityType: "DEVICE_SESSION",
    entityId: sessionId,
    after: { userId: session.userId, deviceId: session.deviceId, reason: "ADMIN_FORCE_REVOKE" },
    ip: req.ip ? String(req.ip) : null,
  });

  res.json({
    data: {
      success: true,
      message: `Session ${sessionId} has been forcefully revoked.`,
    },
  });
});

// POST /v1/admin/users/:uid/sessions/revoke-all — force revoke all sessions for a user
router.post("/users/:uid/sessions/revoke-all", async (req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const uid = getParam(req, "uid");
  const now = new Date();

  const sessions = await DeviceSession.find({ userId: uid, isActive: true });
  for (const s of sessions) {
    s.isActive = false;
    s.revokedAt = now;
    s.revocationReason = "ADMIN_FORCE_REVOKE";
    await s.save();
    invalidateSessionCache(s.sessionId);
  }

  await AuditLog.create({
    adminUid: req.adminUser?.uid ?? "unknown",
    adminEmail: req.adminUser?.email ?? null,
    action: "USER_SESSIONS_REVOKED_ALL",
    entityType: "DEVICE_SESSION",
    entityId: uid,
    after: { revokedCount: sessions.length },
    ip: req.ip ? String(req.ip) : null,
  });

  res.json({
    data: {
      success: true,
      message: `Revoked ${sessions.length} sessions for user ${uid}.`,
      revokedCount: sessions.length,
    },
  });
});

// ─── Promotional Device Eligibility Admin ─────────────────────────────────────

// GET /v1/admin/promotional-eligibility — list all promotional device eligibility records
router.get("/promotional-eligibility", async (req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const { scope, scopeId, campaignId } = req.query;

  const query: Record<string, unknown> = {};
  if (scope) query["scope"] = scope;
  if (scopeId) query["scopeId"] = scopeId;
  if (campaignId) query["campaignId"] = campaignId;

  const records = await PromotionalDeviceEligibility.find(query)
    .sort({ updatedAt: -1 })
    .limit(100)
    .lean();

  res.json({ data: records });
});

// POST /v1/admin/promotional-eligibility/reassign — admin authorized device reassignment
router.post("/promotional-eligibility/reassign", async (req: AdminRequest, res: Response): Promise<void> => {
  const { scope, scopeId, campaignId, targetDeviceId, reason } = req.body;
  if (!scope || !scopeId || !targetDeviceId || !reason) {
    res.status(400).json({ error: "scope, scopeId, targetDeviceId, and reason are required." });
    return;
  }

  const result = await reassignPromotionalDevice({
    scope,
    scopeId,
    campaignId,
    newDeviceId: targetDeviceId,
    actorUid: req.adminUser?.uid ?? "admin-system",
    actorRole: "ADMIN",
    reason,
    bypassCooldown: true, // admin override
  });

  if (!result.success) {
    res.status(422).json({ error: result.message });
    return;
  }

  await AuditLog.create({
    adminUid: req.adminUser?.uid ?? "unknown",
    adminEmail: req.adminUser?.email ?? null,
    action: "PROMOTIONAL_DEVICE_REASSIGNED",
    entityType: "PROMOTIONAL_ELIGIBILITY",
    entityId: `${scope}:${scopeId}`,
    after: { newDeviceId: targetDeviceId, reason },
    ip: req.ip ? String(req.ip) : null,
  });

  res.json({ data: result });
});

// ─── Finance & Payment Operations (Part 5.8 / TSK-064) ─────────────────────────

// GET /v1/admin/payments — list payments with filters & pagination
router.get(
  "/payments",
  requireAdminPermission("finance:read"),
  async (req: AdminRequest, res: Response): Promise<void> => {
    try {
      await connectMongo();
      const { status, bookingId, customerUid } = req.query;
      const limit = Math.min(100, Math.max(1, parseInt(String(req.query["limit"] || 50), 10) || 50));
      const skip = Math.max(0, parseInt(String(req.query["skip"] || 0), 10) || 0);

      const filter: Record<string, unknown> = {};
      if (typeof status === "string" && status.trim() && status !== "ALL") {
        filter["status"] = status.trim();
      }
      if (typeof bookingId === "string" && bookingId.trim()) {
        filter["bookingId"] = bookingId.trim();
      }
      if (typeof customerUid === "string" && customerUid.trim()) {
        filter["customerUid"] = customerUid.trim();
      }
      const refundStatus = req.query["refundStatus"];
      if (typeof refundStatus === "string" && /^(NONE|REQUESTED|PROCESSING|COMPLETED|FAILED)$/.test(refundStatus)) {
        filter["refundStatus"] = refundStatus;
      } else if (refundStatus === "ANY") {
        filter["refundStatus"] = { $nin: ["NONE", null] };
      }

      const [payments, total] = await Promise.all([
        Payment.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
        Payment.countDocuments(filter),
      ]);

      res.json({
        data: payments,
        total,
        limit,
        skip,
      });
    } catch (err) {
      res.status(500).json({ error: "Failed to fetch payments." });
    }
  },
);

// GET /v1/admin/finance/summary — finance summary KPIs
router.get(
  "/finance/summary",
  requireAdminPermission("finance:read"),
  async (_req: AdminRequest, res: Response): Promise<void> => {
    try {
      await connectMongo();
      const sumBy = (rows: any[]) => ({ paise: rows[0]?.paise ?? 0, count: rows[0]?.count ?? 0 });
      const nonTest = { isTestBooking: { $ne: true } };
      const [
        gbvRows,
        waivedRows,
        pendingRows,
        passRows,
        capturedRows,
        refundRequestedRows,
        refundCompletedRows,
        completedBookings,
        payoutRows,
      ] = await Promise.all([
        // Gross booking value: every non-test booking that was not abandoned before payment.
        Booking.aggregate([{ $match: { ...nonTest, status: { $nin: ["PENDING_PAYMENT"] } } }, { $group: { _id: null, paise: { $sum: "$totalPaise" }, count: { $sum: 1 } } }]),
        Booking.aggregate([{ $match: { ...nonTest, paymentStatus: "WAIVED" } }, { $group: { _id: null, paise: { $sum: { $ifNull: ["$waivedAmountPaise", "$totalPaise"] } }, count: { $sum: 1 } } }]),
        Booking.aggregate([{ $match: { ...nonTest, paymentStatus: "PENDING", status: { $nin: ["CANCELLED", "REFUNDED"] } } }, { $group: { _id: null, paise: { $sum: "$totalPaise" }, count: { $sum: 1 } } }]),
        Booking.aggregate([{ $match: { ...nonTest, paymentStatus: "PASS_COVERED" } }, { $group: { _id: null, paise: { $sum: "$passAmountRedeemedPaise" }, count: { $sum: 1 } } }]),
        // Customer payments captured by the gateway (including ones later refunded).
        Payment.aggregate([{ $match: { status: { $in: ["CAPTURED", "REFUNDED"] } } }, { $group: { _id: null, paise: { $sum: "$amountPaise" }, count: { $sum: 1 } } }]),
        // Refund requested / in flight — NOT money returned yet.
        Payment.aggregate([{ $match: { status: { $ne: "REFUNDED" }, refundStatus: { $in: ["REQUESTED", "PROCESSING"] } } }, { $group: { _id: null, paise: { $sum: { $cond: [{ $gt: ["$refundAmountPaise", 0] }, "$refundAmountPaise", "$amountPaise"] } }, count: { $sum: 1 } } }]),
        // Refund completed — payment.status becomes REFUNDED only once the money is returned
        // (refund.processed webhook, processed gateway response, or a simulated test-mode refund).
        Payment.aggregate([{ $match: { status: "REFUNDED" } }, { $group: { _id: null, paise: { $sum: { $cond: [{ $gt: ["$refundAmountPaise", 0] }, "$refundAmountPaise", "$amountPaise"] } }, count: { $sum: 1 } } }]),
        Booking.find({ status: "COMPLETED", "assignedPartner.partnerUid": { $exists: true, $ne: null } }).lean(),
        PartnerPayout.aggregate([{ $group: { _id: "$status", paise: { $sum: "$netPayoutPaise" }, count: { $sum: 1 } } }]),
      ]);

      let workerEarningsPaise = 0;
      let completedServiceValuePaise = 0;
      let payableCompletedCount = 0;
      for (const b of completedBookings) {
        if (!isPayableBooking(b)) continue;
        payableCompletedCount += 1;
        workerEarningsPaise += calculatePartnerJobEarnings(b).netEarningsPaise;
        completedServiceValuePaise += Number(b.totalPaise || 0);
      }
      const payoutsByStatus: Record<string, { paise: number; count: number }> = {};
      for (const r of payoutRows) payoutsByStatus[String(r._id)] = { paise: r.paise, count: r.count };

      const captured = sumBy(capturedRows);
      const refundCompleted = sumBy(refundCompletedRows);
      const outstandingPayoutPaise = (payoutsByStatus["PENDING"]?.paise ?? 0) + (payoutsByStatus["PROCESSING"]?.paise ?? 0);

      res.json({
        data: {
          // Legacy fields kept for existing clients.
          grossCapturedPaise: captured.paise,
          capturedCount: captured.count,
          refundedPaise: refundCompleted.paise,
          refundedCount: refundCompleted.count,
          netRevenuePaise: Math.max(0, captured.paise - refundCompleted.paise),
          // Category breakdown (all integer paise).
          categories: {
            grossBookingValue: sumBy(gbvRows),
            paymentsCaptured: captured,
            waived: sumBy(waivedRows),
            passCovered: sumBy(passRows),
            pendingPayment: sumBy(pendingRows),
            refundsRequested: sumBy(refundRequestedRows),
            refundsCompleted: refundCompleted,
            netCollected: { paise: Math.max(0, captured.paise - refundCompleted.paise), count: captured.count },
            completedServiceValue: { paise: completedServiceValuePaise, count: payableCompletedCount },
            workerEarnings: { paise: workerEarningsPaise, count: payableCompletedCount },
            // Signed on purpose: a negative value means worker earnings exceed booking value (a loss).
            platformCommission: { paise: completedServiceValuePaise - workerEarningsPaise, count: payableCompletedCount },
            payoutsSettled: payoutsByStatus["PAID"] ?? { paise: 0, count: 0 },
            outstandingPayouts: {
              paise: outstandingPayoutPaise,
              count: (payoutsByStatus["PENDING"]?.count ?? 0) + (payoutsByStatus["PROCESSING"]?.count ?? 0),
            },
          },
          definitions: {
            grossBookingValue: "Sum of totalPaise for non-test bookings past PENDING_PAYMENT (any later status).",
            paymentsCaptured: "Gateway payments with status CAPTURED or REFUNDED (money that was received).",
            waived: "Bookings with paymentStatus WAIVED. Never counted as paid.",
            passCovered: "Pass value redeemed (passAmountRedeemedPaise) on PASS_COVERED bookings.",
            pendingPayment: "Non-cancelled bookings whose paymentStatus is still PENDING.",
            refundsRequested: "Payments whose refund is REQUESTED or PROCESSING. Not yet returned.",
            refundsCompleted: "Payments whose status is REFUNDED (set only once the refund is processed).",
            workerEarnings: "Sum of calculatePartnerJobEarnings().netEarningsPaise over COMPLETED bookings (what worker apps show).",
            platformCommission: "Completed booking value (totalPaise) minus worker earnings. Negative means the platform paid workers more than the bookings were worth.",
            outstandingPayouts: "Payout records in PENDING or PROCESSING. A payout is settled only when a UTR is recorded.",
          },
          generatedAt: new Date().toISOString(),
        },
      });
    } catch (err) {
      res.status(500).json({ error: "Failed to compute finance summary." });
    }
  },
);

// POST /v1/admin/payments/:bookingId/refund — refund a captured booking payment
// Idempotent and race-safe: the payment is atomically claimed (refundStatus → PROCESSING) before the
// gateway is called, so concurrent clicks cannot refund twice. A live gateway refund that is not yet
// `processed` stays PROCESSING until the refund.processed webhook completes it; only a processed or
// (test-mode) simulated refund is recorded as COMPLETED.
router.post(
  "/payments/:bookingId/refund",
  requireAdminPermission("finance:refund"),
  async (req: AdminRequest, res: Response): Promise<void> => {
    try {
      await connectMongo();
      const bookingId = getParam(req, "bookingId");
      const { reason, note } = req.body || {};
      const refundReason = String(reason || note || "Admin requested refund").slice(0, 300);
      // Owner constraint (CDE-013): a partial-refund top-up needs an explicit reason from the admin.
      const allowPartialTopUp = req.body?.allowPartialTopUp === true;
      const explicitReason = String(reason || note || "").trim();
      if (allowPartialTopUp && explicitReason.length < 5) {
        res.status(400).json({ error: "A partial-refund top-up needs an explicit reason (at least 5 characters).", code: "TOP_UP_REASON_REQUIRED" });
        return;
      }
      const auditAttempt = (outcome: string, extra: Record<string, unknown> = {}) =>
        AuditLog.create({
          adminUid: req.adminUser?.uid ?? "unknown",
          adminEmail: req.adminUser?.email ?? null,
          action: "PAYMENT_REFUND_ATTEMPT",
          entityType: "PAYMENT",
          entityId: bookingId,
          details: { bookingId, outcome, reason: refundReason, allowPartialTopUp, ...extra },
          ip: req.ip ? String(req.ip) : null,
        }).catch((err: unknown) => console.error("[ADMIN-FINANCE] refund attempt audit failed:", (err as Error)?.message));

      const booking = await Booking.findOne({ bookingId }).lean();
      if (!booking) {
        res.status(404).json({ error: "Booking not found." });
        return;
      }

      const claimed = await Payment.findOneAndUpdate(
        // Same claim rules as the customer route (CDE-011): only NONE/FAILED can be claimed, as REQUESTED.
        // REQUESTED = another refund in flight or in doubt; it is never claimed a second time.
        { bookingId, status: "CAPTURED", refundStatus: { $in: ["NONE", "FAILED"] } },
        { $set: { refundStatus: "REQUESTED", refundReason, refundPriorBookingStatus: booking.status } },
        { returnDocument: "after" },
      );
      if (!claimed) {
        const existing = await Payment.findOne({ bookingId }).lean();
        const inFlight = Boolean(existing && existing.status === "CAPTURED" && ["REQUESTED", "PROCESSING"].includes(String(existing.refundStatus)));
        const alreadyRefunded = Boolean(existing && existing.status === "REFUNDED");
        res.status(409).json({
          error: inFlight
            ? "A refund for this booking is already in progress."
            : alreadyRefunded
              ? "This booking has already been refunded."
              : "No captured payment found to refund.",
          code: inFlight ? "REFUND_ALREADY_IN_PROGRESS" : "NO_CAPTURED_PAYMENT",
          refundStatus: existing?.refundStatus ?? null,
        });
        return;
      }

      // With credentials configured the refund always executes on the gateway (sandbox or live).
      // A simulated refund is allowed ONLY in local development (seeded demo payments have no
      // gateway record); anywhere else a missing gateway is refused, never faked (review #7).
      // Simulated only in local development (test mode or no gateway); never staging/production.
      const simulate = isExplicitDevOrTest() && (isTestModeEnabled() || !isRazorpayConfigured());
      const liveGateway = !simulate && isRazorpayConfigured();
      if (!simulate && !liveGateway) {
        await Payment.updateOne({ _id: claimed._id, refundStatus: "REQUESTED" }, { $set: { refundStatus: "NONE" } });
        res.status(503).json({ error: "The payment gateway is not configured, so no refund can be issued.", code: "PAYMENT_GATEWAY_NOT_CONFIGURED" });
        return;
      }
      let refundId = `rfnd_sim_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      let gatewayStatus: string = "simulated";
      let settledRefund: any = null;
      let topUpDetails: Record<string, number> | null = null;
      const priorBookingStatus = booking.status;

      if (liveGateway) {
        const pId = claimed.providerPaymentId || claimed.gatewayPaymentId;
        if (!pId) {
          await Payment.updateOne({ _id: claimed._id, refundStatus: "REQUESTED" }, { $set: { refundStatus: "FAILED" } });
          res.status(409).json({ error: "Payment has no gateway payment id; refund cannot be executed.", code: "NO_GATEWAY_PAYMENT_ID" });
          return;
        }
        // Serialise with other booking changes (CDE-011, review #2): leave the booking's current state with a
        // compare-and-set before calling the gateway, so a concurrent recovery reschedule cannot also land.
        const movedBooking = await Booking.updateOne({ bookingId, status: priorBookingStatus }, { $set: { status: "REFUND_PENDING" } });
        if (movedBooking.matchedCount !== 1) {
          await Payment.updateOne({ _id: claimed._id, refundStatus: "REQUESTED" }, { $set: { refundStatus: "NONE" } });
          res.status(409).json({ error: "The booking changed while the refund was starting. Reload and try again.", code: "BOOKING_CHANGED" });
          return;
        }
        // Provider-verified (CDE-009): adopts an existing refund; an unknown outcome is never recorded as failed.
        const outcome = await executeGatewayRefund({
          gatewayPaymentId: pId,
          amountPaise: claimed.amountPaise,
          notes: { bookingId, reason: refundReason },
          // Explicit, per-request admin decision; never a default (CDE-012, CDE-013).
          allowPartialTopUp,
        });
        if (outcome.kind === "REJECTED") {
          console.error("[ADMIN-FINANCE] Razorpay refund rejected:", outcome.message);
          await auditAttempt("REJECTED", { message: outcome.message });
          await Payment.updateOne({ _id: claimed._id, refundStatus: "REQUESTED" }, { $set: { refundStatus: "FAILED" } });
          if (priorBookingStatus !== "REFUND_PENDING") {
            await Booking.updateOne({ bookingId, status: "REFUND_PENDING" }, { $set: { status: priorBookingStatus } });
          }
          res.status(502).json({ error: "The payment gateway did not accept the refund. No refund was recorded; you can retry.", code: "GATEWAY_REFUND_FAILED" });
          return;
        }
        if (outcome.kind === "PARTIAL_EXISTS") {
          await auditAttempt("PARTIAL_EXISTS", { alreadyRefundedPaise: outcome.refundedPaise });
          await Payment.updateOne(
            { _id: claimed._id, refundStatus: "REQUESTED" },
            { $set: { refundStatus: "FAILED", refundAmountPaise: outcome.refundedPaise, reconciliationNotes: `Partial refund of ${outcome.refundedPaise} of ${claimed.amountPaise} paise exists at the gateway; requires admin triage.`, isOrphanReconciled: true, reconciledAt: new Date() } },
          );
          if (priorBookingStatus !== "REFUND_PENDING") {
            await Booking.updateOne({ bookingId, status: "REFUND_PENDING" }, { $set: { status: priorBookingStatus } });
          }
          res.status(409).json({
            error: `A partial refund of ${outcome.refundedPaise} paise already exists at the gateway. To refund the remainder, retry with allowPartialTopUp: true.`,
            code: "PARTIAL_REFUND_EXISTS",
            refundedPaise: outcome.refundedPaise,
          });
          return;
        }
        if (outcome.kind === "IN_DOUBT") {
          console.error("[ADMIN-FINANCE] Razorpay refund outcome unknown:", outcome.message);
          await auditAttempt("IN_DOUBT", { message: outcome.message });
          // The claim stays REQUESTED and the booking REFUND_PENDING until the reconciler reads provider truth.
          res.status(202).json({
            error: "The gateway did not confirm whether the refund was created. It is being verified automatically; do not issue it again.",
            code: "REFUND_VERIFYING",
            detail: outcome.message,
          });
          return;
        }
        refundId = outcome.refund.id;
        gatewayStatus = String(outcome.refund.status || "pending");
        settledRefund = outcome.refund;
        if (outcome.alreadyRefundedPaise) {
          topUpDetails = {
            alreadyRefundedPaise: outcome.alreadyRefundedPaise,
            topUpPaise: outcome.topUpPaise ?? 0,
            totalRefundedPaise: outcome.alreadyRefundedPaise + (outcome.topUpPaise ?? 0),
          };
        }
      }

      const now = new Date();
      let completed: boolean;
      if (settledRefund) {
        // Conditional writes: never regress a COMPLETED refund recorded meanwhile by the webhook/reconciler.
        completed = (await recordGatewayRefund(claimed._id, bookingId, settledRefund)) === "COMPLETED";
      } else {
        // Local-development simulation only (see above).
        completed = gatewayStatus === "simulated";
        await Payment.updateOne(
          { _id: claimed._id, refundStatus: { $ne: "COMPLETED" } },
          { $set: { status: "REFUNDED", refundStatus: "COMPLETED", refundId, refundAmountPaise: claimed.amountPaise, refundedAt: now } },
        );
        await Booking.updateOne({ bookingId }, { $set: { status: "REFUNDED", paymentStatus: "REFUNDED" } });
      }
      if (completed) {
        await Invoice.updateOne(
          { bookingId },
          {
            $set: {
              status: "REFUNDED",
              "refundDetails.refundedAt": now,
              "refundDetails.amountPaise": claimed.amountPaise,
            },
          },
        ).catch(() => {});

        // Authoritatively issue GST Credit Note under Section 34 CGST Act
        await generateCreditNoteForRefund({
          bookingId,
          refundPaise: claimed.amountPaise,
          reason: "ORDER_CANCELLED",
          refundId,
          gatewayRefundId: settledRefund?.id || refundId,
          notes: refundReason,
        }).catch((err: any) => {
          console.error("[ADMIN-FINANCE] GST credit note generation failed:", err?.message);
        });
        dispatchLifecycleNotification({
          type: "REFUND_PROCESSED",
          recipientUid: booking.customerUid,
          bookingId,
          amount: claimed.amountPaise,
        });

        // 1. Enqueue durable recovery outbox tasks for crash-resilience
        await Promise.allSettled([
          enqueueRecoveryTask({
            taskType: "SLOT_RELEASE",
            entityId: bookingId,
            payload: { availabilitySlotId: booking.availabilitySlotId },
          }),
          enqueueRecoveryTask({
            taskType: "SOCIETY_PASS_SYNC",
            entityId: bookingId,
          }),
          enqueueRecoveryTask({
            taskType: "COUPON_REVERT",
            entityId: bookingId,
          }),
        ]);

        // 2. Fast-path compensations
        await releaseSlotReservation(bookingId, "ADMIN_PAYMENT_REFUNDED").catch(() => {});
        if (booking.availabilitySlotId) {
          await releaseAvailabilitySlotCapacity(booking.availabilitySlotId).catch(() => {});
        }
        await expireSocietyPass(bookingId).catch(() => {});
        await revertCouponRedemption(bookingId).catch(() => {});
      }

      // The refunded booking no longer has live work: close assignments and free the partner.
      const activeAsgs = await Assignment.find({ bookingId, status: { $in: ACTIVE_ASSIGNMENT_STATUSES } }).lean();
      if (activeAsgs.length > 0) {
        await Assignment.updateMany(
          { bookingId, status: { $in: ACTIVE_ASSIGNMENT_STATUSES } },
          {
            $set: { status: "CANCELLED" },
            $push: {
              statusHistory: {
                status: "CANCELLED",
                changedBy: req.adminUser?.uid ?? "admin-system",
                changedAt: now,
                note: `Booking refunded by admin: ${refundReason}`,
              },
            },
          },
        );
        const pUids = [...new Set(activeAsgs.map((a) => a.partnerUid).filter(Boolean))];
        if (pUids.length > 0) {
          await PartnerProfile.updateMany(
            { $or: [{ uid: { $in: pUids } }, { partnerUid: { $in: pUids } }] },
            { $set: { activeAssignment: null, dutyState: "AVAILABLE" } },
          );
        }
      }

      await AuditLog.create({
        adminUid: req.adminUser?.uid ?? "unknown",
        adminEmail: req.adminUser?.email ?? null,
        action: "PAYMENT_REFUNDED",
        entityType: "PAYMENT",
        entityId: claimed.providerPaymentId || claimed.gatewayPaymentId || claimed.bookingId,
        before: { paymentStatus: "CAPTURED", bookingStatus: booking.status },
        details: {
          bookingId,
          amountPaise: claimed.amountPaise,
          reason: refundReason,
          refundId,
          refundStatus: completed ? "COMPLETED" : "PROCESSING",
          gatewayStatus,
          simulated: !liveGateway,
          ...(topUpDetails ? { partialTopUp: topUpDetails } : {}),
        },
        ip: req.ip ? String(req.ip) : null,
      });

      res.status(completed ? 200 : 202).json({
        data: {
          refundId,
          amountPaise: claimed.amountPaise,
          status: completed ? "REFUNDED" : "REFUND_PROCESSING",
          refundStatus: completed ? "COMPLETED" : "PROCESSING",
          simulated: !liveGateway,
        },
      });
    } catch (err) {
      res.status(500).json({ error: "Failed to process refund." });
    }
  },
);

// GET /v1/admin/invoices — list tax invoices with search and filters (Master Spec Domain 5.9 / Part 5.8)
router.get(
  "/invoices",
  requireAdminPermission("finance:read"),
  async (req: AdminRequest, res: Response): Promise<void> => {
    try {
      await connectMongo();
      const status = req.query["status"] as string | undefined;
      const fyCode = req.query["fyCode"] as string | undefined;
      const search = typeof req.query["search"] === "string" ? req.query["search"].trim() : "";
      const page = Math.max(1, parseInt(String(req.query["page"] || "1"), 10) || 1);
      const limit = Math.min(100, Math.max(1, parseInt(String(req.query["limit"] || "20"), 10) || 20));
      const skip = (page - 1) * limit;

      const filter: Record<string, any> = {};
      if (status && status !== "ALL") filter.status = status;
      if (fyCode && fyCode !== "ALL") filter.fyCode = fyCode;
      if (search) {
        filter.$or = [
          { invoiceNumber: { $regex: search, $options: "i" } },
          { bookingId: { $regex: search, $options: "i" } },
          { customerUid: { $regex: search, $options: "i" } },
          { "customer.name": { $regex: search, $options: "i" } },
        ];
      }

      const [invoices, total] = await Promise.all([
        Invoice.find(filter).sort({ issuedAt: -1 }).skip(skip).limit(limit).lean(),
        Invoice.countDocuments(filter),
      ]);

      res.json({
        data: invoices,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit),
        },
      });
    } catch (err: any) {
      res.status(500).json({ error: "Failed to list invoices." });
    }
  },
);

// GET /v1/admin/invoices/:invoiceNumber — retrieve tax invoice details or printable HTML
router.get(
  "/invoices/:invoiceNumber",
  requireAdminPermission("finance:read"),
  async (req: AdminRequest, res: Response): Promise<void> => {
    try {
      await connectMongo();
      const invoiceNumber = getParam(req, "invoiceNumber");
      const invoice = await Invoice.findOne({ invoiceNumber });

      if (!invoice) {
        res.status(404).json({ error: "Invoice not found." });
        return;
      }

      if (req.query["format"] === "html" || req.headers.accept?.includes("text/html")) {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.send(renderInvoiceHtml(invoice));
        return;
      }

      res.json({ data: invoice });
    } catch (err: any) {
      res.status(500).json({ error: "Failed to fetch invoice." });
    }
  },
);

// GET /v1/admin/bookings/:bookingId/invoice — generate or retrieve tax invoice for booking
router.get(
  "/bookings/:bookingId/invoice",
  requireAdminPermission("finance:read"),
  async (req: AdminRequest, res: Response): Promise<void> => {
    try {
      await connectMongo();
      const bookingId = getParam(req, "bookingId");
      const booking = await Booking.findOne({ bookingId }).lean();

      if (!booking) {
        res.status(404).json({ error: "Booking not found." });
        return;
      }

      const invoice = await generateInvoiceForBooking(bookingId);

      if (req.query["format"] === "html" || req.headers.accept?.includes("text/html")) {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.send(renderInvoiceHtml(invoice));
        return;
      }

      res.json({ data: invoice });
    } catch (err: any) {
      res.status(500).json({ error: "Failed to load booking invoice." });
    }
  },
);

// GET /v1/admin/credit-notes — list GST credit notes with search and filters (Section 34 CGST Act)
router.get(
  "/credit-notes",
  requireAdminPermission("finance:read"),
  async (req: AdminRequest, res: Response): Promise<void> => {
    try {
      await connectMongo();
      const status = req.query["status"] as string | undefined;
      const fyCode = req.query["fyCode"] as string | undefined;
      const search = typeof req.query["search"] === "string" ? req.query["search"].trim() : "";
      const page = Math.max(1, parseInt(String(req.query["page"] || "1"), 10) || 1);
      const limit = Math.min(100, Math.max(1, parseInt(String(req.query["limit"] || "20"), 10) || 20));
      const skip = (page - 1) * limit;

      const filter: Record<string, any> = {};
      if (status && status !== "ALL") filter.status = status;
      if (fyCode && fyCode !== "ALL") filter.fyCode = fyCode;
      if (search) {
        filter.$or = [
          { creditNoteNumber: { $regex: search, $options: "i" } },
          { originalInvoiceNumber: { $regex: search, $options: "i" } },
          { bookingId: { $regex: search, $options: "i" } },
          { customerUid: { $regex: search, $options: "i" } },
          { "customer.name": { $regex: search, $options: "i" } },
        ];
      }

      const [creditNotes, total] = await Promise.all([
        CreditNote.find(filter).sort({ issuedAt: -1 }).skip(skip).limit(limit).lean(),
        CreditNote.countDocuments(filter),
      ]);

      res.json({
        data: creditNotes,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit),
        },
      });
    } catch (err: any) {
      res.status(500).json({ error: "Failed to list credit notes." });
    }
  },
);

// GET /v1/admin/credit-notes/:creditNoteNumber — retrieve GST credit note or printable HTML
router.get(
  "/credit-notes/:creditNoteNumber",
  requireAdminPermission("finance:read"),
  async (req: AdminRequest, res: Response): Promise<void> => {
    try {
      await connectMongo();
      const creditNoteNumber = getParam(req, "creditNoteNumber");
      const creditNote = await CreditNote.findOne({ creditNoteNumber });

      if (!creditNote) {
        res.status(404).json({ error: "Credit note not found." });
        return;
      }

      if (req.query["format"] === "html" || req.headers.accept?.includes("text/html")) {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.send(renderCreditNoteHtml(creditNote));
        return;
      }

      res.json({ data: creditNote });
    } catch (err: any) {
      res.status(500).json({ error: "Failed to fetch credit note." });
    }
  },
);

// GET /v1/admin/bookings/:bookingId/credit-notes — retrieve credit notes for a booking
router.get(
  "/bookings/:bookingId/credit-notes",
  requireAdminPermission("finance:read"),
  async (req: AdminRequest, res: Response): Promise<void> => {
    try {
      await connectMongo();
      const bookingId = getParam(req, "bookingId");
      const creditNotes = await CreditNote.find({ bookingId }).sort({ issuedAt: -1 }).lean();

      if (req.query["format"] === "html" || req.headers.accept?.includes("text/html")) {
        if (!creditNotes.length) {
          res.status(404).send("No credit notes found for this booking.");
          return;
        }
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.send(renderCreditNoteHtml(creditNotes[0] as any));
        return;
      }

      res.json({ data: creditNotes });
    } catch (err: any) {
      res.status(500).json({ error: "Failed to load booking credit notes." });
    }
  },
);

// GET /v1/admin/payouts — list payouts with filters & pagination
router.get(
  "/payouts",
  requireAdminPermission("finance:read"),
  async (req: AdminRequest, res: Response): Promise<void> => {
    try {
      await connectMongo();
      const status = req.query["status"] as string | undefined;
      const partnerUid = req.query["partnerUid"] as string | undefined;
      const limit = Math.min(100, Math.max(1, parseInt(String(req.query["limit"] || 50), 10) || 50));
      const skip = Math.max(0, parseInt(String(req.query["skip"] || 0), 10) || 0);

      const filter: Record<string, unknown> = {};
      if (status && status !== "ALL") {
        filter["status"] = status;
      }
      if (partnerUid) {
        filter["partnerUid"] = partnerUid;
      }

      const [payouts, total] = await Promise.all([
        PartnerPayout.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
        PartnerPayout.countDocuments(filter),
      ]);

      // Enrich with partner name
      const pUids = payouts.map((p) => p.partnerUid);
      const partners = await PartnerProfile.find({ uid: { $in: pUids } }).lean();
      const pMap = new Map(partners.map((p) => [p.uid, p]));

      const enriched = payouts.map((p) => ({
        ...p,
        partnerName: pMap.get(p.partnerUid)?.fullName || "Specialist",
        partnerPhone: pMap.get(p.partnerUid)?.phone || "",
      }));

      res.json({
        data: enriched,
        total,
        limit,
        skip,
      });
    } catch (err) {
      res.status(500).json({ error: "Failed to fetch payouts." });
    }
  },
);

// POST /v1/admin/payouts/generate — batch pending payouts for completed, not-yet-paid-out bookings
// Amounts come from calculatePartnerJobEarnings — the same server formula the worker app shows on
// /v1/partner/earnings — so a worker is paid exactly what their app reported. Generation is
// single-flight per process and payout ids are derived from the partner + booking set, so a repeated
// or concurrent run cannot create a second payout for the same bookings.
let payoutGenerationInFlight = false;
router.post(
  "/payouts/generate",
  requireAdminPermission("finance:payout"),
  async (req: AdminRequest, res: Response): Promise<void> => {
    if (payoutGenerationInFlight) {
      res.status(409).json({ error: "Payout generation is already running. Wait for it to finish.", code: "PAYOUT_GENERATION_IN_PROGRESS" });
      return;
    }
    payoutGenerationInFlight = true;
    try {
      await connectMongo();
      const result = await generatePartnerPayouts();
      const payouts = result.generated || [];
      const generatedCount = payouts.length;

      await AuditLog.create({
        adminUid: req.adminUser?.uid ?? "unknown",
        adminEmail: req.adminUser?.email ?? null,
        action: "PAYOUT_GENERATED",
        entityType: "PAYOUT",
        entityId: `BATCH-${Date.now()}`,
        details: {
          generatedCount,
          totalNetPaise: result.totalNetPaise,
          payoutIds: payouts.map((p: any) => p.payoutId),
          legacyDuplicateBookingIds: result.legacyDuplicateBookingIds,
          invalidBookingIds: result.invalidBookingIds,
          recoveredPayoutIds: result.recoveredPayoutIds,
        },
        ip: req.ip ? String(req.ip) : null,
      });

      res.status(201).json({
        data: {
          generatedCount,
          totalNetPaise: result.totalNetPaise,
          payouts,
          legacyDuplicateBookingIds: result.legacyDuplicateBookingIds,
          invalidBookingIds: result.invalidBookingIds,
          recoveredPayoutIds: result.recoveredPayoutIds,
        },
      });
    } catch (err) {
      console.error("[admin] payout generation error:", err);
      res.status(500).json({ error: "Failed to generate payouts." });
    } finally {
      payoutGenerationInFlight = false;
    }
  },
);

// POST /v1/admin/payouts/:payoutId/settle — settle a pending payout with bank UTR
router.post(
  "/payouts/:payoutId/settle",
  requireAdminPermission("finance:payout"),
  async (req: AdminRequest, res: Response): Promise<void> => {
    try {
      await connectMongo();
      const payoutId = getParam(req, "payoutId");
      const body = req.body || {};
      const utr = typeof body.utr === "string" ? body.utr : typeof body.settlementRef === "string" ? body.settlementRef : "";

      if (!utr || !utr.trim() || utr.trim().length > 64) {
        res.status(400).json({ error: "UTR transaction reference is required." });
        return;
      }

      const payout = await PartnerPayout.findOne({ payoutId });
      if (!payout) {
        res.status(404).json({ error: "Payout record not found." });
        return;
      }

      if (payout.status === "PAID") {
        res.status(409).json({
          error: "Payout has already been marked as PAID.",
          code: "PAYOUT_ALREADY_SETTLED",
        });
        return;
      }

      // Compare-and-set so two concurrent settlements cannot both succeed or overwrite the UTR.
      const settled = await PartnerPayout.findOneAndUpdate(
        { payoutId, status: { $ne: "PAID" } },
        {
          $set: {
            status: "PAID",
            utr: utr.trim().toUpperCase(),
            paidAt: new Date(),
            processedBy: req.adminUser?.uid || "admin-system",
          },
        },
        { returnDocument: "after" },
      );
      if (!settled) {
        res.status(409).json({ error: "Payout has already been marked as PAID.", code: "PAYOUT_ALREADY_SETTLED" });
        return;
      }
      payout.utr = settled.utr ?? null;
      payout.paidAt = settled.paidAt ?? null;

      await AuditLog.create({
        adminUid: req.adminUser?.uid ?? "unknown",
        adminEmail: req.adminUser?.email ?? null,
        action: "PAYOUT_SETTLED",
        entityType: "PAYOUT",
        entityId: payoutId,
        details: {
          payoutId,
          partnerUid: payout.partnerUid,
          netPayoutPaise: payout.netPayoutPaise,
          utr: payout.utr,
        },
        ip: req.ip ? String(req.ip) : null,
      });

      res.json({
        data: {
          payoutId,
          status: "PAID",
          utr: payout.utr,
          paidAt: payout.paidAt,
          message: "Payout settled successfully.",
        },
      });
    } catch (err) {
      res.status(500).json({ error: "Failed to settle payout." });
    }
  },
);

// GET /v1/admin/system/status — environment identity & dependency health (no secrets)
router.get("/system/status", requireAdminPermission("overview:read"), async (req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const conn = mongoose.connection;
  let pingMs: number | null = null;
  try {
    const t = Date.now();
    await conn.db?.admin().ping();
    pingMs = Date.now() - t;
  } catch {
    pingMs = null;
  }
  const host = String((conn as any).host || "");
  const hostClass = /^(127\.0\.0\.1|localhost|::1)$/.test(host)
    ? "local"
    : /mongodb\.net$/.test(host)
      ? "atlas"
      : host
        ? "remote"
        : "unknown";
  const keyId = String(process.env["RAZORPAY_KEY_ID"] || "");
  const razorpayMode = !isRazorpayConfigured() ? "not_configured" : keyId.startsWith("rzp_live_") ? "live" : keyId.startsWith("rzp_test_") ? "test" : "unknown";
  res.json({
    data: {
      environment: process.env["NODE_ENV"] ?? "development",
      testMode: isTestModeEnabled(),
      database: {
        name: conn.name || null,
        hostClass,
        connected: conn.readyState === 1,
        readyState: conn.readyState,
        pingMs,
      },
      payments: {
        provider: "razorpay",
        mode: razorpayMode,
        refundsExecuteAgainstGateway: isRazorpayConfigured() && !isTestModeEnabled(),
      },
      realtime: { transport: "polling", note: "No WebSocket/SSE channel exists; clients poll server endpoints." },
      admin: { uid: req.adminUser?.uid ?? null, role: req.adminUser?.role ?? null },
      serverTime: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
    },
  });
});

// GET /v1/admin/customers — read-only customer directory with booking activity
router.get("/customers", requireAdminPermission("support:read"), async (req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const page = Math.max(1, parseInt(String(req.query["page"] || 1), 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(String(req.query["limit"] || 25), 10) || 25));
  const search = String(req.query["search"] || "").trim().slice(0, 80);
  const filter: Record<string, unknown> = {};
  if (search) {
    const rx = { $regex: search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
    filter["$or"] = [{ uid: rx }, { displayName: rx }, { phone: rx }];
  }
  const [total, customers] = await Promise.all([
    UserProfile.countDocuments(filter),
    UserProfile.find(filter, { uid: 1, displayName: 1, phone: 1, createdAt: 1, "addresses.city": 1, "addresses.locality": 1 })
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
  ]);
  const uids = customers.map((c: any) => c.uid);
  const activity = await Booking.aggregate([
    { $match: { customerUid: { $in: uids } } },
    {
      $group: {
        _id: "$customerUid",
        bookings: { $sum: 1 },
        completed: { $sum: { $cond: [{ $eq: ["$status", "COMPLETED"] }, 1, 0] } },
        cancelled: { $sum: { $cond: [{ $eq: ["$status", "CANCELLED"] }, 1, 0] } },
        paidPaise: { $sum: { $cond: [{ $eq: ["$paymentStatus", "PAID"] }, "$amountPaidPaise", 0] } },
        lastBookingAt: { $max: "$createdAt" },
      },
    },
  ]);
  const byUid = new Map(activity.map((a: any) => [a._id, a]));
  res.json({
    data: customers.map((c: any) => {
      const a: any = byUid.get(c.uid);
      const addr = Array.isArray(c.addresses) && c.addresses[0] ? c.addresses[0] : null;
      return {
        uid: c.uid,
        displayName: c.displayName,
        phone: c.phone || null,
        primaryLocality: addr ? [addr.locality, addr.city].filter(Boolean).join(", ") : null,
        createdAt: c.createdAt,
        bookings: a?.bookings ?? 0,
        completed: a?.completed ?? 0,
        cancelled: a?.cancelled ?? 0,
        paidPaise: a?.paidPaise ?? 0,
        lastBookingAt: a?.lastBookingAt ?? null,
      };
    }),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  });
});

// ─── Safety & Emergency Incidents Admin (TSK-SAF-002) ─────────────────────────

// GET /v1/admin/safety/incidents — list all safety incidents with SLA timers & telemetry
router.get("/safety/incidents", requireAdminAuth, async (req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const status = typeof req.query["status"] === "string" ? req.query["status"] : undefined;
  const severity = typeof req.query["severity"] === "string" ? req.query["severity"] : undefined;
  const bookingId = typeof req.query["bookingId"] === "string" ? req.query["bookingId"] : undefined;
  const page = Math.max(1, parseInt(String(req.query["page"] || 1), 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(String(req.query["limit"] || 50), 10) || 50));

  const filter: Record<string, unknown> = {};
  if (status) filter["status"] = status;
  if (severity) filter["severity"] = severity;
  if (bookingId) filter["bookingId"] = bookingId;

  const total = await SafetyIncident.countDocuments(filter);
  const incidents = await SafetyIncident.find(filter)
    .sort({ status: 1, severity: 1, triggeredAt: -1 })
    .skip((page - 1) * limit)
    .limit(limit)
    .lean();

  const now = Date.now();
  const enriched = incidents.map((inc: any) => {
    const triggeredAtMs = new Date(inc.triggeredAt).getTime();
    const elapsedSeconds = Math.max(0, Math.floor((now - triggeredAtMs) / 1000));
    const targetSeconds = inc.targetResponseSeconds || 300;
    const isEscalated = inc.status === "REPORTED" && elapsedSeconds > targetSeconds;
    const targetRemainingSeconds = inc.status === "REPORTED" ? Math.max(0, targetSeconds - elapsedSeconds) : 0;

    return {
      ...inc,
      elapsedSeconds,
      isEscalated,
      targetRemainingSeconds,
    };
  });

  // Calculate live operational telemetry
  const unacknowledgedP0Count = await SafetyIncident.countDocuments({
    severity: "P0",
    status: "REPORTED",
  });
  const allReported = await SafetyIncident.find({ status: "REPORTED" }).select("triggeredAt targetResponseSeconds").lean();
  const escalatedCount = allReported.filter((i: any) => {
    const elapsed = Math.max(0, Math.floor((now - new Date(i.triggeredAt).getTime()) / 1000));
    return elapsed > (i.targetResponseSeconds || 300);
  }).length;

  res.json({
    data: enriched,
    telemetry: {
      totalCount: total,
      unacknowledgedP0Count,
      escalatedCount,
      targetResponseSeconds: 300,
      serverTime: new Date().toISOString(),
    },
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  });
});

// GET /v1/admin/safety/incidents/:incidentId — 360-degree incident detail with booking & audit context
router.get("/safety/incidents/:incidentId", requireAdminAuth, async (req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const incidentId = getParam(req, "incidentId");
  const incident: any = await SafetyIncident.findOne({ incidentId }).lean();
  if (!incident) {
    res.status(404).json({ error: "Safety incident not found." });
    return;
  }

  const now = Date.now();
  const triggeredAtMs = new Date(incident.triggeredAt).getTime();
  const elapsedSeconds = Math.max(0, Math.floor((now - triggeredAtMs) / 1000));
  const targetSeconds = incident.targetResponseSeconds || 300;
  const isEscalated = incident.status === "REPORTED" && elapsedSeconds > targetSeconds;
  const targetRemainingSeconds = incident.status === "REPORTED" ? Math.max(0, targetSeconds - elapsedSeconds) : 0;

  // Enrich with booking context if present
  let bookingContext: any = null;
  let partnerContext: any = null;
  let customerContext: any = null;

  if (incident.bookingId) {
    bookingContext = await Booking.findOne({ bookingId: incident.bookingId }).lean();
    if (bookingContext?.customerUid) {
      customerContext = await UserProfile.findOne({ uid: bookingContext.customerUid }).select("displayName phone email").lean();
    }
    const assignment = await Assignment.findOne({ bookingId: incident.bookingId, status: { $in: ["ACCEPTED", "EN_ROUTE", "ARRIVED", "IN_PROGRESS", "COMPLETED"] } }).lean();
    if (assignment?.partnerUid) {
      partnerContext = await PartnerProfile.findOne({ uid: assignment.partnerUid }).select("fullName phone primaryService").lean();
    }
  }

  res.json({
    data: {
      ...incident,
      elapsedSeconds,
      isEscalated,
      targetRemainingSeconds,
      booking: bookingContext,
      customer: customerContext,
      partner: partnerContext,
    },
  });
});

// POST /v1/admin/safety/incidents/:incidentId/acknowledge — acknowledge incident
router.post("/safety/incidents/:incidentId/acknowledge", requireAdminAuth, async (req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const incidentId = getParam(req, "incidentId");
  const notes = typeof req.body?.notes === "string" ? req.body.notes.trim() : "";

  const incident = await SafetyIncident.findOne({ incidentId });
  if (!incident) {
    res.status(404).json({ error: "Safety incident not found." });
    return;
  }

  if (incident.status !== "REPORTED") {
    res.status(400).json({
      error: `Incident is already in '${incident.status}' status and cannot be re-acknowledged.`,
    });
    return;
  }

  const adminOperator = req.adminUser?.email || req.adminUser?.uid || "admin";
  const now = new Date();

  incident.status = "ACKNOWLEDGED";
  incident.acknowledgedAt = now;
  incident.acknowledgedBy = adminOperator;
  incident.timeline.push({
    action: "ACKNOWLEDGED",
    performedBy: adminOperator,
    timestamp: now,
    notes: notes || "Incident acknowledged by operations control operator.",
  });

  await incident.save();

  await AuditLog.create({
    adminUid: req.adminUser?.uid ?? "unknown",
    adminEmail: req.adminUser?.email ?? null,
    action: "SAFETY_INCIDENT_ACKNOWLEDGED",
    entityType: "SAFETY_INCIDENT",
    entityId: incidentId,
    details: { notes, previousStatus: "REPORTED", newStatus: "ACKNOWLEDGED" },
    ip: req.ip ? String(req.ip) : null,
  }).catch(() => {});

  res.json({
    success: true,
    data: incident,
  });
});

// POST /v1/admin/safety/incidents/:incidentId/assign — assign incident to a dedicated operator
router.post("/safety/incidents/:incidentId/assign", requireAdminAuth, async (req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const incidentId = getParam(req, "incidentId");
  const assignedOperator = typeof req.body?.assignedOperator === "string" ? req.body.assignedOperator.trim() : "";
  const notes = typeof req.body?.notes === "string" ? req.body.notes.trim() : "";

  if (!assignedOperator) {
    res.status(400).json({ error: "assignedOperator is required." });
    return;
  }

  const incident = await SafetyIncident.findOne({ incidentId });
  if (!incident) {
    res.status(404).json({ error: "Safety incident not found." });
    return;
  }

  if (incident.status === "RESOLVED" || incident.status === "FALSE_ALARM") {
    res.status(400).json({
      error: `Incident is already closed as '${incident.status}' and cannot be reassigned.`,
    });
    return;
  }

  const adminOperator = req.adminUser?.email || req.adminUser?.uid || "admin";
  const now = new Date();

  incident.assignedOperator = assignedOperator;
  if (incident.status === "REPORTED" || incident.status === "ACKNOWLEDGED") {
    incident.status = "INVESTIGATING";
  }
  if (!incident.acknowledgedAt) {
    incident.acknowledgedAt = now;
    incident.acknowledgedBy = adminOperator;
  }

  incident.timeline.push({
    action: "ASSIGNED",
    performedBy: adminOperator,
    timestamp: now,
    notes: notes || `Assigned to emergency response operator: ${assignedOperator}`,
  });

  await incident.save();

  await AuditLog.create({
    adminUid: req.adminUser?.uid ?? "unknown",
    adminEmail: req.adminUser?.email ?? null,
    action: "SAFETY_INCIDENT_ASSIGNED",
    entityType: "SAFETY_INCIDENT",
    entityId: incidentId,
    details: { assignedOperator, notes },
    ip: req.ip ? String(req.ip) : null,
  }).catch(() => {});

  res.json({
    success: true,
    data: incident,
  });
});

// POST /v1/admin/safety/incidents/:incidentId/resolve — resolve safety incident with mandatory notes
router.post("/safety/incidents/:incidentId/resolve", requireAdminAuth, async (req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const incidentId = getParam(req, "incidentId");
  const notes = typeof req.body?.notes === "string" ? req.body.notes.trim() : "";
  const outcome: "RESOLVED" | "FALSE_ALARM" = req.body?.outcome === "FALSE_ALARM" ? "FALSE_ALARM" : "RESOLVED";

  if (!notes || notes.length < 5) {
    res.status(400).json({ error: "Resolution notes are required and must be at least 5 characters." });
    return;
  }

  const incident = await SafetyIncident.findOne({ incidentId });
  if (!incident) {
    res.status(404).json({ error: "Safety incident not found." });
    return;
  }

  if (incident.status === "RESOLVED" || incident.status === "FALSE_ALARM") {
    res.status(400).json({ error: `Incident is already resolved as '${incident.status}'.` });
    return;
  }

  const adminOperator = req.adminUser?.email || req.adminUser?.uid || "admin";
  const now = new Date();

  incident.status = outcome;
  incident.resolvedAt = now;
  incident.resolvedBy = adminOperator;
  incident.resolutionNotes = notes;
  if (!incident.acknowledgedAt) {
    incident.acknowledgedAt = now;
    incident.acknowledgedBy = adminOperator;
  }

  incident.timeline.push({
    action: outcome,
    performedBy: adminOperator,
    timestamp: now,
    notes,
  });

  await incident.save();

  await AuditLog.create({
    adminUid: req.adminUser?.uid ?? "unknown",
    adminEmail: req.adminUser?.email ?? null,
    action: "SAFETY_INCIDENT_RESOLVED",
    entityType: "SAFETY_INCIDENT",
    entityId: incidentId,
    details: { outcome, notes, resolvedBy: adminOperator },
    ip: req.ip ? String(req.ip) : null,
  }).catch(() => {});

  res.json({
    success: true,
    data: incident,
  });
});

// ─── Instant Duty Eviction (Master Spec Domain 5.3 Part 20.2 #3 / TSK-SAFETY-EVICT-001) ───

export interface DutyEvictionOptions {
  partnerUid: string;
  adminUid: string;
  adminEmail?: string | null;
  reason: string;
  incidentId?: string | null;
  ip?: string | null;
}

export async function executePartnerDutyEviction(options: DutyEvictionOptions) {
  const partner = await PartnerProfile.findOne({ uid: options.partnerUid });
  if (!partner) {
    return { success: false, code: "PARTNER_NOT_FOUND", error: "Partner profile not found." };
  }

  const now = new Date();
  const priorVerificationStatus = partner.verificationStatus;

  // 1. Atomically suspend partner and clear duty/online states
  const updatedPartner = await PartnerProfile.findOneAndUpdate(
    { uid: options.partnerUid },
    {
      $set: {
        verificationStatus: "SUSPENDED",
        dutyState: "OFFLINE",
        isOnline: false,
        availabilityStatus: "OFFLINE",
        activeAssignment: null,
        reviewNote: `Evicted by admin: ${options.reason}`,
        reviewedAt: now,
        reviewerUid: options.adminUid,
      },
    },
    { returnDocument: "after" }
  );

  // 2. Terminate active location tracking sessions
  await LocationSession.updateMany(
    { partnerUid: options.partnerUid, status: "ACTIVE" },
    { $set: { status: "STOPPED", expiresAt: now } }
  );

  // 3. Cancel active non-terminal assignments and fail-safe unseat bookings
  const activeAssignments = await Assignment.find({
    partnerUid: options.partnerUid,
    status: { $in: ["ASSIGNED", "ACCEPTED", "EN_ROUTE"] },
  });

  let cancelledAssignmentsCount = 0;
  for (const assign of activeAssignments) {
    await Assignment.updateOne(
      { _id: assign._id },
      {
        $set: { status: "CANCELLED" },
        $push: {
          statusHistory: {
            status: "CANCELLED",
            changedBy: options.adminUid,
            changedAt: now,
            note: `Safety Duty Eviction: ${options.reason}`,
          },
        },
      }
    );
    cancelledAssignmentsCount++;

    // Unassign booking and set to ASSIGNMENT_FAILED so customer fulfilment recovery can reschedule or refund
    await Booking.updateOne(
      {
        bookingId: assign.bookingId,
        status: { $in: ["PARTNER_ASSIGNED", "PARTNER_EN_ROUTE"] },
      },
      {
        $set: {
          status: "ASSIGNMENT_FAILED",
          assignedPartner: null,
        },
        $push: {
          statusHistory: {
            status: "ASSIGNMENT_FAILED",
            changedBy: options.adminUid,
            changedAt: now,
            note: `Partner evicted for safety reasons: ${options.reason}`,
          },
        },
      }
    );
  }

  // 4. Update safety incident timeline if incident context provided
  if (options.incidentId) {
    const incident = await SafetyIncident.findOne({ incidentId: options.incidentId });
    if (incident) {
      incident.timeline.push({
        action: "PARTNER_DUTY_EVICTED",
        performedBy: options.adminEmail || options.adminUid,
        timestamp: now,
        notes: options.reason,
      });
      await incident.save();
    }
  }

  // 5. Create AuditLog record
  await AuditLog.create({
    adminUid: options.adminUid,
    adminEmail: options.adminEmail ?? null,
    action: "PARTNER_DUTY_EVICTED",
    entityType: "PARTNER",
    entityId: options.partnerUid,
    before: { verificationStatus: priorVerificationStatus },
    after: { verificationStatus: "SUSPENDED", dutyState: "OFFLINE", isOnline: false },
    details: {
      reason: options.reason,
      incidentId: options.incidentId || null,
      cancelledAssignmentsCount,
    },
    ip: options.ip || null,
  }).catch(() => {});

  // 6. Send push/lifecycle alert to the evicted specialist
  try {
    dispatchLifecycleNotification({
      type: "SAFETY_ALERT",
      recipientUid: options.partnerUid,
      customTitle: "Account Duty Suspended",
      customBody: "Your partner duty access has been suspended following an operational safety review.",
      data: { reason: options.reason, incidentId: options.incidentId || undefined },
    });
  } catch {
    // Non-blocking notification
  }

  return {
    success: true,
    partnerUid: options.partnerUid,
    verificationStatus: "SUSPENDED",
    dutyState: "OFFLINE",
    isOnline: false,
    cancelledAssignmentsCount,
    updatedPartner,
  };
}

// POST /v1/admin/safety/incidents/:incidentId/evict-partner — one-click duty eviction from incident
router.post(
  "/safety/incidents/:incidentId/evict-partner",
  requireAdminPermission("support:write"),
  async (req: AdminRequest, res: Response): Promise<void> => {
    await connectMongo();
    const incidentId = getParam(req, "incidentId");
    const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";

    if (!reason || reason.length < 5) {
      res.status(400).json({ error: "Eviction reason is required and must be at least 5 characters." });
      return;
    }

    const incident = await SafetyIncident.findOne({ incidentId }).lean();
    if (!incident) {
      res.status(404).json({ error: "Safety incident not found." });
      return;
    }

    let partnerUid = typeof req.body?.partnerUid === "string" ? req.body.partnerUid.trim() : "";
    if (!partnerUid && incident.bookingId) {
      const booking = await Booking.findOne({ bookingId: incident.bookingId }).lean();
      partnerUid = booking?.assignedPartner?.partnerUid || "";
    }
    if (!partnerUid && incident.bookingId) {
      const assign = await Assignment.findOne({ bookingId: incident.bookingId })
        .sort({ createdAt: -1 })
        .lean();
      partnerUid = assign?.partnerUid || "";
    }

    if (!partnerUid) {
      res.status(400).json({
        error: "No partner found associated with this safety incident. Provide partnerUid explicitly.",
        code: "NO_PARTNER_ASSOCIATED",
      });
      return;
    }

    const adminUid = req.adminUser?.uid ?? "unknown";
    const adminEmail = req.adminUser?.email ?? null;

    const result = await executePartnerDutyEviction({
      partnerUid,
      adminUid,
      adminEmail,
      reason,
      incidentId,
      ip: req.ip ? String(req.ip) : null,
    });

    if (!result.success) {
      res.status(result.code === "PARTNER_NOT_FOUND" ? 404 : 400).json(result);
      return;
    }

    res.json({
      success: true,
      data: result,
    });
  }
);

// POST /v1/admin/partners/:uid/evict — direct duty eviction by partner UID
router.post(
  "/partners/:uid/evict",
  requireAdminPermission("partners:write"),
  async (req: AdminRequest, res: Response): Promise<void> => {
    await connectMongo();
    const uid = getParam(req, "uid");
    const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";

    if (!reason || reason.length < 5) {
      res.status(400).json({ error: "Eviction reason is required and must be at least 5 characters." });
      return;
    }

    const adminUid = req.adminUser?.uid ?? "unknown";
    const adminEmail = req.adminUser?.email ?? null;

    const result = await executePartnerDutyEviction({
      partnerUid: uid,
      adminUid,
      adminEmail,
      reason,
      ip: req.ip ? String(req.ip) : null,
    });

    if (!result.success) {
      res.status(result.code === "PARTNER_NOT_FOUND" ? 404 : 400).json(result);
      return;
    }

    res.json({
      success: true,
      data: result,
    });
  }
);


// ─── Global search (TSK-PAYMENT-WORKER-UX-001, P3 admin) ─────────────────────
// One box for bookings, customers and specialists. Each group is returned only when the role can
// read it; queries are escaped, bounded and projection-limited.
router.get("/search", requireAdminPermission("overview:read"), async (req: AdminRequest, res: Response): Promise<void> => {
  const q = String(req.query["q"] || "").trim().slice(0, 60);
  if (q.length < 2) {
    res.json({ data: { query: q, bookings: [], customers: [], partners: [] } });
    return;
  }
  await connectMongo();
  const role = req.adminUser?.role;
  const rx = { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
  const digits = q.replace(/\D/g, "");
  const phoneRx = digits.length >= 4 ? { $regex: digits.slice(-10), $options: "i" } : null;
  const LIMIT = 6;
  const [bookings, customers, partners] = await Promise.all([
    hasAdminPermission(role, "dispatch:read")
      ? Booking.find({ $or: [{ bookingId: rx }, { customerUid: rx }, { "assignedPartner.name": rx }] }, { bookingId: 1, status: 1, paymentStatus: 1, scheduledDate: 1, "items.serviceName": 1, "address.locality": 1 })
          .sort({ createdAt: -1 })
          .limit(LIMIT)
          .lean()
      : Promise.resolve(null),
    hasAdminPermission(role, "support:read")
      ? UserProfile.find({ $or: [{ uid: rx }, { displayName: rx }, ...(phoneRx ? [{ phone: phoneRx }] : [])] }, { uid: 1, displayName: 1, phone: 1 }).limit(LIMIT).lean()
      : Promise.resolve(null),
    hasAdminPermission(role, "partners:read")
      ? PartnerProfile.find({ $or: [{ uid: rx }, { fullName: rx }, ...(phoneRx ? [{ phone: phoneRx }] : [])] }, { uid: 1, fullName: 1, phone: 1, verificationStatus: 1, isDemoAccount: 1 }).limit(LIMIT).lean()
      : Promise.resolve(null),
  ]);
  res.json({
    data: {
      query: q,
      bookings: (bookings || []).map((b: any) => ({
        bookingId: b.bookingId,
        status: b.status,
        paymentStatus: b.paymentStatus,
        scheduledDate: b.scheduledDate,
        serviceName: b.items?.[0]?.serviceName ?? null,
        locality: b.address?.locality ?? null,
      })),
      customers: (customers || []).map((c: any) => ({ uid: c.uid, displayName: c.displayName ?? null, phone: c.phone ?? null })),
      partners: (partners || []).map((p: any) => ({ uid: p.uid, fullName: p.fullName, phone: p.phone ?? null, verificationStatus: p.verificationStatus, isDemoAccount: p.isDemoAccount === true })),
      hidden: [
        ...(bookings === null ? ["bookings"] : []),
        ...(customers === null ? ["customers"] : []),
        ...(partners === null ? ["partners"] : []),
      ],
    },
  });
});

// ─── Platform settings (TSK-PAYMENT-WORKER-UX-001, P4) ───────────────────────
// A closed, validated, audited registry (services/platform-settings.ts). No secrets, no payment
// verification switches, no commercial policy. Writes are all-or-nothing and version-checked.

router.get("/settings", requireAdminPermission("settings:read"), async (_req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const values = await getAllSettings();
  res.json({
    data: SETTINGS_REGISTRY.map((d) => {
      const v = values.get(d.key)!;
      return {
        key: d.key,
        group: d.group,
        label: d.label,
        description: d.description,
        type: d.type,
        value: v.value,
        defaultValue: d.default,
        isDefault: v.isDefault,
        version: v.version,
        updatedAt: v.updatedAt,
        updatedBy: v.updatedBy,
        ...(d.min !== undefined ? { min: d.min } : {}),
        ...(d.max !== undefined ? { max: d.max } : {}),
        ...(d.maxLength !== undefined ? { maxLength: d.maxLength } : {}),
        ...(d.options ? { options: d.options } : {}),
        ...(d.placeholders ? { placeholders: d.placeholders } : {}),
        public: d.public,
        consumer: d.consumer,
      };
    }),
  });
});

const settingsUpdateSchema = z.object({
  changes: z.record(z.string().min(1).max(80), z.union([z.boolean(), z.number(), z.string().max(400)])),
  expectedVersions: z.record(z.string(), z.number().int().min(0)).optional(),
  reason: z.string().trim().max(300).optional(),
});

router.put("/settings", requireAdminPermission("settings:write"), async (req: AdminRequest, res: Response): Promise<void> => {
  const parsed = settingsUpdateSchema.safeParse(req.body);
  if (!parsed.success || Object.keys(parsed.data.changes).length === 0) {
    res.status(400).json({ error: "Send at least one setting to change.", code: "INVALID_SETTINGS_PAYLOAD" });
    return;
  }
  if (Object.keys(parsed.data.changes).length > 40) {
    res.status(400).json({ error: "Too many settings in one change.", code: "INVALID_SETTINGS_PAYLOAD" });
    return;
  }
  await connectMongo();
  const actor = req.adminUser?.uid ?? "unknown";
  const audit = async (c: { key: string; before: unknown; after: unknown }) =>
      AuditLog.create({
        adminUid: actor,
        adminEmail: req.adminUser?.email ?? null,
        action: "SETTINGS_UPDATED",
        entityType: "PLATFORM_SETTING",
        entityId: c.key,
        before: { value: c.before },
        after: { value: c.after },
        details: { reason: parsed.data.reason || null },
        ip: req.ip ? String(req.ip) : null,
      });
  try {
    const applied = await updateSettings(parsed.data.changes, parsed.data.expectedVersions ?? {}, actor);
    for (const c of applied) await audit(c);
    res.json({ data: { applied } });
  } catch (err) {
    if (err instanceof SettingsValidationError) {
      res.status(422).json({ error: "Some settings are invalid.", code: "SETTINGS_INVALID", fields: err.errors });
      return;
    }
    if (err instanceof SettingsConflictError) {
      for (const c of err.applied) await audit(c);
      res.status(409).json({
        error: err.applied.length
          ? `Someone else changed ${err.keys.join(", ")} at the same time. ${err.applied.length} other change(s) were saved; reload to review.`
          : err.message,
        code: "SETTINGS_VERSION_CONFLICT",
        keys: err.keys,
        applied: err.applied.map((c) => c.key),
      });
      return;
    }
    throw err;
  }
});

router.get("/settings/history", requireAdminPermission("settings:read"), async (req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const limit = Math.min(100, Math.max(1, Number(req.query["limit"]) || 20));
  const rows = await AuditLog.find({ action: "SETTINGS_UPDATED" }).sort({ createdAt: -1 }).limit(limit).lean();
  res.json({
    data: rows.map((r: any) => ({
      id: String(r._id),
      key: r.entityId,
      before: r.before?.value ?? null,
      after: r.after?.value ?? null,
      reason: r.details?.reason ?? null,
      adminUid: r.adminUid,
      adminEmail: r.adminEmail ?? null,
      at: r.createdAt,
    })),
  });
});

export default router;
