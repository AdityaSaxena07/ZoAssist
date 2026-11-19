import { Schema, model, type Document } from "mongoose";

export type PayoutStatus = "PENDING" | "PROCESSING" | "PAID" | "FAILED";

export interface IPartnerPayout extends Document {
  payoutId: string;
  partnerUid: string;
  periodStart: Date;
  periodEnd: Date;
  grossEarningsPaise: number;
  incentivesPaise: number;
  deductionsPaise: number;
  netPayoutPaise: number;
  completedJobsCount: number;
  bookingIds: string[];
  status: PayoutStatus;
  utr?: string | null;
  bankAccountMasked?: string | null;
  ifscCode?: string | null;
  paidAt?: Date | null;
  processedBy?: string | null;
  failureReason?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const partnerPayoutSchema = new Schema<IPartnerPayout>(
  {
    payoutId: { type: String, required: true, unique: true, index: true },
    partnerUid: { type: String, required: true, index: true },
    periodStart: { type: Date, required: true },
    periodEnd: { type: Date, required: true },
    grossEarningsPaise: { type: Number, required: true, min: 0 },
    incentivesPaise: { type: Number, default: 0, min: 0 },
    deductionsPaise: { type: Number, default: 0, min: 0 },
    netPayoutPaise: { type: Number, required: true, min: 0 },
    completedJobsCount: { type: Number, required: true, min: 0 },
    bookingIds: { type: [String], default: [] },
    status: {
      type: String,
      enum: ["PENDING", "PROCESSING", "PAID", "FAILED"],
      default: "PENDING",
      index: true,
    },
    utr: { type: String, default: null },
    bankAccountMasked: { type: String, default: null },
    ifscCode: { type: String, default: null },
    paidAt: { type: Date, default: null },
    processedBy: { type: String, default: null },
    failureReason: { type: String, default: null },
  },
  { timestamps: true }
);

partnerPayoutSchema.index({ partnerUid: 1, createdAt: -1 });
partnerPayoutSchema.index({ status: 1, createdAt: -1 });

export const PartnerPayout = model<IPartnerPayout>("PartnerPayout", partnerPayoutSchema);
