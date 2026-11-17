import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { connectMongo } from "../lib/mongodb.js";
import { Coupon, CouponRedemption, PromotionBanner } from "../models/Promotion.js";
import { PromotionalDeviceEligibility } from "../models/PromotionalDeviceEligibility.js";
import { requireAuth, requireRole, optionalAuth, type AuthRequest } from "../middleware/auth.js";
import { evaluateCoupon, reassignPromotionalDevice, getPromotionalDeviceEligibility } from "../services/coupon-engine.js";

const router = Router();

// ─── Public / Customer endpoints ──────────────────────────────────────────────

// GET /v1/promotions/banners — active banners
router.get("/banners", async (req: Request, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const areaId = req.query["areaId"] as string | undefined;

    const query: Record<string, unknown> = { isActive: true };
    const now = new Date();
    query["$and"] = [
      { $or: [{ startsAt: { $exists: false } }, { startsAt: { $lte: now } }] },
      { $or: [{ expiresAt: { $exists: false } }, { expiresAt: null }, { expiresAt: { $gte: now } }] },
    ];

    if (areaId) {
      query["$or"] = [{ targetAreaIds: { $size: 0 } }, { targetAreaIds: areaId }];
    }

    const banners = await PromotionBanner.find(query).sort({ sortOrder: 1, createdAt: -1 }).lean();
    res.json({ data: banners });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch promotion banners." });
  }
});

const validateCouponSchema = z.object({
  code: z.string().min(1).trim(),
  cartSubtotalPaise: z.number().int().min(0),
  serviceIds: z.array(z.string()).default([]),
  serviceAreaId: z.string().optional(),
  deviceId: z.string().optional(),
});

// POST /v1/promotions/coupons/validate — validate and compute coupon discount
router.post("/coupons/validate", optionalAuth as any, async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = validateCouponSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid coupon validation payload.", details: parsed.error.flatten().fieldErrors });
    return;
  }

  const { code, cartSubtotalPaise, serviceIds, serviceAreaId } = parsed.data;
  const deviceId = (req.headers["x-device-id"] as string) || parsed.data.deviceId || undefined;
  const ipAddress = (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() || req.ip;

  try {
    const evalResult = await evaluateCoupon({
      code,
      cartSubtotalPaise,
      serviceIds,
      serviceAreaId,
      user: req.user ? { uid: req.user.uid, phone: req.user.phone ?? undefined } : undefined,
      deviceId,
      ipAddress,
    });

    if (!evalResult.eligible) {
      res.status(422).json({
        valid: false,
        error: evalResult.error || "Coupon is not applicable.",
      });
      return;
    }

    res.json({
      valid: true,
      data: {
        code: evalResult.code,
        description: evalResult.coupon?.description,
        discountType: evalResult.coupon?.discountType,
        discountValue: evalResult.coupon?.discountValue,
        discountPaise: evalResult.discountPaise,
        minOrderPaise: evalResult.coupon?.minOrderPaise,
        firstTimeUserOnly: evalResult.coupon?.firstTimeUserOnly,
      },
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to validate coupon." });
  }
});

// GET /v1/promotions/device-eligibility — check designated device status
router.get("/device-eligibility", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  const scope = (req.query["scope"] as "ACCOUNT" | "HOUSEHOLD" | "CAMPAIGN") || "ACCOUNT";
  const campaignId = req.query["campaignId"] as string | undefined;
  const currentDeviceId = (req.headers["x-device-id"] as string) || req.user?.deviceId;

  let scopeId = req.user!.uid;
  if (scope === "HOUSEHOLD") {
    scopeId = req.user!.phone || req.user!.uid;
  } else if (scope === "CAMPAIGN" && campaignId) {
    scopeId = campaignId.toUpperCase();
  }

  const record = await getPromotionalDeviceEligibility({
    scope,
    scopeId,
    campaignId: scope === "CAMPAIGN" ? campaignId?.toUpperCase() : undefined,
  });

  if (!record) {
    res.json({
      data: {
        hasDesignatedDevice: false,
        isDesignatedDevice: true, // first device to claim will be designated
        record: null,
      },
    });
    return;
  }

  res.json({
    data: {
      hasDesignatedDevice: true,
      isDesignatedDevice: Boolean(currentDeviceId && record.designatedDeviceId === currentDeviceId),
      policy: record.policy,
      assignedAt: record.assignedAt,
      lastReassignedAt: record.lastReassignedAt,
      reassignmentCount: record.reassignmentCount,
      status: record.status,
    },
  });
});

const reassignDeviceSchema = z.object({
  scope: z.enum(["ACCOUNT", "HOUSEHOLD", "CAMPAIGN"]).default("ACCOUNT"),
  campaignId: z.string().optional(),
  targetDeviceId: z.string().min(1, "Target device ID is required."),
  reason: z.string().min(3, "Reason for device migration or reassignment is required."),
});

// POST /v1/promotions/device-eligibility/reassign — customer request to reassign promotional device
router.post("/device-eligibility/reassign", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = reassignDeviceSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid reassignment request.", details: parsed.error.flatten().fieldErrors });
    return;
  }

  const { scope, campaignId, targetDeviceId, reason } = parsed.data;
  let scopeId = req.user!.uid;
  if (scope === "HOUSEHOLD") {
    scopeId = req.user!.phone || req.user!.uid;
  } else if (scope === "CAMPAIGN" && campaignId) {
    scopeId = campaignId.toUpperCase();
  }

  const result = await reassignPromotionalDevice({
    scope,
    scopeId,
    campaignId: scope === "CAMPAIGN" ? campaignId?.toUpperCase() : undefined,
    newDeviceId: targetDeviceId,
    actorUid: req.user!.uid,
    actorRole: "CUSTOMER",
    reason,
  });

  if (!result.success) {
    res.status(422).json({ error: result.message });
    return;
  }

  res.json({
    data: {
      success: true,
      message: result.message,
      reassignmentCount: result.record?.reassignmentCount,
      lastReassignedAt: result.record?.lastReassignedAt,
    },
  });
});

// ─── Admin Endpoints ──────────────────────────────────────────────────────────

// GET /v1/promotions/admin/coupons — list all coupons
router.get("/admin/coupons", requireAuth, requireRole("ADMIN"), async (_req: Request, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const coupons = await Coupon.find().sort({ createdAt: -1 }).lean();
    res.json({ data: coupons });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch coupons." });
  }
});

const createCouponSchema = z.object({
  code: z.string().min(2).max(20).trim(),
  description: z.string().min(1),
  discountType: z.enum(["PERCENTAGE", "FIXED_AMOUNT"]),
  discountValue: z.number().min(1),
  maxDiscountPaise: z.number().nullable().optional(),
  minOrderPaise: z.number().min(0).default(0),
  allowedServiceIds: z.array(z.string()).default([]),
  allowedAreaIds: z.array(z.string()).default([]),
  firstTimeUserOnly: z.boolean().default(false),
  totalMaxRedemptions: z.number().nullable().optional(),
  perUserLimit: z.number().default(1),
  expiresAt: z.string(),
  isActive: z.boolean().default(true),
});

// POST /v1/promotions/admin/coupons — create coupon
router.post("/admin/coupons", requireAuth, requireRole("ADMIN"), async (req: Request, res: Response): Promise<void> => {
  const parsed = createCouponSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid coupon data", details: parsed.error.flatten().fieldErrors });
    return;
  }

  try {
    await connectMongo();
    const coupon = await Coupon.findOneAndUpdate(
      { code: parsed.data.code.toUpperCase() },
      { ...parsed.data, code: parsed.data.code.toUpperCase(), expiresAt: new Date(parsed.data.expiresAt) },
      { upsert: true, returnDocument: "after" }
    );
    res.status(201).json({ data: coupon });
  } catch (err) {
    res.status(500).json({ error: "Failed to save coupon." });
  }
});

// GET /v1/promotions/admin/banners — list all banners
router.get("/admin/banners", requireAuth, requireRole("ADMIN"), async (_req: Request, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const banners = await PromotionBanner.find().sort({ sortOrder: 1, createdAt: -1 }).lean();
    res.json({ data: banners });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch banners." });
  }
});

// POST /v1/promotions/admin/banners — create banner
router.post("/admin/banners", requireAuth, requireRole("ADMIN"), async (req: Request, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const banner = new PromotionBanner(req.body);
    await banner.save();
    res.status(201).json({ data: banner });
  } catch (err) {
    res.status(500).json({ error: "Failed to create banner." });
  }
});

export default router;
