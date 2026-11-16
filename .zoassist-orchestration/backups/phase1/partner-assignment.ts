import { Booking } from "../models/Booking.js";
import { PartnerProfile } from "../models/Other.js";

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

export interface AutoAssignResult {
  success: boolean;
  partner?: {
    partnerUid: string;
    name: string;
    phone: string;
    rating: number;
    assignedAt: Date;
    distanceKm: number;
    searchRing: string;
  };
  reason?: string;
}

/**
 * Auto-assigns the best available verified partner for a booking using concentric distance expansion:
 * - Ring 1: Immediate Zone / Local Area (within 3 km)
 * - Ring 2: Neighborhood Cluster (3 to 7 km)
 * - Ring 3: Expanded Service Area (7 to 15+ km)
 */
export async function autoAssignPartner(bookingId: string): Promise<AutoAssignResult> {
  const booking = await Booking.findOne({
    $or: [{ bookingId }, { id: bookingId }],
  });

  if (!booking) {
    return { success: false, reason: "Booking not found" };
  }

  // If already assigned, keep assignment
  if (booking.assignedPartner?.partnerUid) {
    return {
      success: true,
      partner: {
        partnerUid: booking.assignedPartner.partnerUid,
        name: booking.assignedPartner.name || "Verified Specialist",
        phone: booking.assignedPartner.phone || "",
        rating: booking.assignedPartner.rating || 4.9,
        assignedAt: new Date(),
        distanceKm: 1.2,
        searchRing: "Immediate Area (< 3km)",
      },
    };
  }

  const targetLat = booking.address?.latitude ?? 28.474;
  const targetLon = booking.address?.longitude ?? 77.503;

  // Extract service categories requested
  const requiredServiceSlugs = booking.items.map((i: any) => i.serviceId);

  // Find all approved service partners
  const approvedPartners = await PartnerProfile.find({
    verificationStatus: "APPROVED",
  }).lean();

  if (approvedPartners.length === 0) {
    return { success: false, reason: "No approved partners currently registered in system." };
  }

  // Check which partners are already booked for this time window
  const busyPartnerUids = await Booking.find({
    status: { $in: ["CONFIRMED", "PARTNER_ASSIGNED", "PARTNER_EN_ROUTE", "PARTNER_ARRIVED", "IN_PROGRESS"] },
    scheduledDate: booking.scheduledDate,
    scheduledWindowStart: booking.scheduledWindowStart,
    bookingId: { $ne: booking.bookingId },
  })
    .distinct("assignedPartner.partnerUid")
    .lean();

  const busySet = new Set(busyPartnerUids.map(String));

  // Filter available partners matching skills / service
  const candidatePartners = approvedPartners.filter((p: any) => {
    if (busySet.has(p.uid)) return false;

    // Check service compatibility
    const partnerServices = [
      p.primaryService,
      ...(Array.isArray(p.skills) ? p.skills : []),
    ];

    const canServe =
      requiredServiceSlugs.length === 0 ||
      requiredServiceSlugs.some((reqSlug) =>
        partnerServices.some(
          (ps) => ps === reqSlug || ps === "general-housekeeping" || reqSlug === "general-housekeeping",
        ),
      );

    return canServe;
  });

  // If none match specific skill, relax to all approved non-busy partners
  const pool = candidatePartners.length > 0 ? candidatePartners : approvedPartners.filter((p: any) => !busySet.has(p.uid));

  // Compute distance for each candidate
  const scoredCandidates = pool.map((p: any) => {
    const coords = p.location?.coordinates ?? [77.503, 28.474];
    const partnerLon = coords[0] ?? 77.503;
    const partnerLat = coords[1] ?? 28.474;
    const distanceKm = calculateDistanceKm(targetLat, targetLon, partnerLat, partnerLon);

    return {
      partner: p,
      distanceKm: Math.round(distanceKm * 10) / 10,
      rating: p.rating ?? 4.9,
    };
  });

  // Define concentric search rings
  const ring1 = scoredCandidates.filter((c) => c.distanceKm <= 3.0);
  const ring2 = scoredCandidates.filter((c) => c.distanceKm > 3.0 && c.distanceKm <= 7.0);
  const ring3 = scoredCandidates.filter((c) => c.distanceKm > 7.0);

  let selectedCandidate: (typeof scoredCandidates)[0] | null = null;
  let searchRing = "Immediate Area (< 3km)";

  if (ring1.length > 0) {
    // Sort by rating descending, then distance ascending
    ring1.sort((a, b) => b.rating - a.rating || a.distanceKm - b.distanceKm);
    selectedCandidate = ring1[0]!;
    searchRing = "Immediate Area (< 3km)";
  } else if (ring2.length > 0) {
    ring2.sort((a, b) => b.rating - a.rating || a.distanceKm - b.distanceKm);
    selectedCandidate = ring2[0]!;
    searchRing = "Neighborhood Cluster (3 - 7km)";
  } else if (ring3.length > 0) {
    ring3.sort((a, b) => b.rating - a.rating || a.distanceKm - b.distanceKm);
    selectedCandidate = ring3[0]!;
    searchRing = "Expanded Service Range (7 - 15km)";
  } else if (scoredCandidates.length > 0) {
    selectedCandidate = scoredCandidates[0]!;
    searchRing = "Service Area Standby Specialist";
  }

  if (!selectedCandidate) {
    return { success: false, reason: "No partner available in distance range." };
  }

  const p = selectedCandidate.partner;
  const assignedData = {
    partnerUid: p.uid,
    name: p.fullName,
    phone: p.phone,
    rating: p.rating ?? 4.9,
    verificationStatus: "APPROVED",
  };

  booking.assignedPartner = assignedData;
  if (booking.status === "CONFIRMED") {
    booking.status = "PARTNER_ASSIGNED";
  }
  await booking.save();

  return {
    success: true,
    partner: {
      ...assignedData,
      assignedAt: new Date(),
      distanceKm: selectedCandidate.distanceKm,
      searchRing,
    },
  };
}
