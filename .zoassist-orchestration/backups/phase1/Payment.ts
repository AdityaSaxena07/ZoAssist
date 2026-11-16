import { Schema, model } from "mongoose";

const paymentSchema = new Schema(
  {
    bookingId: { type: String, required: true, unique: true, index: true },
    customerUid: { type: String, required: true, index: true },
    provider: { type: String, enum: ["razorpay"], default: "razorpay" },
    providerOrderId: { type: String, unique: true, sparse: true, index: true },
    providerPaymentId: { type: String, unique: true, sparse: true, index: true },
    amountPaise: { type: Number, required: true, min: 0 },
    currency: { type: String, enum: ["INR"], default: "INR" },
    status: {
      type: String,
      enum: ["ORDER_CREATED", "AUTHORIZED", "CAPTURED", "FAILED", "REFUNDED"],
      default: "ORDER_CREATED",
      index: true,
    },
    eventIds: { type: [String], default: [] }, // for idempotency — processed webhook event IDs
    refundId: { type: String, default: null, index: true },
    refundAmountPaise: { type: Number, default: 0 },
    refundReason: { type: String, default: null },
    refundedAt: { type: Date, default: null },
    isOrphanReconciled: { type: Boolean, default: false },
    reconciledAt: { type: Date, default: null },
    reconciliationNotes: { type: String, default: null },
  },
  { timestamps: true },
);

paymentSchema.index({ createdAt: -1, status: 1 });

export const Payment = model("Payment", paymentSchema);
