import { Schema, model } from "mongoose";

const bookingItemSchema = new Schema(
  {
    serviceId: { type: String, required: true },
    serviceName: { type: String, required: true },
    taskOptionId: { type: String, required: true },
    taskOptionName: { type: String, required: true },
    qty: { type: Number, required: true, min: 1 },
    unitPaise: { type: Number, required: true, min: 0 },
    totalPaise: { type: Number, required: true, min: 0 },
    addOns: [{ id: String, name: String, unitPaise: Number }],
  },
  { _id: false },
);

const savedAddressSchema = new Schema(
  {
    label: { type: String, required: true },
    flatOrHouse: { type: String, required: true, trim: true },
    societyOrBuilding: { type: String, default: "", trim: true },
    locality: { type: String, required: true, trim: true },
    city: { type: String, required: true, trim: true },
    state: { type: String, required: true, trim: true },
    pinCode: { type: String, required: true, trim: true },
    landmark: { type: String, default: "", trim: true },
    latitude: { type: Number, required: true },
    longitude: { type: Number, required: true },
    serviceInstructions: { type: String, default: "", trim: true },
    contactName: { type: String, default: "", trim: true },
    contactPhone: { type: String, default: "", trim: true },
    bookingFor: { type: String, enum: ["SELF", "SOMEONE_ELSE"], default: "SELF" },
  },
  { _id: false },
);

const bookingExtensionSchema = new Schema(
  {
    extensionId: { type: String, required: true },
    durationMinutes: { type: Number, required: true, enum: [15, 30, 45, 60] },
    additionalPaise: { type: Number, required: true, min: 0 },
    serviceFeePaise: { type: Number, default: 0, min: 0 },
    totalAdditionalPaise: { type: Number, required: true, min: 0 },
    previousWindowEnd: { type: String, required: true },
    newWindowEnd: { type: String, required: true },
    requestedBy: { type: String, enum: ["CUSTOMER", "PARTNER", "ADMIN"], default: "CUSTOMER" },
    status: { type: String, enum: ["PENDING", "APPROVED", "COMPLETED", "REJECTED"], default: "APPROVED" },
    reason: { type: String, default: "" },
    paymentStatus: { type: String, enum: ["PENDING", "PAID", "WAIVED"], default: "PENDING" },
    razorpayOrderId: { type: String, default: null },
    approvedAt: { type: Date, default: null },
    rejectedAt: { type: Date, default: null },
    rejectionReason: { type: String, default: null },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: false },
);

const cancellationDetailsSchema = new Schema(
  {
    cancelledAt: { type: Date, default: null },
    cancelledBy: { type: String, default: null },
    cancellationTier: { type: String, enum: ["TIER_1", "TIER_2", "TIER_3", "TIER_4", "WAIVED"], default: null },
    cancellationFeePaise: { type: Number, default: 0, min: 0 },
    refundAmountPaise: { type: Number, default: 0, min: 0 },
    refundId: { type: String, default: null },
    refundStatus: { type: String, enum: ["NONE", "PROCESSING", "COMPLETED", "FAILED"], default: "NONE" },
    reason: { type: String, default: "" },
    creditNoteNumber: { type: String, default: null },
  },
  { _id: false },
);

const bookingSchema = new Schema(
  {
    bookingId: { type: String, required: true, unique: true, index: true },
    customerUid: { type: String, required: true, index: true },
    serviceAreaId: { type: String, required: true, index: true },
    items: { type: [bookingItemSchema], required: true, default: [] },
    address: { type: savedAddressSchema, required: true },
    location: {
      type: { type: String, enum: ["Point"], required: true },
      coordinates: { type: [Number], required: true },
    },
    scheduledDate: { type: String, required: true }, // "YYYY-MM-DD"
    scheduledWindowStart: { type: String, required: true }, // "HH:MM"
    scheduledWindowEnd: { type: String, required: true }, // "HH:MM"
    originalScheduledWindowEnd: { type: String, default: null }, // Initial window end prior to extensions
    totalExtensionMinutes: { type: Number, default: 0, min: 0 },
    extensions: { type: [bookingExtensionSchema], default: [] },
    availabilitySlotId: { type: String, required: true, index: true },
    subtotalPaise: { type: Number, required: true, min: 0 },
    discountPaise: { type: Number, required: true, min: 0, default: 0 },
    serviceFeePaise: { type: Number, required: true, min: 0 },
    totalPaise: { type: Number, required: true, min: 0 },
    currency: { type: String, enum: ["INR"], default: "INR" },
    status: {
      type: String,
      enum: [
        "PENDING_PAYMENT",
        "CONFIRMED",
        "PARTNER_ASSIGNED",
        "PARTNER_EN_ROUTE",
        "PARTNER_ARRIVED",
        "IN_PROGRESS",
        "COMPLETED",
        "CANCELLED",
        "ASSIGNMENT_FAILED",
        "REFUND_PENDING",
        "REFUNDED",
      ],
      default: "PENDING_PAYMENT",
      index: true,
    },
    paymentStatus: {
      type: String,
      enum: ["PENDING", "PAID", "PASS_COVERED", "WAIVED", "REFUNDED", "FAILED"],
      default: "PENDING",
      index: true,
    },
    paymentId: { type: String, default: null, index: true },
    isTestBooking: { type: Boolean, default: false, index: true },
    amountPaidPaise: { type: Number, default: 0, min: 0 },
    passAmountRedeemedPaise: { type: Number, default: 0, min: 0 },
    waivedAmountPaise: { type: Number, default: 0, min: 0 },
    assignedPartner: {
      partnerUid: { type: String, default: null },
      name: { type: String, default: null },
      phone: { type: String, default: null },
      rating: { type: Number, default: null },
      avatarUrl: { type: String, default: null },
      verificationStatus: { type: String, default: "VERIFIED" },
    },
    startOtp: { type: String, default: null },
    endOtp: { type: String, default: null },
    startOtpAttempts: { type: Number, default: 0 },
    endOtpAttempts: { type: Number, default: 0 },
    startedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    partnerLocation: {
      latitude: { type: Number, default: null },
      longitude: { type: Number, default: null },
      bearing: { type: Number, default: null },
      speedKmph: { type: Number, default: null },
      updatedAt: { type: Date, default: null },
    },
    estimatedArrivalMinutes: { type: Number, default: null },
    quoteId: { type: String, required: true, unique: true, index: true },
    couponCode: { type: String, default: null, index: true },
    poolCommitmentId: { type: String, default: null, index: true },
    appliedPool: { type: Schema.Types.Mixed, default: null },
    appliedUserPassId: { type: String, default: null, index: true },
    passDiscountPaise: { type: Number, default: 0 },
    isPassRestored: { type: Boolean, default: false },
    specialInstructions: { type: String, default: "", trim: true, maxlength: 500 },
    idempotencyKey: { type: String, default: null },
    bookingType: { type: String, enum: ["INSTANT", "SCHEDULED"], default: "SCHEDULED", index: true },
    isInstant: { type: Boolean, default: false, index: true },
    rescheduledAt: { type: Date, default: null },
    rescheduleCount: { type: Number, default: 0 },
    societyPassId: { type: String, default: null, index: true },
    isGatedSociety: { type: Boolean, default: false, index: true },
    invoiceNumber: { type: String, default: null, index: true },
    // Ephemeral Location Governance — Aggregated Travel Metrics (Master Spec 21.2 / ZA-PRI-004)
    travelMetrics: {
      totalDistanceKm: { type: Number, default: null },
      travelDurationMinutes: { type: Number, default: null },
      averageSpeedKmph: { type: Number, default: null },
      finalizedAt: { type: Date, default: null },
    },
    // Cancellation Windows and Tiered Refund Policy (Master Spec Part 18.7)
    cancellationDetails: { type: cancellationDetailsSchema, default: null },
  },

  { timestamps: true },
);

bookingSchema.index({ location: "2dsphere" });
bookingSchema.index({ customerUid: 1, createdAt: -1 });
bookingSchema.index({ status: 1, createdAt: -1 });
bookingSchema.index({ "assignedPartner.partnerUid": 1, status: 1 });
bookingSchema.index({ serviceAreaId: 1, scheduledDate: 1, status: 1 });
bookingSchema.index(
  { customerUid: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: "string" } } },
);

export const Booking = model("Booking", bookingSchema);
