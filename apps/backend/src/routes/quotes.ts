import { Router, type Response } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { connectMongo } from "../lib/mongodb.js";
import { ServiceArea } from "../models/ServiceArea.js";
import { ServiceDefinition, TaskOption, AddOn } from "../models/Catalogue.js";
import { DemandPool } from "../models/DemandPool.js";
import { UserPass } from "../models/VisitPack.js";
import { calculateTierStatus } from "../services/demand-pooling.js";
import { evaluateCoupon } from "../services/coupon-engine.js";
import { optionalAuth, type AuthRequest } from "../middleware/auth.js";
import { signQuote, computeCanonicalItemsHash, QUOTE_TTL_MS, newQuoteId } from "../lib/quote-token.js";
import { isProduction, isTestModeEnabled } from "../lib/env-validator.js";
import { isInsideBoundingBox, resolveServiceArea, SERVICE_FEE_PAISE, sumPaise, multiplyPaise, type PoolQuoteDetail } from "@zoassist/shared";

const router = Router();

const cartItemSchema = z.object({
  serviceId: z.string().min(1),
  taskOptionId: z.string().min(1),
  qty: z.number().int().min(1).max(50),
  addOnIds: z.array(z.string()).default([]),
});

const quoteRequestSchema = z.object({
  serviceAreaId: z.string().min(1).optional(),
  latitude: z.number().finite().min(-90, "Latitude must be between -90 and 90").max(90, "Latitude must be between -90 and 90"),
  longitude: z.number().finite().min(-180, "Longitude must be between -180 and 180").max(180, "Longitude must be between -180 and 180"),
  items: z.array(cartItemSchema).min(1).max(20),
  bundleId: z.string().optional(),
  couponCode: z.string().optional(),
  poolId: z.string().optional(),
  isPrioritySlot: z.boolean().optional(),
  appliedUserPassId: z.string().optional(),
});

// POST /v1/quotes — server-authoritative price calculation with HMAC token
router.post("/", optionalAuth as any, async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = quoteRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid quote request.",
      details: parsed.error.flatten().fieldErrors,
    });
    return;
  }

  const { serviceAreaId, latitude, longitude, items } = parsed.data;
  const testMode = isTestModeEnabled();

  await connectMongo();

  // 1. Verify service area is active and bookable (TSK-QTE-GEO: deterministic resolution)
  const allAreas = await ServiceArea.find({}).lean();
  const resolution = resolveServiceArea<(typeof allAreas)[number]>(
    { latitude, longitude },
    allAreas as (typeof allAreas),
    serviceAreaId,
  );

  if (!resolution.ok) {
    res.status(resolution.statusCode).json({
      error: resolution.error,
      ...(resolution.isPaused ? { isPaused: true } : {}),
      ...(resolution.comingSoon ? { comingSoon: true } : {}),
    });
    return;
  }

  const area = resolution.area;

  // 2. Resolve all task options and add-ons from DB (never trust client prices)
  const serviceIds = [...new Set(items.map((i) => i.serviceId))];
  const taskOptionIds = items.map((i) => i.taskOptionId);
  const allAddOnIds = items.flatMap((i) => i.addOnIds);

  const validOptionIds = taskOptionIds.filter((id) => mongoose.isValidObjectId(id));
  const validAddOnIds = allAddOnIds.filter((id) => mongoose.isValidObjectId(id));

  const [services, taskOptionsById, taskOptionsByService, addOns] = await Promise.all([
    ServiceDefinition.find({ slug: { $in: serviceIds }, isActive: true, isDraftOnly: false }).lean(),
    validOptionIds.length > 0
      ? TaskOption.find({ _id: { $in: validOptionIds }, isActive: true }).lean()
      : Promise.resolve([]),
    TaskOption.find({ serviceId: { $in: serviceIds }, isActive: true }).lean(),
    validAddOnIds.length > 0
      ? AddOn.find({ _id: { $in: validAddOnIds }, isActive: true }).lean()
      : Promise.resolve([]),
  ]);

  const serviceMap = new Map(services.map((s) => [s.slug, s]));
  const addOnMap = new Map(addOns.map((a) => [a._id.toString(), a]));

  // 3. Calculate line items
  const quoteItems = [];
  let subtotalPaise = 0;

  for (const item of items) {
    const service = serviceMap.get(item.serviceId);
    if (!service) {
      res.status(400).json({ error: `Service "${item.serviceId}" is not available.` });
      return;
    }
    if (!area.serviceIds.includes(item.serviceId)) {
      res.status(400).json({ error: `Service "${item.serviceId}" is not available in your area.` });
      return;
    }

    const taskOption =
      taskOptionsById.find((t) => t._id.toString() === item.taskOptionId) ||
      taskOptionsByService.find((t) => t._id.toString() === item.taskOptionId) ||
      taskOptionsByService.find(
        (t) =>
          t.serviceId === item.serviceId &&
          t.name.toLowerCase() === item.taskOptionId.toLowerCase(),
      ) ||
      taskOptionsByService.find((t) => t.serviceId === item.serviceId);

    if (!taskOption) {
      res.status(400).json({ error: `Task option for "${service.name}" is not valid.` });
      return;
    }

    // Validate & normalize qty bounds (gracefully clamp within option bounds)
    const minQ = taskOption.minQty ?? 1;
    const maxQ = taskOption.maxQty ?? 50;
    const effectiveQty = Math.max(minQ, Math.min(item.qty, maxQ));

    const unitPaise = taskOption.unitPaise;
    const lineTotal = multiplyPaise(unitPaise, effectiveQty);

    // Add-ons
    const resolvedAddOns = [];
    let addOnTotal = 0;
    for (const addOnId of item.addOnIds) {
      const addOn = addOnMap.get(addOnId);
      if (!addOn) continue;
      const addOnPrice = addOn.unitPaise;
      addOnTotal += addOnPrice;
      resolvedAddOns.push({ id: addOnId, name: addOn.name, unitPaise: addOnPrice });
    }

    const itemTotal = lineTotal + addOnTotal;
    subtotalPaise += itemTotal;

    quoteItems.push({
      serviceId: item.serviceId,
      serviceName: service.name,
      taskOptionId: item.taskOptionId,
      taskOptionName: taskOption.name,
      qty: effectiveQty,
      unitPaise,
      subtotalPaise: itemTotal,
      addOns: resolvedAddOns,
    });
  }

  // 4. Apply bundle/coupon discount
  let discountPaise = 0;
  let appliedCoupon: { code: string; discountPaise: number } | null = null;
  let couponError: string | null = null;
  let appliedPool: PoolQuoteDetail | null = null;

  if (parsed.data.couponCode) {
    const deviceId = (req.headers["x-device-id"] as string) || req.user?.deviceId || undefined;
    const ipAddress = (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() || req.ip;

    const evalResult = await evaluateCoupon({
      code: parsed.data.couponCode,
      cartSubtotalPaise: subtotalPaise,
      serviceIds,
      serviceAreaId: area.cityId || serviceAreaId,
      user: req.user ? { uid: req.user.uid, phone: req.user.phone ?? undefined } : undefined,
      deviceId,
      ipAddress,
    });

    if (evalResult.eligible) {
      discountPaise = evalResult.discountPaise;
      appliedCoupon = { code: evalResult.code, discountPaise: evalResult.discountPaise };
    } else {
      couponError = evalResult.error || "Coupon is not applicable.";
    }
  }

  // 4b. Apply Demand Pool dynamic tiered pricing
  let prioritySlotFeePaise = 0;
  if (parsed.data.poolId) {
    const pool = await DemandPool.findOne({
      $or: [
        { poolId: parsed.data.poolId.toUpperCase() },
        ...(mongoose.isValidObjectId(parsed.data.poolId) ? [{ _id: parsed.data.poolId }] : []),
      ],
      status: "ACTIVE",
    }).lean();

    if (pool) {
      const tierStatus = calculateTierStatus(pool);
      // Find matching item in quote
      const matchIndex = quoteItems.findIndex(
        (qi) => qi.serviceId === pool.serviceId && (!pool.taskOptionId || qi.taskOptionId === pool.taskOptionId),
      );

      if (matchIndex !== -1) {
        const item = quoteItems[matchIndex]!;
        const originalUnit = item.unitPaise;
        const poolUnit = tierStatus.currentPricePaise;
        const discountPerUnit = Math.max(0, originalUnit - poolUnit);
        const poolSavingsPaise = discountPerUnit * item.qty;

        discountPaise += poolSavingsPaise;

        if (parsed.data.isPrioritySlot) {
          prioritySlotFeePaise = pool.prioritySlotFeePaise || 0;
        }

        appliedPool = {
          poolId: pool._id.toString(),
          poolTitle: pool.title,
          tierIndex: tierStatus.currentTierIndex,
          tierLabel: tierStatus.currentTier.label,
          originalUnitPaise: originalUnit,
          discountedUnitPaise: poolUnit,
          savingsPaise: poolSavingsPaise,
          isPrioritySlot: Boolean(parsed.data.isPrioritySlot),
          prioritySlotFeePaise,
        };
      }
    }
  }

  // 4c. Apply pre-purchased Multi-Visit Pass if selected (authenticated customer only)
  let appliedUserPass = null;
  let passDiscountPaise = 0;
  if (parsed.data.appliedUserPassId && req.user?.uid) {
    const pass = await UserPass.findOne({
      userPassId: parsed.data.appliedUserPassId,
      customerUid: req.user.uid,
      status: "ACTIVE",
      remainingVisits: { $gt: 0 },
      validUntil: { $gt: new Date() },
    }).lean();

    if (pass) {
      // Pass coverage is restricted to matching service items (CDE-005).
      // "all" covers any service; otherwise, only items matching pass.serviceId qualify.
      const eligibleItems =
        pass.serviceId === "all"
          ? quoteItems
          : quoteItems.filter((i) => i.serviceId === pass.serviceId);

      if (eligibleItems.length > 0) {
        const eligibleSubtotalPaise = eligibleItems.reduce((acc, i) => acc + i.subtotalPaise, 0);
        // Pass discount cannot exceed the eligible items' subtotal, nor exceed remaining cart subtotal
        passDiscountPaise = Math.min(eligibleSubtotalPaise, Math.max(0, subtotalPaise - discountPaise));
        discountPaise += passDiscountPaise;
        appliedUserPass = {
          userPassId: pass.userPassId,
          packId: pass.packId,
          packName: pass.packName,
          remainingVisits: pass.remainingVisits,
          savingsPaise: passDiscountPaise,
        };
      }
    }
  }

  // 5. Add service fee + priority slot fee
  // Platform fee is waived only if the pass covers the entire cart subtotal (100% redemption).
  // In a mixed cart with remaining payable services, the standard platform fee applies.
  const isFullyCoveredByPass = Boolean(appliedUserPass && (subtotalPaise - discountPaise) <= 0);
  const baseServiceFeePaise = isFullyCoveredByPass ? 0 : SERVICE_FEE_PAISE;
  const serviceFeePaise = baseServiceFeePaise + prioritySlotFeePaise;
  const totalPaise = Math.max(0, sumPaise([subtotalPaise, -discountPaise, serviceFeePaise]));

  // 6. Sign the quote with canonical cryptographically bound parameters
  const quoteId = newQuoteId();
  const expiresAt = new Date(Date.now() + QUOTE_TTL_MS).toISOString();
  const itemsHash = computeCanonicalItemsHash(quoteItems);

  const tokenPayload = {
    quoteId,
    serviceAreaId: area.cityId,
    totalPaise,
    expiresAt,
    customerUid: req.user?.uid ?? null,
    itemsHash,
    couponCode: appliedCoupon?.code ?? null,
    appliedUserPassId: appliedUserPass?.userPassId ?? null,
    demandPoolId: appliedPool?.poolId ?? null,
  };
  const quoteToken = signQuote(tokenPayload);

  res.json({
    data: {
      quoteId,
      serviceAreaId: area.cityId,
      items: quoteItems,
      subtotalPaise,
      discountPaise,
      serviceFeePaise,
      totalPaise,
      appliedCoupon,
      couponError,
      appliedPool,
      appliedUserPass,
      passDiscountPaise,
      currency: "INR",
      quoteToken,
      expiresAt,
      testMode,
    },
  });
});

export default router;
