import { Schema, model, type Document } from "mongoose";

export interface IPromotionalEligibilityHistory {
  previousDeviceId: string;
  newDeviceId: string;
  reassignedAt: Date;
  reassignedBy: string; // userId or adminId
  actorRole: "CUSTOMER" | "ADMIN" | "SUPPORT" | "SYSTEM";
  reason: string;
}

export interface IPromotionalDeviceEligibility extends Document {
  scope: "ACCOUNT" | "HOUSEHOLD" | "CAMPAIGN";
  scopeId: string; // userId (for ACCOUNT), householdId/phone (for HOUSEHOLD), or campaignId/code (for CAMPAIGN)
  campaignId?: string | null;
  designatedDeviceId: string;
  policy: "FIRST_ELIGIBLE_DEVICE" | "ACTIVITY_BASED";
  assignedAt: Date;
  lastReassignedAt?: Date | null;
  reassignmentCount: number;
  status: "ACTIVE" | "PENDING_APPROVAL" | "SUSPENDED";
  history: IPromotionalEligibilityHistory[];
  createdAt: Date;
  updatedAt: Date;
}

const historySchema = new Schema<IPromotionalEligibilityHistory>(
  {
    previousDeviceId: { type: String, required: true },
    newDeviceId: { type: String, required: true },
    reassignedAt: { type: Date, default: Date.now },
    reassignedBy: { type: String, required: true },
    actorRole: {
      type: String,
      enum: ["CUSTOMER", "ADMIN", "SUPPORT", "SYSTEM"],
      default: "CUSTOMER",
    },
    reason: { type: String, required: true, trim: true },
  },
  { _id: false },
);

const promotionalDeviceEligibilitySchema = new Schema<IPromotionalDeviceEligibility>(
  {
    scope: {
      type: String,
      enum: ["ACCOUNT", "HOUSEHOLD", "CAMPAIGN"],
      required: true,
      default: "ACCOUNT",
      index: true,
    },
    scopeId: { type: String, required: true, index: true },
    campaignId: { type: String, default: null, index: true },
    designatedDeviceId: { type: String, required: true, index: true },
    policy: {
      type: String,
      enum: ["FIRST_ELIGIBLE_DEVICE", "ACTIVITY_BASED"],
      default: "FIRST_ELIGIBLE_DEVICE",
    },
    assignedAt: { type: Date, default: Date.now },
    lastReassignedAt: { type: Date, default: null },
    reassignmentCount: { type: Number, default: 0, min: 0 },
    status: {
      type: String,
      enum: ["ACTIVE", "PENDING_APPROVAL", "SUSPENDED"],
      default: "ACTIVE",
      index: true,
    },
    history: { type: [historySchema], default: [] },
  },
  { timestamps: true },
);

// Compound index for fast and unique scope lookups
promotionalDeviceEligibilitySchema.index(
  { scope: 1, scopeId: 1, campaignId: 1 },
  { unique: true },
);

export const PromotionalDeviceEligibility = model<IPromotionalDeviceEligibility>(
  "PromotionalDeviceEligibility",
  promotionalDeviceEligibilitySchema,
);
