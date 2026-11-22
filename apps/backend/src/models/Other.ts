import { Schema, model } from "mongoose";

// Partner profile (verified service provider)
const partnerProfileSchema = new Schema(
  {
    uid: { type: String, required: true, unique: true, index: true },
    fullName: { type: String, required: true, trim: true },
    phone: { type: String, required: true, trim: true },
    primaryService: { type: String, required: true },
    gender: {
      type: String,
      enum: ["FEMALE", "MALE", "OTHER"],
      default: "FEMALE",
      index: true,
    },
    zones: { type: [String], default: [] },
    serviceAreaId: { type: String, default: null, index: true },
    verificationStatus: {
      type: String,
      enum: [
        "DRAFT",
        "SUBMITTED",
        "UNDER_REVIEW",
        "ADDITIONAL_INFO_REQUIRED",
        "APPROVED",
        "REJECTED",
        "SUSPENDED",
      ],
      default: "SUBMITTED",
      index: true,
    },
    submittedAt: { type: Date, default: Date.now },
    rating: { type: Number, default: null, min: 1, max: 5 },
    reviewCount: { type: Number, default: 0 },
    experienceYears: { type: Number, default: 0 },
    completedBookings: { type: Number, default: 0 },
    hourlyRatePaise: { type: Number, default: 14900 },
    monthlyRatePaise: { type: Number, default: 349900 },
    bio: { type: String, default: "" },
    skills: { type: [String], default: [] },
    location: {
      type: { type: String, enum: ["Point"], default: "Point" },
      coordinates: { type: [Number], default: [77.503, 28.474] },
    },
    locationUpdatedAt: { type: Date, default: Date.now, index: true },
    serviceRadiusKm: { type: Number, default: 15 },
    reviewerUid: { type: String },
    reviewedAt: { type: Date },
    reviewNote: { type: String },
    isOnline: { type: Boolean, default: true, index: true },
    dutyState: {
      type: String,
      enum: ["AVAILABLE", "BUSY", "OFFLINE"],
      default: "AVAILABLE",
      index: true,
    },
    activeAssignment: { type: String, default: null },
    availabilityStatus: {
      type: String,
      enum: ["ONLINE", "OFFLINE", "ON_DUTY", "ON_LEAVE"],
      default: "ONLINE",
      index: true,
    },
    lastOnlineAt: { type: Date, default: Date.now },
    // Development-only synthetic account created by seed/seed-demo-worker.ts. Shown as DEMO in
    // the worker app; enables the local demo OTP for its dedicated phone only (env-validator.ts).
    isDemoAccount: { type: Boolean, default: false, index: true },
  },
  { timestamps: true },
);

partnerProfileSchema.index({ location: "2dsphere" });
partnerProfileSchema.index({ verificationStatus: 1, isOnline: 1, dutyState: 1 });

export const PartnerProfile = model("PartnerProfile", partnerProfileSchema);

// Location session (real-time partner tracking with consent)
const locationSessionSchema = new Schema(
  {
    assignmentId: { type: String, required: true, unique: true, index: true },
    bookingId: { type: String, required: true, index: true },
    partnerUid: { type: String, required: true, index: true },
    consentedAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
    status: {
      type: String,
      enum: ["ACTIVE", "EXPIRED", "STOPPED"],
      default: "ACTIVE",
      index: true,
    },
    latestLocation: {
      type: { type: String, enum: ["Point"] },
      coordinates: { type: [Number] },
      recordedAt: Date,
      accuracyMetres: Number,
    },
  },
  { timestamps: true },
);

locationSessionSchema.index({ latestLocation: "2dsphere" });
locationSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const LocationSession = model("LocationSession", locationSessionSchema);

// Ephemeral Partner Location Breadcrumb (Master Spec 21.2 / ZA-PRI-004)
const partnerLocationBreadcrumbSchema = new Schema(
  {
    bookingId: { type: String, required: true, index: true },
    assignmentId: { type: String, required: true, index: true },
    partnerUid: { type: String, required: true, index: true },
    location: {
      type: { type: String, enum: ["Point"], default: "Point" },
      coordinates: { type: [Number], required: true }, // [longitude, latitude]
    },
    accuracyMetres: { type: Number, default: null },
    bearingDegrees: { type: Number, default: null },
    speedKmph: { type: Number, default: null },
    createdAt: { type: Date, default: Date.now },
  },
  { timestamps: false },
);

partnerLocationBreadcrumbSchema.index({ location: "2dsphere" });
// 24-Hour Purge Invariant (ZA-PRI-004): raw breadcrumbs expire and are purged by MongoDB after 24h
partnerLocationBreadcrumbSchema.index({ createdAt: 1 }, { expireAfterSeconds: 86400 });

export const PartnerLocationBreadcrumb = model(
  "PartnerLocationBreadcrumb",
  partnerLocationBreadcrumbSchema,
);


// Waitlist registration
const waitlistSchema = new Schema(
  {
    customerUid: { type: String, trim: true, default: null, index: true },
    name: { type: String, trim: true, default: null },
    phone: { type: String, trim: true, default: null },
    email: { type: String, trim: true, lowercase: true, default: null },
    city: { type: String, required: true, trim: true },
    locality: { type: String, required: true, trim: true },
    pinCode: { type: String, trim: true, default: null },
    services: { type: [String], default: [] },
    consentGiven: { type: Boolean, required: true },
    status: {
      type: String,
      enum: ["REGISTERED", "NOTIFIED", "CONVERTED"],
      default: "REGISTERED",
    },
  },
  { timestamps: true },
);

waitlistSchema.index({ city: 1, locality: 1 });

export const WaitlistRegistration = model("WaitlistRegistration", waitlistSchema);

// Review
const reviewSchema = new Schema(
  {
    bookingId: { type: String, required: true, unique: true, index: true },
    customerUid: { type: String, required: true, index: true },
    rating: { type: Number, required: true, min: 1, max: 5 },
    text: { type: String, default: "", trim: true, maxlength: 2000 },
    issueCategories: { type: [String], default: [] },
    isPublished: { type: Boolean, default: false },
  },
  { timestamps: true },
);

export const Review = model("Review", reviewSchema);

export { SupportTicket } from "./SupportTicket.js";

