import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { PartnerProfile } from "../models/Other.js";
import { Assignment } from "../models/Assignment.js";
import { AvailabilitySlot } from "../models/Catalogue.js";
import { WorkerSlotReservation } from "../models/WorkerSlot.js";
import { revertCouponRedemption } from "./coupon-engine.js";
import { releaseSlotReservation, sweepExpiredHeldSlots, timeStringToMinutes } from "./worker-slots.js";
import { randomBytes } from "node:crypto";
import { isProduction, isTestModeEnabled } from "../lib/env-validator.js";
import { getSetting } from "./platform-settings.js";
import { restorePassVisitOnce } from "./pass-restoration.js";
import { createOrUpdateSocietyPass } from "./society-pass.js";
import { settleCapturedPayment } from "./payment-settlement.js";
import { reconcileMarketplaceLifecycle } from "./lifecycle-reconciliation.js";
import { isRazorpayConfigured, fetchRazorpayOrderPayments } from "../lib/razorpay.js";

/**
 * Haversine formula to compute great-circle distance between two coordinates in kilometers.
 */
export function calculateDistanceKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const R = 6371; // Earth radius in km
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

/**
 * Maximum acceptable age for a specialist's GPS location before being flagged as stale (15 minutes).
 * Fresh locations are strictly prioritized in distance ring candidate ranking.
 */
export const MAX_LOCATION_STALENESS_MS = 15 * 60 * 1000;

/**
 * Realistic urban road travel model (Master Spec Domain 5.2):
 * 20 km/h average urban speed with 5 minutes base preparation/traffic buffer.
 */
export function calculateRoadEtaMinutes(distanceKm: number): number {
  return Math.max(5, Math.ceil((distanceKm / 20) * 60) + 5);
}

/**
 * Payment states that allow dispatch: captured through the gateway, covered by a redeemed pass,
 * or explicitly waived (legacy/test records only; checkout no longer creates WAIVED bookings).
 */
export const SETTLED_PAYMENT_STATUSES = ["PAID", "PASS_COVERED", "WAIVED"] as const;

export const HOUSEKEEPING_SERVICES = new Set([
  "general-housekeeping",
  "housekeeping",
  "housekeeping-basic",
  "cleaning",
  "cleaning-regular",
  "deep-cleaning",
  "utensil-washing",
  "floor-cleaning",
  "living-room-dusting",
  "routine-kitchen-cleanup",
  "routine-bathroom-cleaning",
]);

export const COOKING_SERVICES = new Set([
  "home-cook-service",
  "cooking",
  "cook",
  "north-indian",
  "south-indian",
  "dal-tadka",
  "paratha-specialist",
]);

const DISPATCHABLE_BOOKING_STATUSES: readonly string[] = ["PENDING_PAYMENT", "CONFIRMED", "PARTNER_ASSIGNED", "ASSIGNMENT_FAILED"];

export function isPaymentSettled(paymentStatus: unknown): boolean {
  return (SETTLED_PAYMENT_STATUSES as readonly unknown[]).includes(paymentStatus);
}

export interface AutoAssignResult {
  success: boolean;
  partner?: {
    partnerUid: string;
    name: string;
    phone: string;
    rating: number | null;
    verificationStatus?: string;
    assignedAt: Date;
    distanceKm: number;
    estimatedEtaMinutes?: number;
    searchRing: string;
    assignmentExpiresAt?: Date;
    isLocationFresh?: boolean;
    locationAgeMs?: number;
    etaDisclaimer?: string;
  };
  reason?: string;
}

/**
 * Auto-assigns the best available verified partner for a booking using concentric distance expansion:
 * - Ring 1: Immediate Zone / Local Area (within 3 km)
 * - Ring 2: Neighborhood Cluster (3 to 7 km)
 * - Ring 3: Expanded Service Area (7 to 15+ km)
 *
 * Excludes any partners in `excludePartnerUids` or partners who previously rejected or timed out on this booking.
 */
export async function autoAssignPartner(
  bookingOrId: string | any,
  excludePartnerUids: string[] = [],
): Promise<AutoAssignResult> {
  const targetBookingId =
    typeof bookingOrId === "string"
      ? bookingOrId
      : bookingOrId?.bookingId || bookingOrId?.id || bookingOrId?._id?.toString();

  const booking =
    typeof bookingOrId === "object" && bookingOrId !== null && bookingOrId.bookingId && Array.isArray(bookingOrId.items)
      ? bookingOrId
      : await Booking.findOne({
          $or: [{ bookingId: targetBookingId }, { id: targetBookingId }],
        });

  if (!booking) {
    return { success: false, reason: "Booking not found" };
  }

  // Payment gate: a worker is never offered a booking whose payment is not settled.
  // (Terminal/cancelled bookings are refused by the booking CAS below.)
  if (DISPATCHABLE_BOOKING_STATUSES.includes(booking.status) && !isPaymentSettled(booking.paymentStatus)) {
    return { success: false, reason: "PAYMENT_NOT_SETTLED" };
  }

  // If already accepted and in progress, preserve assignment
  const existingAccepted = await Assignment.findOne({
    bookingId: booking.bookingId,
    status: { $in: ["ACCEPTED", "EN_ROUTE", "ARRIVED", "IN_PROGRESS", "COMPLETED"] },
  }).lean();

  if (existingAccepted && booking.assignedPartner?.partnerUid) {
    return {
      success: true,
      partner: {
        partnerUid: booking.assignedPartner.partnerUid,
        name: booking.assignedPartner.name || "Verified Specialist",
        phone: booking.assignedPartner.phone || "",
        rating: booking.assignedPartner.rating ?? null,
        assignedAt: new Date(),
        distanceKm: 1.2,
        searchRing: "Immediate Area (< 3km)",
      },
    };
  }

  const now = new Date();

  // If already actively offered within 45s window to the assigned partner, return active offer
  const existingOffer = await Assignment.findOne({
    bookingId: booking.bookingId,
    status: "OFFERED",
    assignmentExpiresAt: { $gt: now },
  }).lean();

  if (existingOffer && booking.assignedPartner?.partnerUid === existingOffer.partnerUid) {
    return {
      success: true,
      partner: {
        partnerUid: booking.assignedPartner.partnerUid,
        name: booking.assignedPartner.name || "Verified Specialist",
        phone: booking.assignedPartner.phone || "",
        rating: booking.assignedPartner.rating ?? null,
        assignedAt: existingOffer.offeredAt ? new Date(existingOffer.offeredAt) : new Date(),
        distanceKm: 1.2,
        searchRing: "Immediate Area (< 3km)",
        ...(existingOffer.assignmentExpiresAt
          ? { assignmentExpiresAt: new Date(existingOffer.assignmentExpiresAt) }
          : {}),
      },
    };
  }

  // Check past assignments for this booking to exclude previously rejected or expired candidates
  const pastAssignments = await Assignment.find({
    bookingId: booking.bookingId,
    status: { $in: ["REJECTED", "EXPIRED"] },
  }).distinct("partnerUid");

  // Multi-Offer Concurrency Defense: Exclude specialists who currently hold an active, unexpired 45s offer on another booking
  const activeOtherOffers = await Assignment.find({
    status: "OFFERED",
    assignmentExpiresAt: { $gt: now },
    bookingId: { $ne: booking.bookingId },
  }).distinct("partnerUid");

  // In-Flight Execution Defense: Exclude specialists who currently have an active job in progress on another booking
  const inFlightAssignments = await Assignment.find({
    status: { $in: ["ACCEPTED", "EN_ROUTE", "ARRIVED", "IN_PROGRESS"] },
    bookingId: { $ne: booking.bookingId },
  }).distinct("partnerUid");

  const allExcluded = new Set([
    ...excludePartnerUids,
    ...pastAssignments.map(String),
    ...activeOtherOffers.map(String),
    ...inFlightAssignments.map(String),
  ]);

  const rawLat = booking.address?.latitude;
  const rawLon = booking.address?.longitude;
  const targetLat = typeof rawLat === "number" && Number.isFinite(rawLat) && rawLat >= -90 && rawLat <= 90 ? rawLat : 28.474;
  const targetLon = typeof rawLon === "number" && Number.isFinite(rawLon) && rawLon >= -180 && rawLon <= 180 ? rawLon : 77.503;

  // Extract service categories requested
  const requiredServiceSlugs = booking.items.map((i: any) => i.serviceId);

  // Find all approved and explicitly online service partners (ZA-PAR-003)
  const approvedPartners = await PartnerProfile.find({
    verificationStatus: "APPROVED",
    isOnline: true,
    dutyState: { $ne: "BUSY" },
    uid: { $nin: Array.from(allExcluded) },
  }).lean();

  if (approvedPartners.length === 0) {
    return { success: false, reason: "No eligible approved partners available for dispatch." };
  }

  // Check which partners are already booked for an overlapping time window on this date
  const bookingStartMin = timeStringToMinutes(booking.scheduledWindowStart || "10:00");
  const rawBookingEnd = booking.scheduledWindowEnd
    ? timeStringToMinutes(booking.scheduledWindowEnd)
    : (bookingStartMin + ((booking as any).durationMinutes || 120));
  const bookingExtension = (booking as any).totalExtensionMinutes || 0;
  const bookingEndMin = rawBookingEnd + (bookingExtension > 0 ? bookingExtension : 0);

  // Check active bookings on the same date with assigned partner for time window overlap (+/- 15 min buffer)
  const candidateBookings = await Booking.find({
    status: { $in: ["CONFIRMED", "PARTNER_ASSIGNED", "PARTNER_EN_ROUTE", "PARTNER_ARRIVED", "IN_PROGRESS"] },
    scheduledDate: booking.scheduledDate,
    bookingId: { $ne: booking.bookingId },
    "assignedPartner.partnerUid": { $exists: true, $ne: null },
  })
    .select("scheduledWindowStart scheduledWindowEnd totalExtensionMinutes assignedPartner.partnerUid")
    .lean();

  const busyBookingPartnerUids: string[] = [];
  for (const cb of candidateBookings) {
    const cbStart = timeStringToMinutes(cb.scheduledWindowStart || "10:00");
    const rawCbEnd = cb.scheduledWindowEnd
      ? timeStringToMinutes(cb.scheduledWindowEnd)
      : (cbStart + 120);
    const cbExtension = cb.totalExtensionMinutes || 0;
    const cbEnd = rawCbEnd + (cbExtension > 0 ? cbExtension : 0);

    // Conflict condition: interval overlap considering 15-minute between-job buffer (CDE-008 Finding 13)
    if (cbStart - 15 < bookingEndMin + 15 && cbEnd + 15 > bookingStartMin - 15) {
      if (cb.assignedPartner?.partnerUid) {
        busyBookingPartnerUids.push(cb.assignedPartner.partnerUid);
      }
    }
  }

  // Unified Commitment: Check active WorkerSlotReservation overlaps for this booking's scheduled window
  const reservedPartnerUids = await WorkerSlotReservation.find({
    date: booking.scheduledDate,
    status: { $in: ["HELD", "CONFIRMED"] },
    bufferStartMinutes: { $lt: bookingEndMin + 15 },
    bufferEndMinutes: { $gt: bookingStartMin - 15 },
    $or: [
      { status: "CONFIRMED" },
      { status: "HELD", heldUntil: { $gt: now } },
    ],
    bookingId: { $ne: booking.bookingId },
  }).distinct("partnerUid");

  const busySet = new Set([
    ...busyBookingPartnerUids.map(String),
    ...reservedPartnerUids.map(String),
  ]);

  // Filter available partners matching skills / service
  const candidatePartners = approvedPartners.filter((p: any) => {
    if (busySet.has(p.uid)) return false;

    // Check service compatibility
    const partnerServices = new Set(
      [
        p.primaryService,
        ...(Array.isArray(p.skills) ? p.skills : []),
      ]
        .filter(Boolean)
        .map((s: string) => s.toLowerCase().trim()),
    );

    const canServe =
      requiredServiceSlugs.length === 0 ||
      requiredServiceSlugs.every((reqSlug: string) => {
        const normReq = String(reqSlug).toLowerCase().trim();
        if (partnerServices.has(normReq)) return true;

        // Housekeeping sub-services matching:
        // A specialist with "general-housekeeping", "cleaning", or "cleaning-regular"
        // can perform standard housekeeping & residential cleaning tasks.
        if (
          (partnerServices.has("general-housekeeping") ||
            partnerServices.has("cleaning") ||
            partnerServices.has("cleaning-regular")) &&
          HOUSEKEEPING_SERVICES.has(normReq)
        ) {
          return true;
        }

        // Cooking sub-services matching:
        // A specialist with "home-cook-service" or "cooking" can perform culinary tasks.
        if (
          (partnerServices.has("home-cook-service") || partnerServices.has("cooking")) &&
          COOKING_SERVICES.has(normReq)
        ) {
          return true;
        }

        return false;
      });

    return canServe;
  });

  // Strict skill matching: Never relax to unqualified partners (prevents cooks getting cleaning or cleaners getting cooking)
  if (candidatePartners.length === 0) {
    return {
      success: false,
      reason: "No eligible approved partners with matching skills available for dispatch.",
    };
  }

  const pool = candidatePartners;

  // Compute distance and evaluate location staleness for each candidate
  const scoredCandidates = pool.map((p: any) => {
    const coords = p.location?.coordinates ?? [77.503, 28.474];
    const partnerLon = coords[0] ?? 77.503;
    const partnerLat = coords[1] ?? 28.474;
    const distanceKm = calculateDistanceKm(targetLat, targetLon, partnerLat, partnerLon);

    const locationTimestamp =
      p.locationUpdatedAt || p.lastOnlineAt || p.updatedAt || new Date(0);
    const rawTime = new Date(locationTimestamp).getTime();
    const locationAgeMs = Number.isFinite(rawTime)
      ? Math.max(0, now.getTime() - rawTime)
      : Infinity;
    const isLocationFresh = locationAgeMs <= MAX_LOCATION_STALENESS_MS;
    const estimatedEtaMinutes = calculateRoadEtaMinutes(distanceKm);
    const completedCount = p.completedBookings ?? 0;

    return {
      partner: p,
      distanceKm: Math.round(distanceKm * 10) / 10,
      estimatedEtaMinutes,
      rating: p.rating ?? null,
      completedBookings: completedCount,
      isLocationFresh,
      locationAgeMs,
    };
  });

  // Sort candidate comparator:
  // 1. Fresh location over stale location (freshness priority)
  // 2. Rating descending (unrated specialists receive a fair baseline of 4.85 to avoid cold-start starvation)
  //    when difference is significant (> 0.1)
  // 3. Workload rotation & fairness: lower completed jobs gets priority
  // 4. Proximity / Road ETA ascending
  const compareCandidates = (
    a: (typeof scoredCandidates)[0],
    b: (typeof scoredCandidates)[0],
  ) => {
    if (a.isLocationFresh !== b.isLocationFresh) {
      return a.isLocationFresh ? -1 : 1;
    }
    const ratingA = a.rating != null ? a.rating : 4.85;
    const ratingB = b.rating != null ? b.rating : 4.85;
    const ratingDiff = ratingB - ratingA;
    if (Math.abs(ratingDiff) > 0.1) {
      return ratingDiff;
    }
    const workloadDiff = a.completedBookings - b.completedBookings;
    if (workloadDiff !== 0) {
      return workloadDiff;
    }
    return a.distanceKm - b.distanceKm;
  };

  // Define concentric search rings
  const ring1 = scoredCandidates.filter((c) => c.distanceKm <= 3.0);
  const ring2 = scoredCandidates.filter((c) => c.distanceKm > 3.0 && c.distanceKm <= 7.0);
  const ring3 = scoredCandidates.filter((c) => c.distanceKm > 7.0 && c.distanceKm <= 15.0);

  let selectedCandidate: (typeof scoredCandidates)[0] | null = null;
  let searchRing = "Immediate Area (< 3km)";

  if (ring1.length > 0) {
    ring1.sort(compareCandidates);
    selectedCandidate = ring1[0]!;
    searchRing = "Immediate Area (< 3km)";
  } else if (ring2.length > 0) {
    ring2.sort(compareCandidates);
    selectedCandidate = ring2[0]!;
    searchRing = "Neighborhood Cluster (3 - 7km)";
  } else if (ring3.length > 0) {
    ring3.sort(compareCandidates);
    selectedCandidate = ring3[0]!;
    searchRing = "Expanded Service Range (7 - 15km)";
  }

  if (!selectedCandidate) {
    return { success: false, reason: "No partner available in distance range (beyond 15km maximum dispatch perimeter)." };
  }

  const p = selectedCandidate.partner;
  const expiresAt = new Date(now.getTime() + 45000); // 45 seconds server-authoritative TTL

  const assignedData = {
    partnerUid: p.uid,
    name: p.fullName,
    phone: p.phone,
    rating: p.rating ?? null,
    verificationStatus: "APPROVED",
  };

  // Atomic Compare-And-Swap (CAS) on Booking:
  // Protects against concurrent auto-assign calls or mid-flight cancellations/status changes
  const updatedBooking = await Booking.findOneAndUpdate(
    {
      bookingId: booking.bookingId,
      status: { $in: ["CONFIRMED", "PARTNER_ASSIGNED"] },
      paymentStatus: { $in: [...SETTLED_PAYMENT_STATUSES] },
      $or: [
        { "assignedPartner.partnerUid": { $in: [null, undefined] } },
        { "assignedPartner.partnerUid": p.uid },
      ],
    },
    {
      $set: {
        assignedPartner: assignedData,
        status: "PARTNER_ASSIGNED",
      },
    },
    { returnDocument: "after" },
  );

  if (!updatedBooking) {
    return {
      success: false,
      reason: "Booking was concurrently claimed or cancelled before assignment offer could be attached.",
    };
  }

  const assignmentId = `ASG-${randomBytes(6).toString("hex").toUpperCase()}`;
  await Assignment.findOneAndUpdate(
    { bookingId: booking.bookingId, partnerUid: p.uid },
    {
      $setOnInsert: {
        assignmentId,
        bookingId: booking.bookingId,
        partnerUid: p.uid,
      },
      $set: {
        status: "OFFERED",
        assignmentExpiresAt: expiresAt,
        offeredAt: now,
      },
      $push: {
        statusHistory: {
          status: "OFFERED",
          changedBy: "system",
          changedAt: now,
          note: `45-second dispatch offer created for ${p.fullName} (${searchRing})`,
        },
      },
    },
    { upsert: true, returnDocument: "after" },
  );

  // Link active assignment on partner profile for fast telemetry and double-offer defense
  await PartnerProfile.updateOne(
    { uid: p.uid, dutyState: "AVAILABLE" },
    { $set: { activeAssignment: assignmentId } },
  ).catch(() => {});

  createOrUpdateSocietyPass(updatedBooking, {
    partnerUid: p.uid,
    name: p.fullName,
    phone: p.phone,
  }).catch(() => {});

  return {
    success: true,
    partner: {
      ...assignedData,
      assignedAt: now,
      distanceKm: selectedCandidate.distanceKm,
      estimatedEtaMinutes: selectedCandidate.estimatedEtaMinutes,
      etaDisclaimer: "Approximation based on 20 km/h urban traffic model (no live external routing provider)",
      searchRing,
      assignmentExpiresAt: expiresAt,
      isLocationFresh: selectedCandidate.isLocationFresh,
      locationAgeMs: selectedCandidate.locationAgeMs,
    },
  };
}

/**
 * Automatically reassigns a booking to the next best available partner,
 * excluding any partners who previously received or rejected offers for this booking.
 * Transitions booking status to ASSIGNMENT_FAILED if all concentric rings and candidates are exhausted.
 */
export async function reassignBooking(
  bookingId: string,
  reason = "OFFER_EXPIRED",
): Promise<AutoAssignResult> {
  const pastOffers = await Assignment.find({ bookingId }).lean();
  const pastPartnerUids = pastOffers.map((a) => a.partnerUid);

  // Expire any currently open offers for this booking
  await Assignment.updateMany(
    { bookingId, status: { $in: ["OFFERED", "ASSIGNED"] } },
    {
      $set: { status: "EXPIRED", expiredAt: new Date() },
      $push: {
        statusHistory: {
          status: "EXPIRED",
          changedBy: "system",
          changedAt: new Date(),
          note: `Offer expired (${reason}); auto-reassigning to next candidate`,
        },
      },
    },
  );

  // Clear active assignment on partner profiles for expired offers
  for (const offer of pastOffers) {
    if (offer.partnerUid) {
      await PartnerProfile.updateOne(
        { uid: offer.partnerUid, activeAssignment: offer.assignmentId },
        { $set: { activeAssignment: null, dutyState: "AVAILABLE" } },
      ).catch(() => {});
    }
  }

  // Reset booking assignedPartner
  await Booking.findOneAndUpdate(
    { bookingId, status: { $in: ["CONFIRMED", "PARTNER_ASSIGNED"] } },
    { $set: { assignedPartner: null, status: "CONFIRMED" } },
  );

  // Re-run dispatch excluding all previously offered partners
  const result = await autoAssignPartner(bookingId, pastPartnerUids);

  if (!result.success) {
    // All concentric rings exhausted! Mark booking status ASSIGNMENT_FAILED for operational escalation
    await Booking.findOneAndUpdate(
      { bookingId, status: "CONFIRMED" },
      {
        $set: {
          status: "ASSIGNMENT_FAILED",
          assignedPartner: null,
        },
      },
    );
  }

  return result;
}

/**
 * Sweeps all expired assignment offers (45s TTL exceeded) across MongoDB,
 * marking them EXPIRED and triggering automatic concentric reassignment.
 * Survives backend restarts.
 */
export async function sweepExpiredOffers(): Promise<number> {
  const now = new Date();
  const expiredAssignments = await Assignment.find({
    $or: [
      {
        status: "OFFERED",
        $or: [
          { assignmentExpiresAt: { $lte: now } },
          { assignmentExpiresAt: null },
          { assignmentExpiresAt: { $exists: false } },
        ],
      },
      {
        status: "ASSIGNED",
        assignmentExpiresAt: { $exists: true, $ne: null, $lte: now },
      },
    ],
  }).lean();

  let sweptCount = 0;
  for (const assignment of expiredAssignments) {
    const updated = await Assignment.findOneAndUpdate(
      {
        _id: assignment._id,
        status: assignment.status,
      },
      {
        $set: { status: "EXPIRED", expiredAt: now },
        $push: {
          statusHistory: {
            status: "EXPIRED",
            changedBy: "system:sweeper",
            changedAt: now,
            note: "45-second dispatch offer timed out without acceptance",
          },
        },
      },
      { returnDocument: "after" },
    );

    if (updated) {
      sweptCount++;
      if (assignment.partnerUid) {
        await PartnerProfile.updateOne(
          { uid: assignment.partnerUid, activeAssignment: assignment.assignmentId },
          { $set: { activeAssignment: null, dutyState: "AVAILABLE" } },
        ).catch(() => {});
      }
      await reassignBooking(assignment.bookingId, "DISPATCH_TIMEOUT").catch(() => {});
    }
  }

  await reconcileCancelledBookingAssignments().catch(() => {});

  return sweptCount;
}

/**
 * Sweeps abandoned checkout bookings (status: PENDING_PAYMENT older than maxAgeMs, default 10 mins).
 * Transitions them to CANCELLED / FAILED and decrements AvailabilitySlot bookedCount,
 * restoring slot inventory back to the platform.
 */
export async function sweepExpiredPendingBookings(maxAgeMs?: number): Promise<number> {
  // Default hold comes from admin Settings → Bookings → Payment hold (5–30 min, default 10).
  const holdMs = maxAgeMs ?? (await getSetting<number>("checkout.paymentHoldMinutes")) * 60 * 1000;
  const cutoff = new Date(Date.now() - holdMs);
  const expiredBookings = await Booking.find({
    status: "PENDING_PAYMENT",
    createdAt: { $lt: cutoff },
  });

  let sweptCount = 0;
  for (const b of expiredBookings) {
    // Sentry: If a payment was actually captured for this booking (e.g. client disconnect
    // or delayed webhook), NEVER cancel the booking! Auto-settle and confirm the booking instead.
    // Note: Do NOT auto-settle on AUTHORIZED — authorization is not captured money and will expire
    // unless captured on the gateway.
    const capturedPayment = await Payment.findOne({
      bookingId: b.bookingId,
      status: "CAPTURED",
    }).lean();

    if (capturedPayment?.providerOrderId && capturedPayment?.providerPaymentId) {
      const settleResult = await settleCapturedPayment({
        providerOrderId: capturedPayment.providerOrderId,
        providerPaymentId: capturedPayment.providerPaymentId,
        gatewayAmountPaise: capturedPayment.amountPaise,
        gatewayCurrency: capturedPayment.currency,
        source: "reconcile",
      }).catch(() => null);
      if (settleResult?.ok) {
        continue;
      }
    }

    // Gateway verification check: If Razorpay is configured and this booking has a payment record
    // with providerOrderId, poll the gateway before cancelling to check if payment was captured on Razorpay
    const orderPayment = await Payment.findOne({
      bookingId: b.bookingId,
      providerOrderId: { $ne: null },
    }).lean();

    if (isRazorpayConfigured() && orderPayment?.providerOrderId) {
      try {
        const rzpPayments = await fetchRazorpayOrderPayments(orderPayment.providerOrderId);
        const capturedItem = rzpPayments?.items?.find((p: any) => p.status === "captured");
        if (capturedItem) {
          const settleResult = await settleCapturedPayment({
            providerOrderId: orderPayment.providerOrderId,
            providerPaymentId: capturedItem.id,
            gatewayAmountPaise: capturedItem.amount,
            gatewayCurrency: capturedItem.currency,
            method: capturedItem.method,
            source: "reconcile",
          });
          if (settleResult.ok) {
            continue;
          }
        }
      } catch (err) {
        // If gateway poll threw an error (network blip, gateway timeout), do NOT cancel
        // the booking while status is uncertain. Skip this cycle.
        continue;
      }
    }

    // Compare-and-set: a payment confirmed after the find above must win. Never overwrite a
    // booking that left PENDING_PAYMENT (review finding #3).
    const swept = await Booking.updateOne(
      { _id: b._id, status: "PENDING_PAYMENT" },
      { $set: { status: "CANCELLED", paymentStatus: "FAILED" } },
    );
    if (swept.modifiedCount !== 1) continue;

    if (b.availabilitySlotId) {
      await AvailabilitySlot.findByIdAndUpdate(b.availabilitySlotId, {
        $inc: { bookedCount: -1 },
      }).catch(() => {});
    }

    await releaseSlotReservation(b.bookingId, "EXPIRED_PENDING_PAYMENT").catch(() => {});
    await revertCouponRedemption(b.bookingId).catch(() => {});
    // An abandoned checkout that redeemed a pass visit gets it back (exactly once).
    await restorePassVisitOnce(b.bookingId).catch(() => {});
    sweptCount++;
  }

  return sweptCount;
}

/**
 * Idempotently reconciles assignments linked to cancelled/refunded bookings (Section C).
 * If a booking is in CANCELLED, REFUNDED, FAILED, or ASSIGNMENT_FAILED:
 * Any active assignment (OFFERED, ASSIGNED, ACCEPTED, EN_ROUTE, ARRIVED, IN_PROGRESS)
 * is transitioned to CANCELLED, and the assigned partner's activeAssignment is cleared
 * with dutyState restored to AVAILABLE (if online) or OFFLINE.
 */
export async function reconcileCancelledBookingAssignments(): Promise<number> {
  const activeAssignments = await Assignment.find({
    status: { $in: ["OFFERED", "ASSIGNED", "ACCEPTED", "EN_ROUTE", "ARRIVED", "IN_PROGRESS"] },
  }).lean();

  if (activeAssignments.length === 0) return 0;

  let reconciledCount = 0;
  const bookingIds = [...new Set(activeAssignments.map((a) => a.bookingId))];
  const terminalBookings = await Booking.find<{ bookingId: string; status: string }>({
    bookingId: { $in: bookingIds },
    status: { $in: ["CANCELLED", "REFUNDED", "ASSIGNMENT_FAILED"] },
  })
    .select("bookingId status")
    .lean();

  const terminalBookingMap = new Map(terminalBookings.map((b) => [b.bookingId, b.status]));

  for (const asg of activeAssignments) {
    const termStatus = terminalBookingMap.get(asg.bookingId);
    if (termStatus) {
      await Assignment.findByIdAndUpdate(asg._id, {
        $set: { status: "CANCELLED" },
        $push: {
          statusHistory: {
            status: "CANCELLED",
            changedBy: "system:reconciler",
            changedAt: new Date(),
            note: `Auto-cancelled: parent booking #${asg.bookingId} is ${termStatus}`,
          },
        },
      });

      if (asg.partnerUid) {
        await PartnerProfile.updateOne(
          {
            $or: [{ uid: asg.partnerUid }, { partnerUid: asg.partnerUid }],
            activeAssignment: asg.assignmentId,
          },
          {
            $set: { activeAssignment: null, dutyState: "AVAILABLE" },
          },
        ).catch(() => {});
      }

      reconciledCount++;
    }
  }

  return reconciledCount;
}

let sweeperInterval: NodeJS.Timeout | null = null;
let isReconciling = false;

async function triggerReconcileSafely(): Promise<void> {
  if (isReconciling) return;
  isReconciling = true;
  try {
    await reconcileMarketplaceLifecycle();
  } catch {
    // Suppress background cycle error
  } finally {
    isReconciling = false;
  }
}

/**
 * Starts the persistent background dispatch sweeper daemon.
 */
export function startAssignmentSweeper(intervalMs = 10000): void {
  if (sweeperInterval) return;
  // Run once immediately on start (recovering from server restart)
  sweepExpiredOffers().catch(() => {});
  sweepExpiredPendingBookings().catch(() => {});
  sweepExpiredHeldSlots().catch(() => {});
  reconcileCancelledBookingAssignments().catch(() => {});
  triggerReconcileSafely().catch(() => {});
  sweeperInterval = setInterval(() => {
    sweepExpiredOffers().catch(() => {});
    sweepExpiredPendingBookings().catch(() => {});
    sweepExpiredHeldSlots().catch(() => {});
    reconcileCancelledBookingAssignments().catch(() => {});
    triggerReconcileSafely().catch(() => {});
  }, intervalMs);
  if (sweeperInterval.unref) {
    sweeperInterval.unref();
  }
}

/**
 * Stops the background dispatch sweeper daemon (useful for clean test teardowns).
 */
export function stopAssignmentSweeper(): void {
  if (sweeperInterval) {
    clearInterval(sweeperInterval);
    sweeperInterval = null;
  }
}

export interface DispatchMetrics {
  activeInFlightOffers: number;
  totalAssignments: number;
  byStatus: Record<string, number>;
  acceptanceRatePercent: number;
  exhaustedAssignmentsFailed: number;
  timestamp: string;
}

/**
 * Aggregates live dispatch engine metrics and SLA performance for admin observability.
 */
export async function getDispatchMetrics(): Promise<DispatchMetrics> {
  const [counts, activeOffers, totalBookingsFailed] = await Promise.all([
    Assignment.aggregate([
      {
        $group: {
          _id: "$status",
          count: { $sum: 1 },
        },
      },
    ]),
    Assignment.countDocuments({
      status: "OFFERED",
      assignmentExpiresAt: { $gt: new Date() },
    }),
    Booking.countDocuments({ status: "ASSIGNMENT_FAILED" }),
  ]);

  const metricsByStatus: Record<string, number> = {};
  for (const item of counts) {
    if (item._id) {
      metricsByStatus[item._id] = item.count;
    }
  }

  const totalOffers =
    (metricsByStatus["OFFERED"] || 0) +
    (metricsByStatus["ACCEPTED"] || 0) +
    (metricsByStatus["REJECTED"] || 0) +
    (metricsByStatus["EXPIRED"] || 0);
  const accepted = metricsByStatus["ACCEPTED"] || 0;
  const acceptanceRate = totalOffers > 0 ? Math.round((accepted / totalOffers) * 1000) / 10 : 0;

  return {
    activeInFlightOffers: activeOffers,
    totalAssignments: Object.values(metricsByStatus).reduce((a, b) => a + b, 0),
    byStatus: metricsByStatus,
    acceptanceRatePercent: acceptanceRate,
    exhaustedAssignmentsFailed: totalBookingsFailed,
    timestamp: new Date().toISOString(),
  };
}
