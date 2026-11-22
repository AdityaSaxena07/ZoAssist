/**
 * ZoAssist Emergency SOS & Safety Utilities
 *
 * Implements India national emergency response (112 ERSS: Police, Ambulance, Fire)
 * with zero network dependency.
 *
 * CRITICAL SAFETY ARCHITECTURE INVARIANTS:
 * 1. The emergency dialer action MUST be initiated immediately via Linking.openURL("tel:112").
 * 2. The dialer invocation must NEVER await an API request or depend on network availability.
 * 3. Operates reliably even when the device is completely offline or backend is unreachable.
 * 4. Silent incident telemetry (if online) is detached and executed asynchronously in background.
 * 5. Under no circumstances should the system claim a phone call has completed merely because the dialer opened.
 */

import { Linking } from "react-native";
import { triggerHaptic } from "@/ui/tokens";

/** India's unified National Emergency Number (ERSS - Emergency Response Support System: Police, Fire, Ambulance) */
export const EMERGENCY_NUMBER = "112";

export interface EmergencyDialerOptions {
  bookingId?: string | null;
  role?: "customer" | "partner";
  customerUid?: string | null;
  apiBaseUrl?: string | null;
  authToken?: string | null;
}

export interface EmergencyDialerResult {
  dialerOpened: boolean;
  targetUri: string;
  timestamp: string;
}

/**
 * Immediately launches the OS phone dialer for National Emergency 112.
 *
 * The emergency dialer is triggered synchronously without awaiting any network request.
 * Any incident telemetry is dispatched concurrently in a detached, non-blocking promise.
 */
export async function triggerEmergencyDialer(
  options: EmergencyDialerOptions = {}
): Promise<EmergencyDialerResult> {
  const targetUri = `tel:${EMERGENCY_NUMBER}`;
  const timestamp = new Date().toISOString();

  // 1. Immediate tactile feedback
  try {
    triggerHaptic("medium");
  } catch {
    // Graceful no-op on platforms without haptics
  }

  // 2. Immediate, unconditional OS dialer launch
  let dialerOpened = false;
  try {
    await Linking.openURL(targetUri);
    dialerOpened = true;
  } catch (err) {
    // If opening the dialer fails (e.g. desktop web without telephony handler), log warning
    console.warn(`[ZoAssist Safety] Unable to open emergency dialer for ${targetUri}:`, err);
  }

  // 3. Detached, non-blocking background telemetry (fire-and-forget, never awaited)
  if (options.apiBaseUrl) {
    void (async () => {
      try {
        const base = options.apiBaseUrl!.replace(/\/$/, "");
        const sosUrl = base.endsWith("/v1") ? `${base}/safety/sos` : `${base}/v1/safety/sos`;
        await fetch(sosUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(options.authToken ? { Authorization: `Bearer ${options.authToken}` } : {}),
          },
          body: JSON.stringify({
            bookingId: options.bookingId || undefined,
            initiatorRole: options.role === "partner" ? "PARTNER" : "CUSTOMER",
            source: options.role === "partner" ? "PARTNER_APP" : "CUSTOMER_APP",
            dialerTarget: EMERGENCY_NUMBER,
            timestamp: new Date().toISOString(),
          }),
        });
      } catch {
        // Silently caught: emergency dialer action must never be affected or delayed by network failure
      }
    })().catch(() => {});
  }

  return {
    dialerOpened,
    targetUri,
    timestamp,
  };
}
