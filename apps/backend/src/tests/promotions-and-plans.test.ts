import { describe, it, expect } from "vitest";

describe("Promotions & Coupon Calculations", () => {
  function calculateCouponDiscount(params: {
    discountType: "PERCENTAGE" | "FIXED_AMOUNT";
    discountValue: number;
    maxDiscountPaise?: number | null;
    minOrderPaise: number;
    cartSubtotalPaise: number;
    expiresAt: Date;
  }): { valid: boolean; discountPaise: number; error?: string } {
    if (new Date() > params.expiresAt) {
      return { valid: false, discountPaise: 0, error: "Coupon expired" };
    }
    if (params.cartSubtotalPaise < params.minOrderPaise) {
      return { valid: false, discountPaise: 0, error: "Below minimum order value" };
    }
    let discountPaise = 0;
    if (params.discountType === "PERCENTAGE") {
      discountPaise = Math.round((params.cartSubtotalPaise * params.discountValue) / 100);
      if (params.maxDiscountPaise && discountPaise > params.maxDiscountPaise) {
        discountPaise = params.maxDiscountPaise;
      }
    } else {
      discountPaise = Math.min(params.discountValue, params.cartSubtotalPaise);
    }
    return { valid: true, discountPaise };
  }

  it("applies percentage discount with max discount cap", () => {
    // 50% discount on ₹300 (30,000 paise) = ₹150, but cap is ₹100 (10,000 paise)
    const res = calculateCouponDiscount({
      discountType: "PERCENTAGE",
      discountValue: 50,
      maxDiscountPaise: 10000,
      minOrderPaise: 19900,
      cartSubtotalPaise: 30000,
      expiresAt: new Date(Date.now() + 86400000),
    });
    expect(res.valid).toBe(true);
    expect(res.discountPaise).toBe(10000);
  });

  it("applies fixed amount discount up to cart subtotal", () => {
    const res = calculateCouponDiscount({
      discountType: "FIXED_AMOUNT",
      discountValue: 5000, // ₹50
      minOrderPaise: 24900,
      cartSubtotalPaise: 29900,
      expiresAt: new Date(Date.now() + 86400000),
    });
    expect(res.valid).toBe(true);
    expect(res.discountPaise).toBe(5000);
  });

  it("rejects coupon when basket subtotal is below minimum order value", () => {
    const res = calculateCouponDiscount({
      discountType: "PERCENTAGE",
      discountValue: 50,
      minOrderPaise: 19900, // ₹199 min
      cartSubtotalPaise: 14900, // ₹149 cart
      expiresAt: new Date(Date.now() + 86400000),
    });
    expect(res.valid).toBe(false);
    expect(res.error).toBe("Below minimum order value");
  });

  it("rejects expired coupon", () => {
    const res = calculateCouponDiscount({
      discountType: "PERCENTAGE",
      discountValue: 20,
      minOrderPaise: 0,
      cartSubtotalPaise: 50000,
      expiresAt: new Date(Date.now() - 3600000), // expired 1 hr ago
    });
    expect(res.valid).toBe(false);
    expect(res.error).toBe("Coupon expired");
  });
});

describe("Subscription Schedule Generation", () => {
  function generateVisits(params: {
    startDateStr: string;
    totalVisits: number;
    billingFrequency: "DAILY" | "WEEKLY" | "MONTHLY";
  }): Array<{ visitNumber: number; date: string }> {
    const visits = [];
    const start = new Date(params.startDateStr);
    for (let i = 0; i < params.totalVisits; i++) {
      const vDate = new Date(start);
      if (params.billingFrequency === "DAILY") {
        vDate.setDate(start.getDate() + i);
      } else if (params.billingFrequency === "WEEKLY") {
        vDate.setDate(start.getDate() + i * 7);
      } else {
        vDate.setMonth(start.getMonth() + i);
      }
      visits.push({
        visitNumber: i + 1,
        date: vDate.toISOString().slice(0, 10),
      });
    }
    return visits;
  }

  it("generates consecutive daily visits for daily plan", () => {
    const visits = generateVisits({
      startDateStr: "2026-11-01",
      totalVisits: 7,
      billingFrequency: "DAILY",
    });
    expect(visits).toHaveLength(7);
    expect(visits[0]?.date).toBe("2026-11-01");
    expect(visits[1]?.date).toBe("2026-11-02");
    expect(visits[6]?.date).toBe("2026-11-07");
    expect(visits[6]?.visitNumber).toBe(7);
  });

  it("generates weekly spaced visits for weekly plan", () => {
    const visits = generateVisits({
      startDateStr: "2026-11-01",
      totalVisits: 4,
      billingFrequency: "WEEKLY",
    });
    expect(visits).toHaveLength(4);
    expect(visits[0]?.date).toBe("2026-11-01");
    expect(visits[1]?.date).toBe("2026-11-08");
    expect(visits[2]?.date).toBe("2026-11-15");
    expect(visits[3]?.date).toBe("2026-11-22");
  });
});
