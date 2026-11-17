/**
 * Builds the external maps link for a partner's job. Never invents a destination:
 * real coordinates are used when present, otherwise an address search, otherwise
 * null so the screen can say the location is unavailable.
 */

export interface NavigableAddress {
  latitude?: number | null;
  longitude?: number | null;
  flatOrHouse?: string | null;
  societyOrBuilding?: string | null;
  locality?: string | null;
  city?: string | null;
  pinCode?: string | null;
}

type Platform = "ios" | "android" | "web" | string;

function validCoordinate(lat: unknown, lng: unknown): { lat: number; lng: number } | null {
  if (typeof lat !== "number" || typeof lng !== "number") return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return null;
  return { lat, lng };
}

export function resolveCoordinates(
  address?: NavigableAddress | null,
  geoJsonCoordinates?: unknown,
): { lat: number; lng: number } | null {
  const fromAddress = validCoordinate(address?.latitude, address?.longitude);
  if (fromAddress) return fromAddress;
  // GeoJSON order is [longitude, latitude].
  if (Array.isArray(geoJsonCoordinates) && geoJsonCoordinates.length >= 2) {
    return validCoordinate(geoJsonCoordinates[1], geoJsonCoordinates[0]);
  }
  return null;
}

/** Address text for a maps search; excludes the flat number, which is not needed to navigate. */
export function addressSearchText(address?: NavigableAddress | null): string | null {
  const parts = [address?.societyOrBuilding, address?.locality, address?.city, address?.pinCode]
    .map((p) => (p ?? "").trim())
    .filter(Boolean);
  return parts.length ? parts.join(", ") : null;
}

export function buildNavigationUrl(
  platform: Platform,
  address?: NavigableAddress | null,
  geoJsonCoordinates?: unknown,
): string | null {
  const coords = resolveCoordinates(address, geoJsonCoordinates);
  const search = addressSearchText(address);
  const label = encodeURIComponent(address?.locality?.trim() || "Customer");

  if (coords) {
    const { lat, lng } = coords;
    if (platform === "ios") return `maps:0,0?q=${label}@${lat},${lng}`;
    if (platform === "android") return `geo:0,0?q=${lat},${lng}(${label})`;
    return `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;
  }
  if (search) {
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(search)}`;
  }
  return null;
}
