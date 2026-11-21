import { Schema, model, type Document } from "mongoose";
import type { InAppNotificationType } from "@zoassist/shared";

export interface INotification extends Document {
  id: string;
  recipientUid: string;
  type: InAppNotificationType | "SYSTEM_ANNOUNCEMENT";
  title: string;
  body: string;
  data?: Record<string, unknown>;
  read: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const notificationSchema = new Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    recipientUid: { type: String, required: true },
    type: {
      type: String,
      required: true,
      enum: [
        "BOOKING_CONFIRMED",
        "PARTNER_ASSIGNED",
        "PARTNER_EN_ROUTE",
        "PARTNER_ARRIVED",
        "JOB_STARTED",
        "JOB_COMPLETED",
        "BOOKING_CANCELLED",
        "REFUND_PROCESSED",
        "SAFETY_ALERT",
        "PROMOTION",
        "SYSTEM",
        "SYSTEM_ANNOUNCEMENT",
      ],
      default: "SYSTEM",
    },
    title: { type: String, required: true, trim: true },
    body: { type: String, required: true, trim: true },
    data: { type: Schema.Types.Mixed, default: {} },
    read: { type: Boolean, default: false },
  },
  { timestamps: true },
);

notificationSchema.index({ recipientUid: 1, createdAt: -1 });
notificationSchema.index({ recipientUid: 1, read: 1 });

export const Notification = model<INotification>("Notification", notificationSchema);
