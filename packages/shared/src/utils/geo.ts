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
 * Validates geographic coordinates to ensure finite numbers within valid geographic ranges:
 * -90 <= latitude <= 90 and -180 <= longitude <= 180.
 */
export function isValidLatLng(point: LatLng | null | undefined): boolean {
  if (!point) return false;
  return (
    typeof point.latitude === "number" &&
    Number.isFinite(point.latitude) &&
    point.latitude >= -90 &&
    point.latitude <= 90 &&
    typeof point.longitude === "number" &&
    Number.isFinite(point.longitude) &&
    point.longitude >= -180 &&
    point.longitude <= 180
  );
}

/**
 * Computes the surface area of an axis-aligned bounding box in square degrees.
 */
export function computeBoundingBoxArea(box: BoundingBox | null | undefined): number {
  if (!box) return 0;
  return Math.abs(box.neLat - box.swLat) * Math.abs(box.neLng - box.swLng);
}

export interface ServiceAreaBase {
  cityId: string;
  displayName?: string | undefined;
  state?: string | undefined;
  region?: string | undefined;
  stateActive?: boolean | undefined;
  regionActive?: boolean | undefined;
  isActive: boolean;
  isPaused: boolean;
  boundingBox?: BoundingBox | null | undefined;
  serviceIds?: string[] | undefined;
}

export type ResolveServiceAreaResult<T> =
  | {
      ok: true;
      area: T;
    }
  | {
      ok: false;
      error: string;
      statusCode: 400 | 422;
      isPaused?: boolean;
      comingSoon?: boolean;
    };

/**
 * Authoritative deterministic service-area resolution helper (TSK-QTE-GEO).
 *
 * Business Rules:
 * A. Explicit Customer Selection takes priority:
 *    - When requestedAreaId is provided:
 *      1. Find the exact requested area by canonical cityId (or matching id / _id).
 *      2. Require the area to exist, be active (isActive && stateActive !== false && regionActive !== false), and not be paused.
 *      3. Require the customer coordinates to fall inside its bounding box.
 *      4. If any condition fails, return an appropriate 4xx validation response (never silently substitute another area).
 *
 * B. Deterministic Fallback:
 *    - Only when requestedAreaId is omitted / falsy:
 *      1. Find all active, unpaused areas containing the coordinates.
 *      2. If zero matches, return service-area-unavailable / comingSoon response.
 *      3. If exactly one match, use it.
 *      4. If multiple matches, select the smallest bounding box surface area.
 *      5. Break equal-size ties alphabetically by cityId.
 */
export function resolveServiceArea<T extends ServiceAreaBase>(
  point: LatLng,
  areas: T[],
  requestedAreaId?: string | null,
): ResolveServiceAreaResult<T> {
  // 1. Validate geographic coordinates
  if (!isValidLatLng(point)) {
    return {
      ok: false,
      error: "Invalid geographic coordinates. Latitude must be between -90 and 90, longitude between -180 and 180.",
      statusCode: 400,
    };
  }

  // 2. Explicit customer selection (Rule A)
  if (requestedAreaId && requestedAreaId.trim().length > 0) {
    const targetId = requestedAreaId.trim();
    const requested = areas.find(
      (a) => a.cityId === targetId || (a as any)._id?.toString() === targetId || (a as any).id === targetId,
    );

    if (!requested) {
      return {
        ok: false,
        error: "Requested service area does not exist.",
        statusCode: 422,
        comingSoon: true,
      };
    }

    if (requested.isPaused) {
      return {
        ok: false,
        error: "Bookings are temporarily unavailable in your area.",
        statusCode: 422,
        isPaused: true,
      };
    }

    if (!requested.isActive || requested.stateActive === false || requested.regionActive === false) {
      return {
        ok: false,
        error: "We're working to bring ZoAssist to your neighbourhood. We're not accepting bookings in your area just yet.",
        statusCode: 422,
        comingSoon: true,
      };
    }

    if (!isInsideBoundingBox(point, requested.boundingBox)) {
      const insideAnyActive = areas.some(
        (a) => a.isActive && !a.isPaused && a.stateActive !== false && a.regionActive !== false && isInsideBoundingBox(point, a.boundingBox),
      );
      if (!insideAnyActive) {
        return {
          ok: false,
          error: "Booking address is outside all active service areas.",
          statusCode: 422,
          comingSoon: true,
        };
      }
      return {
        ok: false,
        error: "Location is outside the requested service area.",
        statusCode: 422,
        comingSoon: true,
      };
    }

    return {
      ok: true,
      area: requested,
    };
  }

  // 3. Deterministic Fallback (Rule B)
  const activeMatches = areas.filter(
    (a) =>
      a.isActive &&
      !a.isPaused &&
      a.stateActive !== false &&
      a.regionActive !== false &&
      isInsideBoundingBox(point, a.boundingBox),
  );

  if (activeMatches.length === 0) {
    const matchingAny = areas.find((a) => isInsideBoundingBox(point, a.boundingBox));
    if (matchingAny) {
      if (matchingAny.isPaused) {
        return {
          ok: false,
          error: "Bookings are temporarily unavailable in your area.",
          statusCode: 422,
          isPaused: true,
        };
      }
      return {
        ok: false,
        error: "We're working to bring ZoAssist to your neighbourhood. We're not accepting bookings in your area just yet.",
        statusCode: 422,
        comingSoon: true,
      };
    }
    return {
      ok: false,
      error: "Location is outside all serviceable areas.",
      statusCode: 422,
      comingSoon: true,
    };
  }

  if (activeMatches.length === 1) {
    return {
      ok: true,
      area: activeMatches[0]!,
    };
  }

  // Multiple active matches: sort by smallest bounding box, then alphabetical cityId
  activeMatches.sort((a, b) => {
    const areaA = computeBoundingBoxArea(a.boundingBox);
    const areaB = computeBoundingBoxArea(b.boundingBox);
    if (Math.abs(areaA - areaB) > 1e-9) {
      return areaA - areaB;
    }
    return a.cityId.localeCompare(b.cityId);
  });

  return {
    ok: true,
    area: activeMatches[0]!,
  };
}

/**
 * Finds the ServiceArea whose bounding box contains the given point using deterministic rules.
 * When requestedAreaId is provided, validates that area explicitly.
 * When omitted, resolves to the smallest active containing area (tie-broken by cityId).
 */
export function findServiceArea(
  point: LatLng,
  areas: ServiceArea[],
  preferredAreaId?: string | null,
): ServiceArea | undefined {
  const result = resolveServiceArea(point, areas, preferredAreaId);
  if (result.ok) {
    return result.area;
  }
  // Fallback for non-strict display lookups when outside or coming soon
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
