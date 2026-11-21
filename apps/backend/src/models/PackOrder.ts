import { Schema, model } from "mongoose";

/**
 * A gateway order for one visit-pack purchase (TSK-PAYMENT-WORKER-UX-001, P0 follow-up).
 * Binds the Razorpay order to one customer, one pack and the server price, and is consumed exactly
 * once (CREATED → PAID) so a payment can never activate a second pass or a different pack.
 */
const packOrderSchema = new Schema(
  {
    packOrderId: { type: String, required: true, unique: true, index: true },
    customerUid: { type: String, required: true, index: true },
    packId: { type: String, required: true },
    amountPaise: { type: Number, required: true, min: 100 },
    currency: { type: String, enum: ["INR"], default: "INR" },
    providerOrderId: { type: String, required: true, unique: true, index: true },
    providerPaymentId: { type: String, unique: true, sparse: true },
    status: { type: String, enum: ["CREATED", "PAID"], default: "CREATED", index: true },
    userPassId: { type: String, default: null },
    mode: { type: String, enum: ["test", "live"], required: true },
  },
  { timestamps: true },
);

packOrderSchema.index({ customerUid: 1, packId: 1, status: 1, createdAt: -1 });

export const PackOrder = model("PackOrder", packOrderSchema);
