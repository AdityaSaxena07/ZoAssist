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
  },
  { timestamps: true },
);

export const Payment = model("Payment", paymentSchema);
