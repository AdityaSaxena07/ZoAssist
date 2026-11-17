import { Router, type Request, type Response, type NextFunction } from "express";
import { timingSafeEqual } from "node:crypto";
import { isProduction, isExplicitDevOrTest, isTestModeEnabled } from "../lib/env-validator.js";
import { isRazorpayConfigured, createRazorpayRefund } from "../lib/razorpay.js";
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
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { Assignment } from "../models/Assignment.js";
import { PartnerProfile, SupportTicket, Review } from "../models/Other.js";
import { PartnerKyc } from "../models/PartnerKyc.js";
import { DemandPool, PoolCommitment } from "../models/DemandPool.js";
import { verifyBearerToken } from "../lib/firebase-admin.js";
import { invalidateSessionCache } from "../middleware/auth.js";
import { z } from "zod";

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
  | "dispatch:read"
  | "dispatch:write"
  | "partners:read"
  | "partners:write"
  | "audit:read";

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

// GET /v1/admin/overview — Operations Dashboard Summary & Telemetry (ZA-ADM-001)
router.get("/overview", requireAdminPermission("overview:read"), async (_req: Request, res: Response): Promise<void> => {
  await connectMongo();
  const [
    servicesCount,
    activeServicesCount,
    areasCount,
    logsCount,
    bookingsCount,
    activeBookingsCount,
    completedBookingsCount,
    cancelledBookingsCount,
    unassignedBookingsCount,
    partnersCount,
    onlinePartnersCount,
    openTicketsCount,
  ] = await Promise.all([
    ServiceDefinition.countDocuments({}),
    ServiceDefinition.countDocuments({ isActive: true, isDraftOnly: false }),
    ServiceArea.countDocuments({}),
    AuditLog.countDocuments({}),
    Booking.countDocuments({}),
    Booking.countDocuments({
      status: { $in: ["CONFIRMED", "PARTNER_ASSIGNED", "PARTNER_EN_ROUTE", "PARTNER_ARRIVED", "IN_PROGRESS"] },
    }),
    Booking.countDocuments({ status: "COMPLETED" }),
    Booking.countDocuments({ status: "CANCELLED" }),
    Booking.countDocuments({
      status: "CONFIRMED",
      $or: [{ assignedPartner: null }, { "assignedPartner.partnerUid": { $exists: false } }],
    }),
    PartnerProfile.countDocuments({ verificationStatus: "APPROVED" }),
    PartnerProfile.countDocuments({ verificationStatus: "APPROVED", isOnline: true }),
    SupportTicket.countDocuments({ status: { $in: ["OPEN", "IN_PROGRESS"] } }),
  ]);

  const [cashRevenueAgg, passRedeemedAgg, testBookingsAgg, refundAgg, areaBreakdownAgg] = await Promise.all([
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
  ]);

  const totalCashCollectedPaise = cashRevenueAgg[0]?.total ?? 0;
  const passRedemptionValuePaise = passRedeemedAgg[0]?.total ?? 0;
  const testBookingValuePaise = testBookingsAgg[0]?.total ?? 0;
  const testBookingsCount = testBookingsAgg[0]?.count ?? 0;
  const totalRefundedPaise = refundAgg[0]?.total ?? 0;
  const refundsCount = refundAgg[0]?.count ?? 0;
  const netRevenuePaise = Math.max(0, totalCashCollectedPaise - totalRefundedPaise);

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

  res.json({
    data: {
      servicesCount,
      activeServicesCount,
      areasCount,
      logsCount,
      bookingsCount,
      activeBookingsCount,
      completedBookingsCount,
      cancelledBookingsCount,
      unassignedBookingsCount,
      partnersCount,
      onlinePartnersCount,
      totalRevenuePaise: totalCashCollectedPaise,
      totalRefundedPaise,
      refundsCount,
      netRevenuePaise,
      passRedemptionValuePaise,
      testBookingValuePaise,
      testBookingsCount,
      openTicketsCount,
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

// GET /v1/admin/services
router.get("/services", async (_req: Request, res: Response): Promise<void> => {
  await connectMongo();
  const services = await ServiceDefinition.find({}).sort({ sortOrder: 1, name: 1 }).lean();
  const serviceIds = services.map((s) => s.slug);

  const [options, addOns] = await Promise.all([
    TaskOption.find({ serviceId: { $in: serviceIds } }).lean(),
    AddOn.find({ serviceId: { $in: serviceIds } }).lean(),
  ]);

  const data = services.map((s) => ({
    ...s,
    id: s.slug,
    taskOptions: options.filter((o) => o.serviceId === s.slug),
    addOns: addOns.filter((a) => a.serviceId === s.slug),
  }));

  res.json({ data });
});

// PUT /v1/admin/services/:slug
router.put("/services/:slug", async (req: Request & { adminUser?: any }, res: Response): Promise<void> => {
  await connectMongo();
  const slug = getParam(req, "slug");
  const before = await ServiceDefinition.findOne({ slug }).lean();
  if (!before) {
    res.status(404).json({ error: "Service not found." });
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
    "isActive",
    "isDraftOnly",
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

  res.json({ data: updated });
});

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

    if (Array.isArray(options)) {
      for (const opt of options) {
        if (opt.id && typeof opt.unitPaise === "number") {
          const up = await TaskOption.findByIdAndUpdate(
            opt.id,
            { $set: { unitPaise: opt.unitPaise } },
            { returnDocument: "after" },
          ).lean();
          if (up) updatedOptions.push(up);
        }
      }
    }

    if (Array.isArray(addOns)) {
      for (const add of addOns) {
        if (add.id && typeof add.unitPaise === "number") {
          const up = await AddOn.findByIdAndUpdate(
            add.id,
            { $set: { unitPaise: add.unitPaise } },
            { returnDocument: "after" },
          ).lean();
          if (up) updatedAddOns.push(up);
        }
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
  const limit = Math.min(100, Math.max(1, Number(req.query["limit"] || 50)));
  const logs = await AuditLog.find({}).sort({ createdAt: -1 }).limit(limit).lean();
  res.json({ data: logs });
});

// ─── Coupons Admin ────────────────────────────────────────────────────────────

router.get("/coupons", requireAdminPermission("promotions:read"), async (_req: Request, res: Response): Promise<void> => {
  await connectMongo();
  const coupons = await Coupon.find().sort({ createdAt: -1 }).lean();
  res.json({ data: coupons });
});

router.post("/coupons", requireAdminPermission("promotions:write"), async (req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const { code, description, discountType, discountValue, maxDiscountPaise, minOrderPaise, isActive, expiresAt } = req.body;
  if (!code || !description || !discountType || !discountValue) {
    res.status(400).json({ error: "Missing required coupon fields." });
    return;
  }
  const coupon = await Coupon.findOneAndUpdate(
    { code: String(code).toUpperCase().trim() },
    {
      code: String(code).toUpperCase().trim(),
      description,
      discountType,
      discountValue: Number(discountValue),
      maxDiscountPaise: maxDiscountPaise ? Number(maxDiscountPaise) : null,
      minOrderPaise: minOrderPaise ? Number(minOrderPaise) : 0,
      isActive: isActive !== false,
      expiresAt: expiresAt ? new Date(expiresAt) : new Date(Date.now() + 60 * 86400 * 1000),
    },
    { upsert: true, returnDocument: "after" },
  ).lean();

  await AuditLog.create({
    adminUid: req.adminUser?.uid ?? "unknown",
    adminEmail: req.adminUser?.email ?? null,
    action: "COUPON_UPSERTED",
    entityType: "COUPON",
    entityId: coupon.code,
    after: coupon,
    ip: req.ip ? String(req.ip) : null,
  });

  res.status(201).json({ data: coupon });
});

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

// GET /v1/admin/bookings — list all customer bookings
router.get("/bookings", requireAdminAuth, async (req: Request, res: Response): Promise<void> => {
  await connectMongo();
  const status = req.query["status"] as string | undefined;
  const filter: Record<string, unknown> = {};
  if (status && status !== "ALL") {
    filter["status"] = status;
  }

  const bookings = await Booking.find(filter).sort({ createdAt: -1 }).limit(100).lean();
  res.json({ data: bookings });
});

// GET /v1/admin/bookings/:bookingId — full details
router.get("/bookings/:bookingId", requireAdminAuth, async (req: Request, res: Response): Promise<void> => {
  await connectMongo();
  const bookingId = getParam(req, "bookingId");
  const booking = await Booking.findOne({ bookingId }).lean();
  if (!booking) {
    res.status(404).json({ error: "Booking not found." });
    return;
  }
  const assignment = await Assignment.findOne({ bookingId }).lean();
  res.json({ data: { booking, assignment } });
});

// POST /v1/admin/bookings/:bookingId/assign — dispatch to a partner
router.post("/bookings/:bookingId/assign", requireAdminPermission("dispatch:write"), async (req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const bookingId = getParam(req, "bookingId");
  const { partnerUid, name, phone, rating } = req.body;

  if (!partnerUid) {
    res.status(400).json({ error: "partnerUid is required." });
    return;
  }

  const booking = await Booking.findOne({ bookingId });
  if (!booking) {
    res.status(404).json({ error: "Booking not found." });
    return;
  }

  // Update booking assigned partner
  booking.assignedPartner = {
    partnerUid,
    name: name ?? "Verified Specialist",
    phone: phone ?? "+91 98765 43210",
    rating: Number(rating ?? 4.9),
    avatarUrl: "https://images.unsplash.com/photo-1544005313-94ddf0286df2?w=160&auto=format&fit=crop&q=80",
    verificationStatus: "VERIFIED",
  };
  booking.status = "PARTNER_ASSIGNED";
  await booking.save();

  // Create or update assignment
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
    after: { booking, assignment },
    ip: req.ip ? String(req.ip) : null,
  });

  res.json({ data: { booking, assignment } });
});

// POST /v1/admin/bookings/:bookingId/status — admin override status
router.post("/bookings/:bookingId/status", requireAdminAuth, async (req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const bookingId = getParam(req, "bookingId");
  const { status, note } = req.body;

  const validStatuses = [
    "PENDING_PAYMENT",
    "CONFIRMED",
    "PARTNER_ASSIGNED",
    "PARTNER_EN_ROUTE",
    "PARTNER_ARRIVED",
    "IN_PROGRESS",
    "COMPLETED",
    "CANCELLED",
  ];

  if (!status || !validStatuses.includes(status)) {
    res.status(400).json({ error: `Invalid status. Must be one of: ${validStatuses.join(", ")}` });
    return;
  }

  const booking = await Booking.findOne({ bookingId });
  if (!booking) {
    res.status(404).json({ error: "Booking not found." });
    return;
  }

  const prevStatus = booking.status;
  booking.status = status;
  await booking.save();

  const assignmentStatusMap: Record<string, string> = {
    PARTNER_ASSIGNED: "ASSIGNED",
    PARTNER_EN_ROUTE: "EN_ROUTE",
    PARTNER_ARRIVED: "ARRIVED",
    IN_PROGRESS: "IN_PROGRESS",
    COMPLETED: "COMPLETED",
    CANCELLED: "CANCELLED",
  };

  if (assignmentStatusMap[status]) {
    await Assignment.findOneAndUpdate(
      { bookingId },
      {
        status: assignmentStatusMap[status],
        $push: {
          statusHistory: {
            status: assignmentStatusMap[status],
            changedBy: req.adminUser?.uid ?? "admin-system",
            changedAt: new Date(),
            note: note ?? `Status transitioned from ${prevStatus} to ${status} via admin portal`,
          },
        },
      }
    );
  }

  await AuditLog.create({
    adminUid: req.adminUser?.uid ?? "unknown",
    adminEmail: req.adminUser?.email ?? null,
    action: "BOOKING_STATUS_CHANGED",
    entityType: "BOOKING",
    entityId: bookingId,
    before: { status: prevStatus },
    after: { status, note },
    ip: req.ip ? String(req.ip) : null,
  });

  res.json({ data: { bookingId, status } });
});

// ─── Partners Roster Admin ────────────────────────────────────────────────────

// GET /v1/admin/partners — list partner profiles
router.get("/partners", requireAdminAuth, async (_req: Request, res: Response): Promise<void> => {
  await connectMongo();
  const partners = await PartnerProfile.find().sort({ createdAt: -1 }).lean();
  res.json({ data: partners });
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
  const partner = await PartnerProfile.findOneAndUpdate(
    { uid: partnerUid },
    {
      uid: partnerUid,
      fullName: String(fullName).trim(),
      phone: String(phone).trim(),
      primaryService,
      zones: Array.isArray(zones) ? zones : ["greater-noida"],
      verificationStatus: verificationStatus ?? "APPROVED",
      reviewerUid: req.adminUser?.uid ?? "admin-system",
      reviewedAt: new Date(),
      reviewNote: "Verified and onboarded via Admin Engine",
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

// PUT /v1/admin/partners/:uid/verify — toggle partner verification
router.put("/partners/:uid/verify", requireAdminAuth, async (req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const uid = getParam(req, "uid");
  const { verificationStatus } = req.body;

  const updateFields: Record<string, unknown> = {
    verificationStatus: verificationStatus ?? "APPROVED",
    reviewedAt: new Date(),
    reviewerUid: req.adminUser?.uid ?? "admin-system",
  };

  if (verificationStatus === "SUSPENDED" || verificationStatus === "REJECTED") {
    updateFields["isOnline"] = false;
    updateFields["availabilityStatus"] = "OFFLINE";
  }

  const partner = await PartnerProfile.findOneAndUpdate(
    { uid },
    updateFields,
    { returnDocument: "after" }
  ).lean();

  if (!partner) {
    res.status(404).json({ error: "Partner not found." });
    return;
  }

  res.json({ data: partner });
});

// ─── Partner KYC Review & Lifecycle State Machine (Part 5.4 / 7.5 / TSK-063) ──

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

      res.json({
        data: {
          ...kyc,
          partner,
          kyc,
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
      if (!kyc || !kyc.bankAccount || !kyc.bankAccount.accountNumber) {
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

// POST /v1/admin/partners/:uid/verification-status — partner lifecycle state machine transition
router.post(
  "/partners/:uid/verification-status",
  requireAdminPermission("partners:write"),
  async (req: AdminRequest, res: Response): Promise<void> => {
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
  },
);

// ─── Support Tickets & Reviews Management ─────────────────────────────────────

// GET /v1/admin/support/tickets — list all tickets
router.get("/support/tickets", requireAdminAuth, async (req: AdminRequest, res: Response): Promise<void> => {
  await connectMongo();
  const status = typeof req.query["status"] === "string" ? req.query["status"] : undefined;
  const filter: Record<string, unknown> = status && status !== "ALL" ? { status } : {};
  const tickets = await SupportTicket.find(filter).sort({ createdAt: -1 }).limit(100).lean();
  res.json({ data: tickets });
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

      const allEligiblePayments = await Payment.find({
        status: { $in: ["CAPTURED", "REFUNDED"] },
      }).lean();

      let grossCapturedPaise = 0;
      let capturedCount = 0;
      let refundedPaise = 0;
      let refundedCount = 0;

      for (const p of allEligiblePayments) {
        grossCapturedPaise += p.amountPaise || 0;
        capturedCount += 1;
        if (p.status === "REFUNDED") {
          refundedCount += 1;
          refundedPaise += p.refundAmountPaise || p.amountPaise || 0;
        }
      }

      const netRevenuePaise = Math.max(0, grossCapturedPaise - refundedPaise);

      res.json({
        data: {
          grossCapturedPaise,
          capturedCount,
          refundedPaise,
          refundedCount,
          netRevenuePaise,
        },
      });
    } catch (err) {
      res.status(500).json({ error: "Failed to compute finance summary." });
    }
  },
);

// POST /v1/admin/payments/:bookingId/refund — issue refund for a captured booking payment
router.post(
  "/payments/:bookingId/refund",
  requireAdminPermission("finance:refund"),
  async (req: AdminRequest, res: Response): Promise<void> => {
    try {
      await connectMongo();
      const bookingId = getParam(req, "bookingId");
      const { reason, note } = req.body || {};

      const booking = await Booking.findOne({ bookingId });
      if (!booking) {
        res.status(404).json({ error: "Booking not found." });
        return;
      }

      const payment = await Payment.findOne({
        bookingId,
        status: "CAPTURED",
      });

      if (!payment) {
        res.status(409).json({
          error: "No captured payment found to refund.",
          code: "NO_CAPTURED_PAYMENT",
        });
        return;
      }

      let refundId = `rfnd_adm_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      const testMode = isTestModeEnabled();

      if (isRazorpayConfigured() && !testMode) {
        try {
          const pId = payment.providerPaymentId || payment.gatewayPaymentId;
          if (pId) {
            const rfnd = await createRazorpayRefund({
              paymentId: pId,
              amountPaise: payment.amountPaise,
              notes: {
                bookingId,
                reason: reason || note || "Admin requested refund",
              },
            });
            refundId = rfnd.id;
          }
        } catch (err) {
          console.error("[ADMIN-FINANCE] Razorpay refund API failed:", err);
          res.status(502).json({
            error: "Payment gateway refund execution failed.",
            details: (err as Error)?.message,
          });
          return;
        }
      }

      const now = new Date();
      payment.status = "REFUNDED";
      payment.refundStatus = "COMPLETED";
      payment.refundId = refundId;
      payment.refundAmountPaise = payment.amountPaise;
      payment.refundReason = reason || note || "Admin requested refund";
      payment.refundedAt = now;
      await payment.save();

      booking.status = "REFUNDED";
      booking.paymentStatus = "REFUNDED";
      await booking.save();

      await AuditLog.create({
        adminUid: req.adminUser?.uid ?? "unknown",
        adminEmail: req.adminUser?.email ?? null,
        action: "PAYMENT_REFUNDED",
        entityType: "PAYMENT",
        entityId: payment.providerPaymentId || payment.gatewayPaymentId || payment.bookingId,
        details: {
          bookingId,
          amountPaise: payment.amountPaise,
          reason: reason || note || "Admin refund",
          refundId,
        },
        ip: req.ip ? String(req.ip) : null,
      });

      res.json({
        data: {
          refundId,
          amountPaise: payment.amountPaise,
          status: "REFUNDED",
        },
      });
    } catch (err) {
      res.status(500).json({ error: "Failed to process refund." });
    }
  },
);

export default router;
