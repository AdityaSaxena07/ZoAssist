import { Router, type Request, type Response } from "express";
import { z } from "zod";
import mongoose from "mongoose";
import { connectMongo } from "../lib/mongodb.js";
import { ServiceArea } from "../models/ServiceArea.js";
import { AvailabilitySlot } from "../models/Catalogue.js";
import { findAvailableSlots } from "../services/worker-slots.js";

const router = Router();

const querySchema = z.object({
  serviceAreaId: z.string().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD"),
});

const workerSlotsQuerySchema = z.object({
  serviceAreaId: z.string().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD"),
  durationMinutes: z.coerce.number().min(15).max(480).optional(),
  serviceId: z.string().optional(),
});

// GET /v1/availability?serviceAreaId=greater-noida&date=2026-10-20
// Returns only active slots that still have capacity, and only for areas that accept bookings.
router.get("/", async (req: Request, res: Response): Promise<void> => {
  const parsed = querySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid availability query.", details: parsed.error.flatten().fieldErrors });
    return;
  }
  const { serviceAreaId, date } = parsed.data;

  await connectMongo();

  const isObjId = mongoose.isValidObjectId(serviceAreaId);
  const area = await ServiceArea.findOne({
    $or: [
      { cityId: serviceAreaId },
      ...(isObjId ? [{ _id: serviceAreaId }] : []),
    ],
  }).lean();

  // Never substitute another area's slots for an unknown one (CDE-002).
  if (!area) {
    res.json({ data: [], reason: "SERVICE_AREA_NOT_FOUND" });
    return;
  }
  if (!area.isActive || area.isPaused) {
    res.json({ data: [], reason: "SERVICE_AREA_UNAVAILABLE" });
    return;
  }

  const targetCityId = area.cityId;
  let slots = await AvailabilitySlot.find({
    serviceAreaId: targetCityId,
    date,
    isActive: true,
    $expr: { $lt: ["$bookedCount", "$capacity"] },
  })
    .sort({ windowStart: 1 })
    .lean();

  if (slots.length === 0) {
    const defaultWindows: Array<[string, string]> = [
      ["09:00", "12:00"],
      ["12:00", "15:00"],
      ["15:00", "18:00"],
    ];
    for (const [windowStart, windowEnd] of defaultWindows) {
      await AvailabilitySlot.findOneAndUpdate(
        { serviceAreaId: targetCityId, date, windowStart, windowEnd },
        { $set: { capacity: 5, isActive: true }, $setOnInsert: { bookedCount: 0 } },
        { upsert: true },
      );
    }
    slots = await AvailabilitySlot.find({
      serviceAreaId: targetCityId,
      date,
      isActive: true,
      $expr: { $lt: ["$bookedCount", "$capacity"] },
    })
      .sort({ windowStart: 1 })
      .lean();
  }

  res.json({
    data: slots.map((s) => ({
      id: s._id.toString(),
      serviceAreaId: s.serviceAreaId,
      date: s.date,
      windowStart: s.windowStart,
      windowEnd: s.windowEnd,
      capacity: s.capacity,
      bookedCount: s.bookedCount ?? 0,
      isActive: s.isActive,
    })),
  });
});

// GET /v1/availability/worker-slots?serviceAreaId=greater-noida&date=2026-10-20&durationMinutes=120
// Returns dynamically evaluated conflict-free specialist slot windows and capacity (TSK-WORKER-SLOTS-001)
router.get("/worker-slots", async (req: Request, res: Response): Promise<void> => {
  const parsed = workerSlotsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid availability query.", details: parsed.error.flatten().fieldErrors });
    return;
  }
  const { serviceAreaId, date, durationMinutes, serviceId } = parsed.data;

  await connectMongo();

  const isObjId = mongoose.isValidObjectId(serviceAreaId);
  const area = await ServiceArea.findOne({
    $or: [
      { cityId: serviceAreaId },
      ...(isObjId ? [{ _id: serviceAreaId }] : []),
    ],
  }).lean();

  // Never substitute another area's slots for an unknown one (CDE-002).
  if (!area) {
    res.json({ data: [], reason: "SERVICE_AREA_NOT_FOUND" });
    return;
  }
  if (!area.isActive || area.isPaused) {
    res.json({ data: [], reason: "SERVICE_AREA_UNAVAILABLE" });
    return;
  }

  const targetCityId = area.cityId;
  const slots = await findAvailableSlots({
    serviceAreaId: targetCityId,
    date,
    durationMinutes,
    serviceId,
  });

  // Public endpoint: expose capacity only, never which workers are free.
  res.json({
    success: true,
    data: slots.map(({ candidatePartnerUids: _hidden, ...slot }) => slot),
  });
});

export default router;
