import { Router, type Request, type Response } from "express";
import { connectMongo } from "../lib/mongodb.js";
import { getParam } from "../lib/params.js";
import {
  ServiceDefinition,
  ServiceCategory,
  TaskOption,
  AddOn,
  Bundle,
} from "../models/Catalogue.js";

const router = Router();

// GET /v1/services — full catalogue. Draft services are listed with isDraftOnly=true so the
// client can render them as "Coming soon"; /quotes rejects them, so they can never be booked.
router.get("/", async (_req: Request, res: Response): Promise<void> => {
  await connectMongo();

  const filter: Record<string, unknown> = { isActive: true };

  const services = await ServiceDefinition.find(filter)
    .sort({ sortOrder: 1, name: 1 })
    .lean();

  const serviceIds = services.map((s) => s.slug);

  const [taskOptions, addOns] = await Promise.all([
    TaskOption.find({ serviceId: { $in: serviceIds }, isActive: true }).lean(),
    AddOn.find({ serviceId: { $in: serviceIds }, isActive: true }).lean(),
  ]);

  const result = services.map((s) => ({
    id: s.slug,
    slug: s.slug,
    categoryId: s.categoryId,
    name: s.name,
    description: s.description,
    inclusions: s.inclusions,
    exclusions: s.exclusions,
    imageUrl: s.imageUrl,
    pricingModel: s.pricingModel ?? "FIXED_TASK",
    unitLabel: s.unitLabel ?? "task",
    badgeEmoji: s.badgeEmoji ?? "✨",
    scope: s.scope ?? "",
    minUnits: s.minUnits ?? 1,
    billingIncrementMinutes: s.billingIncrementMinutes ?? 60,
    baseFeePaise: s.baseFeePaise ?? 0,
    sortOrder: s.sortOrder ?? 0,
    supplyInfo: s.supplyInfo,
    cancellationPolicy: s.cancellationPolicy,
    isDraftOnly: s.isDraftOnly,
    taskOptions: taskOptions
      .filter((t) => t.serviceId === s.slug)
      .map((t) => ({
        id: t._id.toString(),
        name: t.name,
        description: t.description,
        unitPaise: t.unitPaise,
        optionType: t.optionType,
        minQty: t.minQty,
        maxQty: t.maxQty,
      })),
    addOns: addOns
      .filter((a) => a.serviceId === s.slug)
      .map((a) => ({
        id: a._id.toString(),
        name: a.name,
        description: a.description,
        unitPaise: a.unitPaise,
      })),
  }));

  res.json({ data: result, currency: "INR" });
});

// GET /v1/services/categories
router.get("/categories", async (_req: Request, res: Response): Promise<void> => {
  await connectMongo();
  const categories = await ServiceCategory.find({ isActive: true })
    .sort({ sortOrder: 1 })
    .lean();
  res.json({
    data: categories.map((c) => ({
      id: c.slug,
      slug: c.slug,
      displayName: c.displayName,
      imageUrl: c.imageUrl,
      icon: c.icon ?? "🧹",
      bg: c.bg ?? "#E6F5F4",
      sortOrder: c.sortOrder ?? 0,
    })),
  });
});

// GET /v1/services/bundles — active configured bundles
router.get("/bundles", async (_req: Request, res: Response): Promise<void> => {
  await connectMongo();
  const bundles = await Bundle.find({ isActive: true }).lean();
  res.json({
    data: bundles.map((b) => ({
      id: b._id.toString(),
      name: b.name,
      description: b.description,
      serviceIds: b.serviceIds,
      discountPaise: b.discountPaise,
      pricePaise: b.pricePaise ?? 0,
      originalPricePaise: b.originalPricePaise ?? 0,
      badgeText: b.badgeText ?? `Save ₹${Math.round(b.discountPaise / 100)}`,
      isActive: b.isActive,
    })),
  });
});

// GET /v1/services/:serviceId
router.get("/:serviceId", async (req: Request, res: Response): Promise<void> => {
  await connectMongo();
  const service = await ServiceDefinition.findOne({
    slug: getParam(req, "serviceId"),
    isActive: true,
  }).lean();

  if (!service) {
    res.status(404).json({ error: "Service not found." });
    return;
  }

  const [taskOptions, addOns] = await Promise.all([
    TaskOption.find({ serviceId: service.slug, isActive: true }).lean(),
    AddOn.find({ serviceId: service.slug, isActive: true }).lean(),
  ]);

  res.json({
    data: {
      id: service.slug,
      slug: service.slug,
      categoryId: service.categoryId,
      name: service.name,
      description: service.description,
      inclusions: service.inclusions,
      exclusions: service.exclusions,
      imageUrl: service.imageUrl,
      pricingModel: service.pricingModel ?? "FIXED_TASK",
      unitLabel: service.unitLabel ?? "task",
      badgeEmoji: service.badgeEmoji ?? "✨",
      scope: service.scope ?? "",
      minUnits: service.minUnits ?? 1,
      billingIncrementMinutes: service.billingIncrementMinutes ?? 60,
      baseFeePaise: service.baseFeePaise ?? 0,
      supplyInfo: service.supplyInfo,
      cancellationPolicy: service.cancellationPolicy,
      isDraftOnly: service.isDraftOnly,
      taskOptions: taskOptions.map((t) => ({
        id: t._id.toString(),
        name: t.name,
        description: t.description,
        unitPaise: t.unitPaise,
        optionType: t.optionType,
        minQty: t.minQty,
        maxQty: t.maxQty,
      })),
      addOns: addOns.map((a) => ({
        id: a._id.toString(),
        name: a.name,
        description: a.description,
        unitPaise: a.unitPaise,
      })),
    },
    currency: "INR",
  });
});

export default router;
