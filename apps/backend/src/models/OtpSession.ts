import { Schema, model } from "mongoose";

const otpSessionSchema = new Schema(
  {
    phone: { type: String, required: true, index: true },
    // Separates customer and partner challenges for the same phone (R10).
    // Records without a purpose predate the split and belong to the customer flow.
    purpose: { type: String, enum: ["CUSTOMER_LOGIN", "PARTNER_LOGIN"], default: "CUSTOMER_LOGIN" },
    hashedOtp: { type: String, required: true },
    salt: { type: String, required: true },
    expiresAt: { type: Date, required: true, index: { expires: 0 } }, // Auto-delete on expiration
    attempts: { type: Number, default: 0, min: 0 },
    lastRequestedAt: { type: Date, default: Date.now },
    requestCountHour: { type: Number, default: 1 },
    // Start of the rolling hourly request window counted by requestCountHour.
    windowStartedAt: { type: Date, default: Date.now },
    ip: { type: String, default: null },
  },
  { timestamps: true },
);

otpSessionSchema.index({ phone: 1, createdAt: -1 });
otpSessionSchema.index({ phone: 1, purpose: 1 });

export const OtpSession = model("OtpSession", otpSessionSchema);
