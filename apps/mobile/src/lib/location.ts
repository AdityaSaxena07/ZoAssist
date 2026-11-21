import { Platform } from "react-native";
import * as Location from "expo-location";
import { getBaseUrl } from "./api";

export interface DetectedCoordinates {
  latitude: number;
  longitude: number;
  accuracy?: number | undefined;
  source: "browser" | "gps";
}

export interface GeocodedAddress {
  displayTitle: string;
  fullFormatted: string;
  locality: string;
  city: string;
  state: string;
  pinCode: string;
  latitude: number;
  longitude: number;
}

const NOMINATIM = "https://nominatim.openstreetmap.org";
const HEADERS = {
  "User-Agent": "ZoAssist-Universal/2.0 (contact@zoassist.in)",
  "Accept-Language": "en",
};

// In-memory cache to prevent flickering and redundant GPS/network queries
let cachedGeoCoords: DetectedCoordinates | null = null;
let lastDetectTimestamp = 0;
const geocodeCache = new Map<string, GeocodedAddress>();

export function clearGeoCache() {
  cachedGeoCoords = null;
  lastDetectTimestamp = 0;
  geocodeCache.clear();
}

/**
 * Universal live user location detection.
 * Uses ONLY real live device GPS hardware (browser geolocation or native GPS).
 * Strictly zero IP-based estimation and zero hardcoded coordinates.
 */
export async function detectUserCoordinates(forceFresh = false): Promise<DetectedCoordinates> {
  const now = Date.now();
  // If already detected within last 3 minutes and fresh not forced, return cached to prevent UI flickering
  if (!forceFresh && cachedGeoCoords && now - lastDetectTimestamp < 180_000) {
    return cachedGeoCoords;
  }

  const nav = (globalThis as any).navigator;

  // 1. Web browser: Real device Geolocation with high accuracy
  if (nav && nav.geolocation) {
    try {
      const pos = await new Promise<any>((resolve, reject) => {
        nav.geolocation.getCurrentPosition(resolve, reject, {
          enableHighAccuracy: true,
          timeout: 10000,
          maximumAge: 0,
        });
      });

      if (pos?.coords?.latitude && pos?.coords?.longitude) {
        const detected: DetectedCoordinates = {
          latitude: Number(pos.coords.latitude.toFixed(6)),
          longitude: Number(pos.coords.longitude.toFixed(6)),
          accuracy: pos.coords.accuracy ?? undefined,
          source: "browser",
        };
        cachedGeoCoords = detected;
        lastDetectTimestamp = Date.now();
        return detected;
      }
    } catch (err: any) {
      if (err?.code === 1) {
        throw new Error("LOCATION_PERMISSION_DENIED");
      }
      // If high accuracy timed out, retry with standard browser geolocation
      try {
        const pos = await new Promise<any>((resolve, reject) => {
          nav.geolocation.getCurrentPosition(resolve, reject, {
            enableHighAccuracy: false,
            timeout: 6000,
            maximumAge: 5000,
          });
        });

        if (pos?.coords?.latitude && pos?.coords?.longitude) {
          const detected: DetectedCoordinates = {
            latitude: Number(pos.coords.latitude.toFixed(6)),
            longitude: Number(pos.coords.longitude.toFixed(6)),
            accuracy: pos.coords.accuracy ?? undefined,
            source: "browser",
          };
          cachedGeoCoords = detected;
          lastDetectTimestamp = Date.now();
          return detected;
        }
      } catch (fallbackErr: any) {
        if (fallbackErr?.code === 1) {
          throw new Error("LOCATION_PERMISSION_DENIED");
        }
        throw new Error("GPS_UNAVAILABLE");
      }
    }
  }

  // 2. Native mobile: Expo Location hardware GPS
  if (Platform.OS !== "web") {
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status === "granted") {
        const pos = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.High,
        });
        const detected: DetectedCoordinates = {
          latitude: Number(pos.coords.latitude.toFixed(6)),
          longitude: Number(pos.coords.longitude.toFixed(6)),
          accuracy: pos.coords.accuracy ?? undefined,
          source: "gps",
        };
        cachedGeoCoords = detected;
        lastDetectTimestamp = Date.now();
        return detected;
      }
      throw new Error("LOCATION_PERMISSION_DENIED");
    } catch (nativeErr: any) {
      if (nativeErr?.message === "LOCATION_PERMISSION_DENIED") throw nativeErr;
      throw new Error("GPS_UNAVAILABLE");
    }
  }

  throw new Error("GEOLOCATION_NOT_SUPPORTED");
}

export function cleanLocalityText(raw: string): string {
  if (!raw) return "";
  let s = raw
    .replace(/\bCHI\s+IV\b/gi, "Chi 4")
    .replace(/\bCHI\s+III\b/gi, "Chi 3")
    .replace(/\bCHI\s+II\b/gi, "Chi 2")
    .replace(/\bCHI\s+I\b/gi, "Chi 1")
    .replace(/\bCHI\s+V\b/gi, "Chi 5")
    .replace(/\bBETA\s+I\b/gi, "Beta 1")
    .replace(/\bBETA\s+II\b/gi, "Beta 2")
    .replace(/\bALPHA\s+I\b/gi, "Alpha 1")
    .replace(/\bALPHA\s+II\b/gi, "Alpha 2")
    .replace(/\bGAMMA\s+I\b/gi, "Gamma 1")
    .replace(/\bGAMMA\s+II\b/gi, "Gamma 2")
    .replace(/\bDELTA\s+I\b/gi, "Delta 1")
    .replace(/\bDELTA\s+II\b/gi, "Delta 2")
    .replace(/\bZETA\s+I\b/gi, "Zeta 1")
    .replace(/\bZETA\s+II\b/gi, "Zeta 2")
    .replace(/\bOMEGA\s+I\b/gi, "Omega 1")
    .replace(/\bOMEGA\s+II\b/gi, "Omega 2");

  s = s.replace(/\bSector\s+(Beta|Alpha|Gamma|Delta|Chi|Zeta|Omega|Phi|Pi|Ecotech|Knowledge\s*Park)\b/gi, "$1");

  if (/(Beta|Alpha|Gamma|Delta|Chi|Zeta|Omega|Phi|Pi)\s*\d*/i.test(s)) {
    s = s.replace(/\bSector\s*\d+\b/gi, "");
  }

  return s.replace(/\s+/g, " ").trim();
}

export function isAbortError(err: unknown): boolean {
  const e = err as { name?: string; code?: string } | null;
  return e?.name === "AbortError" || e?.code === "ABORTED";
}

function abortError(): Error {
  const err = new Error("Reverse geocode request was cancelled.");
  err.name = "AbortError";
  return err;
}

/**
 * Live reverse geocoding via backend proxy (server-side Nominatim with database boundary fallback).
 * Raw numeric coordinates are NEVER returned or exposed as address text.
 *
 * If `signal` is aborted (the user moved the pin again) this rejects with an
 * AbortError instead of resolving, so a superseded lookup can never overwrite the
 * address of newer coordinates. A slow or failing backend still resolves to a
 * safe generic descriptor after the 4.5s timeout, so the UI never spins forever.
 */
export async function reverseGeocodeCoordinates(
  lat: number,
  lng: number,
  signal?: AbortSignal,
): Promise<GeocodedAddress> {
  if (signal?.aborted) throw abortError();
  const cacheKey = `${lat.toFixed(4)},${lng.toFixed(4)}`;
  if (geocodeCache.has(cacheKey)) {
    return geocodeCache.get(cacheKey)!;
  }

  // 1. Primary: backend reverse-geocode proxy (authorized Nominatim + DB fallback)
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 4500);
  const onParentAbort = () => controller.abort();
  signal?.addEventListener("abort", onParentAbort);
  try {
    // Resolved per call (never frozen at import) so web always targets the current page host.
    const res = await fetch(
      `${getBaseUrl()}/service-areas/reverse-geocode?lat=${lat}&lng=${lng}`,
      { signal: controller.signal },
    );

    if (res.ok) {
      const json = await res.json();
      if (json.data && json.data.displayTitle) {
        const d = json.data;
        const cleanTitle = cleanLocalityText(d.displayTitle || "Selected Area");
        const cleanLoc = cleanLocalityText(d.locality || "");
        const result: GeocodedAddress = {
          displayTitle: cleanTitle,
          fullFormatted: d.fullFormatted || cleanTitle || "Selected location on map",
          locality: cleanLoc,
          city: d.city || "",
          state: d.state || "",
          pinCode: d.pinCode || "",
          latitude: lat,
          longitude: lng,
        };
        geocodeCache.set(cacheKey, result);
        return result;
      }
    }
  } catch {
    // If backend proxy fails or is offline, fall through to safe clean descriptor
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener("abort", onParentAbort);
  }

  if (signal?.aborted) throw abortError();

  // Pure generic safe descriptor — NEVER raw coordinates
  return {
    displayTitle: "Selected Location",
    fullFormatted: "Adjust pin or tap to enter address details",
    locality: "Selected Area",
    city: "",
    state: "",
    pinCode: "",
    latitude: lat,
    longitude: lng,
  };
}
