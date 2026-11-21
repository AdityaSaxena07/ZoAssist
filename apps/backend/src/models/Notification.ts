import { Schema, model, type Document } from "mongoose";

export interface INotification extends Document {
  id: string;
  recipientUid: string;
  type:
    | "BOOKING_CONFIRMED"
    | "PARTNER_EN_ROUTE"
    | "PARTNER_ARRIVED"
    | "JOB_STARTED"
    | "JOB_COMPLETED"
    | "BOOKING_CANCELLED"
    | "REFUND_PROCESSED"
    | "SAFETY_ALERT"
    | "SYSTEM_ANNOUNCEMENT";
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
    recipientUid: { type: String, required: true, index: true },
    type: {
      type: String,
      required: true,
      enum: [
        "BOOKING_CONFIRMED",
        "PARTNER_EN_ROUTE",
        "PARTNER_ARRIVED",
        "JOB_STARTED",
        "JOB_COMPLETED",
        "BOOKING_CANCELLED",
        "REFUND_PROCESSED",
        "SAFETY_ALERT",
        "SYSTEM_ANNOUNCEMENT",
      ],
      default: "SYSTEM_ANNOUNCEMENT",
    },
    title: { type: String, required: true, trim: true },
    body: { type: String, required: true, trim: true },
    data: { type: Schema.Types.Mixed, default: {} },
    read: { type: Boolean, default: false, index: true },
  },
  { timestamps: true },
);

notificationSchema.index({ recipientUid: 1, createdAt: -1 });

export const Notification = model<INotification>("Notification", notificationSchema);
