import { Schema, model } from "mongoose";

const otpSessionSchema = new Schema(
  {
    phone: { type: String, required: true, index: true },
    hashedOtp: { type: String, required: true },
    salt: { type: String, required: true },
    expiresAt: { type: Date, required: true, index: { expires: 0 } }, // Auto-delete on expiration
    attempts: { type: Number, default: 0, min: 0 },
    lastRequestedAt: { type: Date, default: Date.now },
    requestCountHour: { type: Number, default: 1 },
    ip: { type: String, default: null },
  },
  { timestamps: true },
);

otpSessionSchema.index({ phone: 1, createdAt: -1 });

export const OtpSession = model("OtpSession", otpSessionSchema);
