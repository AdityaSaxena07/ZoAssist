import { Schema, model, type Document } from "mongoose";

export interface IPayment extends Document {
  bookingId: string;
  customerUid: string;
  provider: "razorpay";
  providerOrderId?: string | null;
  providerPaymentId?: string | null;
  gatewayPaymentId?: string | null;
  method?: string | null;
  amountPaise: number;
  currency: "INR";
  status: "ORDER_CREATED" | "AUTHORIZED" | "CAPTURED" | "FAILED" | "REFUNDED";
  refundStatus: "NONE" | "REQUESTED" | "PROCESSING" | "COMPLETED" | "FAILED";
  eventIds: string[];
  refundId?: string | null;
  refundAmountPaise: number;
  refundReason?: string | null;
  /** Booking status before a refund claim moved it to REFUND_PENDING; restored if the refund fails (CDE-012). */
  refundPriorBookingStatus?: string | null;
  refundedAt?: Date | null;
  isOrphanReconciled: boolean;
  reconciledAt?: Date | null;
  reconciliationNotes?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const paymentSchema = new Schema<IPayment>(
  {
    bookingId: { type: String, required: true, unique: true, index: true },
    customerUid: { type: String, required: true, index: true },
    provider: { type: String, enum: ["razorpay"], default: "razorpay" },
    providerOrderId: { type: String, unique: true, sparse: true, index: true },
    providerPaymentId: { type: String, unique: true, sparse: true, index: true },
    gatewayPaymentId: { type: String, default: null, index: true },
    method: { type: String, default: null },
    amountPaise: { type: Number, required: true, min: 0 },
    currency: { type: String, enum: ["INR"], default: "INR" },
    status: {
      type: String,
      enum: ["ORDER_CREATED", "AUTHORIZED", "CAPTURED", "FAILED", "REFUNDED"],
      default: "ORDER_CREATED",
      index: true,
    },
    refundStatus: {
      type: String,
      enum: ["NONE", "REQUESTED", "PROCESSING", "COMPLETED", "FAILED"],
      default: "NONE",
      index: true,
    },
    eventIds: { type: [String], default: [] }, // for idempotency — processed webhook event IDs
    refundId: { type: String, default: null, index: true },
    refundAmountPaise: { type: Number, default: 0 },
    refundReason: { type: String, default: null },
    refundPriorBookingStatus: { type: String, default: null },
    refundedAt: { type: Date, default: null },
    isOrphanReconciled: { type: Boolean, default: false },
    reconciledAt: { type: Date, default: null },
    reconciliationNotes: { type: String, default: null },
  },
  { timestamps: true },
);

paymentSchema.index({ createdAt: -1, status: 1 });

export const Payment = model<IPayment>("Payment", paymentSchema);
