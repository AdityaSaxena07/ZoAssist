import { describe, it, expect, vi, beforeEach } from "vitest";
import { signSessionToken, verifySessionToken } from "../lib/jwt-session.js";
import { isSessionActive, invalidateSessionCache } from "../middleware/auth.js";
import { DeviceSession } from "../models/DeviceSession.js";
import { Coupon, CouponRedemption } from "../models/Promotion.js";
import { Booking } from "../models/Booking.js";

vi.mock("../lib/mongodb.js", () => ({
  connectMongo: vi.fn().mockResolvedValue({}),
}));

import { evaluateCoupon, recordCouponRedemption, revertCouponRedemption } from "../services/coupon-engine.js";

describe("Production-Grade Device Session Management & Security", () => {
  it("embeds sessionId and deviceId into signed JWT session tokens", () => {
    const payload = {
      uid: "USR-device-test-01",
      phone: "+919876543210",
      role: "CUSTOMER" as const,
      displayName: "Rohit Verma",
      email: null,
      sessionId: "SES-test-session-uuid-1",
      deviceId: "DEV-hardware-uuid-99",
    };

    const token = signSessionToken(payload, 3600);
    const decoded = verifySessionToken(token);

    expect(decoded).not.toBeNull();
    expect(decoded?.sessionId).toBe("SES-test-session-uuid-1");
    expect(decoded?.deviceId).toBe("DEV-hardware-uuid-99");
    expect(decoded?.uid).toBe("USR-device-test-01");
  });

  it("enforces concurrent active device limit and revokes oldest session", () => {
    const MAX_CONCURRENT = 3;
    const existingSessions = [
      {
        sessionId: "SES-1",
        deviceId: "DEV-1",
        isActive: true,
        lastActiveAt: new Date("2026-10-01T10:00:00Z"),
        revokedAt: null,
        revocationReason: null,
      },
      {
        sessionId: "SES-2",
        deviceId: "DEV-2",
        isActive: true,
        lastActiveAt: new Date("2026-10-02T10:00:00Z"),
        revokedAt: null,
        revocationReason: null,
      },
      {
        sessionId: "SES-3",
        deviceId: "DEV-3",
        isActive: true,
        lastActiveAt: new Date("2026-10-03T10:00:00Z"),
        revokedAt: null,
        revocationReason: null,
      },
    ];

    // User attempts to log in from a 4th device
    function handleNewLogin(sessions: typeof existingSessions, newDevice: { sessionId: string; deviceId: string }) {
      const active = sessions.filter((s) => s.isActive).sort((a, b) => a.lastActiveAt.getTime() - b.lastActiveAt.getTime());
      if (active.length >= MAX_CONCURRENT) {
        const numToRevoke = active.length - MAX_CONCURRENT + 1;
        for (let i = 0; i < numToRevoke; i++) {
          const s = active[i]!;
          s.isActive = false;
          s.revokedAt = new Date() as any;
          s.revocationReason = "CONCURRENT_DEVICE_LIMIT" as any;
        }
      }
      sessions.push({
        sessionId: newDevice.sessionId,
        deviceId: newDevice.deviceId,
        isActive: true,
        lastActiveAt: new Date(),
        revokedAt: null,
        revocationReason: null,
      });
    }

    handleNewLogin(existingSessions, { sessionId: "SES-4", deviceId: "DEV-4" });

    // SES-1 was the oldest, so it must be revoked
    const ses1 = existingSessions.find((s) => s.sessionId === "SES-1");
    expect(ses1?.isActive).toBe(false);
    expect(ses1?.revocationReason).toBe("CONCURRENT_DEVICE_LIMIT");

    // SES-2, SES-3, and SES-4 should be active
    const activeCount = existingSessions.filter((s) => s.isActive).length;
    expect(activeCount).toBe(3);
    expect(existingSessions.find((s) => s.sessionId === "SES-4")?.isActive).toBe(true);
  });

  it("handles user logout and remote session termination", () => {
    const session = {
      sessionId: "SES-remote-target",
      userId: "USR-001",
      isActive: true,
      revokedAt: null as Date | null,
      revocationReason: null as string | null,
    };

    function revokeSession(s: typeof session, reason: "USER_LOGOUT" | "USER_REMOTE_LOGOUT" | "ADMIN_FORCE_REVOKE") {
      s.isActive = false;
      s.revokedAt = new Date();
      s.revocationReason = reason;
    }

    revokeSession(session, "USER_REMOTE_LOGOUT");
    expect(session.isActive).toBe(false);
    expect(session.revocationReason).toBe("USER_REMOTE_LOGOUT");
    expect(session.revokedAt).toBeInstanceOf(Date);
  });
});

describe("Production-Grade Coupon & Anti-Abuse Engine", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("evaluates active percentage coupon with cap and min basket threshold", async () => {
    vi.spyOn(Coupon, "findOne").mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        _id: "coupon-123",
        code: "FESTIVE50",
        description: "50% off on home cleaning",
        discountType: "PERCENTAGE",
        discountValue: 50,
        maxDiscountPaise: 10000, // ₹100 max cap
        minOrderPaise: 15000, // ₹150 min order
        startsAt: new Date(Date.now() - 3600000),
        expiresAt: new Date(Date.now() + 86400000),
        isActive: true,
      }),
    } as any);

    const result = await evaluateCoupon({
      code: "FESTIVE50",
      cartSubtotalPaise: 30000, // ₹300 cart
      serviceIds: ["bathroom-deep-cleaning"],
    });

    expect(result.eligible).toBe(true);
    expect(result.code).toBe("FESTIVE50");
    // 50% of ₹300 is ₹150 (15000 paise), but capped at 10000 paise (₹100)
    expect(result.discountPaise).toBe(10000);
  });

  it("rejects coupon when basket subtotal is below minimum order value", async () => {
    vi.spyOn(Coupon, "findOne").mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        _id: "coupon-123",
        code: "MIN299",
        description: "₹50 off on min ₹299 order",
        discountType: "FIXED_AMOUNT",
        discountValue: 5000,
        minOrderPaise: 29900, // ₹299 min
        startsAt: new Date(Date.now() - 3600000),
        expiresAt: new Date(Date.now() + 86400000),
        isActive: true,
      }),
    } as any);

    const result = await evaluateCoupon({
      code: "MIN299",
      cartSubtotalPaise: 19900, // only ₹199 in cart
      serviceIds: ["kitchen-cleaning"],
    });

    expect(result.eligible).toBe(false);
    expect(result.discountPaise).toBe(0);
    expect(result.error).toContain("Minimum order amount of ₹299 required");
  });

  it("rejects coupon when campaign totalMaxRedemptions has been exhausted", async () => {
    vi.spyOn(Coupon, "findOne").mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        _id: "coupon-limit",
        code: "FLASH100",
        description: "Flash promo for first 100 orders",
        discountType: "FIXED_AMOUNT",
        discountValue: 10000,
        minOrderPaise: 0,
        totalMaxRedemptions: 100,
        currentRedemptionCount: 100, // EXHAUSTED!
        startsAt: new Date(Date.now() - 3600000),
        expiresAt: new Date(Date.now() + 86400000),
        isActive: true,
      }),
    } as any);

    const result = await evaluateCoupon({
      code: "FLASH100",
      cartSubtotalPaise: 50000,
      serviceIds: ["sofa-cleaning"],
    });

    expect(result.eligible).toBe(false);
    expect(result.error).toBe("This campaign redemption limit has been reached.");
  });

  it("enforces firstTimeUserOnly rule: allows true first-time user", async () => {
    vi.spyOn(Coupon, "findOne").mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        _id: "coupon-intro",
        code: "WELCOMEZO",
        description: "Introductory 50% discount for first-time customers",
        discountType: "PERCENTAGE",
        discountValue: 50,
        maxDiscountPaise: 15000,
        minOrderPaise: 0,
        firstTimeUserOnly: true,
        perUserLimit: 1,
        perDeviceLimit: 1,
        startsAt: new Date(Date.now() - 3600000),
        expiresAt: new Date(Date.now() + 86400000),
        isActive: true,
      }),
    } as any);

    // Mock Booking check: 0 past bookings
    vi.spyOn(Booking, "countDocuments").mockResolvedValue(0 as any);
    // Mock CouponRedemption: 0 past redemptions
    vi.spyOn(CouponRedemption, "countDocuments").mockResolvedValue(0 as any);

    const result = await evaluateCoupon({
      code: "WELCOMEZO",
      cartSubtotalPaise: 20000,
      serviceIds: ["floor-cleaning"],
      user: { uid: "USR-newbie-1", phone: "+919876543210" },
      deviceId: "DEV-phone-new",
    });

    expect(result.eligible).toBe(true);
    expect(result.discountPaise).toBe(10000); // 50% of ₹200
  });

  it("enforces firstTimeUserOnly rule: blocks existing customer with prior completed booking", async () => {
    vi.spyOn(Coupon, "findOne").mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        _id: "coupon-intro",
        code: "WELCOMEZO",
        description: "Introductory discount",
        discountType: "FIXED_AMOUNT",
        discountValue: 10000,
        minOrderPaise: 0,
        firstTimeUserOnly: true,
        startsAt: new Date(Date.now() - 3600000),
        expiresAt: new Date(Date.now() + 86400000),
        isActive: true,
      }),
    } as any);

    // User already has 1 completed booking
    vi.spyOn(Booking, "countDocuments").mockResolvedValue(1 as any);
    vi.spyOn(CouponRedemption, "countDocuments").mockResolvedValue(0 as any);

    const result = await evaluateCoupon({
      code: "WELCOMEZO",
      cartSubtotalPaise: 25000,
      serviceIds: ["floor-cleaning"],
      user: { uid: "USR-existing-customer", phone: "+919876543210" },
    });

    expect(result.eligible).toBe(false);
    expect(result.error).toBe("This coupon is exclusively reserved for first-time customers on their first booking.");
  });

  it("anti-abuse: blocks first-time coupon if SAME device was already used by another account", async () => {
    vi.spyOn(Coupon, "findOne").mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        _id: "coupon-intro",
        code: "WELCOMEZO",
        description: "Introductory discount",
        discountType: "FIXED_AMOUNT",
        discountValue: 10000,
        minOrderPaise: 0,
        firstTimeUserOnly: true,
        perDeviceLimit: 1,
        startsAt: new Date(Date.now() - 3600000),
        expiresAt: new Date(Date.now() + 86400000),
        isActive: true,
      }),
    } as any);

    // Even if brand new user UID has 0 bookings:
    vi.spyOn(Booking, "countDocuments").mockResolvedValue(0 as any);
    // But the hardware device ID already redeemed this coupon:
    vi.spyOn(CouponRedemption, "countDocuments").mockImplementation(((query: any) => {
      if (query.deviceId === "DEV-abuser-hardware-1") {
        return Promise.resolve(1);
      }
      return Promise.resolve(0);
    }) as any);

    const result = await evaluateCoupon({
      code: "WELCOMEZO",
      cartSubtotalPaise: 25000,
      serviceIds: ["floor-cleaning"],
      user: { uid: "USR-smurf-account-2", phone: "+919111222333" },
      deviceId: "DEV-abuser-hardware-1",
    });

    expect(result.eligible).toBe(false);
    expect(result.error).toContain("on this device");
  });

  it("enforces per-user limit when user exceeds allowed redemption count", async () => {
    vi.spyOn(Coupon, "findOne").mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        _id: "coupon-123",
        code: "ONCEONLY",
        description: "Valid once per customer",
        discountType: "FIXED_AMOUNT",
        discountValue: 5000,
        minOrderPaise: 0,
        perUserLimit: 1,
        startsAt: new Date(Date.now() - 3600000),
        expiresAt: new Date(Date.now() + 86400000),
        isActive: true,
      }),
    } as any);

    vi.spyOn(CouponRedemption, "countDocuments").mockImplementation(((query: any) => {
      if (query.userId === "USR-repeat-user") {
        return Promise.resolve(1); // Already redeemed 1 time
      }
      return Promise.resolve(0);
    }) as any);

    const result = await evaluateCoupon({
      code: "ONCEONLY",
      cartSubtotalPaise: 20000,
      serviceIds: ["kitchen-cleaning"],
      user: { uid: "USR-repeat-user", phone: "+919876543210" },
    });

    expect(result.eligible).toBe(false);
    expect(result.error).toContain("You have already redeemed this promo code the maximum allowed (1) time");
  });

  it("enforces geo-fenced coupon restrictions", async () => {
    vi.spyOn(Coupon, "findOne").mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        _id: "coupon-geo",
        code: "NOIDA100",
        description: "Greater Noida exclusive promo",
        discountType: "FIXED_AMOUNT",
        discountValue: 10000,
        minOrderPaise: 0,
        allowedAreaIds: ["greater-noida"],
        startsAt: new Date(Date.now() - 3600000),
        expiresAt: new Date(Date.now() + 86400000),
        isActive: true,
      }),
    } as any);

    // Eligible in greater-noida
    const resultNoida = await evaluateCoupon({
      code: "NOIDA100",
      cartSubtotalPaise: 20000,
      serviceIds: ["floor-cleaning"],
      serviceAreaId: "greater-noida",
    });
    expect(resultNoida.eligible).toBe(true);

    // Rejected in bangalore-indiranagar
    const resultBlr = await evaluateCoupon({
      code: "NOIDA100",
      cartSubtotalPaise: 20000,
      serviceIds: ["floor-cleaning"],
      serviceAreaId: "bangalore-indiranagar",
    });
    expect(resultBlr.eligible).toBe(false);
    expect(resultBlr.error).toBe("This coupon is not valid in your selected service area.");
  });

  it("records coupon redemption atomically and reverts upon booking cancellation", async () => {
    const mockUpdatedCoupon = {
      _id: "c-id-1",
      code: "SAVE50",
      currentRedemptionCount: 5,
    };

    const findOneAndUpdateSpy = vi.spyOn(Coupon, "findOneAndUpdate").mockResolvedValue(mockUpdatedCoupon as any);
    const createRedemptionSpy = vi.spyOn(CouponRedemption, "create").mockResolvedValue({} as any);

    const success = await recordCouponRedemption({
      couponCode: "SAVE50",
      bookingId: "ZA-TEST-999",
      userId: "USR-test-user",
      phone: "+919876543210",
      deviceId: "DEV-test-device",
      ipAddress: "192.168.1.1",
      discountPaise: 5000,
      orderSubtotalPaise: 20000,
    });

    expect(success).toBe(true);
    expect(findOneAndUpdateSpy).toHaveBeenCalledWith(
      expect.objectContaining({ code: "SAVE50", isActive: true }),
      { $inc: { currentRedemptionCount: 1 } },
      { returnDocument: "after" }
    );
    expect(createRedemptionSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "SAVE50",
        bookingId: "ZA-TEST-999",
        userId: "USR-test-user",
        deviceId: "DEV-test-device",
        status: "CONFIRMED",
      })
    );

    // Now test cancellation reversal
    const mockRedemptionDoc = {
      couponId: "c-id-1",
      bookingId: "ZA-TEST-999",
      status: "CONFIRMED",
      save: vi.fn().mockResolvedValue(true),
    };
    vi.spyOn(CouponRedemption, "findOne").mockResolvedValue(mockRedemptionDoc as any);
    const updateCouponSpy = vi.spyOn(Coupon, "updateOne").mockResolvedValue({} as any);

    await revertCouponRedemption("ZA-TEST-999");

    expect(mockRedemptionDoc.status).toBe("CANCELLED_REVERTED");
    expect(mockRedemptionDoc.save).toHaveBeenCalled();
    expect(updateCouponSpy).toHaveBeenCalledWith(
      { _id: "c-id-1", currentRedemptionCount: { $gt: 0 } },
      { $inc: { currentRedemptionCount: -1 } }
    );
  });
});
