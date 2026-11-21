/**
 * Live location tracking for specialists en route to customer doorstep.
 *
 * Requirements (TSK-WORKER-APP-002B):
 * - Starts ONLY when active job enters EN_ROUTE.
 * - Stops on: arrival, cancellation, completion, logout, permission revocation, or job change.
 * - Minimum update frequency (10s) and accuracy threshold (<=100m).
 * - Network failure handling without unbounded queues (in-flight locking; drops stale ticks).
 * - Battery and privacy safeguards: zero background tracking outside EN_ROUTE.
 * - Sends exact backend payload: { bookingId, latitude, longitude, bearingDegrees, speedKmph, accuracyMetres }.
 */

import { Platform } from "react-native";
import * as Location from "expo-location";
import { partnerApi } from "./api";

export type TrackingStatus =
  | "IDLE"
  | "REQUESTING_PERMISSION"
  | "TRACKING"
  | "PERMISSION_DENIED"
  | "STOPPED"
  | "ERROR";

export interface TrackingState {
  status: TrackingStatus;
  lastRecordedAt: string | null;
  lastLatitude: number | null;
  lastLongitude: number | null;
  errorMessage: string | null;
}

export interface TrackingOptions {
  minIntervalMs?: number; // default: 10,000 ms (10 seconds)
  minDistanceMetres?: number; // default: 15 metres
  maxAccuracyMetres?: number; // default: 100 metres (filter noise/teleport)
}

const DEFAULT_OPTIONS: Required<TrackingOptions> = {
  minIntervalMs: 10000,
  minDistanceMetres: 15,
  maxAccuracyMetres: 100,
};

/** Calculates Haversine distance in metres between two coordinates. */
export function calculateDistanceMetres(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const R = 6371000; // Earth radius in metres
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

/** Converts speed from metres per second to km/h, clamped to realistic 0..150 km/h. */
export function speedMpsToKmph(speedMps: number | null | undefined): number | undefined {
  if (typeof speedMps !== "number" || !Number.isFinite(speedMps) || speedMps < 0) {
    return undefined;
  }
  const kmph = Math.round(speedMps * 3.6);
  return Math.min(Math.max(kmph, 0), 150);
}

/** Normalizes bearing heading in degrees (0..360). */
export function normalizeBearingDegrees(heading: number | null | undefined): number | undefined {
  if (typeof heading !== "number" || !Number.isFinite(heading) || heading < 0) {
    return undefined;
  }
  return Math.round(heading % 360);
}

/**
 * Controller class managing a live en-route location session.
 */
export class PartnerTrackingController {
  private activeBookingId: string | null = null;
  private partnerToken: string | null = null;
  private options: Required<TrackingOptions>;
  private status: TrackingStatus = "IDLE";
  private lastUpdateTimestamp = 0;
  private lastLatitude: number | null = null;
  private lastLongitude: number | null = null;
  private inFlight = false;
  private nativeSubscription: { remove: () => void } | null = null;
  private webWatchId: number | null = null;
  private pollIntervalId: any = null;
  private onStateChange?: ((state: TrackingState) => void) | undefined;

  constructor(options?: TrackingOptions, onStateChange?: (state: TrackingState) => void) {
    this.options = { ...DEFAULT_OPTIONS, ...options };
    this.onStateChange = onStateChange;
  }

  public getStatus(): TrackingStatus {
    return this.status;
  }

  public getActiveBookingId(): string | null {
    return this.activeBookingId;
  }

  private notify(errorMessage: string | null = null): void {
    if (this.onStateChange) {
      this.onStateChange({
        status: this.status,
        lastRecordedAt: this.lastUpdateTimestamp > 0 ? new Date(this.lastUpdateTimestamp).toISOString() : null,
        lastLatitude: this.lastLatitude,
        lastLongitude: this.lastLongitude,
        errorMessage,
      });
    }
  }

  /**
   * Starts tracking for the specified booking.
   * Fails safely if permission is denied, without polling or queueing.
   */
  public async startTracking(
    bookingId: string,
    partnerToken?: string | null,
  ): Promise<boolean> {
    if (!bookingId) {
      this.stopTracking("INVALID_BOOKING_ID");
      return false;
    }

    // If already tracking this booking, no-op
    if (this.status === "TRACKING" && this.activeBookingId === bookingId) {
      return true;
    }

    // Stop any existing session
    this.stopTracking("SWITCHING_JOB");

    this.activeBookingId = bookingId;
    this.partnerToken = partnerToken ?? null;
    this.status = "REQUESTING_PERMISSION";
    this.notify();

    // 1. Check & Request Permissions
    const hasPermission = await this.requestPermission();
    if (!hasPermission) {
      this.status = "PERMISSION_DENIED";
      this.notify("Location permission is required to share arrival progress with the customer.");
      return false;
    }

    this.status = "TRACKING";
    this.notify();

    // 2. Transmit immediate initial fix
    await this.captureAndSendPosition();

    // 3. Start hardware watch or periodic poll
    this.startWatch();
    return true;
  }

  /**
   * Stops tracking immediately and tears down hardware watch subscriptions.
   */
  public stopTracking(reason = "MANUAL_STOP"): void {
    if (this.nativeSubscription) {
      try {
        this.nativeSubscription.remove();
      } catch {
        // ignore teardown errors
      }
      this.nativeSubscription = null;
    }

    if (this.webWatchId !== null && typeof globalThis !== "undefined") {
      const nav = (globalThis as any).navigator;
      if (nav?.geolocation?.clearWatch) {
        try {
          nav.geolocation.clearWatch(this.webWatchId);
        } catch {
          // ignore
        }
      }
      this.webWatchId = null;
    }

    if (this.pollIntervalId) {
      clearInterval(this.pollIntervalId);
      this.pollIntervalId = null;
    }

    this.activeBookingId = null;
    this.partnerToken = null;
    this.inFlight = false;
    this.status = "STOPPED";
    this.notify(null);
  }

  private async requestPermission(): Promise<boolean> {
    if (Platform.OS === "web") {
      const nav = (globalThis as any).navigator;
      return !!(nav && nav.geolocation);
    }

    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      return status === "granted";
    } catch {
      return false;
    }
  }

  private startWatch(): void {
    if (Platform.OS !== "web" && Location.watchPositionAsync) {
      Location.watchPositionAsync(
        {
          accuracy: Location.Accuracy.Balanced,
          timeInterval: this.options.minIntervalMs,
          distanceInterval: this.options.minDistanceMetres,
        },
        (loc) => {
          if (loc?.coords) {
            void this.handleIncomingCoordinates(
              loc.coords.latitude,
              loc.coords.longitude,
              loc.coords.accuracy ?? undefined,
              loc.coords.heading ?? undefined,
              loc.coords.speed ?? undefined,
            );
          }
        },
      )
        .then((sub) => {
          this.nativeSubscription = sub;
        })
        .catch(() => {
          // Fallback to periodic capture if watch fails
          this.startPeriodicFallback();
        });
      return;
    }

    if (Platform.OS === "web") {
      const nav = (globalThis as any).navigator;
      if (nav?.geolocation?.watchPosition) {
        try {
          this.webWatchId = nav.geolocation.watchPosition(
            (pos: any) => {
              if (pos?.coords) {
                void this.handleIncomingCoordinates(
                  pos.coords.latitude,
                  pos.coords.longitude,
                  pos.coords.accuracy ?? undefined,
                  pos.coords.heading ?? undefined,
                  pos.coords.speed ?? undefined,
                );
              }
            },
            () => {},
            { enableHighAccuracy: false, maximumAge: 5000, timeout: 10000 },
          );
          return;
        } catch {
          // Fallback to periodic interval
        }
      }
    }

    this.startPeriodicFallback();
  }

  private startPeriodicFallback(): void {
    if (this.pollIntervalId) return;
    this.pollIntervalId = setInterval(() => {
      void this.captureAndSendPosition();
    }, this.options.minIntervalMs);
  }

  private async captureAndSendPosition(): Promise<void> {
    if (this.status !== "TRACKING" || !this.activeBookingId) return;

    try {
      if (Platform.OS !== "web") {
        const pos = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.Balanced,
        });
        if (pos?.coords) {
          await this.handleIncomingCoordinates(
            pos.coords.latitude,
            pos.coords.longitude,
            pos.coords.accuracy ?? undefined,
            pos.coords.heading ?? undefined,
            pos.coords.speed ?? undefined,
          );
        }
      } else {
        const nav = (globalThis as any).navigator;
        if (nav?.geolocation?.getCurrentPosition) {
          nav.geolocation.getCurrentPosition((pos: any) => {
            if (pos?.coords) {
              void this.handleIncomingCoordinates(
                pos.coords.latitude,
                pos.coords.longitude,
                pos.coords.accuracy ?? undefined,
                pos.coords.heading ?? undefined,
                pos.coords.speed ?? undefined,
              );
            }
          });
        }
      }
    } catch {
      // Safe no-op on transient GPS acquisition failure
    }
  }

  /**
   * Filters and transmits location ticks to the backend.
   * Single in-flight lock: never buffers stale coordinates into unbounded queues.
   */
  public async handleIncomingCoordinates(
    latitude: number,
    longitude: number,
    accuracyMetres?: number,
    headingDegrees?: number,
    speedMps?: number,
  ): Promise<boolean> {
    if (this.status !== "TRACKING" || !this.activeBookingId) {
      return false;
    }

    // 1. Accuracy Noise Filter: discard inaccurate GPS readings (> maxAccuracyMetres)
    if (
      typeof accuracyMetres === "number" &&
      accuracyMetres > this.options.maxAccuracyMetres
    ) {
      return false;
    }

    const now = Date.now();

    // 2. Interval & Distance Throttling: require either min interval elapsed OR min distance moved
    if (this.lastLatitude !== null && this.lastLongitude !== null) {
      const elapsed = now - this.lastUpdateTimestamp;
      const distance = calculateDistanceMetres(
        this.lastLatitude,
        this.lastLongitude,
        latitude,
        longitude,
      );

      if (elapsed < this.options.minIntervalMs && distance < this.options.minDistanceMetres) {
        return false;
      }
    }

    // 3. In-flight Lock: drop tick if previous transmission is still active (prevents network piling)
    if (this.inFlight) {
      return false;
    }

    this.inFlight = true;

    try {
      const bearingDegrees = normalizeBearingDegrees(headingDegrees);
      const speedKmph = speedMpsToKmph(speedMps);

      await partnerApi.updateLocation(
        {
          bookingId: this.activeBookingId,
          latitude: Number(latitude.toFixed(6)),
          longitude: Number(longitude.toFixed(6)),
          ...(accuracyMetres !== undefined ? { accuracyMetres: Math.round(accuracyMetres) } : {}),
          ...(bearingDegrees !== undefined ? { bearingDegrees } : {}),
          ...(speedKmph !== undefined ? { speedKmph } : {}),
        },
        this.partnerToken || undefined,
      );

      this.lastUpdateTimestamp = now;
      this.lastLatitude = latitude;
      this.lastLongitude = longitude;
      this.notify(null);
      return true;
    } catch (err: any) {
      // On network failure, drop this coordinate. Next tick will transmit latest fresh position.
      return false;
    } finally {
      this.inFlight = false;
    }
  }
}

// Global shared singleton instance for the worker mobile app
export const partnerTrackingService = new PartnerTrackingController();
