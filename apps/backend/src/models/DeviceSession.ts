import { Schema, model, type Document } from "mongoose";

export interface IDeviceSession extends Document {
  sessionId: string;
  userId: string;
  phone: string;
  deviceId: string;
  platform: "android" | "ios" | "web" | "unknown";
  deviceModel: string;
  appVersion: string;
  ipAddress: string;
  userAgent: string;
  isActive: boolean;
  lastActiveAt: Date;
  expiresAt: Date;
  revokedAt?: Date | null;
  revocationReason?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const deviceSessionSchema = new Schema<IDeviceSession>(
  {
    sessionId: { type: String, required: true, unique: true, index: true },
    userId: { type: String, required: true, index: true },
    phone: { type: String, required: true, index: true },
    deviceId: { type: String, required: true, index: true },
    platform: {
      type: String,
      enum: ["android", "ios", "web", "unknown"],
      default: "unknown",
    },
    deviceModel: { type: String, default: "Unknown Device", trim: true },
    appVersion: { type: String, default: "1.0.0", trim: true },
    ipAddress: { type: String, default: "unknown" },
    userAgent: { type: String, default: "" },
    isActive: { type: Boolean, default: true, index: true },
    lastActiveAt: { type: Date, default: Date.now },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
    revocationReason: {
      type: String,
      enum: [
        "USER_LOGOUT",
        "USER_REMOTE_LOGOUT",
        "LOGOUT_ALL_DEVICES",
        "SESSION_REVOKED_BATCH",
        "CONCURRENT_DEVICE_LIMIT",
        "ADMIN_FORCE_REVOKE",
        "SESSION_EXPIRED",
        null,
      ],
      default: null,
    },
  },
  { timestamps: true }
);

deviceSessionSchema.index({ userId: 1, isActive: 1 });
deviceSessionSchema.index({ deviceId: 1, isActive: 1 });
deviceSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 }); // MongoDB TTL cleanup

export const DeviceSession = model<IDeviceSession>("DeviceSession", deviceSessionSchema);
