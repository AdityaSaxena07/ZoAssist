import { Schema, model } from "mongoose";

// ─── Multi-Visit Pack Definition (Catalogue of visit bundles / passes) ────────

const visitPackSchema = new Schema(
  {
    packId: { type: String, required: true, unique: true, index: true },
    name: { type: String, required: true, trim: true },
    description: { type: String, default: "", trim: true },
    serviceId: { type: String, required: true, default: "all", index: true },
    serviceAreaId: { type: String, default: "all", index: true },
    totalVisits: { type: Number, required: true, min: 1 },
    pricePaise: { type: Number, required: true, min: 0 },
    originalPricePaise: { type: Number, default: 0 },
    validityDays: { type: Number, required: true, default: 30, min: 1 },
    discountPercent: { type: Number, default: 0, min: 0, max: 100 },
    perks: { type: [String], default: [] },
    isActive: { type: Boolean, default: true, index: true },
    sortOrder: { type: Number, default: 0 },
  },
  { timestamps: true }
);

visitPackSchema.index({ serviceId: 1, isActive: 1 });
export const VisitPack = model("VisitPack", visitPackSchema);

// ─── Customer Purchased Pass Instance ─────────────────────────────────────────

const userPassSchema = new Schema(
  {
    userPassId: { type: String, required: true, unique: true, index: true },
    customerUid: { type: String, required: true, index: true },
    packId: { type: String, required: true, index: true },
    packName: { type: String, required: true },
    serviceId: { type: String, required: true, index: true },
    totalVisits: { type: Number, required: true, min: 1 },
    remainingVisits: { type: Number, required: true, min: 0 },
    pricePaidPaise: { type: Number, required: true, min: 0 },
    purchasedAt: { type: Date, default: Date.now },
    validUntil: { type: Date, required: true, index: true },
    status: {
      type: String,
      enum: ["ACTIVE", "EXHAUSTED", "EXPIRED", "CANCELLED"],
      default: "ACTIVE",
      index: true,
    },
    paymentId: { type: String, default: null },
    isTestPass: { type: Boolean, default: false },
    history: [
      {
        bookingId: { type: String, required: true },
        redeemedAt: { type: Date, default: Date.now },
        visitsDeducted: { type: Number, default: 1 },
      },
    ],
  },
  { timestamps: true }
);

userPassSchema.index({ customerUid: 1, status: 1 });
userPassSchema.index({ customerUid: 1, validUntil: 1 });

export const UserPass = model("UserPass", userPassSchema);
