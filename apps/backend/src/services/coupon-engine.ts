import { Coupon, CouponRedemption } from "../models/Promotion.js";
import { PromotionalDeviceEligibility } from "../models/PromotionalDeviceEligibility.js";
import { Booking } from "../models/Booking.js";
import { connectMongo } from "../lib/mongodb.js";

export interface CouponEvaluationParams {
  code: string;
  cartSubtotalPaise: number;
  serviceIds: string[];
  serviceAreaId?: string | undefined;
  user?: {
    uid: string;
    phone?: string | undefined;
  } | undefined;
  deviceId?: string | undefined;
  ipAddress?: string | undefined;
}

export interface CouponEvaluationResult {
  eligible: boolean;
  code: string;
  discountPaise: number;
  error?: string | undefined;
  coupon?: {
    id: string;
    code: string;
    description: string;
    discountType: "PERCENTAGE" | "FIXED_AMOUNT";
    discountValue: number;
    maxDiscountPaise: number | null;
    minOrderPaise: number;
    firstTimeUserOnly: boolean;
  } | undefined;
}

/**
 * Evaluates coupon eligibility against business rules and anti-abuse policies:
 * - Active flag, start and expiry dates
 * - Campaign max redemptions
 * - Minimum order basket value
 * - Service area bounding and service catalogue applicability
 * - Per-user and per-phone redemption limits
 * - Per-device limits across accounts (anti-smurfing / account cycling)
 * - First-time user verification (no prior confirmed/completed bookings or redemptions)
 */
export async function evaluateCoupon(
  params: CouponEvaluationParams,
): Promise<CouponEvaluationResult> {
  const code = params.code.trim().toUpperCase();
  await connectMongo();

  const coupon = await Coupon.findOne({ code, isActive: true }).lean();
  if (!coupon) {
    return { eligible: false, code, discountPaise: 0, error: "Invalid or inactive promo code." };
  }

  const now = new Date();

  // 1. Date window
  if (coupon.startsAt && new Date(coupon.startsAt) > now) {
    return { eligible: false, code, discountPaise: 0, error: "This promotion has not started yet." };
  }

  if (coupon.expiresAt && new Date(coupon.expiresAt) < now) {
    return { eligible: false, code, discountPaise: 0, error: "This promo code has expired." };
  }

  // 2. Campaign max redemptions
  if (coupon.totalMaxRedemptions !== null && coupon.totalMaxRedemptions !== undefined) {
    if (coupon.currentRedemptionCount >= coupon.totalMaxRedemptions) {
      return {
        eligible: false,
        code,
        discountPaise: 0,
        error: "This campaign redemption limit has been reached.",
      };
    }
  }

  // 3. Minimum order basket
  if (params.cartSubtotalPaise < coupon.minOrderPaise) {
    const minRupees = Math.ceil(coupon.minOrderPaise / 100);
    return {
      eligible: false,
      code,
      discountPaise: 0,
      error: `Minimum order amount of ₹${minRupees} required to apply this coupon.`,
    };
  }

  // 4. Area restrictions
  if (coupon.allowedAreaIds && coupon.allowedAreaIds.length > 0 && params.serviceAreaId) {
    if (!coupon.allowedAreaIds.includes(params.serviceAreaId)) {
      return {
        eligible: false,
        code,
        discountPaise: 0,
        error: "This coupon is not valid in your selected service area.",
      };
    }
  }

  // 5. Service category restrictions
  if (coupon.allowedServiceIds && coupon.allowedServiceIds.length > 0 && params.serviceIds.length > 0) {
    const hasEligibleService = params.serviceIds.some((sId) => coupon.allowedServiceIds.includes(sId));
    if (!hasEligibleService) {
      return {
        eligible: false,
        code,
        discountPaise: 0,
        error: "This coupon is not applicable to the services in your cart.",
      };
    }
  }

  // 6. Anti-Abuse & Per-User / Per-Phone Limits
  if (params.user?.uid) {
    // Check per-user limit
    const perUserLimit = coupon.perUserLimit || 1;
    const userRedemptionCount = await CouponRedemption.countDocuments({
      couponId: coupon._id,
      userId: params.user.uid,
      status: { $ne: "CANCELLED_REVERTED" },
    });

    if (userRedemptionCount >= perUserLimit) {
      return {
        eligible: false,
        code,
        discountPaise: 0,
        error: `You have already redeemed this promo code the maximum allowed (${perUserLimit}) time${perUserLimit > 1 ? "s" : ""}.`,
      };
    }

    // Check per-phone limit
    if (params.user.phone) {
      const perPhoneLimit = coupon.perPhoneLimit || perUserLimit;
      const phoneRedemptionCount = await CouponRedemption.countDocuments({
        couponId: coupon._id,
        phone: params.user.phone,
        status: { $ne: "CANCELLED_REVERTED" },
      });

      if (phoneRedemptionCount >= perPhoneLimit) {
        return {
          eligible: false,
          code,
          discountPaise: 0,
          error: "This offer has already been redeemed with this phone number.",
        };
      }
    }
  }

  // 7. Anti-Abuse: Per-Device Limits (prevents account cycling / multiple accounts on same hardware)
  if (params.deviceId) {
    const perDeviceLimit = coupon.perDeviceLimit || 1;
    const deviceRedemptionCount = await CouponRedemption.countDocuments({
      couponId: coupon._id,
      deviceId: params.deviceId,
      status: { $ne: "CANCELLED_REVERTED" },
    });

    if (deviceRedemptionCount >= perDeviceLimit) {
      return {
        eligible: false,
        code,
        discountPaise: 0,
        error: "This promotional offer has already been redeemed on this device.",
      };
    }
  }

  // 8. Anti-Abuse: Introductory First-Time Customer Rule
  if (coupon.firstTimeUserOnly) {
    if (params.user?.uid) {
      // Check prior bookings for user
      const priorBookings = await Booking.countDocuments({
        customerUid: params.user.uid,
        status: {
          $in: [
            "CONFIRMED",
            "PARTNER_ASSIGNED",
            "PARTNER_EN_ROUTE",
            "PARTNER_ARRIVED",
            "IN_PROGRESS",
            "COMPLETED",
          ],
        },
      });

      if (priorBookings > 0) {
        return {
          eligible: false,
          code,
          discountPaise: 0,
          error: "This coupon is exclusively reserved for first-time customers on their first booking.",
        };
      }

      // Also check if any coupon redemptions exist for user or phone
      const priorRedemptions = await CouponRedemption.countDocuments({
        $or: [
          { userId: params.user.uid },
          ...(params.user.phone ? [{ phone: params.user.phone }] : []),
        ],
        status: { $ne: "CANCELLED_REVERTED" },
      });

      if (priorRedemptions > 0) {
        return {
          eligible: false,
          code,
          discountPaise: 0,
          error: "This introductory offer has already been claimed on an existing booking.",
        };
      }
    }

    // Also verify device hasn't completed any bookings or first-time redemptions
    if (params.deviceId) {
      const priorDeviceRedemptions = await CouponRedemption.countDocuments({
        couponId: coupon._id,
        deviceId: params.deviceId,
        status: { $ne: "CANCELLED_REVERTED" },
      });

      if (priorDeviceRedemptions > 0) {
        return {
          eligible: false,
          code,
          discountPaise: 0,
          error: "This introductory offer has already been claimed on this device.",
        };
      }
    }
  }

  // 9. Designated Promotional Device Policy Enforcement
  if (coupon.requiresDesignatedDevice) {
    if (!params.deviceId) {
      return {
        eligible: false,
        code,
        discountPaise: 0,
        error: "Device identification is required to evaluate eligibility for this promotional offer.",
      };
    }

    const scope = coupon.eligibilityScope || "ACCOUNT";
    let scopeId: string | undefined;

    if (scope === "ACCOUNT") {
      scopeId = params.user?.uid;
    } else if (scope === "HOUSEHOLD") {
      scopeId = params.user?.phone || params.user?.uid;
    } else if (scope === "CAMPAIGN") {
      scopeId = coupon.code;
    }

    if (!scopeId) {
      return {
        eligible: false,
        code,
        discountPaise: 0,
        error: "Please sign in to access this designated device promotion.",
      };
    }

    const campaignId = scope === "CAMPAIGN" ? coupon.code : undefined;
    let eligibility = await PromotionalDeviceEligibility.findOne({
      scope,
      scopeId,
      ...(campaignId ? { campaignId } : {}),
    });

    if (!eligibility) {
      // Deterministic selection: "First eligible device" registers the current device
      eligibility = await PromotionalDeviceEligibility.create({
        scope,
        scopeId,
        campaignId: campaignId || null,
        designatedDeviceId: params.deviceId,
        policy: coupon.deviceSelectionPolicy || "FIRST_ELIGIBLE_DEVICE",
        assignedAt: new Date(),
        lastReassignedAt: null,
        reassignmentCount: 0,
        status: "ACTIVE",
        history: [
          {
            previousDeviceId: "NONE",
            newDeviceId: params.deviceId,
            reassignedAt: new Date(),
            reassignedBy: params.user?.uid || "SYSTEM",
            actorRole: "SYSTEM",
            reason: "Initial designation of first registered eligible device",
          },
        ],
      });
    } else if (coupon.deviceSelectionPolicy === "ACTIVITY_BASED") {
      // Deterministic Activity-Based Policy:
      // Measure legitimate activity over 30-day window with deterministic tie-breaker
      const windowStart = new Date(Date.now() - 30 * 24 * 3600 * 1000);
      const activityRecords = await Booking.aggregate([
        {
          $match: {
            customerUid: params.user?.uid,
            createdAt: { $gte: windowStart },
            status: { $in: ["CONFIRMED", "COMPLETED", "IN_PROGRESS"] },
            deviceId: { $exists: true, $ne: null },
          },
        },
        { $group: { _id: "$deviceId", count: { $sum: 1 } } },
        { $sort: { count: -1, _id: 1 } },
      ]);

      if (activityRecords.length > 0 && activityRecords[0]?._id) {
        const topDeviceId = String(activityRecords[0]._id);
        if (topDeviceId && topDeviceId !== eligibility.designatedDeviceId) {
          eligibility.history.push({
            previousDeviceId: eligibility.designatedDeviceId,
            newDeviceId: topDeviceId,
            reassignedAt: new Date(),
            reassignedBy: "SYSTEM",
            actorRole: "SYSTEM",
            reason: "Periodic activity evaluation over 30-day window",
          });
          eligibility.designatedDeviceId = topDeviceId;
          eligibility.lastReassignedAt = new Date();
          await eligibility.save();
        }
      }
    }

    // Verify current device matches the designated device
    if (eligibility.designatedDeviceId !== params.deviceId) {
      return {
        eligible: false,
        code,
        discountPaise: 0,
        error:
          "This exclusive promotional offer is available only on your account's designated primary device. You can continue booking standard services at regular price on this device.",
      };
    }
  }

  // 10. Compute discount amount
  let discountPaise = 0;
  if (coupon.discountType === "PERCENTAGE") {
    const rawCalc = Math.floor((params.cartSubtotalPaise * coupon.discountValue) / 100);
    discountPaise = coupon.maxDiscountPaise ? Math.min(rawCalc, coupon.maxDiscountPaise) : rawCalc;
  } else {
    discountPaise = Math.min(coupon.discountValue, params.cartSubtotalPaise);
  }

  return {
    eligible: true,
    code: coupon.code,
    discountPaise,
    coupon: {
      id: coupon._id.toString(),
      code: coupon.code,
      description: coupon.description,
      discountType: coupon.discountType,
      discountValue: coupon.discountValue,
      maxDiscountPaise:
        coupon.maxDiscountPaise !== undefined && coupon.maxDiscountPaise !== null
          ? coupon.maxDiscountPaise
          : null,
      minOrderPaise: coupon.minOrderPaise,
      firstTimeUserOnly: coupon.firstTimeUserOnly,
    },
  };
}

/**
 * Atomically claims and records coupon redemption for a confirmed/in-progress booking.
 * Returns false if campaign max limit was reached concurrently.
 */
export async function recordCouponRedemption(params: {
  couponCode: string;
  bookingId: string;
  userId: string;
  phone: string;
  deviceId?: string | undefined;
  ipAddress?: string | undefined;
  discountPaise: number;
  orderSubtotalPaise: number;
}): Promise<boolean> {
  const code = params.couponCode.trim().toUpperCase();
  await connectMongo();

  // Atomically increment currentRedemptionCount if below totalMaxRedemptions
  const updatedCoupon = await Coupon.findOneAndUpdate(
    {
      code,
      isActive: true,
      $or: [
        { totalMaxRedemptions: null },
        { totalMaxRedemptions: { $exists: false } },
        { $expr: { $lt: ["$currentRedemptionCount", "$totalMaxRedemptions"] } },
      ],
    },
    { $inc: { currentRedemptionCount: 1 } },
    { returnDocument: "after" },
  );

  if (!updatedCoupon) {
    return false;
  }

  // Record audit log
  await CouponRedemption.create({
    couponId: updatedCoupon._id,
    code,
    userId: params.userId,
    phone: params.phone,
    deviceId: params.deviceId || null,
    ipAddress: params.ipAddress || null,
    bookingId: params.bookingId,
    discountPaise: params.discountPaise,
    orderSubtotalPaise: params.orderSubtotalPaise,
    status: "CONFIRMED",
    redeemedAt: new Date(),
  });

  return true;
}

/**
 * Reverts coupon redemption on booking cancellation or failed allocation.
 */
export async function revertCouponRedemption(bookingId: string): Promise<void> {
  await connectMongo();
  const redemption = await CouponRedemption.findOne({
    bookingId,
    status: "CONFIRMED",
  });

  if (!redemption) return;

  redemption.status = "CANCELLED_REVERTED";
  await redemption.save();

  await Coupon.updateOne(
    { _id: redemption.couponId, currentRedemptionCount: { $gt: 0 } },
    { $inc: { currentRedemptionCount: -1 } },
  );
}

// ─── Promotional Device Reassignment & Management ─────────────────────────────

export interface ReassignDeviceParams {
  scope: "ACCOUNT" | "HOUSEHOLD" | "CAMPAIGN";
  scopeId: string;
  campaignId?: string | undefined;
  newDeviceId: string;
  actorUid: string;
  actorRole: "CUSTOMER" | "ADMIN" | "SUPPORT";
  reason: string;
  bypassCooldown?: boolean;
}

export interface ReassignDeviceResult {
  success: boolean;
  message: string;
  record?: any;
}

/**
 * Reassigns designated promotional device following strict policies:
 * - Customer vs support approval
 * - Cooldown enforcement
 * - Max reassignment limit
 * - NEVER resets or clears historical coupon redemptions
 * - Records full audit history
 */
export async function reassignPromotionalDevice(
  params: ReassignDeviceParams,
): Promise<ReassignDeviceResult> {
  await connectMongo();

  const query: Record<string, unknown> = {
    scope: params.scope,
    scopeId: params.scopeId,
  };
  if (params.campaignId) {
    query["campaignId"] = params.campaignId;
  }

  const record = await PromotionalDeviceEligibility.findOne(query);
  if (!record) {
    return { success: false, message: "No promotional device record found to reassign." };
  }

  if (record.designatedDeviceId === params.newDeviceId) {
    return {
      success: true,
      message: "Device is already the designated promotional device.",
      record: record.toObject(),
    };
  }

  const isAdminOrSupport = params.actorRole === "ADMIN" || params.actorRole === "SUPPORT";

  if (!isAdminOrSupport && !params.bypassCooldown) {
    let cooldownDays = 30;
    let maxReassignments = 2;
    let allowReassignment = true;
    let requireSupportApproval = false;

    if (params.campaignId) {
      const coupon = await Coupon.findOne({ code: params.campaignId.toUpperCase() }).lean();
      if (coupon) {
        allowReassignment = coupon.allowDeviceReassignment ?? false;
        cooldownDays = coupon.reassignmentCooldownDays ?? 30;
        maxReassignments = coupon.maxDeviceReassignments ?? 2;
        requireSupportApproval = coupon.requireSupportApprovalForReassignment ?? false;
      }
    }

    if (!allowReassignment) {
      return {
        success: false,
        message: "Promotional device reassignment is not permitted for this offer.",
      };
    }

    if (requireSupportApproval) {
      record.status = "PENDING_APPROVAL";
      await record.save();
      return {
        success: false,
        message: "Device reassignment request submitted. Support approval is required.",
      };
    }

    if (record.reassignmentCount >= maxReassignments) {
      return {
        success: false,
        message: `Maximum device reassignment limit (${maxReassignments}) reached for this promotional offer.`,
      };
    }

    if (record.lastReassignedAt) {
      const elapsedDays = Math.floor(
        (Date.now() - new Date(record.lastReassignedAt).getTime()) / (24 * 3600 * 1000),
      );
      if (elapsedDays < cooldownDays) {
        const remainingDays = cooldownDays - elapsedDays;
        return {
          success: false,
          message: `Device reassignment is on cooldown. You can reassign again in ${remainingDays} day${remainingDays > 1 ? "s" : ""}.`,
        };
      }
    }
  }

  // Update designated device
  const oldDeviceId = record.designatedDeviceId;
  record.designatedDeviceId = params.newDeviceId;
  record.lastReassignedAt = new Date();
  record.reassignmentCount += 1;
  record.status = "ACTIVE";
  record.history.push({
    previousDeviceId: oldDeviceId,
    newDeviceId: params.newDeviceId,
    reassignedAt: new Date(),
    reassignedBy: params.actorUid,
    actorRole: params.actorRole,
    reason: params.reason,
  });

  await record.save();

  // NOTE: Historical redemptions (CouponRedemption) are intentionally NEVER reset or deleted.

  return {
    success: true,
    message: "Designated promotional device reassigned successfully.",
    record: record.toObject(),
  };
}

export async function getPromotionalDeviceEligibility(params: {
  scope: "ACCOUNT" | "HOUSEHOLD" | "CAMPAIGN";
  scopeId: string;
  campaignId?: string | undefined;
}) {
  await connectMongo();
  const query: Record<string, unknown> = {
    scope: params.scope,
    scopeId: params.scopeId,
  };
  if (params.campaignId) {
    query["campaignId"] = params.campaignId;
  }
  return PromotionalDeviceEligibility.findOne(query).lean();
}

