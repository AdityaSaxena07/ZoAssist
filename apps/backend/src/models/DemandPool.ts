import { Schema, model } from "mongoose";

const poolTierSchema = new Schema(
  {
    minParticipants: { type: Number, required: true, min: 1 },
    maxParticipants: { type: Number, default: null },
    unitPaise: { type: Number, required: true, min: 0 },
    discountPercent: { type: Number, default: 0, min: 0, max: 100 },
    label: { type: String, required: true, trim: true },
  },
  { _id: false },
);

const demandPoolSchema = new Schema(
  {
    poolId: { type: String, required: true, unique: true, uppercase: true, trim: true, index: true },
    title: { type: String, required: true, trim: true },
    description: { type: String, required: true, trim: true },
    serviceId: { type: String, required: true, index: true },
    serviceName: { type: String, required: true, trim: true },
    taskOptionId: { type: String, default: null },
    taskOptionName: { type: String, default: null },
    baseUnitPaise: { type: Number, required: true, min: 0 },
    targetType: {
      type: String,
      enum: ["SOCIETY", "LOCALITY", "ZONE", "CITY"],
      required: true,
      index: true,
    },
    targetValue: { type: String, required: true, trim: true, index: true },
    targetLocality: { type: String, default: "", trim: true },
    targetCity: { type: String, default: "", trim: true },
    serviceAreaId: { type: String, required: true, index: true },
    location: {
      type: { type: String, enum: ["Point"], default: "Point" },
      coordinates: { type: [Number], default: [77.503, 28.474] },
    },
    radiusKm: { type: Number, default: 2.5 },
    tiers: { type: [poolTierSchema], required: true, default: [] },
    currentParticipants: { type: Number, default: 0, min: 0 },
    maxCapacity: { type: Number, required: true, min: 1 },
    prioritySlotFeePaise: { type: Number, default: 19900, min: 0 }, // ₹199 default
    serviceWindowStart: { type: String, required: true }, // "YYYY-MM-DD"
    serviceWindowEnd: { type: String, required: true }, // "YYYY-MM-DD"
    commitmentDeadline: { type: Date, required: true, index: true },
    status: {
      type: String,
      enum: ["UPCOMING", "ACTIVE", "LOCKED", "COMPLETED", "CANCELLED"],
      default: "ACTIVE",
      index: true,
    },
    imageUrl: { type: String, default: null },
    tags: { type: [String], default: [] },
  },
  { timestamps: true },
);

demandPoolSchema.index({ status: 1, serviceAreaId: 1, commitmentDeadline: 1 });
demandPoolSchema.index({ location: "2dsphere" });
demandPoolSchema.index({ targetValue: "text", title: "text", description: "text" });

export const DemandPool = model("DemandPool", demandPoolSchema);

const poolCommitmentSchema = new Schema(
  {
    poolId: { type: String, required: true, uppercase: true, index: true },
    customerUid: { type: String, required: true, index: true },
    customerName: { type: String, required: true, trim: true },
    customerPhone: { type: String, required: true, trim: true },
    address: { type: Schema.Types.Mixed, required: true },
    isPrioritySlot: { type: Boolean, default: false },
    preferredTimeSlot: { type: String, default: null },
    committedTierIndex: { type: Number, default: 0 },
    committedPricePaise: { type: Number, required: true, min: 0 },
    currentPricePaise: { type: Number, required: true, min: 0 },
    finalPricePaise: { type: Number, default: null },
    rebatePaise: { type: Number, default: 0, min: 0 },
    status: {
      type: String,
      enum: ["COMMITTED", "CONFIRMED", "WAITLISTED", "FULFILLED", "CANCELLED"],
      default: "COMMITTED",
      index: true,
    },
    bookingId: { type: String, default: null, index: true },
    joinedAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

poolCommitmentSchema.index({ poolId: 1, customerUid: 1 });
poolCommitmentSchema.index({ poolId: 1, status: 1 });

export const PoolCommitment = model("PoolCommitment", poolCommitmentSchema);
