import { Schema, model } from "mongoose";

// ─── Coupon Model ─────────────────────────────────────────────────────────────

const couponSchema = new Schema(
  {
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    description: { type: String, required: true, trim: true },
    discountType: {
      type: String,
      enum: ["PERCENTAGE", "FIXED_AMOUNT"],
      required: true,
    },
    discountValue: { type: Number, required: true, min: 1 }, // % (e.g. 20 for 20%) or paise (e.g. 5000 for ₹50)
    maxDiscountPaise: { type: Number, default: null }, // cap for percentage discount
    minOrderPaise: { type: Number, default: 0, min: 0 },
    allowedServiceIds: { type: [String], default: [] }, // empty = all services
    allowedAreaIds: { type: [String], default: [] }, // empty = all service areas
    firstTimeUserOnly: { type: Boolean, default: false },
    totalMaxRedemptions: { type: Number, default: null },
    currentRedemptionCount: { type: Number, default: 0, min: 0 },
    perUserLimit: { type: Number, default: 1, min: 1 },
    perDeviceLimit: { type: Number, default: 1, min: 1 },
    perPhoneLimit: { type: Number, default: 1, min: 1 },
    // Designated Promotional Device & Scope Rules
    requiresDesignatedDevice: { type: Boolean, default: false },
    eligibilityScope: {
      type: String,
      enum: ["ACCOUNT", "HOUSEHOLD", "CAMPAIGN"],
      default: "ACCOUNT",
    },
    deviceSelectionPolicy: {
      type: String,
      enum: ["FIRST_ELIGIBLE_DEVICE", "ACTIVITY_BASED"],
      default: "FIRST_ELIGIBLE_DEVICE",
    },
    allowDeviceReassignment: { type: Boolean, default: false },
    reassignmentCooldownDays: { type: Number, default: 30, min: 0 },
    maxDeviceReassignments: { type: Number, default: 2, min: 0 },
    requireSupportApprovalForReassignment: { type: Boolean, default: false },
    startsAt: { type: Date, default: Date.now },
    expiresAt: { type: Date, required: true },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

couponSchema.index({ code: 1, isActive: 1 });
export const Coupon = model("Coupon", couponSchema);

// ─── Coupon Redemption Tracking ───────────────────────────────────────────────

const couponRedemptionSchema = new Schema(
  {
    couponId: { type: Schema.Types.ObjectId, ref: "Coupon", required: true, index: true },
    code: { type: String, required: true, uppercase: true, index: true },
    userId: { type: String, required: true, index: true },
    phone: { type: String, required: true, index: true },
    deviceId: { type: String, default: null, index: true },
    ipAddress: { type: String, default: null },
    bookingId: { type: String, required: true, index: true },
    discountPaise: { type: Number, required: true, min: 0 },
    orderSubtotalPaise: { type: Number, required: true, min: 0, default: 0 },
    status: {
      type: String,
      enum: ["APPLIED", "CONFIRMED", "CANCELLED_REVERTED"],
      default: "CONFIRMED",
      index: true,
    },
    redeemedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

couponRedemptionSchema.index({ couponId: 1, userId: 1 });
couponRedemptionSchema.index({ couponId: 1, deviceId: 1 });
couponRedemptionSchema.index({ couponId: 1, phone: 1 });
export const CouponRedemption = model("CouponRedemption", couponRedemptionSchema);

// ─── Promotion Banner Model ───────────────────────────────────────────────────

const promotionBannerSchema = new Schema(
  {
    title: { type: String, required: true, trim: true },
    subtitle: { type: String, default: "", trim: true },
    tagText: { type: String, default: "SPECIAL OFFER", trim: true },
    badgeColor: { type: String, default: "#0F5C44" },
    imageUrl: { type: String, required: true },
    ctaText: { type: String, default: "Book Now", trim: true },
    actionType: {
      type: String,
      enum: ["CATEGORY", "SERVICE", "PLAN", "URL"],
      default: "SERVICE",
    },
    targetId: { type: String, default: null },
    targetUrl: { type: String, default: null },
    targetAreaIds: { type: [String], default: [] }, // empty = all areas
    sortOrder: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true, index: true },
    startsAt: { type: Date, default: Date.now },
    expiresAt: { type: Date, default: null },
  },
  { timestamps: true }
);

promotionBannerSchema.index({ isActive: 1, sortOrder: 1 });
export const PromotionBanner = model("PromotionBanner", promotionBannerSchema);
