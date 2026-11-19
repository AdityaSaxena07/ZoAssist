import { Schema, model } from "mongoose";

const serviceCategorySchema = new Schema(
  {
    slug: { type: String, required: true, unique: true, index: true },
    displayName: { type: String, required: true, trim: true },
    imageUrl: { type: String, default: null },
    isActive: { type: Boolean, default: true, index: true },
    sortOrder: { type: Number, default: 0 },
    icon: { type: String, default: "🧹" },
    bg: { type: String, default: "#E6F5F4" },
  },
  { timestamps: true },
);

export const ServiceCategory = model("ServiceCategory", serviceCategorySchema);

// ─── TaskOption ────────────────────────────────────────────────────────────────

const taskOptionSchema = new Schema(
  {
    serviceId: { type: String, required: true, index: true },
    name: { type: String, required: true, trim: true },
    description: { type: String, default: "", trim: true },
    unitPaise: { type: Number, required: true, min: 0 },
    optionType: { type: String, enum: ["size", "quantity", "boolean"], required: true },
    minQty: { type: Number, default: 1, min: 1 },
    maxQty: { type: Number, default: 1 },
    durationMinutes: { type: Number, default: 60 },
    isActive: { type: Boolean, default: true, index: true },
    sortOrder: { type: Number, default: 0 },
  },
  { timestamps: true },
);

export const TaskOption = model("TaskOption", taskOptionSchema);

// ─── AddOn ─────────────────────────────────────────────────────────────────────

const addOnSchema = new Schema(
  {
    serviceId: { type: String, required: true, index: true },
    name: { type: String, required: true, trim: true },
    description: { type: String, default: "", trim: true },
    unitPaise: { type: Number, required: true, min: 0 },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true },
);

export const AddOn = model("AddOn", addOnSchema);

// ─── ServiceDefinition ─────────────────────────────────────────────────────────

const serviceDefinitionSchema = new Schema(
  {
    slug: { type: String, required: true, unique: true, index: true },
    categoryId: { type: String, required: true, index: true },
    name: { type: String, required: true, trim: true },
    description: { type: String, default: "", trim: true },
    inclusions: { type: [String], default: [] },
    exclusions: { type: [String], default: [] },
    imageUrl: { type: String, default: null },
    pricingModel: {
      type: String,
      enum: ["FIXED_TASK", "HOURLY", "QUANTITY_UNIT", "HYBRID"],
      default: "FIXED_TASK",
      index: true,
    },
    unitLabel: { type: String, default: "task" },
    badgeEmoji: { type: String, default: "✨" },
    scope: { type: String, default: "" },
    minUnits: { type: Number, default: 1 },
    billingIncrementMinutes: { type: Number, default: 60 },
    baseFeePaise: { type: Number, default: 0 },
    isActive: { type: Boolean, default: false, index: true },
    isDraftOnly: { type: Boolean, default: true, index: true }, // must be manually activated
    operationalStatus: {
      type: String,
      enum: ["DRAFT", "ACTIVE", "PAUSED", "UNAVAILABLE", "RETIRED"],
      default: "DRAFT",
      index: true,
    },
    isRetired: { type: Boolean, default: false, index: true },
    retiredAt: { type: Date, default: null },
    retiredReason: { type: String, default: null, trim: true },
    durationMinutes: { type: Number, default: 60 },
    supplyInfo: { type: String, default: "", trim: true },
    cancellationPolicy: { type: String, default: "", trim: true },
    sortOrder: { type: Number, default: 0 },
  },
  { timestamps: true },
);

export const ServiceDefinition = model("ServiceDefinition", serviceDefinitionSchema);

// ─── Bundle ────────────────────────────────────────────────────────────────────

const bundleSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    description: { type: String, default: "", trim: true },
    serviceIds: { type: [String], default: [] },
    discountPaise: { type: Number, required: true, min: 0 },
    minOrderPaise: { type: Number, default: 0, min: 0 },
    pricePaise: { type: Number, default: 0 },
    originalPricePaise: { type: Number, default: 0 },
    badgeText: { type: String, default: "" },
    isActive: { type: Boolean, default: false, index: true },
  },
  { timestamps: true },
);

export const Bundle = model("Bundle", bundleSchema);

// ─── AvailabilitySlot ─────────────────────────────────────────────────────────

const availabilitySlotSchema = new Schema(
  {
    serviceAreaId: { type: String, required: true, index: true },
    date: { type: String, required: true, index: true }, // "YYYY-MM-DD"
    windowStart: { type: String, required: true }, // "HH:MM"
    windowEnd: { type: String, required: true },
    capacity: { type: Number, required: true, min: 1 },
    bookedCount: { type: Number, default: 0, min: 0 },
    isActive: { type: Boolean, default: true, index: true },
  },
  { timestamps: true },
);

availabilitySlotSchema.index({ serviceAreaId: 1, date: 1, isActive: 1 });

export const AvailabilitySlot = model("AvailabilitySlot", availabilitySlotSchema);
