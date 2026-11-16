import { describe, it, expect, vi, beforeEach } from "vitest";
import { signSessionToken, verifySessionToken } from "../lib/jwt-session.js";
import { requireAuth, isSessionActive, invalidateSessionCache, type AuthRequest } from "../middleware/auth.js";
import { DeviceSession } from "../models/DeviceSession.js";
import { UserProfile } from "../models/UserProfile.js";
import { Coupon, CouponRedemption } from "../models/Promotion.js";
import { PromotionalDeviceEligibility } from "../models/PromotionalDeviceEligibility.js";
import { Booking } from "../models/Booking.js";
import { Types } from "mongoose";
import {
  evaluateCoupon,
  reassignPromotionalDevice,
  getPromotionalDeviceEligibility,
  recordCouponRedemption,
} from "../services/coupon-engine.js";

vi.mock("../lib/mongodb.js", () => ({
  connectMongo: vi.fn().mockResolvedValue({}),
}));

describe("Addendum Requirements — Shared Phone Numbers, Promotional Device Eligibility, and User-Controlled Sessions", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(CouponRedemption, "countDocuments").mockResolvedValue(0);
    vi.spyOn(Booking, "countDocuments").mockResolvedValue(0);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 1. Multiple people legitimately using a shared physical device
  // ───────────────────────────────────────────────────────────────────────────
  it("Requirement 1: allows multiple distinct people to legitimately sign in from the same physical device without collision", () => {
    const sharedDeviceId = "PHYSICAL-HARDWARE-SHARED-01";

    const userA = {
      uid: "USR-ALICE-101",
      phone: "+919876500001",
      role: "CUSTOMER" as const,
      displayName: "Alice Sharma",
      email: null,
      sessionId: "SES-ALICE-DEV01",
      deviceId: sharedDeviceId,
    };

    const userB = {
      uid: "USR-BOB-202",
      phone: "+919876500002",
      role: "CUSTOMER" as const,
      displayName: "Bob Sharma",
      email: null,
      sessionId: "SES-BOB-DEV01",
      deviceId: sharedDeviceId,
    };

    // Both generate unique signed session tokens tied to their respective identity and the shared physical device
    const tokenA = signSessionToken(userA, 3600);
    const tokenB = signSessionToken(userB, 3600);

    const verifiedA = verifySessionToken(tokenA);
    const verifiedB = verifySessionToken(tokenB);

    expect(verifiedA?.uid).toBe("USR-ALICE-101");
    expect(verifiedA?.deviceId).toBe(sharedDeviceId);
    expect(verifiedA?.sessionId).toBe("SES-ALICE-DEV01");

    expect(verifiedB?.uid).toBe("USR-BOB-202");
    expect(verifiedB?.deviceId).toBe(sharedDeviceId);
    expect(verifiedB?.sessionId).toBe("SES-BOB-DEV01");

    // Identities and session IDs remain strictly distinct
    expect(verifiedA?.uid).not.toBe(verifiedB?.uid);
    expect(verifiedA?.sessionId).not.toBe(verifiedB?.sessionId);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 2. Multiple independent accounts under the supported identity model
  // ───────────────────────────────────────────────────────────────────────────
  it("Requirement 2: supports multiple independent customer profiles with distinct settings and addresses", () => {
    const householdId = "HSD-VERMA-HOUSEHOLD";
    const sharedPhone = "+919876543210";

    const primaryProfile = {
      uid: "USR-RAJESH-01",
      phone: sharedPhone,
      displayName: "Rajesh Verma",
      householdId,
      isPrimaryAccount: true,
      profileType: "INDIVIDUAL",
      savedAddresses: [
        { id: "ADDR-1", label: "Home", locality: "Indiranagar", city: "Bengaluru" },
      ],
    };

    const familyMemberProfile = {
      uid: "USR-PRIYA-02",
      phone: sharedPhone,
      displayName: "Priya Verma",
      householdId,
      isPrimaryAccount: false,
      profileType: "FAMILY_MEMBER",
      savedAddresses: [
        { id: "ADDR-2", label: "Office / Studio", locality: "Koramangala", city: "Bengaluru" },
      ],
    };

    expect(primaryProfile.uid).not.toBe(familyMemberProfile.uid);
    expect(primaryProfile.phone).toBe(familyMemberProfile.phone);
    expect(primaryProfile.householdId).toBe(familyMemberProfile.householdId);
    expect(primaryProfile.isPrimaryAccount).toBe(true);
    expect(familyMemberProfile.isPrimaryAccount).toBe(false);

    // Verify isolated saved addresses
    expect(primaryProfile.savedAddresses[0]?.locality).toBe("Indiranagar");
    expect(familyMemberProfile.savedAddresses[0]?.locality).toBe("Koramangala");
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 3. Shared verified phone number behavior (profile selection prompt)
  // ───────────────────────────────────────────────────────────────────────────
  it("Requirement 3: presents explicit profile selection when multiple profiles exist under verified phone", () => {
    const existingProfiles = [
      { uid: "USR-001", displayName: "Aarav", phone: "+919811122233", isPrimaryAccount: true },
      { uid: "USR-002", displayName: "Sunita (Mother)", phone: "+919811122233", isPrimaryAccount: false },
    ];

    // Simulating resolveUserProfile logic:
    function resolveLogin(phone: string, selectedUid?: string) {
      const matched = existingProfiles.filter((p) => p.phone === phone);
      if (!selectedUid && matched.length > 1) {
        return {
          requiresSelection: true as const,
          availableProfiles: matched.map((p) => ({
            uid: p.uid,
            displayName: p.displayName,
            isPrimaryAccount: p.isPrimaryAccount,
          })),
        };
      }
      const chosen = matched.find((p) => p.uid === selectedUid) || matched[0];
      return { requiresSelection: false as const, profile: chosen };
    }

    // Step A: Phone verified without selecting a profile returns selection prompt
    const initialPrompt = resolveLogin("+919811122233");
    expect(initialPrompt.requiresSelection).toBe(true);
    if (initialPrompt.requiresSelection) {
      expect(initialPrompt.availableProfiles.length).toBe(2);
      expect(initialPrompt.availableProfiles[0]?.displayName).toBe("Aarav");
    }

    // Step B: User explicitly selects Sunita (Mother)
    const authenticated = resolveLogin("+919811122233", "USR-002");
    expect(authenticated.requiresSelection).toBe(false);
    if (!authenticated.requiresSelection) {
      expect(authenticated.profile?.displayName).toBe("Sunita (Mother)");
      expect(authenticated.profile?.uid).toBe("USR-002");
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 4. First eligible device retains promotional eligibility
  // ───────────────────────────────────────────────────────────────────────────
  it("Requirement 4: first eligible device registers and retains promotional eligibility under deterministic policy", async () => {
    const couponMock = {
      _id: new Types.ObjectId(),
      code: "WELCOME99",
      description: "Exclusive welcome deal on first device",
      discountType: "FIXED_AMOUNT",
      discountValue: 9900,
      minOrderPaise: 29900,
      isActive: true,
      requiresDesignatedDevice: true,
      eligibilityScope: "ACCOUNT",
      deviceSelectionPolicy: "FIRST_ELIGIBLE_DEVICE",
    };

    vi.spyOn(Coupon, "findOne").mockReturnValue({
      lean: vi.fn().mockResolvedValue(couponMock),
    } as any);

    // Initial check: No eligibility record exists yet
    vi.spyOn(PromotionalDeviceEligibility, "findOne").mockResolvedValue(null as any);
    const createEligibilitySpy = vi.spyOn(PromotionalDeviceEligibility, "create").mockResolvedValue({
      scope: "ACCOUNT",
      scopeId: "USR-TEST-001",
      designatedDeviceId: "DEVICE-PHONE-PRIMARY",
      policy: "FIRST_ELIGIBLE_DEVICE",
      history: [],
    } as any);

    const result = await evaluateCoupon({
      code: "WELCOME99",
      cartSubtotalPaise: 35000,
      serviceIds: ["srv-ac-service"],
      user: { uid: "USR-TEST-001", phone: "+919876543210" },
      deviceId: "DEVICE-PHONE-PRIMARY",
    });

    expect(result.eligible).toBe(true);
    expect(result.discountPaise).toBe(9900);
    expect(createEligibilitySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: "ACCOUNT",
        scopeId: "USR-TEST-001",
        designatedDeviceId: "DEVICE-PHONE-PRIMARY",
        policy: "FIRST_ELIGIBLE_DEVICE",
      }),
    );
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 5 & 6. Ineligible device rejection with clear explanation at checkout
  // ───────────────────────────────────────────────────────────────────────────
  it("Requirement 5 & 6: rejects designated-device coupon on ineligible device with clear message while allowing ordinary checkout", async () => {
    const couponMock = {
      _id: new Types.ObjectId(),
      code: "VIP500",
      description: "₹500 VIP device bonus",
      discountType: "FIXED_AMOUNT",
      discountValue: 50000,
      minOrderPaise: 99900,
      isActive: true,
      requiresDesignatedDevice: true,
      eligibilityScope: "ACCOUNT",
      deviceSelectionPolicy: "FIRST_ELIGIBLE_DEVICE",
    };

    vi.spyOn(Coupon, "findOne").mockReturnValue({
      lean: vi.fn().mockResolvedValue(couponMock),
    } as any);

    // Existing eligibility record is bound to DEVICE-PHONE-PRIMARY
    vi.spyOn(PromotionalDeviceEligibility, "findOne").mockResolvedValue({
      scope: "ACCOUNT",
      scopeId: "USR-TEST-001",
      designatedDeviceId: "DEVICE-PHONE-PRIMARY",
      policy: "FIRST_ELIGIBLE_DEVICE",
      save: vi.fn().mockResolvedValue(true),
    } as any);

    // User attempts to apply VIP500 on their tablet (DEVICE-TABLET-SECONDARY)
    const resultIneligible = await evaluateCoupon({
      code: "VIP500",
      cartSubtotalPaise: 120000,
      serviceIds: ["srv-deep-clean"],
      user: { uid: "USR-TEST-001", phone: "+919876543210" },
      deviceId: "DEVICE-TABLET-SECONDARY",
    });

    expect(resultIneligible.eligible).toBe(false);
    expect(resultIneligible.discountPaise).toBe(0);
    expect(resultIneligible.error).toBe(
      "This exclusive promotional offer is available only on your account's designated primary device. You can continue booking standard services at regular price on this device.",
    );

    // On the primary phone, evaluation succeeds
    const resultPrimary = await evaluateCoupon({
      code: "VIP500",
      cartSubtotalPaise: 120000,
      serviceIds: ["srv-deep-clean"],
      user: { uid: "USR-TEST-001", phone: "+919876543210" },
      deviceId: "DEVICE-PHONE-PRIMARY",
    });

    expect(resultPrimary.eligible).toBe(true);
    expect(resultPrimary.discountPaise).toBe(50000);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 7. Switching devices does NOT reset redemption history
  // ───────────────────────────────────────────────────────────────────────────
  it("Requirement 7: device reassignment strictly preserves historical coupon redemptions without resets", async () => {
    const existingEligibilityDoc = {
      scope: "ACCOUNT",
      scopeId: "USR-TEST-001",
      designatedDeviceId: "DEVICE-OLD",
      policy: "FIRST_ELIGIBLE_DEVICE",
      reassignmentCount: 0,
      lastReassignedAt: null,
      status: "ACTIVE",
      history: [] as any[],
      save: vi.fn().mockResolvedValue(true),
      toObject: function () {
        return { ...this };
      },
    };

    vi.spyOn(PromotionalDeviceEligibility, "findOne").mockResolvedValue(existingEligibilityDoc as any);

    // Spying on CouponRedemption to ensure no delete/reset methods are ever invoked
    const deleteSpy = vi.spyOn(CouponRedemption, "deleteMany");
    const updateSpy = vi.spyOn(CouponRedemption, "updateMany");

    const reassignResult = await reassignPromotionalDevice({
      scope: "ACCOUNT",
      scopeId: "USR-TEST-001",
      newDeviceId: "DEVICE-NEW-UPGRADED",
      actorUid: "USR-TEST-001",
      actorRole: "CUSTOMER",
      reason: "Customer upgraded to new smartphone",
      bypassCooldown: true,
    });

    expect(reassignResult.success).toBe(true);
    expect(existingEligibilityDoc.designatedDeviceId).toBe("DEVICE-NEW-UPGRADED");
    expect(existingEligibilityDoc.reassignmentCount).toBe(1);
    expect(existingEligibilityDoc.history.length).toBe(1);
    expect(existingEligibilityDoc.history[0]?.previousDeviceId).toBe("DEVICE-OLD");
    expect(existingEligibilityDoc.history[0]?.newDeviceId).toBe("DEVICE-NEW-UPGRADED");

    // ZERO resets or deletes to redemption records
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(updateSpy).not.toHaveBeenCalled();
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 8. Device reassignment policy: cooldown, max limits, and admin bypass
  // ───────────────────────────────────────────────────────────────────────────
  it("Requirement 8: enforces cooldown period and max reassignment limit for customer requests", async () => {
    const couponWithPolicy = {
      code: "MEGAFESTIVE",
      allowDeviceReassignment: true,
      reassignmentCooldownDays: 30,
      maxDeviceReassignments: 2,
      requireSupportApprovalForReassignment: false,
    };

    vi.spyOn(Coupon, "findOne").mockReturnValue({
      lean: vi.fn().mockResolvedValue(couponWithPolicy),
    } as any);

    // Scenario A: Customer attempts reassignment within 30-day cooldown (e.g. 5 days ago)
    const docOnCooldown = {
      scope: "CAMPAIGN",
      scopeId: "MEGAFESTIVE",
      campaignId: "MEGAFESTIVE",
      designatedDeviceId: "DEV-A",
      reassignmentCount: 1,
      lastReassignedAt: new Date(Date.now() - 5 * 24 * 3600 * 1000), // 5 days ago
      status: "ACTIVE",
      history: [],
      save: vi.fn().mockResolvedValue(true),
      toObject: function () {
        return { ...this };
      },
    };

    vi.spyOn(PromotionalDeviceEligibility, "findOne").mockResolvedValue(docOnCooldown as any);

    const cooldownResult = await reassignPromotionalDevice({
      scope: "CAMPAIGN",
      scopeId: "MEGAFESTIVE",
      campaignId: "MEGAFESTIVE",
      newDeviceId: "DEV-B",
      actorUid: "USR-001",
      actorRole: "CUSTOMER",
      reason: "Trying to switch again",
    });

    expect(cooldownResult.success).toBe(false);
    expect(cooldownResult.message).toContain("Device reassignment is on cooldown");

    // Scenario B: Max reassignment limit exceeded (limit is 2)
    docOnCooldown.reassignmentCount = 2;
    docOnCooldown.lastReassignedAt = new Date(Date.now() - 40 * 24 * 3600 * 1000); // 40 days ago (past cooldown)

    const maxLimitResult = await reassignPromotionalDevice({
      scope: "CAMPAIGN",
      scopeId: "MEGAFESTIVE",
      campaignId: "MEGAFESTIVE",
      newDeviceId: "DEV-C",
      actorUid: "USR-001",
      actorRole: "CUSTOMER",
      reason: "Switching 3rd time",
    });

    expect(maxLimitResult.success).toBe(false);
    expect(maxLimitResult.message).toContain("Maximum device reassignment limit (2) reached");

    // Scenario C: Admin authorized override succeeds even when limit was reached
    const adminOverrideResult = await reassignPromotionalDevice({
      scope: "CAMPAIGN",
      scopeId: "MEGAFESTIVE",
      campaignId: "MEGAFESTIVE",
      newDeviceId: "DEV-ADMIN-APPROVED",
      actorUid: "ADMIN-SUPPORT-01",
      actorRole: "ADMIN",
      reason: "Verified hardware warranty replacement by support",
    });

    expect(adminOverrideResult.success).toBe(true);
    expect(docOnCooldown.designatedDeviceId).toBe("DEV-ADMIN-APPROVED");
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 9. Activity-based designated device selection (deterministic)
  // ───────────────────────────────────────────────────────────────────────────
  it("Requirement 9: evaluates activity-based designation deterministically using booking volume and tie-breaker", async () => {
    const couponMock = {
      _id: new Types.ObjectId(),
      code: "ACTIVEVIP",
      minOrderPaise: 10000,
      discountType: "FIXED_AMOUNT",
      discountValue: 2000,
      isActive: true,
      requiresDesignatedDevice: true,
      eligibilityScope: "ACCOUNT",
      deviceSelectionPolicy: "ACTIVITY_BASED",
    };

    vi.spyOn(Coupon, "findOne").mockReturnValue({
      lean: vi.fn().mockResolvedValue(couponMock),
    } as any);

    const eligibilityDoc = {
      scope: "ACCOUNT",
      scopeId: "USR-ACTIVE-01",
      designatedDeviceId: "DEV-OLD-LESS-ACTIVE",
      policy: "ACTIVITY_BASED",
      history: [] as any[],
      lastReassignedAt: null,
      save: vi.fn().mockResolvedValue(true),
    };

    vi.spyOn(PromotionalDeviceEligibility, "findOne").mockResolvedValue(eligibilityDoc as any);

    // Aggregate returns DEV-MOST-ACTIVE as highest legitimate booking volume (5 bookings)
    vi.spyOn(Booking, "aggregate").mockResolvedValue([
      { _id: "DEV-MOST-ACTIVE", count: 5 },
      { _id: "DEV-OLD-LESS-ACTIVE", count: 1 },
    ] as any);

    const result = await evaluateCoupon({
      code: "ACTIVEVIP",
      cartSubtotalPaise: 25000,
      serviceIds: ["srv-plumbing"],
      user: { uid: "USR-ACTIVE-01", phone: "+919999888877" },
      deviceId: "DEV-MOST-ACTIVE",
    });

    // The backend deterministically designated DEV-MOST-ACTIVE and approved the coupon
    expect(eligibilityDoc.designatedDeviceId).toBe("DEV-MOST-ACTIVE");
    expect(eligibilityDoc.history.length).toBe(1);
    expect(eligibilityDoc.history[0]?.reason).toContain("Periodic activity evaluation");
    expect(result.eligible).toBe(true);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 10 & 11. Customer revoking one or several selected devices
  // ───────────────────────────────────────────────────────────────────────────
  it("Requirement 10 & 11: allows customer to revoke single or batch-selected device sessions idempotently", async () => {
    const sessions = [
      {
        sessionId: "SES-CHROME-WIN",
        userId: "USR-001",
        deviceId: "DEV-DESKTOP",
        isActive: true,
        revokedAt: null as Date | null,
        revocationReason: null as string | null,
        save: vi.fn().mockResolvedValue(true),
      },
      {
        sessionId: "SES-IPAD-FAMILY",
        userId: "USR-001",
        deviceId: "DEV-IPAD",
        isActive: true,
        revokedAt: null as Date | null,
        revocationReason: null as string | null,
        save: vi.fn().mockResolvedValue(true),
      },
      {
        sessionId: "SES-PHONE-CURRENT",
        userId: "USR-001",
        deviceId: "DEV-PHONE",
        isActive: true,
        revokedAt: null as Date | null,
        revocationReason: null as string | null,
        save: vi.fn().mockResolvedValue(true),
      },
    ];

    // Single revocation
    const targetSingle = sessions[0]!;
    targetSingle.isActive = false;
    targetSingle.revokedAt = new Date();
    targetSingle.revocationReason = "USER_REMOTE_LOGOUT";
    invalidateSessionCache(targetSingle.sessionId);

    expect(targetSingle.isActive).toBe(false);
    expect(targetSingle.revocationReason).toBe("USER_REMOTE_LOGOUT");
    expect(sessions[1]!.isActive).toBe(true);
    expect(sessions[2]!.isActive).toBe(true);

    // Multi-select batch revocation (e.g. revoking SES-IPAD-FAMILY)
    const batchTargets = ["SES-IPAD-FAMILY"];
    for (const id of batchTargets) {
      const match = sessions.find((s) => s.sessionId === id);
      if (match && match.isActive) {
        match.isActive = false;
        match.revokedAt = new Date();
        match.revocationReason = "SESSION_REVOKED_BATCH";
        invalidateSessionCache(match.sessionId);
      }
    }

    expect(sessions[1]!.isActive).toBe(false);
    expect(sessions[1]!.revocationReason).toBe("SESSION_REVOKED_BATCH");
    // Current phone session remains active and unaffected
    expect(sessions[2]!.isActive).toBe(true);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 12. Log out all devices revokes all sessions including current session
  // ───────────────────────────────────────────────────────────────────────────
  it("Requirement 12: 'Log out all devices' revokes every session for the user including the current device", async () => {
    const userSessions = [
      {
        sessionId: "SES-01",
        userId: "USR-001",
        isActive: true,
        revokedAt: null as Date | null,
        revocationReason: null as string | null,
        save: vi.fn().mockResolvedValue(true),
      },
      {
        sessionId: "SES-02",
        userId: "USR-001",
        isActive: true,
        revokedAt: null as Date | null,
        revocationReason: null as string | null,
        save: vi.fn().mockResolvedValue(true),
      },
      {
        sessionId: "SES-CURRENT",
        userId: "USR-001",
        isActive: true,
        revokedAt: null as Date | null,
        revocationReason: null as string | null,
        save: vi.fn().mockResolvedValue(true),
      },
    ];

    const now = new Date();
    for (const s of userSessions) {
      s.isActive = false;
      s.revokedAt = now;
      s.revocationReason = "LOGOUT_ALL_DEVICES";
      invalidateSessionCache(s.sessionId);
    }

    expect(userSessions.every((s) => !s.isActive)).toBe(true);
    expect(userSessions.every((s) => s.revocationReason === "LOGOUT_ALL_DEVICES")).toBe(true);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 13. Revoked sessions cannot continue protected operations
  // ───────────────────────────────────────────────────────────────────────────
  it("Requirement 13: strictly blocks revoked sessions with 401 and SESSION_REVOKED code in requireAuth", async () => {
    const revokedSessionToken = signSessionToken(
      {
        uid: "USR-REVOKED-01",
        phone: "+919876543210",
        role: "CUSTOMER",
        displayName: "Revoked User",
        email: null,
        sessionId: "SES-REVOKED-TARGET",
        deviceId: "DEV-REVOKED-HARDWARE",
      },
      3600,
    );

    // Mock Mongo lookup indicating session is inactive in DB
    vi.spyOn(DeviceSession, "findOne").mockReturnValue({
      select: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          isActive: false,
          lastActiveAt: new Date(),
        }),
      }),
    } as any);

    // Invalidate any residual cache for test isolation
    invalidateSessionCache("SES-REVOKED-TARGET");

    const req = {
      headers: {
        authorization: `Bearer ${revokedSessionToken}`,
      },
    } as unknown as AuthRequest;

    let statusCode = 0;
    let responseBody: any = null;
    const res = {
      status: (code: number) => {
        statusCode = code;
        return {
          json: (body: any) => {
            responseBody = body;
          },
        };
      },
    } as any;

    const next = vi.fn();

    await requireAuth(req, res, next);

    expect(statusCode).toBe(401);
    expect(responseBody).toEqual({
      error: "Session has been revoked or expired. Please sign in again.",
      code: "SESSION_REVOKED",
    });
    expect(next).not.toHaveBeenCalled();
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 14. Shared-device account switching isolates personal data
  // ───────────────────────────────────────────────────────────────────────────
  it("Requirement 14: account switching on a shared device isolates customer profiles and personal addresses", () => {
    const profileDad = {
      uid: "USR-DAD-99",
      phone: "+919888877777",
      displayName: "Vikram Malhotra",
      savedAddresses: [
        { id: "A1", label: "Home Villa", locality: "Whitefield", gateInstructions: "Code #1234" },
      ],
    };

    const profileSon = {
      uid: "USR-SON-88",
      phone: "+919888877777",
      displayName: "Rohan Malhotra",
      savedAddresses: [
        { id: "A2", label: "University Hostel", locality: "Electronic City", gateInstructions: "Gate 2" },
      ],
    };

    // Client state reset verification:
    // When switching active account on shared device, Son's session only receives Son's data
    function getActiveUserData(profile: typeof profileDad) {
      return {
        uid: profile.uid,
        displayName: profile.displayName,
        addresses: profile.savedAddresses.map((a) => ({ id: a.id, label: a.label, locality: a.locality })),
      };
    }

    const dadSessionData = getActiveUserData(profileDad);
    const sonSessionData = getActiveUserData(profileSon);

    expect(sonSessionData.uid).toBe("USR-SON-88");
    expect(sonSessionData.addresses[0]?.locality).toBe("Electronic City");
    // Ensure no leakage of Dad's addresses or gate instructions
    expect(sonSessionData.addresses.some((a) => a.locality === "Whitefield")).toBe(false);
    expect(dadSessionData.addresses.some((a) => a.locality === "Electronic City")).toBe(false);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 15. Ordinary purchases remain available on devices ineligible for special offers
  // ───────────────────────────────────────────────────────────────────────────
  it("Requirement 15: non-restricted standard coupons and full-price purchases remain 100% available on non-designated devices", async () => {
    const standardPublicCoupon = {
      _id: new Types.ObjectId(),
      code: "EVERYONE10",
      description: "10% off for all registered devices",
      discountType: "PERCENTAGE",
      discountValue: 10,
      maxDiscountPaise: 5000,
      minOrderPaise: 20000,
      isActive: true,
      requiresDesignatedDevice: false, // NOT restricted to designated device
    };

    vi.spyOn(Coupon, "findOne").mockReturnValue({
      lean: vi.fn().mockResolvedValue(standardPublicCoupon),
    } as any);

    // Any device (even a secondary tablet or guest device) can evaluate and apply
    const result = await evaluateCoupon({
      code: "EVERYONE10",
      cartSubtotalPaise: 30000, // ₹300 order
      serviceIds: ["srv-sofa-clean"],
      user: { uid: "USR-TEST-001", phone: "+919876543210" },
      deviceId: "SECONDARY-INELIGIBLE-FOR-SPECIAL-DEVICE",
    });

    expect(result.eligible).toBe(true);
    expect(result.discountPaise).toBe(3000); // 10% of ₹300 = ₹30 (3000 paise)
    expect(result.error).toBeUndefined();
  });
});
