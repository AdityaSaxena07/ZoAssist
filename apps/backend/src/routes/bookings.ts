import { Router, type Response } from "express";
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { z } from "zod";
import { connectMongo } from "../lib/mongodb.js";
import { getParam } from "../lib/params.js";
import { Booking } from "../models/Booking.js";
import { ServiceArea } from "../models/ServiceArea.js";
import { AvailabilitySlot } from "../models/Catalogue.js";
import { LocationSession, Review, PartnerProfile } from "../models/Other.js";
import { UserPass } from "../models/VisitPack.js";
import { requireAuth, type AuthRequest } from "../middleware/auth.js";
import { verifyQuoteToken, computeCanonicalItemsHash } from "../lib/quote-token.js";
import { isProduction, isTestModeEnabled } from "../lib/env-validator.js";
import { getSetting } from "../services/platform-settings.js";
import { releaseAvailabilitySlotCapacity, restorePassVisitOnce } from "../services/pass-restoration.js";
import { isInsideBoundingBox, resolveServiceArea } from "@zoassist/shared";
import { autoAssignPartner } from "../services/partner-assignment.js";
import { PoolCommitment } from "../models/DemandPool.js";
import { Assignment } from "../models/Assignment.js";
import { WorkerSlotReservation } from "../models/WorkerSlot.js";
import { recordCouponRedemption, revertCouponRedemption } from "../services/coupon-engine.js";
import { syncPartnerReviewMetrics } from "../services/partner-metrics.js";
import { dispatchLifecycleNotification } from "../lib/notification-service.js";
import {
  claimSlotReservation,
  confirmSlotReservation,
  releaseSlotReservation,
  rescheduleSlotReservation,
  indiaClock,
  timeStringToMinutes,
} from "../services/worker-slots.js";
import { getPaymentGatewayStatus } from "../lib/razorpay.js";
import { SocietyPass } from "../models/SocietyPass.js";
import {
  createOrUpdateSocietyPass,
  expireSocietyPass,
  generateGatePassCode,
  syncSocietyPassOnReschedule,
} from "../services/society-pass.js";
import { enqueueRecoveryTask } from "../services/lifecycle-reconciliation.js";
import {
  intervalsConflictWithBuffer,
  calculateEffectiveTravelBuffer,
} from "../services/buffer-rules.js";
import {
  generateInvoiceForBooking,
  renderInvoiceHtml,
} from "../services/invoice.js";
import { CreditNote } from "../models/CreditNote.js";
import { renderCreditNoteHtml } from "../services/credit-note.js";
import {
  calculateCancellationTier,
  processCancellationRefund,
} from "../services/cancellation-refund.js";

const router = Router();

const addressSchema = z.object({
  label: z.string().min(1),
  flatOrHouse: z.string().min(1),
  societyOrBuilding: z.string().default(""),
  locality: z.string().min(1),
  city: z.string().min(1),
  state: z.string().min(1),
  pinCode: z.string().regex(/^\d{6}$/, "PIN code must be 6 digits"),
  landmark: z.string().default(""),
  latitude: z.number().finite().min(-90, "Latitude must be between -90 and 90"),
  longitude: z.number().finite().min(-180, "Longitude must be between -180 and 180"),
  serviceInstructions: z.string().max(500).default(""),
  contactName: z.string().max(80).default(""),
  contactPhone: z.string().max(20).default(""),
  bookingFor: z.enum(["SELF", "SOMEONE_ELSE"]).default("SELF"),
});

const bookingCreateSchema = z.object({
  serviceAreaId: z.string().min(1),
  items: z
    .array(
      z.object({
        serviceId: z.string().min(1),
        serviceName: z.string().min(1),
        taskOptionId: z.string().min(1),
        taskOptionName: z.string().min(1),
        qty: z.number().int().min(1),
        unitPaise: z.number().int().min(0),
        totalPaise: z.number().int().min(0),
        addOns: z.array(z.object({ id: z.string(), name: z.string(), unitPaise: z.number() })).default([]),
      }),
    )
    .min(1),
  address: addressSchema,
  scheduledDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  availabilitySlotId: z.string().min(1),
  subtotalPaise: z.number().int().min(0),
  discountPaise: z.number().int().min(0),
  serviceFeePaise: z.number().int().min(0),
  totalPaise: z.number().int().min(0),
  quoteId: z.string().min(1),
  quoteToken: z.string().min(1),
  quoteExpiresAt: z.string().datetime(), // ISO string — echoed from /quotes response
  couponCode: z.string().optional(),
  poolCommitmentId: z.string().optional(),
  appliedPool: z.any().optional(),
  appliedUserPassId: z.string().optional(),
  passDiscountPaise: z.number().int().min(0).optional(),
  specialInstructions: z.string().max(500).default(""),
  idempotencyKey: z.string().optional(),
  bookingType: z.enum(["INSTANT", "SCHEDULED"]).default("SCHEDULED"),
  isInstant: z.boolean().default(false),
});

// GET /v1/bookings — customer booking history
router.get("/", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const bookings = await Booking.find({ customerUid: req.user!.uid })
    .sort({ createdAt: -1 })
    .lean();

  const bookingIds = bookings.map((b) => b.bookingId);
  const reviews = await Review.find({ bookingId: { $in: bookingIds } }).lean();
  const reviewedSet = new Set(reviews.map((r) => r.bookingId));

  const enriched = bookings.map((b) => ({
    ...b,
    hasReview: reviewedSet.has(b.bookingId),
  }));

  res.json({ data: enriched });
});

function customerBookingQuery(idParam: string, customerUid: string) {
  const isObjId = mongoose.isValidObjectId(idParam);
  return {
    $or: [
      { bookingId: idParam },
      ...(isObjId ? [{ _id: idParam }] : []),
    ],
    customerUid,
  };
}

// GET /v1/bookings/:bookingId
router.get("/:bookingId", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const idParam = getParam(req, "bookingId");
  const booking = await Booking.findOne(customerBookingQuery(idParam, req.user!.uid)).lean();

  if (!booking) {
    res.status(404).json({ error: "Booking not found." });
    return;
  }
  const review = await Review.findOne({ bookingId: booking.bookingId }).lean();
  let pass = await SocietyPass.findOne({ bookingId: booking.bookingId }).lean();
  if (!pass && (booking.isGatedSociety || booking.address?.societyOrBuilding)) {
    const created = await createOrUpdateSocietyPass(booking);
    if (created) {
      pass = (created as any).toObject ? (created as any).toObject() : created;
    }
  }

  res.json({
    data: {
      ...booking,
      items: booking.items ?? [],
      hasReview: Boolean(review),
      customerReview: review ?? null,
      societyPass: pass ?? null,
    },
  });
});

// GET /v1/bookings/:bookingId/gate-pass — retrieve visitor society pass for booking
router.get("/:bookingId/gate-pass", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const idParam = getParam(req, "bookingId");
  const booking = await Booking.findOne(customerBookingQuery(idParam, req.user!.uid)).lean();

  if (!booking) {
    res.status(404).json({ error: "Booking not found." });
    return;
  }

  let pass = await SocietyPass.findOne({ bookingId: booking.bookingId }).lean();
  if (!pass && (booking.isGatedSociety || booking.address?.societyOrBuilding)) {
    // Auto-heal / generate if booking address is in a registered society
    const created = await createOrUpdateSocietyPass(booking);
    if (created) {
      pass = (created as any).toObject ? (created as any).toObject() : created;
    }
  }

  res.json({ data: pass ?? null });
});

// POST /v1/bookings/:bookingId/gate-pass — update gate instructions, tower, or regenerate code
const updateGatePassSchema = z.object({
  towerOrBlock: z.string().trim().max(100).optional(),
  gateInstructions: z.string().trim().max(500).optional(),
  regenerateCode: z.boolean().optional(),
});

router.post("/:bookingId/gate-pass", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const idParam = getParam(req, "bookingId");
  const booking = await Booking.findOne(customerBookingQuery(idParam, req.user!.uid));

  if (!booking) {
    res.status(404).json({ error: "Booking not found." });
    return;
  }

  const parsed = updateGatePassSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid gate pass update payload.", details: parsed.error.flatten().fieldErrors });
    return;
  }

  let pass = await SocietyPass.findOne({ bookingId: booking.bookingId });
  if (!pass) {
    pass = await createOrUpdateSocietyPass(booking);
  }

  if (!pass) {
    res.status(400).json({ error: "This booking address is not located within a registered society or gated community." });
    return;
  }

  if (pass.status === "EXPIRED") {
    res.status(409).json({ error: "Cannot modify an expired society pass." });
    return;
  }

  const { towerOrBlock, gateInstructions, regenerateCode } = parsed.data;
  if (towerOrBlock !== undefined) pass.towerOrBlock = towerOrBlock;
  if (gateInstructions !== undefined) pass.gateInstructions = gateInstructions;
  if (regenerateCode) {
    const COOLDOWN_SECONDS = 30;
    if (pass.codeRegeneratedAt) {
      const elapsedSeconds = (Date.now() - new Date(pass.codeRegeneratedAt).getTime()) / 1000;
      if (elapsedSeconds < COOLDOWN_SECONDS) {
        const retryAfter = Math.ceil(COOLDOWN_SECONDS - elapsedSeconds);
        res.status(429).json({
          error: `Please wait ${retryAfter} seconds before regenerating the gate pass code.`,
          code: "CODE_REGENERATION_RATE_LIMITED",
          retryAfterSeconds: retryAfter,
        });
        return;
      }
    }
    pass.gatePassCode = generateGatePassCode();
    pass.codeRegeneratedAt = new Date();
  }

  await pass.save();
  res.json({ data: pass });
});

// GET /v1/bookings/:bookingId/tracking — authorized customer live partner tracking
router.get("/:bookingId/tracking", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const idParam = getParam(req, "bookingId");
  const booking = await Booking.findOne(customerBookingQuery(idParam, req.user!.uid)).lean();

  if (!booking) {
    res.status(404).json({ error: "Booking not found." });
    return;
  }

  // Check if live tracking session is active
  let partnerLocation: { latitude: number; longitude: number; bearing?: number | null; speedKmph?: number | null } | null = null;
  let locationUpdatedAt: string | null = null;

  const isTrackingState = ["PARTNER_EN_ROUTE", "PARTNER_ARRIVED"].includes(booking.status);
  if (isTrackingState && booking.assignedPartner?.partnerUid) {
    const session = await LocationSession.findOne({
      bookingId: booking.bookingId,
      partnerUid: booking.assignedPartner.partnerUid,
      status: "ACTIVE",
    }).lean();

    if (session?.latestLocation?.coordinates && session.latestLocation.coordinates.length >= 2) {
      partnerLocation = {
        latitude: session.latestLocation.coordinates[1]!,
        longitude: session.latestLocation.coordinates[0]!,
        bearing: (booking.partnerLocation as any)?.bearing ?? null,
        speedKmph: (booking.partnerLocation as any)?.speedKmph ?? null,
      };
      locationUpdatedAt = session.latestLocation.recordedAt ? session.latestLocation.recordedAt.toISOString() : null;
    }
  }

  res.json({
    data: {
      bookingId: booking.bookingId,
      status: booking.status,
      scheduledDate: booking.scheduledDate,
      scheduledWindow: `${booking.scheduledWindowStart} - ${booking.scheduledWindowEnd}`,
      assignedPartner: booking.assignedPartner ?? null,
      estimatedArrivalMinutes: booking.estimatedArrivalMinutes ?? 15,
      startedAt: booking.startedAt ?? null,
      completedAt: booking.completedAt ?? null,
      liveTracking: {
        isActive: Boolean(partnerLocation),
        partnerLocation: partnerLocation ?? (booking.partnerLocation?.latitude ? {
          latitude: booking.partnerLocation.latitude,
          longitude: booking.partnerLocation.longitude,
          bearing: (booking.partnerLocation as any)?.bearing ?? null,
          speedKmph: (booking.partnerLocation as any)?.speedKmph ?? null,
        } : null),
        updatedAt: locationUpdatedAt ?? (booking.partnerLocation?.updatedAt ? booking.partnerLocation.updatedAt.toISOString() : null),
      },
    },
  });
});

// ─── DURATION EXTENSION HELPERS ───────────────────────────────────────────────

export function parseTimeToMinutes(timeStr: string): number {
  if (!timeStr || typeof timeStr !== "string" || !timeStr.includes(":")) return 0;
  const parts = timeStr.split(":");
  const hStr = parts[0] ?? "0";
  const mStr = parts[1] ?? "0";
  return (parseInt(hStr, 10) || 0) * 60 + (parseInt(mStr, 10) || 0);
}

export function addMinutesToTimeString(timeStr: string, minutesToAdd: number): string {
  const currentTotal = parseTimeToMinutes(timeStr);
  const totalMinutes = (currentTotal + minutesToAdd) % (24 * 60);
  const newH = Math.floor(totalMinutes / 60);
  const newM = totalMinutes % 60;
  return `${newH.toString().padStart(2, "0")}:${newM.toString().padStart(2, "0")}`;
}

export function calculateExtensionPricing(
  booking: { subtotalPaise: number; scheduledWindowStart: string; scheduledWindowEnd: string; items?: any[] },
  durationMinutes: number,
): { additionalPaise: number; serviceFeePaise: number; totalAdditionalPaise: number } {
  const startMin = parseTimeToMinutes(booking.scheduledWindowStart || "09:00");
  const endMin = parseTimeToMinutes(booking.scheduledWindowEnd || "10:00");
  const originalDurationMin = Math.max(30, endMin - startMin);

  // Minimum floor of ₹99 per 15 min (660 paise/min)
  const baselinePaisePerMinute = 660;
  const proRatedPaisePerMinute =
    booking.subtotalPaise && booking.subtotalPaise > 0
      ? Math.round(booking.subtotalPaise / originalDurationMin)
      : baselinePaisePerMinute;

  const effectivePaisePerMinute = Math.max(baselinePaisePerMinute, proRatedPaisePerMinute);
  const additionalPaise = Math.round(effectivePaisePerMinute * durationMinutes);
  const serviceFeePaise = Math.round(additionalPaise * 0.18); // 18% standard GST
  const totalAdditionalPaise = additionalPaise + serviceFeePaise;

  return { additionalPaise, serviceFeePaise, totalAdditionalPaise };
}

export async function checkPartnerAvailability(
  partnerUid: string | null | undefined,
  currentBookingId: string,
  scheduledDate: string,
  newWindowEnd: string,
): Promise<{ available: boolean; conflictReason?: string }> {
  if (!partnerUid) return { available: true };
  const newEndMin = parseTimeToMinutes(newWindowEnd);

  // Retrieve current booking for location and scheduled start
  let currentBooking: any = null;
  if (currentBookingId) {
    currentBooking = await Booking.findOne({ bookingId: currentBookingId })
      .select("location address scheduledWindowStart scheduledWindowEnd")
      .lean();
  }
  const currentStartMin = currentBooking?.scheduledWindowStart
    ? parseTimeToMinutes(currentBooking.scheduledWindowStart)
    : Math.max(0, newEndMin - 120);

  // Find conflicting upcoming bookings for the same partner on the same date
  const nextBookings = await Booking.find({
    bookingId: { $ne: currentBookingId },
    "assignedPartner.partnerUid": partnerUid,
    scheduledDate,
    status: {
      $in: [
        "CONFIRMED",
        "PARTNER_ASSIGNED",
        "PARTNER_EN_ROUTE",
        "PARTNER_ARRIVED",
        "IN_PROGRESS",
      ],
    },
  })
    .select("bookingId scheduledWindowStart scheduledWindowEnd totalExtensionMinutes location address")
    .lean();

  for (const nb of nextBookings) {
    const nbStartMin = parseTimeToMinutes(nb.scheduledWindowStart);
    const rawNbEnd = nb.scheduledWindowEnd
      ? parseTimeToMinutes(nb.scheduledWindowEnd)
      : (nbStartMin + 120);
    const nbExtension = (nb as any).totalExtensionMinutes || 0;
    const nbEndMin = rawNbEnd + (nbExtension > 0 ? nbExtension : 0);

    // Single-counted buffer with dynamic road travel ETA if locations exist (CDE-015)
    const bufferMinutes = calculateEffectiveTravelBuffer(currentBooking, nb, 15);
    if (intervalsConflictWithBuffer(currentStartMin, newEndMin, nbStartMin, nbEndMin, bufferMinutes)) {
      return {
        available: false,
        conflictReason: `Assigned specialist has another booking (${nb.bookingId}) scheduled at ${nb.scheduledWindowStart}.`,
      };
    }
  }

  // Also check worker slot reservations (HELD or CONFIRMED) for the partner on the same date (Finding 12)
  const reservations = await WorkerSlotReservation.find({
    partnerUid,
    date: scheduledDate,
    status: { $in: ["HELD", "CONFIRMED"] },
    ...(currentBookingId ? { bookingId: { $ne: currentBookingId } } : {}),
  }).lean();

  for (const res of reservations) {
    const resBuffer =
      res.bufferEndMinutes && res.endMinutes ? Math.max(0, res.bufferEndMinutes - res.endMinutes) : 15;
    if (intervalsConflictWithBuffer(currentStartMin, newEndMin, res.startMinutes, res.endMinutes, resBuffer)) {
      return {
        available: false,
        conflictReason: `Assigned specialist has a scheduled reservation (${res.reservationId}) at ${res.windowStart}.`,
      };
    }
  }

  return { available: true };
}

const extensionRequestSchema = z.object({
  durationMinutes: z.union([z.literal(15), z.literal(30), z.literal(45), z.literal(60)]),
  reason: z.string().max(250).optional(),
});

// GET /v1/bookings/:bookingId/extensions/options — preview available extensions & costs
router.get("/:bookingId/extensions/options", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const idParam = getParam(req, "bookingId");
  const booking = await Booking.findOne(customerBookingQuery(idParam, req.user!.uid)).lean();

  if (!booking) {
    res.status(404).json({ error: "Booking not found." });
    return;
  }

  const extendableStatuses = [
    "CONFIRMED",
    "PARTNER_ASSIGNED",
    "PARTNER_EN_ROUTE",
    "PARTNER_ARRIVED",
    "IN_PROGRESS",
  ];

  if (!extendableStatuses.includes(booking.status)) {
    res.status(400).json({
      error: `Cannot extend duration for a booking with status "${booking.status}". Extensions are allowed during active service.`,
    });
    return;
  }

  const standardDurations = [15, 30, 45, 60] as const;
  const options = [];

  for (const duration of standardDurations) {
    const newWindowEnd = addMinutesToTimeString(booking.scheduledWindowEnd, duration);
    const pricing = calculateExtensionPricing(booking, duration);
    const availability = await checkPartnerAvailability(
      booking.assignedPartner?.partnerUid,
      booking.bookingId,
      booking.scheduledDate,
      newWindowEnd,
    );

    options.push({
      durationMinutes: duration,
      additionalPaise: pricing.additionalPaise,
      serviceFeePaise: pricing.serviceFeePaise,
      totalAdditionalPaise: pricing.totalAdditionalPaise,
      currentWindowEnd: booking.scheduledWindowEnd,
      newWindowEnd,
      isAvailable: availability.available,
      conflictReason: availability.conflictReason,
    });
  }

  res.json({
    data: {
      bookingId: booking.bookingId,
      status: booking.status,
      currentWindowEnd: booking.scheduledWindowEnd,
      originalWindowEnd: booking.originalScheduledWindowEnd || booking.scheduledWindowEnd,
      totalExtensionMinutes: booking.totalExtensionMinutes || 0,
      options,
    },
  });
});

// POST /v1/bookings/:bookingId/extensions — request & confirm duration extension
router.post("/:bookingId/extensions", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const parsed = extensionRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid extension parameters. durationMinutes must be 15, 30, 45, or 60.",
      details: parsed.error.flatten().fieldErrors,
    });
    return;
  }

  const { durationMinutes, reason } = parsed.data;
  const idParam = getParam(req, "bookingId");
  const booking = await Booking.findOne(customerBookingQuery(idParam, req.user!.uid));

  if (!booking) {
    res.status(404).json({ error: "Booking not found." });
    return;
  }

  const extendableStatuses = [
    "CONFIRMED",
    "PARTNER_ASSIGNED",
    "PARTNER_EN_ROUTE",
    "PARTNER_ARRIVED",
    "IN_PROGRESS",
  ];

  if (!extendableStatuses.includes(booking.status)) {
    res.status(400).json({
      error: `Cannot extend duration for a booking with status "${booking.status}". Extensions are allowed during active service.`,
    });
    return;
  }

  const newWindowEnd = addMinutesToTimeString(booking.scheduledWindowEnd, durationMinutes);

  // Validate partner availability for the extended window
  const availability = await checkPartnerAvailability(
    booking.assignedPartner?.partnerUid,
    booking.bookingId,
    booking.scheduledDate,
    newWindowEnd,
  );

  if (!availability.available) {
    res.status(409).json({
      error: availability.conflictReason || "Assigned specialist is unavailable for this extension window.",
      code: "PARTNER_UNAVAILABLE",
    });
    return;
  }

  // Calculate pricing & taxes
  const { additionalPaise, serviceFeePaise, totalAdditionalPaise } = calculateExtensionPricing(
    booking,
    durationMinutes,
  );

  const oldWindowEnd = booking.scheduledWindowEnd;
  if (!booking.originalScheduledWindowEnd) {
    booking.originalScheduledWindowEnd = oldWindowEnd;
  }

  booking.scheduledWindowEnd = newWindowEnd;
  booking.totalExtensionMinutes = (booking.totalExtensionMinutes || 0) + durationMinutes;
  booking.subtotalPaise += additionalPaise;
  booking.serviceFeePaise += serviceFeePaise;
  booking.totalPaise = booking.subtotalPaise - (booking.discountPaise || 0) + booking.serviceFeePaise;

  const extensionRecord = {
    extensionId: `EXT-${randomUUID().replace(/-/g, "").toUpperCase().slice(0, 10)}`,
    durationMinutes,
    additionalPaise,
    serviceFeePaise,
    totalAdditionalPaise,
    previousWindowEnd: oldWindowEnd,
    newWindowEnd,
    requestedBy: req.user!.role === "PARTNER" ? "PARTNER" : "CUSTOMER",
    status: "APPROVED",
    reason: reason || "Customer duration extension",
    paymentStatus: "PENDING",
    createdAt: new Date(),
  };

  (booking as any).extensions.push(extensionRecord);
  await booking.save();

  res.status(201).json({
    data: {
      bookingId: booking.bookingId,
      status: booking.status,
      extendedWindowEnd: newWindowEnd,
      totalExtensionMinutes: booking.totalExtensionMinutes,
      subtotalPaise: booking.subtotalPaise,
      serviceFeePaise: booking.serviceFeePaise,
      totalPaise: booking.totalPaise,
      extension: extensionRecord,
    },
  });
});

/**
 * Explains why a pending-extension CAS matched nothing, using a fresh read of the booking.
 * Returns the response to send (idempotent 200 when the extension already reached `doneStatus`).
 */
async function explainExtensionCasMiss(
  idParam: string,
  customerUid: string,
  extensionId: string,
  doneStatus: "APPROVED" | "REJECTED",
): Promise<{ status: number; body: Record<string, unknown> }> {
  const current = await Booking.findOne(customerBookingQuery(idParam, customerUid)).lean();
  if (!current) return { status: 404, body: { error: "Booking not found." } };
  const ext = (current as any).extensions?.find((e: any) => e.extensionId === extensionId);
  if (!ext) return { status: 404, body: { error: "Extension request not found." } };
  if (ext.status === doneStatus) {
    return {
      status: 200,
      body: {
        data: {
          bookingId: current.bookingId,
          extension: ext,
          message: doneStatus === "APPROVED" ? "Extension is already approved." : "Extension request was already declined.",
          idempotent: true,
        },
      },
    };
  }
  if (ext.status !== "PENDING") {
    return {
      status: 409,
      body: { error: `This extension request is already ${String(ext.status).toLowerCase()}.`, code: "EXTENSION_NOT_PENDING", extensionStatus: ext.status },
    };
  }
  if (current.status !== "IN_PROGRESS") {
    return {
      status: 409,
      body: { error: `Extensions can only be answered while the service is in progress (current status: ${current.status}).`, code: "BOOKING_NOT_IN_PROGRESS", bookingStatus: current.status },
    };
  }
  return {
    status: 409,
    body: { error: "The service window changed since this extension was requested. Please ask your specialist to request it again.", code: "EXTENSION_STALE" },
  };
}

// POST /v1/bookings/:bookingId/extensions/:extensionId/approve — customer approves a partner's pending extension.
// One atomic compare-and-set: the booking must be IN_PROGRESS, the extension still PENDING and the service
// window unchanged since the request. Duplicate taps are idempotent (200), never double-charged.
router.post("/:bookingId/extensions/:extensionId/approve", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const idParam = getParam(req, "bookingId");
  const extParam = getParam(req, "extensionId");
  const customerUid = req.user!.uid;
  const booking = await Booking.findOne(customerBookingQuery(idParam, customerUid)).lean();

  if (!booking) {
    res.status(404).json({ error: "Booking not found." });
    return;
  }

  const ext = (booking as any).extensions?.find((e: any) => e.extensionId === extParam);
  if (!ext) {
    res.status(404).json({ error: "Extension request not found." });
    return;
  }

  if (ext.status === "PENDING") {
    // Record the pre-extension window end exactly once (pipeline update reads the live value).
    await Booking.updateOne(
      { _id: booking._id, originalScheduledWindowEnd: null },
      [{ $set: { originalScheduledWindowEnd: "$scheduledWindowEnd" } }],
      { updatePipeline: true },
    );

    const additionalPaise = Number(ext.additionalPaise) || 0;
    const serviceFeePaise = Number(ext.serviceFeePaise) || 0;
    const updated = await Booking.findOneAndUpdate(
      {
        ...customerBookingQuery(idParam, customerUid),
        status: "IN_PROGRESS",
        scheduledWindowEnd: ext.previousWindowEnd,
        extensions: { $elemMatch: { extensionId: extParam, status: "PENDING" } },
      },
      {
        $set: {
          "extensions.$.status": "APPROVED",
          "extensions.$.approvedAt": new Date(),
          scheduledWindowEnd: ext.newWindowEnd,
        },
        $inc: {
          totalExtensionMinutes: Number(ext.durationMinutes) || 0,
          subtotalPaise: additionalPaise,
          serviceFeePaise,
          totalPaise: additionalPaise + serviceFeePaise,
        },
      },
      { returnDocument: "after" },
    ).lean();

    if (updated) {
      const approved = (updated as any).extensions.find((e: any) => e.extensionId === extParam);
      res.json({
        data: {
          bookingId: updated.bookingId,
          extension: approved,
          scheduledWindowEnd: updated.scheduledWindowEnd,
          totalExtensionMinutes: updated.totalExtensionMinutes,
          subtotalPaise: updated.subtotalPaise,
          serviceFeePaise: updated.serviceFeePaise,
          totalPaise: updated.totalPaise,
          message: "Extension approved. Your service window has been extended.",
        },
      });
      return;
    }
  }

  const outcome = await explainExtensionCasMiss(idParam, customerUid, extParam, "APPROVED");
  res.status(outcome.status).json(outcome.body);
});

const extensionDeclineSchema = z.object({ reason: z.string().max(250).optional() });

// POST /v1/bookings/:bookingId/extensions/:extensionId/decline — customer declines a partner's pending extension.
// Atomic CAS on the PENDING extension; booking totals and the service window are untouched.
router.post("/:bookingId/extensions/:extensionId/decline", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = extensionDeclineSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid decline reason (max 250 characters).", details: parsed.error.flatten().fieldErrors });
    return;
  }
  await connectMongo();
  const idParam = getParam(req, "bookingId");
  const extParam = getParam(req, "extensionId");
  const customerUid = req.user!.uid;
  const rejectionReason = parsed.data.reason?.trim() || "Customer declined extension";

  const updated = await Booking.findOneAndUpdate(
    {
      ...customerBookingQuery(idParam, customerUid),
      status: "IN_PROGRESS",
      extensions: { $elemMatch: { extensionId: extParam, status: "PENDING" } },
    },
    {
      $set: {
        "extensions.$.status": "REJECTED",
        "extensions.$.rejectedAt": new Date(),
        "extensions.$.rejectionReason": rejectionReason,
      },
    },
    { returnDocument: "after" },
  ).lean();

  if (updated) {
    const ext = (updated as any).extensions.find((e: any) => e.extensionId === extParam);
    res.json({ data: { bookingId: updated.bookingId, extension: ext, message: "Extension request declined." } });
    return;
  }

  const outcome = await explainExtensionCasMiss(idParam, customerUid, extParam, "REJECTED");
  res.status(outcome.status).json(outcome.body);
});

function isBookingIntentMatch(body: any, existing: any): boolean {
  if (!existing) return false;

  // 1. Service area
  if (body.serviceAreaId && existing.serviceAreaId && body.serviceAreaId !== existing.serviceAreaId) {
    return false;
  }

  // 2. Scheduled date & availability slot
  if (body.scheduledDate && existing.scheduledDate && body.scheduledDate !== existing.scheduledDate) {
    return false;
  }
  if (body.availabilitySlotId && existing.availabilitySlotId && body.availabilitySlotId !== existing.availabilitySlotId) {
    return false;
  }

  // 3. Total amount in paise
  if (
    typeof body.totalPaise === "number" &&
    typeof existing.totalPaise === "number" &&
    body.totalPaise !== existing.totalPaise
  ) {
    return false;
  }

  // 4. Special instructions
  const bodyInstructions = String(body.specialInstructions ?? "").trim();
  const existingInstructions = String(
    existing.specialInstructions ?? existing.address?.serviceInstructions ?? "",
  ).trim();
  if (bodyInstructions !== existingInstructions) {
    return false;
  }

  // 5. Items
  if (Array.isArray(body.items) && Array.isArray(existing.items)) {
    const bodyItemsHash = computeCanonicalItemsHash(body.items);
    const existingItemsHash = computeCanonicalItemsHash(existing.items);
    if (bodyItemsHash !== existingItemsHash) {
      return false;
    }
  }

  // 6. Address
  if (body.address && existing.address) {
    const bodyFlat = String(body.address.flatOrHouse ?? "").trim().toLowerCase();
    const existingFlat = String(existing.address.flatOrHouse ?? "").trim().toLowerCase();
    if (bodyFlat && existingFlat && bodyFlat !== existingFlat) {
      return false;
    }
    const bodyPin = String(body.address.pinCode ?? "").trim();
    const existingPin = String(existing.address.pinCode ?? "").trim();
    if (bodyPin && existingPin && bodyPin !== existingPin) {
      return false;
    }
  }

  return true;
}

// POST /v1/bookings — create booking
router.post("/", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = bookingCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid booking request.", details: parsed.error.flatten().fieldErrors });
    return;
  }

  const body = parsed.data;
  const testMode = isTestModeEnabled();

  await connectMongo();

  // 1. Idempotency check (strictly scoped to caller customer UID with normalized intent binding)
  const idempotencyKey = body.idempotencyKey || (req.headers["x-idempotency-key"] as string | undefined);
  if (idempotencyKey) {
    const existing = await Booking.findOne({
      idempotencyKey,
      customerUid: req.user!.uid,
    }).lean();
    if (existing) {
      if (!isBookingIntentMatch(body, existing)) {
        res.status(422).json({
          error: {
            code: "IDEMPOTENCY_KEY_PAYLOAD_MISMATCH",
            message: "Idempotency key has already been used with a different request payload.",
            requestId: (req as any).requestId,
          },
        });
        return;
      }
      res.json({
        data: {
          id: existing.bookingId,
          bookingId: existing.bookingId,
          status: existing.status,
          paymentStatus: existing.paymentStatus,
          totalPaise: existing.totalPaise,
        },
      });
      return;
    }
  }

  // 2. Verify service area is active and coordinates are serviceable (TSK-QTE-GEO)
  const allAreas = await ServiceArea.find({}).lean();
  const hasCoords =
    body.address &&
    typeof body.address.latitude === "number" &&
    typeof body.address.longitude === "number";

  let area: any = null;
  if (hasCoords) {
    const resolution = resolveServiceArea(
      { latitude: body.address.latitude, longitude: body.address.longitude },
      allAreas as any,
      body.serviceAreaId,
    );

    if (!resolution.ok) {
      res.status(resolution.statusCode).json({
        error: resolution.error,
        ...(resolution.isPaused ? { isPaused: true } : {}),
        ...(resolution.comingSoon ? { comingSoon: true } : {}),
      });
      return;
    }
    area = resolution.area;
  } else {
    const isObjId = mongoose.isValidObjectId(body.serviceAreaId);
    area = allAreas.find(
      (a) =>
        a.isActive &&
        !a.isPaused &&
        (a.cityId === body.serviceAreaId || (isObjId && a._id.toString() === body.serviceAreaId)),
    );
    if (!area) {
      res.status(422).json({ error: "This service area is not accepting bookings." });
      return;
    }
  }

  // 4. Verify quote token (HMAC + expiry check + cryptographic bindings)
  const itemsHash = computeCanonicalItemsHash(body.items);
  let verifiedQuotePayload: any = null;
  try {
    verifiedQuotePayload = verifyQuoteToken(
      {
        quoteId: body.quoteId,
        serviceAreaId: body.serviceAreaId,
        totalPaise: body.totalPaise,
        expiresAt: body.quoteExpiresAt,
        customerUid: req.user!.uid,
        itemsHash,
        couponCode: body.couponCode ?? null,
        appliedUserPassId: body.appliedUserPassId ?? null,
      },
      body.quoteToken,
    );
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : "Quote token is invalid." });
    return;
  }

  // QTE-02: Check that computeCanonicalItemsHash(body.items) matches the token's itemsHash
  if (verifiedQuotePayload?.itemsHash && verifiedQuotePayload.itemsHash !== itemsHash) {
    res.status(409).json({ error: "Booked items do not match the quoted items." });
    return;
  }

  // QTE-03: Check that quote token customerUid matches authenticated customer
  if (verifiedQuotePayload?.customerUid && verifiedQuotePayload.customerUid !== req.user!.uid) {
    res.status(403).json({ error: "This quote belongs to a different customer." });
    return;
  }

  // QTE-04: If verified quote token contains a couponCode, bind it even if omitted by client
  const effectiveCouponCode = body.couponCode || verifiedQuotePayload?.couponCode || null;

  // 4b. Components must reconcile with the signed total (only totalPaise is signed).
  if (body.subtotalPaise - body.discountPaise + body.serviceFeePaise !== body.totalPaise) {
    res.status(400).json({ error: "Booking totals do not reconcile with the quote." });
    return;
  }

  // 4c. A quote can produce at most one booking — never create duplicates.
  const existingForQuote = await Booking.findOne({
    quoteId: body.quoteId,
  }).lean();
  if (existingForQuote) {
    if (!isBookingIntentMatch(body, existingForQuote)) {
      res.status(422).json({
        error: {
          code: "IDEMPOTENCY_KEY_PAYLOAD_MISMATCH",
          message: "Idempotency key has already been used with a different request payload.",
          requestId: (req as any).requestId,
        },
      });
      return;
    }
    res.json({ data: { id: existingForQuote.bookingId, status: existingForQuote.status } });
    return;
  }

  // 4d. Upfront payment gateway readiness check (CHK-04):
  // If the booking requires online payment (totalPaise > 0), verify authoritative gateway
  // availability BEFORE claiming slot inventory, reserving worker slots, or deducting pass visits.
  // In production, staging, and live application runtime, fail closed with 503.
  const requiresOnlinePayment = body.totalPaise > 0;
  const isAutomatedUnitTest = process.env["VITEST"] === "true" || process.env["NODE_ENV"] === "test";
  const shouldCheckGateway = !isAutomatedUnitTest || process.env["ENFORCE_GATEWAY_AVAILABILITY"] === "true";

  if (requiresOnlinePayment && shouldCheckGateway) {
    const gatewayStatus = getPaymentGatewayStatus();
    if (!gatewayStatus.configured) {
      res.status(503).json({
        error: {
          code: gatewayStatus.code ?? "PAYMENT_GATEWAY_NOT_CONFIGURED",
          message: gatewayStatus.reason ?? "Online payment is currently unavailable. No booking was created.",
        },
      });
      return;
    }
  }

  // 5. Atomically claim a slot for this area + date (fails if full, inactive or mismatched)
  const isInstant = Boolean(
    body.isInstant ||
      body.availabilitySlotId === "instant" ||
      body.availabilitySlotId.startsWith("instant-") ||
      body.bookingType === "INSTANT",
  );
  // Operator switch (admin Settings → Bookings): pause instant bookings without a deploy.
  if (isInstant && !(await getSetting<boolean>("bookings.instantBookingEnabled"))) {
    res.status(409).json({
      error: "Instant bookings are paused right now. Please pick a scheduled time.",
      code: "INSTANT_BOOKING_DISABLED",
    });
    return;
  }

  const india = indiaClock();

  if (isInstant) {
    // Instant bookings dispatch immediately today in Indian Standard Time (IST)
    body.scheduledDate = india.dateKey;
  } else {
    // Scheduled bookings cannot be created for past dates
    if (body.scheduledDate < india.dateKey) {
      res.status(400).json({
        error: "Scheduled date cannot be in the past.",
        code: "PAST_SCHEDULED_DATE",
      });
      return;
    }

    // For same-day scheduled visits, arrival window cannot have started or be in the immediate past
    if (body.scheduledDate === india.dateKey && mongoose.isValidObjectId(body.availabilitySlotId)) {
      const slotCandidate = await AvailabilitySlot.findById(body.availabilitySlotId).lean();
      if (slotCandidate && slotCandidate.windowStart) {
        const slotStartMin = timeStringToMinutes(slotCandidate.windowStart);
        if (slotStartMin <= india.minutes + 30) {
          res.status(400).json({
            error: "Scheduled arrival window must be at least 30 minutes in advance for same-day visits.",
            code: "PAST_SLOT_WINDOW",
          });
          return;
        }
      }
    }
  }

  let slot: any;
  if (isInstant) {
    const now = new Date();
    const startHour = String(now.getHours()).padStart(2, "0");
    const startMin = String(now.getMinutes()).padStart(2, "0");
    const windowStart = `${startHour}:${startMin}`;
    const windowEnd = addMinutesToTimeString(windowStart, 45);
    slot = {
      _id: "instant",
      serviceAreaId: area.cityId,
      date: body.scheduledDate,
      windowStart,
      windowEnd,
      capacity: 99,
      bookedCount: 0,
    };
  } else {
    slot = await AvailabilitySlot.findOneAndUpdate(
      {
        _id: body.availabilitySlotId,
        date: body.scheduledDate,
        isActive: true,
        $expr: { $lt: ["$bookedCount", "$capacity"] },
      },
      { $inc: { bookedCount: 1 } },
      { returnDocument: "after" },
    ).lean();
    if (!slot) {
      res.status(409).json({ error: "This time slot is no longer available. Please choose another." });
      return;
    }
  }

  // 6. Create booking; release the slot if the insert fails
  const bookingId = `ZA-${Date.now().toString(36).toUpperCase()}-${randomBytes(2).toString("hex").toUpperCase()}`;
  const startOtp = randomInt(1000, 10000).toString();
  const endOtp = randomInt(1000, 10000).toString();

  // Atomically claim visit from pre-purchased pass if applied
  let redeemedUserPass = null;
  if (body.appliedUserPassId) {
    const pass = await UserPass.findOne({
      userPassId: body.appliedUserPassId,
      customerUid: req.user!.uid,
      status: "ACTIVE",
      remainingVisits: { $gt: 0 },
      validUntil: { $gt: new Date() },
    }).lean();

    if (!pass) {
      await releaseAvailabilitySlotCapacity(body.availabilitySlotId);
      res.status(409).json({ error: "Selected visit pass is no longer valid or has no remaining visits." });
      return;
    }

    const isEligible = pass.serviceId === "all" || body.items.some((i: any) => i.serviceId === pass.serviceId);
    if (!isEligible) {
      await releaseAvailabilitySlotCapacity(body.availabilitySlotId);
      res.status(422).json({ error: "This visit pass does not cover the selected service category." });
      return;
    }

    redeemedUserPass = await UserPass.findOneAndUpdate(
      {
        _id: pass._id,
        remainingVisits: { $gt: 0 },
        status: "ACTIVE",
      },
      {
        $inc: { remainingVisits: -1 },
        $push: {
          history: {
            bookingId,
            redeemedAt: new Date(),
            visitsDeducted: 1,
          },
        },
      },
      { returnDocument: "after" }
    );

    if (!redeemedUserPass) {
      await releaseAvailabilitySlotCapacity(body.availabilitySlotId);
      res.status(409).json({ error: "Selected visit pass is no longer valid or has no remaining visits." });
      return;
    }

    if (redeemedUserPass.remainingVisits <= 0) {
      await UserPass.findByIdAndUpdate(redeemedUserPass._id, { $set: { status: "EXHAUSTED" } });
    }
  }

  let booking;
  let slotReservation: any = null;
  try {
    const isFullyCovered = Boolean(body.appliedUserPassId && redeemedUserPass && body.totalPaise === 0);

    let amountPaidPaise = 0;
    let passAmountRedeemedPaise = 0;
    let waivedAmountPaise = 0;
    let status: "PENDING_PAYMENT" | "CONFIRMED" = "PENDING_PAYMENT";
    let paymentStatus: "PENDING" | "PAID" | "PASS_COVERED" | "WAIVED" = "PENDING";

    // A booking is confirmed at creation only when a redeemed pass covers it in full.
    // Everything else waits in PENDING_PAYMENT until the gateway capture is verified
    // (routes/payments.ts). ZOASSIST_TEST_MODE never waives payment: it only enables the
    // local demo OTP. Test bookings are still labelled with isTestBooking below.
    if (isFullyCovered) {
      status = "CONFIRMED";
      paymentStatus = "PASS_COVERED";
      passAmountRedeemedPaise = body.subtotalPaise;
    } else {
      status = "PENDING_PAYMENT";
      paymentStatus = "PENDING";
      if (body.appliedUserPassId && redeemedUserPass) {
        passAmountRedeemedPaise = body.passDiscountPaise ?? body.discountPaise ?? 0;
      }
    }

    booking = await Booking.create({
      bookingId,
      customerUid: req.user!.uid,
      serviceAreaId: area.cityId,
      items: body.items,
      address: body.address,
      location: {
        type: "Point",
        coordinates: [body.address.longitude, body.address.latitude],
      },
      scheduledDate: body.scheduledDate,
      scheduledWindowStart: slot.windowStart,
      scheduledWindowEnd: slot.windowEnd,
      availabilitySlotId: body.availabilitySlotId,
      bookingType: isInstant ? "INSTANT" : (body.bookingType || "SCHEDULED"),
      isInstant,
      subtotalPaise: body.subtotalPaise,
      discountPaise: body.discountPaise,
      serviceFeePaise: body.serviceFeePaise,
      totalPaise: body.totalPaise,
      currency: "INR",
      status,
      paymentStatus,
      isTestBooking: testMode,
      amountPaidPaise,
      passAmountRedeemedPaise,
      waivedAmountPaise,
      isPassRestored: false,
      startOtp,
      endOtp,
      estimatedArrivalMinutes: 15,
      quoteId: body.quoteId,
      couponCode: effectiveCouponCode,
      ...(body.appliedUserPassId ? { appliedUserPassId: body.appliedUserPassId, passDiscountPaise: body.passDiscountPaise ?? body.discountPaise } : {}),
      ...(body.poolCommitmentId ? { poolCommitmentId: body.poolCommitmentId } : {}),
      ...(body.appliedPool ? { appliedPool: body.appliedPool } : {}),
      ...(body.specialInstructions ? { specialInstructions: body.specialInstructions } : {}),
      ...(idempotencyKey ? { idempotencyKey } : {}),
    });

    // Claim conflict-free worker slot reservation for scheduled capacity (TSK-WORKER-SLOTS-001 / CDE-002)
    // If the booking is already confirmed (e.g. 100% discount, pass-covered, or test mode), confirm immediately.
    // Otherwise, keep it as HELD (10-minute checkout hold) until payment capture verifies.
    slotReservation = null;
    if (!isInstant) {
      const claimRes = await claimSlotReservation({
        bookingId: booking.bookingId,
        serviceAreaId: slot.serviceAreaId || body.serviceAreaId,
        date: body.scheduledDate,
        windowStart: slot.windowStart,
        windowEnd: slot.windowEnd,
        customerUid: req.user!.uid,
      });

      if (claimRes.success && claimRes.reservation) {
        slotReservation = claimRes.reservation;
        if (booking.status === "CONFIRMED") {
          await confirmSlotReservation(claimRes.reservation.reservationId).catch(() => {});
        }
      } else if (claimRes.conflict) {
        // Real worker capacity exhaustion detected — fail closed to prevent silent overbooking
        await Booking.deleteOne({ bookingId: booking.bookingId }).catch(() => {});
        await releaseAvailabilitySlotCapacity(body.availabilitySlotId).catch(() => {});
        if (body.appliedUserPassId && redeemedUserPass) {
          await UserPass.findByIdAndUpdate(redeemedUserPass._id, {
            $inc: { remainingVisits: 1 },
            $pull: { history: { bookingId } },
            $set: { status: "ACTIVE" },
          }).catch(() => {});
        }
        res.status(409).json({
          error: "The selected time slot is no longer available. Please select another slot.",
          code: "SLOT_CAPACITY_EXHAUSTED",
        });
        return;
      } else {
        // Area has no scheduled workers configured in availability engine; fallback to on-demand dispatch
        console.info(
          `[worker-slots] Area ${slot.serviceAreaId || body.serviceAreaId} has no scheduled workers; booking ${booking.bookingId} will be fulfilled via on-demand dispatch`,
        );
      }
    }

    // Generate or link society visitor pass if address is in a registered society
    createOrUpdateSocietyPass(booking).catch(() => {});

    // Record coupon redemption and atomically increment usage count
    if (effectiveCouponCode && body.discountPaise > 0) {
      const deviceId = (req.headers["x-device-id"] as string) || req.user?.deviceId || undefined;
      const ipAddress = (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() || req.ip;

      await recordCouponRedemption({
        couponCode: effectiveCouponCode,
        bookingId: booking.bookingId,
        userId: req.user!.uid,
        phone: req.user!.phone || body.address.contactPhone,
        deviceId,
        ipAddress,
        discountPaise: body.discountPaise,
        orderSubtotalPaise: body.subtotalPaise,
      }).catch((err) => {
        console.warn("[COUPON-ENGINE] Failed to record redemption:", err);
      });
    }

    if (body.poolCommitmentId) {
      await PoolCommitment.findOneAndUpdate(
        { _id: body.poolCommitmentId, customerUid: req.user!.uid },
        { bookingId: booking.bookingId, status: "CONFIRMED" },
      ).catch(() => {});
    }

    // Auto-assign verified specialist using concentric distance expansion only if payment is confirmed
    if (booking.status === "CONFIRMED") {
      await autoAssignPartner(booking.bookingId).catch(() => {});
      dispatchLifecycleNotification({
        type: "BOOKING_CONFIRMED",
        recipientUid: booking.customerUid,
        bookingId: booking.bookingId,
        serviceName: booking.items?.[0]?.serviceName,
      });
    }
  } catch (err: any) {
    if (slotReservation?.reservationId) {
      await releaseSlotReservation(slotReservation.reservationId, "BOOKING_CREATION_FAILED").catch(() => {});
    }
    await releaseAvailabilitySlotCapacity(body.availabilitySlotId);
    if (body.appliedUserPassId && redeemedUserPass) {
      await UserPass.findByIdAndUpdate(redeemedUserPass._id, {
        $inc: { remainingVisits: 1 },
        $pull: { history: { bookingId } },
        $set: { status: "ACTIVE" },
      }).catch(() => {});
    }

    if (err?.code === 11000 && idempotencyKey) {
      const winner = await Booking.findOne({ idempotencyKey, customerUid: req.user!.uid }).lean();
      if (winner) {
        if (!isBookingIntentMatch(body, winner)) {
          res.status(422).json({
            error: {
              code: "IDEMPOTENCY_KEY_PAYLOAD_MISMATCH",
              message: "Idempotency key has already been used with a different request payload.",
              requestId: (req as any).requestId,
            },
          });
          return;
        }
        res.status(200).json({
          data: {
            id: winner.bookingId,
            bookingId: winner.bookingId,
            status: winner.status,
            paymentStatus: winner.paymentStatus,
            totalPaise: winner.totalPaise,
          },
        });
        return;
      }
    }
    throw err;
  }

  res.status(201).json({
    data: {
      id: booking.bookingId,
      bookingId: booking.bookingId,
      status: booking.status,
      paymentStatus: booking.paymentStatus,
      totalPaise: booking.totalPaise,
    },
  });
});

// GET /v1/bookings/:bookingId/cancellation-preview — preview cancellation refund tier and fee breakdown (Master Spec Part 18.7)
router.get("/:bookingId/cancellation-preview", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const idParam = getParam(req, "bookingId");
  const booking = await Booking.findOne(customerBookingQuery(idParam, req.user!.uid)).lean();

  if (!booking) {
    res.status(404).json({ error: "Booking not found." });
    return;
  }

  const breakdown = calculateCancellationTier(booking, new Date());
  res.json({ data: breakdown });
});

// POST /v1/bookings/:bookingId/cancel
router.post("/:bookingId/cancel", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const idParam = getParam(req, "bookingId");
  const query = customerBookingQuery(idParam, req.user!.uid);

  const cancellable: string[] = ["PENDING_PAYMENT", "CONFIRMED", "PARTNER_ASSIGNED", "PARTNER_EN_ROUTE", "ASSIGNMENT_FAILED"];

  // Atomic Compare-And-Swap (CAS) state transition prevents race conditions with concurrent worker updates
  const booking = (await Booking.findOneAndUpdate(
    {
      ...query,
      status: { $in: cancellable },
    } as any,
    { $set: { status: "CANCELLED" } },
    { returnDocument: "before" },
  )) as any;

  if (!booking) {
    const existing = await Booking.findOne(query).lean();
    if (!existing) {
      res.status(404).json({ error: "Booking not found." });
      return;
    }
    res.status(409).json({
      error: `Booking cannot be cancelled from status "${existing.status}".`,
      code: "BOOKING_NOT_CANCELLABLE",
      currentStatus: existing.status,
    });
    return;
  }

  // Authoritatively process cancellation refund & statutory GST Credit Note per Master Spec Part 18.7
  const refundResult = await processCancellationRefund(booking, {
    bookingId: booking.bookingId,
    cancelledBy: req.user!.uid,
    reason: req.body?.reason || "Customer cancelled booking",
  }).catch((err) => {
    console.error("[CANCELLATION-REFUND] Error executing refund:", err?.message);
    return null;
  });

  const cancellationDetails = refundResult
    ? {
        cancelledAt: new Date(),
        cancelledBy: req.user!.uid,
        cancellationTier: refundResult.breakdown.tier,
        cancellationFeePaise: refundResult.cancellationFeePaise,
        refundAmountPaise: refundResult.refundAmountPaise,
        refundId: refundResult.refundId,
        refundStatus: refundResult.refundOutcome,
        reason: req.body?.reason || "Customer cancelled booking",
        creditNoteNumber: refundResult.creditNoteNumber,
      }
    : {
        cancelledAt: new Date(),
        cancelledBy: req.user!.uid,
        cancellationTier: "TIER_1",
        cancellationFeePaise: 0,
        refundAmountPaise: 0,
        refundId: null,
        refundStatus: "NONE",
        reason: req.body?.reason || "Customer cancelled booking",
        creditNoteNumber: null,
      };

  await Booking.updateOne(
    { bookingId: booking.bookingId },
    {
      $set: {
        cancellationDetails,
        ...(refundResult && refundResult.refundAmountPaise > 0 ? { paymentStatus: "REFUNDED" } : {}),
      },
    }
  ).catch(() => {});

  // Durable recovery outbox journal: Persist compensating operations immediately
  // upon atomic cancellation CAS transition so that even if the server crashes mid-flight,
  // background reconciliation guarantees complete cleanup and asset restoration.
  await Promise.allSettled([
    enqueueRecoveryTask({
      taskType: "SLOT_RELEASE",
      entityId: booking.bookingId,
      payload: { availabilitySlotId: booking.availabilitySlotId },
    }),
    booking.appliedUserPassId
      ? enqueueRecoveryTask({
          taskType: "PASS_RESTORATION",
          entityId: booking.bookingId,
        })
      : Promise.resolve(),
    enqueueRecoveryTask({
      taskType: "SOCIETY_PASS_SYNC",
      entityId: booking.bookingId,
    }),
    enqueueRecoveryTask({
      taskType: "COUPON_REVERT",
      entityId: booking.bookingId,
    }),
  ]);

  // Expire society gate pass if present
  await expireSocietyPass(booking.bookingId);
  // Restore a redeemed visit pass exactly once (any payment state; see services/pass-restoration.ts).
  await restorePassVisitOnce(booking.bookingId);
  dispatchLifecycleNotification({
    type: "BOOKING_CANCELLED",
    recipientUid: booking.customerUid,
    bookingId: booking.bookingId,
  });

  // Cancel any active assignment so the specialist is freed
  const cancelledAssignments = await Assignment.find({
    bookingId: booking.bookingId,
    status: { $in: ["OFFERED", "ASSIGNED", "ACCEPTED", "EN_ROUTE", "ARRIVED", "IN_PROGRESS"] },
  }).lean();

  if (cancelledAssignments.length > 0) {
    await Assignment.updateMany(
      {
        bookingId: booking.bookingId,
        status: { $in: ["OFFERED", "ASSIGNED", "ACCEPTED", "EN_ROUTE", "ARRIVED", "IN_PROGRESS"] },
      },
      {
        $set: { status: "CANCELLED" },
        $push: {
          statusHistory: {
            status: "CANCELLED",
            changedBy: req.user!.uid,
            changedAt: new Date(),
            note: "Booking cancelled by customer before service start",
          },
        },
      },
    ).catch(() => {});

    // Free the specialists
    const partnerUids = [...new Set(cancelledAssignments.map((a) => a.partnerUid).filter(Boolean))];
    if (partnerUids.length > 0) {
      await PartnerProfile.updateMany(
        { $or: [{ uid: { $in: partnerUids } }, { partnerUid: { $in: partnerUids } }] },
        { $set: { activeAssignment: null, dutyState: "AVAILABLE" } },
      ).catch(() => {});
    }
  }

  // Release the slot capacity (no-op for synthetic instant slot ids, which used to throw a 500)
  await releaseAvailabilitySlotCapacity(booking.availabilitySlotId);

  // Release worker slot reservation if held or confirmed (TSK-WORKER-SLOTS-001)
  await releaseSlotReservation(booking.bookingId, "BOOKING_CANCELLED").catch(() => {});

  // Revert coupon redemption if applied
  await revertCouponRedemption(booking.bookingId).catch(() => {});

  res.json({
    data: {
      id: booking.bookingId,
      status: "CANCELLED",
      cancellationDetails,
    },
  });
});

// GET /v1/bookings/:bookingId/invoice — detailed tax invoice
router.get("/:bookingId/invoice", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const idParam = getParam(req, "bookingId");
  const booking = await Booking.findOne(customerBookingQuery(idParam, req.user!.uid)).lean();

  if (!booking) {
    res.status(404).json({ error: "Booking not found." });
    return;
  }

  // Authoritatively generate or retrieve persisted invoice
  const invoice = await generateInvoiceForBooking(booking.bookingId);

  // If HTML format requested, render printable HTML document
  if (req.query.format === "html" || req.headers.accept?.includes("text/html")) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.send(renderInvoiceHtml(invoice));
    return;
  }

  res.json({
    data: {
      invoiceNumber: invoice.invoiceNumber,
      bookingId: invoice.bookingId,
      issuedAt: invoice.issuedAt,
      status: invoice.status,
      financialYear: invoice.financialYear,
      fyCode: invoice.fyCode,
      sequenceNumber: invoice.sequenceNumber,
      provider: invoice.provider,
      customer: invoice.customer,
      items: invoice.items.map((item) => ({
        serviceName: item.serviceName,
        taskOptionName: item.taskOptionName,
        hsnSacCode: item.hsnSacCode,
        quantity: item.qty,
        unitPaise: item.unitPaise,
        totalPaise: item.totalPaise,
        taxablePaise: item.taxablePaise,
      })),
      pricingBreakdown: {
        subtotalPaise: invoice.pricing.subtotalPaise,
        discountPaise: invoice.pricing.discountPaise,
        serviceFeePaise: invoice.pricing.serviceFeePaise,
        taxableSubtotalPaise: invoice.pricing.taxableSubtotalPaise,
        cgstPaise: invoice.pricing.cgstPaise,
        sgstPaise: invoice.pricing.sgstPaise,
        igstPaise: invoice.pricing.igstPaise,
        totalTaxPaise: invoice.pricing.totalTaxPaise,
        totalPaise: invoice.pricing.totalPaise,
        amountPaidPaise: invoice.pricing.amountPaidPaise,
        currency: invoice.pricing.currency || "INR",
      },
      taxBreakdown: invoice.taxBreakdown,
      serviceDetails: {
        scheduledDate: invoice.serviceDetails.scheduledDate,
        scheduledWindow: invoice.serviceDetails.scheduledWindow,
        assignedSpecialist: invoice.partnerName ?? "Assigned Specialist",
      },
    },
  });
});

// GET /v1/bookings/:bookingId/credit-note — retrieve statutory GST credit note (Section 34 CGST Act)
router.get("/:bookingId/credit-note", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const idParam = getParam(req, "bookingId");
  const booking = await Booking.findOne(customerBookingQuery(idParam, req.user!.uid)).lean();

  if (!booking) {
    res.status(404).json({ error: "Booking not found." });
    return;
  }

  const creditNote = await CreditNote.findOne({ bookingId: booking.bookingId }).sort({ issuedAt: -1 });

  if (!creditNote) {
    res.status(404).json({ error: "No credit note issued for this booking." });
    return;
  }

  if (req.query.format === "html" || req.headers.accept?.includes("text/html")) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.send(renderCreditNoteHtml(creditNote));
    return;
  }

  res.json({
    data: {
      creditNoteNumber: creditNote.creditNoteNumber,
      originalInvoiceNumber: creditNote.originalInvoiceNumber,
      bookingId: creditNote.bookingId,
      issuedAt: creditNote.issuedAt,
      status: creditNote.status,
      reason: creditNote.reason,
      financialYear: creditNote.financialYear,
      provider: creditNote.provider,
      customer: creditNote.customer,
      creditPricing: creditNote.creditPricing,
      taxBreakdown: creditNote.taxBreakdown,
      refundDetails: creditNote.refundDetails,
    },
  });
});

// POST /v1/bookings/:bookingId/review — submit customer rating and review
const reviewSchema = z.object({
  rating: z.number().int().min(1).max(5),
  text: z.string().max(2000).optional(),
  issueCategories: z.array(z.string()).optional(),
});

router.post("/:bookingId/review", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = reviewSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid review.", details: parsed.error.flatten().fieldErrors });
    return;
  }

  await connectMongo();
  const idParam = getParam(req, "bookingId");
  const customerUid = req.user!.uid;

  const booking = await Booking.findOne(customerBookingQuery(idParam, customerUid));
  if (!booking) {
    res.status(404).json({ error: "Booking not found." });
    return;
  }

  // Enforce booking completion: reviews are only accepted for COMPLETED bookings
  if (booking.status !== "COMPLETED") {
    res.status(422).json({
      error: "Reviews can only be submitted for completed bookings.",
      status: booking.status,
    });
    return;
  }

  const { rating, text, issueCategories } = parsed.data;

  const review = await Review.findOneAndUpdate(
    { bookingId: booking.bookingId },
    {
      bookingId: booking.bookingId,
      customerUid,
      rating,
      text: text ?? "",
      issueCategories: issueCategories ?? [],
      isPublished: true,
    },
    { upsert: true, returnDocument: "after" }
  );

  const partnerUid = booking.assignedPartner?.partnerUid;
  if (partnerUid) {
    await syncPartnerReviewMetrics(partnerUid).catch(() => {});
  }

  res.status(201).json({ data: review });
});

// ─── Customer Booking Rescheduling & Dispatch Retry (TSK-CUSTOMER-BOOKING-FLOW-001) ───

const rescheduleBookingSchema = z.object({
  newDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "newDate must be YYYY-MM-DD"),
  newWindowStart: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Invalid HH:mm format"),
  newWindowEnd: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Invalid HH:mm format"),
  newSlotId: z.string().optional(),
  reason: z.string().max(200).optional(),
});

// POST /v1/bookings/:bookingId/reschedule
router.post("/:bookingId/reschedule", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const idParam = getParam(req, "bookingId");
  const parsed = rescheduleBookingSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid reschedule request.", details: parsed.error.flatten().fieldErrors });
    return;
  }
  const { newDate, newWindowStart, newWindowEnd, newSlotId, reason } = parsed.data;

  const booking = await Booking.findOne(customerBookingQuery(idParam, req.user!.uid));
  if (!booking) {
    res.status(404).json({ error: "Booking not found." });
    return;
  }

  // Non-reschedulable terminal / live states
  const nonReschedulable = ["IN_PROGRESS", "COMPLETED", "CANCELLED", "REFUNDED", "REFUND_PENDING"];
  if (nonReschedulable.includes(booking.status)) {
    res.status(409).json({
      error: `Booking cannot be rescheduled in ${booking.status} status.`,
      code: "BOOKING_NOT_RESCHEDULABLE",
    });
    return;
  }

  if (booking.status === "PARTNER_ARRIVED") {
    res.status(409).json({
      error: "Specialist has already arrived at your doorstep. Rescheduling is no longer available.",
      code: "PARTNER_ALREADY_ARRIVED",
    });
    return;
  }

  // Validate not in past (aligned with India Standard Time)
  const india = indiaClock();
  const todayStr = india.dateKey;
  if (newDate < todayStr) {
    res.status(400).json({ error: "Cannot reschedule to a past date.", code: "PAST_RESCHEDULE_DATE" });
    return;
  }

  // If same day, window must be in future (at least 30m ahead in IST)
  if (newDate === todayStr) {
    const currentMin = india.minutes;
    const [startH = 0, startM = 0] = newWindowStart.split(":").map(Number);
    const windowStartMin = startH * 60 + startM;
    if (windowStartMin <= currentMin + 30) {
      res.status(400).json({
        error: "Rescheduled arrival window must be at least 30 minutes in advance for same-day visits.",
        code: "PAST_SLOT_WINDOW",
      });
      return;
    }
  }

  // Capacity claim on AvailabilitySlot if newSlotId provided
  if (newSlotId && mongoose.isValidObjectId(newSlotId)) {
    const newSlot = await AvailabilitySlot.findOneAndUpdate(
      {
        _id: newSlotId,
        date: newDate,
        isActive: true,
        $expr: { $lt: ["$bookedCount", "$capacity"] },
      },
      { $inc: { bookedCount: 1 } },
      { returnDocument: "after" },
    );
    if (!newSlot) {
      res.status(409).json({ error: "Selected time slot is no longer available. Please choose another." });
      return;
    }
    // Release old catalog slot
    if (booking.availabilitySlotId && mongoose.isValidObjectId(booking.availabilitySlotId)) {
      await AvailabilitySlot.findByIdAndUpdate(booking.availabilitySlotId, {
        $inc: { bookedCount: -1 },
      }).catch(() => {});
    }
  }

  // Reschedule conflict-free slot reservation
  const durationMinutes = Math.max(60, parseTimeToMinutes(newWindowEnd) - parseTimeToMinutes(newWindowStart));
  const reschResult = await rescheduleSlotReservation(
    booking.bookingId,
    newDate,
    newWindowStart,
    durationMinutes,
    booking.serviceAreaId,
  );

  if (!reschResult.success && reschResult.conflict) {
    if (newSlotId && mongoose.isValidObjectId(newSlotId)) {
      await AvailabilitySlot.findByIdAndUpdate(newSlotId, {
        $inc: { bookedCount: -1 },
      }).catch(() => {});
      if (booking.availabilitySlotId && mongoose.isValidObjectId(booking.availabilitySlotId)) {
        await AvailabilitySlot.findByIdAndUpdate(booking.availabilitySlotId, {
          $inc: { bookedCount: 1 },
        }).catch(() => {});
      }
    }
    res.status(409).json({
      error: reschResult.reason || "The selected time slot is no longer available. Please choose another window.",
      code: "SLOT_CAPACITY_EXHAUSTED",
    });
    return;
  }

  // Cancel any active offer/assignment if specialist was previously assigned
  const hadAssignedPartner = Boolean(booking.assignedPartner?.partnerUid);
  if (hadAssignedPartner) {
    const cancelledAssignments = await Assignment.find({
      bookingId: booking.bookingId,
      status: { $in: ["OFFERED", "ASSIGNED", "ACCEPTED", "EN_ROUTE"] },
    }).lean();

    if (cancelledAssignments.length > 0) {
      await Assignment.updateMany(
        { bookingId: booking.bookingId, status: { $in: ["OFFERED", "ASSIGNED", "ACCEPTED", "EN_ROUTE"] } },
        {
          $set: { status: "CANCELLED" },
          $push: {
            statusHistory: {
              status: "CANCELLED",
              changedBy: req.user!.uid,
              changedAt: new Date(),
              note: `Customer rescheduled visit to ${newDate} (${newWindowStart} - ${newWindowEnd})`,
            },
          },
        },
      ).catch(() => {});

      const partnerUids = [...new Set(cancelledAssignments.map((a) => a.partnerUid).filter(Boolean))];
      if (partnerUids.length > 0) {
        await PartnerProfile.updateMany(
          { $or: [{ uid: { $in: partnerUids } }, { partnerUid: { $in: partnerUids } }] },
          { $set: { activeAssignment: null, dutyState: "AVAILABLE" } },
        ).catch(() => {});
      }
    }
    booking.assignedPartner = null as any;
  }

  const disallowedStatuses = ["PARTNER_ARRIVED", "IN_PROGRESS", "COMPLETED", "CANCELLED", "REFUNDED", "REFUND_PENDING"];
  const updatedBooking = (await Booking.findOneAndUpdate(
    {
      _id: booking._id,
      status: { $nin: disallowedStatuses },
    } as any,
    {
      $set: {
        scheduledDate: newDate,
        scheduledWindowStart: newWindowStart,
        scheduledWindowEnd: newWindowEnd,
        originalScheduledWindowEnd: newWindowEnd,
        totalExtensionMinutes: 0,
        extensions: [],
        availabilitySlotId: newSlotId || booking.availabilitySlotId,
        rescheduledAt: new Date(),
        rescheduleCount: (booking.rescheduleCount || 0) + 1,
        ...(hadAssignedPartner ? { assignedPartner: null } : {}),
        ...((booking.status === "ASSIGNMENT_FAILED" || hadAssignedPartner) ? { status: "CONFIRMED" } : {}),
      },
    },
    { returnDocument: "after" },
  )) as any;

  if (!updatedBooking) {
    // Conflict occurred during reschedule processing (e.g. partner arrived or booking cancelled concurrently)
    if (newSlotId && mongoose.isValidObjectId(newSlotId)) {
      await AvailabilitySlot.findByIdAndUpdate(newSlotId, {
        $inc: { bookedCount: -1 },
      }).catch(() => {});
      if (booking.availabilitySlotId && mongoose.isValidObjectId(booking.availabilitySlotId)) {
        await AvailabilitySlot.findByIdAndUpdate(booking.availabilitySlotId, {
          $inc: { bookedCount: 1 },
        }).catch(() => {});
      }
    }
    await releaseSlotReservation(booking.bookingId, "RESCHEDULE_CONFLICT_ROLLBACK").catch(() => {});

    const fresh = await Booking.findById(booking._id).lean();
    res.status(409).json({
      error: fresh?.status === "PARTNER_ARRIVED"
        ? "Specialist has already arrived at your doorstep. Rescheduling is no longer available."
        : `Booking cannot be rescheduled in ${fresh?.status || "current"} status.`,
      code: fresh?.status === "PARTNER_ARRIVED" ? "PARTNER_ALREADY_ARRIVED" : "BOOKING_NOT_RESCHEDULABLE",
    });
    return;
  }

  // Synchronize society gate pass validity window and partner state
  await syncSocietyPassOnReschedule(updatedBooking).catch(() => {});

  // If confirmed and paid, trigger autoAssignPartner for the new schedule
  if (updatedBooking.status === "CONFIRMED" && (updatedBooking.paymentStatus === "PAID" || updatedBooking.paymentStatus === "WAIVED" || updatedBooking.paymentStatus === "PASS_COVERED")) {
    autoAssignPartner(updatedBooking.bookingId).catch(() => {});
  }

  dispatchLifecycleNotification({
    type: "BOOKING_CONFIRMED",
    recipientUid: updatedBooking.customerUid,
    bookingId: updatedBooking.bookingId,
  });

  res.json({
    success: true,
    data: {
      id: updatedBooking.bookingId,
      bookingId: updatedBooking.bookingId,
      status: updatedBooking.status,
      scheduledDate: updatedBooking.scheduledDate,
      scheduledWindowStart: updatedBooking.scheduledWindowStart,
      scheduledWindowEnd: updatedBooking.scheduledWindowEnd,
      scheduledWindow: `${updatedBooking.scheduledWindowStart} - ${updatedBooking.scheduledWindowEnd}`,
      rescheduleCount: updatedBooking.rescheduleCount,
    },
  });
});

// POST /v1/bookings/:bookingId/retry-dispatch — customer retries finding specialist on ASSIGNMENT_FAILED
router.post("/:bookingId/retry-dispatch", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const idParam = getParam(req, "bookingId");
  const booking = await Booking.findOne(customerBookingQuery(idParam, req.user!.uid));
  if (!booking) {
    res.status(404).json({ error: "Booking not found." });
    return;
  }

  if (booking.status !== "ASSIGNMENT_FAILED") {
    res.status(409).json({
      error: `Cannot retry dispatch in ${booking.status} status. Only ASSIGNMENT_FAILED bookings can be retried.`,
      code: "INVALID_DISPATCH_RETRY_STATE",
    });
    return;
  }

  booking.status = "CONFIRMED";
  await booking.save();
  autoAssignPartner(booking.bookingId).catch(() => {});

  res.json({
    success: true,
    data: {
      bookingId: booking.bookingId,
      status: "CONFIRMED",
      message: "Searching for nearby specialists...",
    },
  });
});

export default router;
