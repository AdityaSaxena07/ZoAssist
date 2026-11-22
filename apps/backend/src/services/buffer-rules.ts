/**
 * Shared Between-Job Buffer & Dynamic Travel Buffer Rules (CDE-015 / Master Spec Domain 5.2)
 *
 * Implements a unified, single-counted between-job buffer rule across:
 * 1. Slot Capacity Engine (worker-slots.ts)
 * 2. Concentric Ring & Auto-Dispatch (partner-assignment.ts)
 * 3. On-Site Duration Extension Availability (routes/bookings.ts)
 *
 * Invariants:
 * - Baseline buffer between consecutive jobs for a specialist is 15 minutes.
 * - Single-counted: Job B starting at End_A + 15 min does NOT conflict.
 * - Dynamic travel buffer: When geographic coordinates exist for both jobs, the effective
 *   buffer expands to Math.max(baselineBuffer, calculateRoadEtaMinutes(distanceKm)).
 * - Symmetric conflict detection: intervalsConflictWithBuffer(s1, e1, s2, e2, buffer).
 */

export const DEFAULT_BASELINE_BUFFER_MINUTES = 15;

/**
 * Great-circle distance between two GPS coordinates using Haversine formula (km).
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
 * Realistic urban road travel model (Master Spec Domain 5.2):
 * 20 km/h average urban speed with 5 minutes base preparation/traffic buffer.
 * Minimum travel ETA is floored at 5 minutes.
 */
export function calculateRoadEtaMinutes(distanceKm: number): number {
  if (distanceKm <= 0) return 5;
  return Math.max(5, Math.ceil((distanceKm / 20) * 60) + 5);
}

export interface Coordinates {
  lat: number;
  lng: number;
}

/**
 * Extracts GPS coordinates from a Booking, Location, or Address entity safely.
 * Supports GeoJSON Point ([lng, lat]), address fields, or flat coordinate objects.
 */
export function extractCoordinates(entity: any): Coordinates | null {
  if (!entity) return null;

  // GeoJSON [lng, lat]
  if (
    Array.isArray(entity.location?.coordinates) &&
    entity.location.coordinates.length >= 2
  ) {
    const [lng, lat] = entity.location.coordinates;
    if (typeof lat === "number" && typeof lng === "number" && !isNaN(lat) && !isNaN(lng)) {
      return { lat, lng };
    }
  }

  // Address fields { latitude, longitude }
  if (
    typeof entity.address?.latitude === "number" &&
    typeof entity.address?.longitude === "number" &&
    !isNaN(entity.address.latitude) &&
    !isNaN(entity.address.longitude)
  ) {
    return { lat: entity.address.latitude, lng: entity.address.longitude };
  }

  // Direct lat/lng or latitude/longitude
  const lat =
    typeof entity.latitude === "number"
      ? entity.latitude
      : typeof entity.lat === "number"
        ? entity.lat
        : NaN;
  const lng =
    typeof entity.longitude === "number"
      ? entity.longitude
      : typeof entity.lng === "number"
        ? entity.lng
        : NaN;
  if (!isNaN(lat) && !isNaN(lng)) {
    return { lat, lng };
  }

  return null;
}

/**
 * Computes the effective buffer (in minutes) between two jobs/locations.
 * If both locations are resolved, computes road travel ETA and returns Math.max(baseline, roadEta).
 * If either location is unknown, returns the baseline buffer (default 15 minutes).
 */
export function calculateEffectiveTravelBuffer(
  fromEntity: any,
  toEntity: any,
  baselineMinutes: number = DEFAULT_BASELINE_BUFFER_MINUTES,
): number {
  const from = extractCoordinates(fromEntity);
  const to = extractCoordinates(toEntity);
  if (!from || !to) {
    return baselineMinutes;
  }
  const distanceKm = calculateDistanceKm(from.lat, from.lng, to.lat, to.lng);
  const travelEta = calculateRoadEtaMinutes(distanceKm);
  return Math.max(baselineMinutes, travelEta);
}

/**
 * Authoritative single-counted between-job conflict predicate.
 *
 * Two time intervals [startA, endA] and [startB, endB] conflict under bufferMinutes if and only if:
 * startA < endB + bufferMinutes AND endA + bufferMinutes > startB.
 *
 * Symmetrical: intervalsConflictWithBuffer(A, B, buf) === intervalsConflictWithBuffer(B, A, buf).
 * Single-counted: If job A ends at 11:00 and buffer is 15 min, job B starting at 11:15 does NOT conflict.
 */
export function intervalsConflictWithBuffer(
  startA: number,
  endA: number,
  startB: number,
  endB: number,
  bufferMinutes: number = DEFAULT_BASELINE_BUFFER_MINUTES,
): boolean {
  return startA < endB + bufferMinutes && endA + bufferMinutes > startB;
}
