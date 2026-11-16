import type { BoundingBox, LatLng, ServiceabilityResult, ServiceArea } from "../types/index.js";

/**
 * Returns true if the given point falls within the bounding box.
 * Uses inclusive boundaries on all sides. A missing box never matches.
 */
export function isInsideBoundingBox(
  point: LatLng,
  box: BoundingBox | null | undefined,
): boolean {
  if (!box) return false;
  return (
    point.latitude >= box.swLat &&
    point.latitude <= box.neLat &&
    point.longitude >= box.swLng &&
    point.longitude <= box.neLng
  );
}

/**
 * Finds the ServiceArea whose bounding box contains the given point.
 * When boxes overlap, an active, unpaused area wins over inactive/paused ones.
 * Returns undefined when no area matches.
 */
export function findServiceArea(
  point: LatLng,
  areas: ServiceArea[],
): ServiceArea | undefined {
  const matches = areas.filter((area) => isInsideBoundingBox(point, area.boundingBox));
  return matches.find((a) => a.isActive && !a.isPaused) ?? matches[0];
}

/**
 * Derives the full serviceability result for a lat/lng.
 * This mirrors the backend logic and is used for client-side pre-checks only.
 * The backend remains the source of truth — always call the API before booking.
 */
export function computeServiceability(
  point: LatLng,
  areas: ServiceArea[],
): ServiceabilityResult {
  const area = findServiceArea(point, areas);

  if (!area) {
    return {
      isServiceable: false,
      comingSoon: true,
      isPaused: false,
      serviceArea: null,
      message:
        "We're working to bring ZoAssist to your neighbourhood. We're not accepting bookings in your area just yet.",
    };
  }

  if (area.isPaused) {
    return {
      isServiceable: false,
      comingSoon: false,
      isPaused: true,
      serviceArea: area,
      state: area.state,
      region: area.region,
      stateActive: area.stateActive ?? true,
      regionActive: area.regionActive ?? true,
      message: "Bookings are temporarily unavailable in your area.",
    };
  }

  if (area.stateActive === false) {
    return {
      isServiceable: false,
      comingSoon: true,
      isPaused: false,
      serviceArea: area,
      state: area.state,
      region: area.region,
      stateActive: false,
      regionActive: area.regionActive ?? true,
      message: `ZoAssist is coming soon to ${area.state || "your state"}. Service is currently disabled for this state.`,
    };
  }

  if (area.regionActive === false) {
    return {
      isServiceable: false,
      comingSoon: true,
      isPaused: false,
      serviceArea: area,
      state: area.state,
      region: area.region,
      stateActive: area.stateActive ?? true,
      regionActive: false,
      message: `ZoAssist is coming soon to ${area.region || "your region"}. Service is currently disabled for this region.`,
    };
  }

  if (!area.isActive) {
    return {
      isServiceable: false,
      comingSoon: true,
      isPaused: false,
      serviceArea: area,
      state: area.state,
      region: area.region,
      stateActive: area.stateActive ?? true,
      regionActive: area.regionActive ?? true,
      message:
        "We're working to bring ZoAssist to your neighbourhood. We're not accepting bookings in your area just yet.",
    };
  }

  return {
    isServiceable: true,
    comingSoon: false,
    isPaused: false,
    serviceArea: area,
    state: area.state,
    region: area.region,
    stateActive: area.stateActive ?? true,
    regionActive: area.regionActive ?? true,
    message: "",
  };
}

/**
 * Converts degrees to radians.
 */
function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * Haversine distance in metres between two lat/lng points.
 * Useful for display and approximate radius checks.
 */
export function haversineMetres(a: LatLng, b: LatLng): number {
  const R = 6_371_000; // Earth radius in metres
  const dLat = toRad(b.latitude - a.latitude);
  const dLng = toRad(b.longitude - a.longitude);
  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const chord =
    sinDLat * sinDLat +
    Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * sinDLng * sinDLng;
  return 2 * R * Math.atan2(Math.sqrt(chord), Math.sqrt(1 - chord));
}
