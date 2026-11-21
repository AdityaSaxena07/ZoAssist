import { getAdminMessaging, isFirebaseAdminConfigured } from "./firebase-admin.js";
import { UserProfile } from "../models/UserProfile.js";
import { connectMongo } from "./mongodb.js";
import { isProduction, isTestModeEnabled } from "./env-validator.js";

export interface PushDeliveryPayload {
  title: string;
  body: string;
  type: string;
  data?: Record<string, unknown>;
  badge?: number;
}

export interface PushDeliveryResult {
  success: boolean;
  status: "DELIVERED" | "MOCK_SENT" | "SUPPRESSED_PREFERENCE" | "NO_TOKENS" | "FAILED";
  deliveredCount: number;
  invalidTokensRemoved: number;
  reason?: string | undefined;
}

function maskToken(token: string): string {
  if (!token || token.length <= 8) return "***";
  return `${token.slice(0, 4)}...${token.slice(-4)}`;
}

const INVALID_TOKEN_ERROR_CODES = new Set([
  "messaging/registration-token-not-registered",
  "messaging/invalid-registration-token",
  "messaging/invalid-argument",
]);

const TRANSIENT_ERROR_CODES = new Set([
  "messaging/server-unavailable",
  "messaging/internal-error",
  "messaging/unknown-error",
]);

const TRANSACTIONAL_BOOKING_TYPES = new Set([
  "BOOKING_CONFIRMED",
  "PARTNER_ASSIGNED",
  "PARTNER_EN_ROUTE",
  "PARTNER_ARRIVED",
  "JOB_STARTED",
  "JOB_COMPLETED",
  "BOOKING_CANCELLED",
  "REFUND_PROCESSED",
]);

/**
 * Normalizes all custom data fields into string values required by FCM payload.
 */
function serializeFcmData(data?: Record<string, unknown>): Record<string, string> {
  if (!data) return {};
  const serialized: Record<string, string> = {};
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined || value === null) continue;
    if (typeof value === "object") {
      try {
        serialized[key] = JSON.stringify(value);
      } catch {
        serialized[key] = String(value);
      }
    } else {
      serialized[key] = String(value);
    }
  }
  return serialized;
}

/**
 * Deliver push notification to all active devices registered to recipientUid,
 * strictly honoring user notification preferences and automatically purging stale/invalid tokens.
 * Provider failures NEVER throw to ensure non-blocking transactional safety.
 */
export async function sendPushNotification(
  recipientUid: string,
  payload: PushDeliveryPayload,
): Promise<PushDeliveryResult> {
  try {
    await connectMongo();
    const profile = await UserProfile.findOne({ uid: recipientUid });
    if (!profile) {
      return {
        success: false,
        status: "NO_TOKENS",
        deliveredCount: 0,
        invalidTokensRemoved: 0,
        reason: "USER_NOT_FOUND",
      };
    }

    const prefs = profile.notificationPreferences || {};

    // Safety-critical alerts bypass marketing & channel preference gates
    const isSafetyAlert = payload.type === "SAFETY_ALERT";

    if (!isSafetyAlert) {
      // 1. Channel level push toggle
      if (prefs.push === false) {
        return {
          success: true,
          status: "SUPPRESSED_PREFERENCE",
          deliveredCount: 0,
          invalidTokensRemoved: 0,
          reason: "PUSH_CHANNEL_DISABLED",
        };
      }

      // 2. Transactional booking updates toggle
      if (TRANSACTIONAL_BOOKING_TYPES.has(payload.type) && prefs.bookingUpdates === false) {
        return {
          success: true,
          status: "SUPPRESSED_PREFERENCE",
          deliveredCount: 0,
          invalidTokensRemoved: 0,
          reason: "BOOKING_UPDATES_DISABLED",
        };
      }

      // 3. Promotional notifications toggle
      if (payload.type === "PROMOTION" && prefs.promotions === false) {
        return {
          success: true,
          status: "SUPPRESSED_PREFERENCE",
          deliveredCount: 0,
          invalidTokensRemoved: 0,
          reason: "PROMOTIONS_DISABLED",
        };
      }
    }

    const tokens = (profile.fcmTokens || []).filter(
      (t): t is string => typeof t === "string" && t.trim().length > 0,
    );

    if (tokens.length === 0) {
      return {
        success: true,
        status: "NO_TOKENS",
        deliveredCount: 0,
        invalidTokensRemoved: 0,
        reason: "NO_REGISTERED_TOKENS",
      };
    }

    const hasMock = !isProduction() && typeof (globalThis as any).__mockFirebaseMessaging === "function";
    const isTestMode = !isProduction() && (process.env["NODE_ENV"] === "test" || isTestModeEnabled());
    const hasConfig = isFirebaseAdminConfigured();

    if (!hasMock && (isTestMode || !hasConfig)) {
      // Mock / Dev fallback when Firebase Admin credentials are not provisioned or during test suite runs
      return {
        success: true,
        status: "MOCK_SENT",
        deliveredCount: tokens.length,
        invalidTokensRemoved: 0,
      };
    }

    const fcmData = serializeFcmData({
      ...payload.data,
      notificationType: payload.type,
    });

    const messaging = getAdminMessaging();
    const badTokens: string[] = [];
    let deliveredCount = 0;

    // Send with up to 2 retries for transient errors
    let attempt = 0;
    let pendingTokens = [...tokens];

    while (attempt < 3 && pendingTokens.length > 0) {
      attempt++;
      try {
        const batchResponse = await messaging.sendEachForMulticast({
          tokens: pendingTokens,
          notification: {
            title: payload.title,
            body: payload.body,
          },
          data: fcmData,
        });

        const tokensToRetry: string[] = [];

        batchResponse.responses.forEach((resp, index) => {
          const token = pendingTokens[index]!;
          if (resp.success) {
            deliveredCount++;
          } else {
            const errorCode = resp.error?.code || "";
            if (INVALID_TOKEN_ERROR_CODES.has(errorCode)) {
              badTokens.push(token);
            } else if (TRANSIENT_ERROR_CODES.has(errorCode) && attempt < 3) {
              tokensToRetry.push(token);
            }
          }
        });

        if (tokensToRetry.length === 0) {
          break;
        }

        pendingTokens = tokensToRetry;
        // Exponential backoff: 50ms, 150ms
        await new Promise((resolve) => setTimeout(resolve, attempt * 50));
      } catch {
        if (attempt >= 3) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, attempt * 50));
      }
    }

    // Invalidate and remove any bad/unregistered tokens
    let invalidTokensRemoved = 0;
    if (badTokens.length > 0) {
      const updateResult = await UserProfile.updateOne(
        { uid: recipientUid },
        { $pull: { fcmTokens: { $in: badTokens } } },
      );
      invalidTokensRemoved = updateResult.modifiedCount;
    }

    return {
      success: deliveredCount > 0,
      status: deliveredCount > 0 ? "DELIVERED" : "FAILED",
      deliveredCount,
      invalidTokensRemoved,
      reason: deliveredCount === 0 && badTokens.length > 0 ? "ALL_TOKENS_INVALID" : undefined,
    };
  } catch (err: any) {
    // Fail-safe catch to ensure push failures NEVER break caller transaction
    return {
      success: false,
      status: "FAILED",
      deliveredCount: 0,
      invalidTokensRemoved: 0,
      reason: err?.message || "UNKNOWN_PUSH_ERROR",
    };
  }
}
