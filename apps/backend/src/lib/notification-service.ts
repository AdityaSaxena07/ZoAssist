import { Notification, type INotification } from "../models/Notification.js";
import { connectMongo } from "./mongodb.js";
import { sendPushNotification } from "./push-delivery.js";
import { getNotificationOverride } from "../services/platform-settings.js";
import type { InAppNotificationType } from "@zoassist/shared";

export interface LifecycleNotificationParams {
  type: InAppNotificationType;
  recipientUid: string;
  bookingId?: string | undefined;
  serviceName?: string | undefined;
  partnerName?: string | undefined;
  startOtp?: string | undefined;
  amount?: number | undefined;
  customTitle?: string | undefined;
  customBody?: string | undefined;
  data?: Record<string, unknown> | undefined;
  idSuffix?: string | undefined;
}

export function buildNotificationContent(params: LifecycleNotificationParams): {
  id: string;
  title: string;
  body: string;
} {
  const { type, bookingId, serviceName, partnerName, startOtp, amount, customTitle, customBody, idSuffix } = params;
  const suffix = idSuffix ? `-${idSuffix}` : "";
  const deterministicId = bookingId ? `NOTIF-${type}-${bookingId}${suffix}` : `NOTIF-${type}-${Date.now()}`;

  if (customTitle && customBody) {
    return { id: deterministicId, title: customTitle, body: customBody };
  }

  switch (type) {
    case "BOOKING_CONFIRMED":
      return {
        id: deterministicId,
        title: customTitle || "Booking Confirmed",
        body: customBody || `Your booking ZA-${bookingId} for ${serviceName || "service"} is confirmed.`,
      };
    case "PARTNER_ASSIGNED":
      return {
        id: deterministicId,
        title: customTitle || "Professional Assigned",
        body: customBody || `${partnerName || "A service professional"} has been assigned to your booking ZA-${bookingId}.`,
      };
    case "PARTNER_EN_ROUTE":
      return {
        id: deterministicId,
        title: customTitle || "Partner En Route",
        body: customBody || `${partnerName || "Your service professional"} is on the way to your location.`,
      };
    case "PARTNER_ARRIVED":
      return {
        id: deterministicId,
        title: customTitle || "Partner Arrived",
        body:
          customBody ||
          (startOtp
            ? `Your service partner has arrived. Share OTP ${startOtp} to begin.`
            : `Your service partner has arrived at your doorstep.`),
      };
    case "JOB_STARTED":
      return {
        id: deterministicId,
        title: customTitle || "Service In Progress",
        body: customBody || `Your service for booking ZA-${bookingId} is now in progress.`,
      };
    case "JOB_COMPLETED":
      return {
        id: deterministicId,
        title: customTitle || "Service Completed",
        body: customBody || `Your service for booking ZA-${bookingId} has been successfully completed.`,
      };
    case "BOOKING_CANCELLED":
      return {
        id: deterministicId,
        title: customTitle || "Booking Cancelled",
        body: customBody || `Your booking ZA-${bookingId} has been cancelled.`,
      };
    case "REFUND_PROCESSED":
      return {
        id: deterministicId,
        title: customTitle || "Refund Processed",
        body:
          customBody ||
          (typeof amount === "number"
            ? `A refund of ₹${(amount / 100).toFixed(0)} has been processed for booking ZA-${bookingId}.`
            : `Your refund for booking ZA-${bookingId} has been processed.`),
      };
    case "SAFETY_ALERT":
      return {
        id: deterministicId,
        title: customTitle || "Safety Incident Update",
        body: customBody || `An update has been logged for your safety incident.`,
      };
    default:
      return {
        id: deterministicId,
        title: customTitle || "Notification",
        body: customBody || "You have a new update regarding your booking.",
      };
  }
}

/**
 * Dispatches a lifecycle notification:
 * 1. Idempotently creates an in-app notification document in MongoDB via upsert.
 * 2. Asynchronously attempts push notification delivery honoring preferences.
 * 3. Never throws to ensure booking transactions and business operations are never interrupted.
 */
export async function dispatchLifecycleNotification(
  params: LifecycleNotificationParams,
): Promise<INotification | null> {
  try {
    await connectMongo();
    // Operator copy overrides (admin Settings → Notifications); an explicit custom text wins.
    const override = await getNotificationOverride(params.type, {
      bookingId: params.bookingId,
      serviceName: params.serviceName,
      partnerName: params.partnerName,
    });
    const { id, title, body } = buildNotificationContent({
      ...params,
      customTitle: params.customTitle ?? override.title ?? undefined,
      customBody: params.customBody ?? override.body ?? undefined,
    });

    const doc = {
      id,
      recipientUid: params.recipientUid,
      type: params.type,
      title,
      body,
      data: {
        ...(params.data || {}),
        bookingId: params.bookingId,
      },
      read: false,
    };

    // Atomic idempotency via upsert
    const notification = await Notification.findOneAndUpdate(
      { id },
      { $setOnInsert: doc },
      { upsert: true, returnDocument: "after" },
    );

    // Fire push delivery asynchronously; catch any errors so transaction is never interrupted
    sendPushNotification(params.recipientUid, {
      title,
      body,
      type: params.type,
      data: {
        bookingId: params.bookingId,
        notificationId: id,
        ...(params.data || {}),
      },
    }).catch(() => {
      // Swallowed intentionally to maintain non-blocking guarantee
    });

    return notification;
  } catch {
    // Non-blocking fail-safe: never throw or break caller transaction
    return null;
  }
}
