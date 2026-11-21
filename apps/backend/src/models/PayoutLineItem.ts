import { Schema, model } from "mongoose";

/**
 * One completed booking's inclusion in one worker payout (CDE-001).
 *
 * The UNIQUE index on bookingId is the durable, cross-instance claim that makes it impossible
 * for a booking to be paid out twice: payout generation inserts line items first, and only the
 * bookings it successfully claimed go into the payout. Amounts are frozen at claim time.
 */
const payoutLineItemSchema = new Schema(
  {
    bookingId: { type: String, required: true, unique: true, index: true },
    payoutId: { type: String, required: true, index: true },
    partnerUid: { type: String, required: true, index: true },
    baseFarePaise: { type: Number, required: true, min: 0 },
    extensionsFarePaise: { type: Number, required: true, min: 0 },
    incentivesPaise: { type: Number, required: true, min: 0 },
    deductionsPaise: { type: Number, required: true, min: 0 },
    netEarningsPaise: { type: Number, required: true, min: 0 },
    completedAt: { type: Date, default: null },
    /** "generated" = claimed by payout generation; "legacy" = backfilled from an older payout's bookingIds. */
    source: { type: String, enum: ["generated", "legacy"], default: "generated" },
  },
  { timestamps: true },
);

payoutLineItemSchema.index({ partnerUid: 1, payoutId: 1 });

export const PayoutLineItem = model("PayoutLineItem", payoutLineItemSchema);
