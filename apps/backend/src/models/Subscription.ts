import { Schema, model } from "mongoose";

// ─── Service Plan (Catalogue of recurring subscriptions) ──────────────────────

const servicePlanSchema = new Schema(
  {
    serviceId: { type: String, required: true, index: true },
    name: { type: String, required: true, trim: true },
    description: { type: String, required: true, trim: true },
    billingFrequency: {
      type: String,
      enum: ["DAILY", "WEEKLY", "MONTHLY", "QUARTERLY"],
      required: true,
      index: true,
    },
    totalVisits: { type: Number, required: true, min: 1 },
    visitDurationMinutes: { type: Number, required: true, default: 60 },
    pricePaise: { type: Number, required: true, min: 0 },
    savingsPercent: { type: Number, default: 0 },
    includedTasks: { type: [String], default: [] },
    preferredTimeSlots: { type: [String], default: ["08:00 AM", "12:00 PM", "04:00 PM"] },
    serviceAreaIds: { type: [String], default: [] }, // empty = all active areas
    isActive: { type: Boolean, default: true, index: true },
    sortOrder: { type: Number, default: 0 },
  },
  { timestamps: true }
);

servicePlanSchema.index({ serviceId: 1, isActive: 1 });
export const ServicePlan = model("ServicePlan", servicePlanSchema);

// ─── Customer Subscription Instance ───────────────────────────────────────────

const subscriptionSchema = new Schema(
  {
    userId: { type: String, required: true, index: true },
    planId: { type: Schema.Types.ObjectId, ref: "ServicePlan", required: true, index: true },
    planName: { type: String, required: true },
    serviceId: { type: String, required: true },
    address: {
      flatOrHouse: { type: String, required: true },
      societyOrBuilding: { type: String, default: "" },
      streetAddress: { type: String, default: "" },
      locality: { type: String, required: true },
      city: { type: String, required: true },
      state: { type: String, required: true },
      pinCode: { type: String, required: true },
      landmark: { type: String, default: "" },
      gateInstructions: { type: String, default: "" },
    },
    serviceAreaId: { type: String, required: true, index: true },
    status: {
      type: String,
      enum: ["PENDING", "ACTIVE", "PAUSED", "CANCELLED", "COMPLETED"],
      default: "PENDING",
      index: true,
    },
    startDate: { type: String, required: true }, // "YYYY-MM-DD"
    endDate: { type: String, required: true },   // "YYYY-MM-DD"
    preferredSlot: { type: String, required: true }, // e.g. "09:00 AM"
    visitsTotal: { type: Number, required: true, min: 1 },
    visitsCompleted: { type: Number, default: 0, min: 0 },
    pricePaise: { type: Number, required: true, min: 0 },
    paymentStatus: {
      type: String,
      enum: ["PENDING", "PAID", "WAIVED", "FAILED"],
      default: "PENDING",
    },
    paymentId: { type: String, default: null },
    preferredGender: {
      type: String,
      enum: ["ANY", "FEMALE", "MALE"],
      default: "ANY",
    },
    cookPersons: { type: Number, default: null },
    assignedPartner: {
      partnerUid: { type: String, default: null },
      name: { type: String, default: null },
      phone: { type: String, default: null },
      gender: { type: String, default: null },
      rating: { type: Number, default: null },
      reviewCount: { type: Number, default: 0 },
      experienceYears: { type: Number, default: 0 },
      completedBookings: { type: Number, default: 0 },
      hourlyRatePaise: { type: Number, default: 14900 },
      monthlyRatePaise: { type: Number, default: 349900 },
      bio: { type: String, default: "" },
    },
    cancelledAt: { type: Date, default: null },
    cancellationReason: { type: String, default: null },
    pausedAt: { type: Date, default: null },
    resumedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

subscriptionSchema.index({ userId: 1, status: 1 });
export const Subscription = model("Subscription", subscriptionSchema);

// ─── Scheduled Visit (Each occurrence of recurring plan) ──────────────────────

const scheduledVisitSchema = new Schema(
  {
    subscriptionId: { type: Schema.Types.ObjectId, ref: "Subscription", required: true, index: true },
    userId: { type: String, required: true, index: true },
    visitNumber: { type: Number, required: true },
    date: { type: String, required: true, index: true }, // "YYYY-MM-DD"
    timeWindow: { type: String, required: true },
    assignedPartner: {
      partnerUid: { type: String, default: null },
      name: { type: String, default: null },
      phone: { type: String, default: null },
      rating: { type: Number, default: null },
    },
    status: {
      type: String,
      // PAUSED: held while the parent subscription is paused (services/subscription-lifecycle.ts).
      enum: ["SCHEDULED", "ASSIGNED", "PAUSED", "COMPLETED", "SKIPPED", "CANCELLED"],
      default: "SCHEDULED",
      index: true,
    },
    /** Status to restore on resume; set only while status is PAUSED. */
    pausedFromStatus: { type: String, enum: ["SCHEDULED", "ASSIGNED", null], default: null },
    bookingId: { type: String, default: null },
    partnerId: { type: String, default: null },
    completedAt: { type: Date, default: null },
    notes: { type: String, default: "" },
  },
  { timestamps: true }
);

scheduledVisitSchema.index({ subscriptionId: 1, date: 1 });
export const ScheduledVisit = model("ScheduledVisit", scheduledVisitSchema);
