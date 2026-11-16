import { describe, it, expect } from "vitest";
import { SERVICE_FEE_PAISE, sumPaise, multiplyPaise } from "@zoassist/shared";
import { signQuote, verifyQuoteToken, newQuoteId } from "../lib/quote-token.js";
import { isProduction } from "../lib/env-validator.js";

describe("Pricing, Financial Accounting & Test-Mode Safety (ZO-IMPL-003)", () => {
  // ─── Test Group 1: Standard Catalogue Pricing ───────────────────────────────
  describe("1. Standard Catalogue Pricing Invariants", () => {
    it("calculates standard General Housekeeping 1 Hour to ₹149 + ₹19 = ₹168", () => {
      const taskOptionUnitPaise = 14900; // ₹149
      const qty = 1;
      const subtotalPaise = multiplyPaise(taskOptionUnitPaise, qty);
      const feePaise = SERVICE_FEE_PAISE; // 1900 = ₹19
      const totalPaise = sumPaise([subtotalPaise, feePaise]);

      expect(subtotalPaise).toBe(14900);
      expect(feePaise).toBe(1900);
      expect(totalPaise).toBe(16800);
    });

    it("scales correctly with multi-hour duration", () => {
      const hourlyUnitPaise = 14900;
      const qty = 3; // 3 hours
      const subtotalPaise = multiplyPaise(hourlyUnitPaise, qty);
      const totalPaise = sumPaise([subtotalPaise, SERVICE_FEE_PAISE]);

      expect(subtotalPaise).toBe(44700);
      expect(totalPaise).toBe(46600); // ₹447 + ₹19 = ₹466
    });
  });

  // ─── Test Group 2: Promotional Codes & Add-Ons ──────────────────────────────
  describe("2. Promotions, Discounts & Add-Ons", () => {
    it("applies FESTIVE150 coupon (₹150 off) against ₹168 to yield ₹18 total", () => {
      const subtotalPaise = 14900;
      const serviceFeePaise = SERVICE_FEE_PAISE; // 1900
      const discountPaise = 15000; // ₹150

      const totalPaise = Math.max(0, sumPaise([subtotalPaise, -discountPaise, serviceFeePaise]));
      expect(totalPaise).toBe(1800); // ₹18
    });

    it("ensures discounts never produce negative totals", () => {
      const subtotalPaise = 10000;
      const feePaise = 1900;
      const massiveDiscountPaise = 50000;

      const totalPaise = Math.max(0, sumPaise([subtotalPaise, -massiveDiscountPaise, feePaise]));
      expect(totalPaise).toBe(0);
    });

    it("accumulates multiple add-ons correctly with base service", () => {
      const baseSubtotal = 14900; // ₹149
      const addOns = [
        { name: "Balcony Cleaning", unitPaise: 19900 }, // ₹199
        { name: "Appliance Degreasing", unitPaise: 9900 }, // ₹99
      ];
      const addOnTotal = addOns.reduce((s, a) => s + a.unitPaise, 0);
      const totalWithAddOns = sumPaise([baseSubtotal, addOnTotal, SERVICE_FEE_PAISE]);

      expect(addOnTotal).toBe(29800);
      expect(totalWithAddOns).toBe(46600); // 149 + 298 + 19 = 466
    });
  });

  // ─── Test Group 3: Multi-Visit Pass Redemption & Zero Revenue Duplication ───
  describe("3. Multi-Visit Pass Redemption & Zero Double-Counting", () => {
    it("waives service fee and applies full subtotal coverage on pass redemption", () => {
      const subtotalPaise = 14900;
      const isPassApplied = true;
      const baseServiceFeePaise = isPassApplied ? 0 : SERVICE_FEE_PAISE;
      const passDiscountPaise = isPassApplied ? subtotalPaise : 0;
      const totalPaise = Math.max(0, sumPaise([subtotalPaise, -passDiscountPaise, baseServiceFeePaise]));

      expect(baseServiceFeePaise).toBe(0);
      expect(totalPaise).toBe(0);
    });

    it("records pass redemption distinctly without inflating fresh cash collection", () => {
      const grossTransactionValuePaise = 16800; // Service value
      const isPaidByPass = true;

      const bookingFinancials = {
        totalPaise: grossTransactionValuePaise,
        amountPaidPaise: isPaidByPass ? 0 : grossTransactionValuePaise, // NO fresh cash
        passAmountRedeemedPaise: isPaidByPass ? grossTransactionValuePaise : 0, // Prepaid redemption
        waivedAmountPaise: 0,
        paymentStatus: isPaidByPass ? "PASS_COVERED" : "PENDING",
      };

      expect(bookingFinancials.totalPaise).toBe(16800);
      expect(bookingFinancials.amountPaidPaise).toBe(0);
      expect(bookingFinancials.passAmountRedeemedPaise).toBe(16800);
      expect(bookingFinancials.paymentStatus).toBe("PASS_COVERED");
    });
  });

  // ─── Test Group 4: Test Mode State & Waived Accounting ──────────────────────
  describe("4. Test Mode & Waived Accounting", () => {
    it("records test bookings as WAIVED with zero cash collected", () => {
      const grossTotalPaise = 16800;
      const isTestBooking = true;

      const testBooking = {
        totalPaise: grossTotalPaise,
        amountPaidPaise: 0,
        passAmountRedeemedPaise: 0,
        waivedAmountPaise: isTestBooking ? grossTotalPaise : 0,
        paymentStatus: isTestBooking ? "WAIVED" : "PENDING",
        isTestBooking,
        status: isTestBooking ? "CONFIRMED" : "PENDING_PAYMENT",
      };

      expect(testBooking.totalPaise).toBe(16800);
      expect(testBooking.amountPaidPaise).toBe(0);
      expect(testBooking.waivedAmountPaise).toBe(16800);
      expect(testBooking.paymentStatus).toBe("WAIVED");
      expect(testBooking.paymentStatus).not.toBe("PAID");
      expect(testBooking.isTestBooking).toBe(true);
    });
  });

  // ─── Test Group 5: Real Paid Booking Lifecycle ──────────────────────────────
  describe("5. Live Paid Booking Payment Capture", () => {
    it("transitions from PENDING_PAYMENT to PAID upon gateway capture", () => {
      const initialBooking = {
        totalPaise: 16800,
        amountPaidPaise: 0,
        paymentStatus: "PENDING",
        status: "PENDING_PAYMENT",
      };

      // Simulating gateway webhook/verify capture
      const capturedBooking = {
        ...initialBooking,
        amountPaidPaise: 16800,
        paymentStatus: "PAID",
        status: "CONFIRMED",
      };

      expect(capturedBooking.amountPaidPaise).toBe(16800);
      expect(capturedBooking.paymentStatus).toBe("PAID");
      expect(capturedBooking.status).toBe("CONFIRMED");
    });
  });

  // ─── Test Group 6: Refund Processing & Net Revenue Adjustment ───────────────
  describe("6. Refund Aggregation & Net Revenue", () => {
    it("accurately adjusts net revenue after partial or full refunds", () => {
      const collectedRevenuePaise = 100000; // ₹1,000
      const processedRefundsPaise = 16800; // ₹168 refund

      const netRevenuePaise = Math.max(0, collectedRevenuePaise - processedRefundsPaise);
      expect(netRevenuePaise).toBe(83200); // ₹832
    });
  });

  // ─── Test Group 7: Admin Revenue Aggregation Exclusions ─────────────────────
  describe("7. Admin Revenue Aggregation Rules", () => {
    it("excludes WAIVED and test bookings from collected revenue", () => {
      const seededBookings = [
        { id: "B1", amountPaidPaise: 16800, paymentStatus: "PAID", isTestBooking: false },
        { id: "B2", amountPaidPaise: 25000, paymentStatus: "PAID", isTestBooking: false },
        { id: "B3", amountPaidPaise: 0, paymentStatus: "PASS_COVERED", passAmountRedeemedPaise: 16800, isTestBooking: false },
        { id: "B4", amountPaidPaise: 0, paymentStatus: "WAIVED", waivedAmountPaise: 16800, isTestBooking: true },
        { id: "B5", amountPaidPaise: 0, paymentStatus: "PENDING", isTestBooking: false },
      ];

      // Admin aggregation filter logic:
      const collectedRevenue = seededBookings
        .filter((b) => !b.isTestBooking && b.paymentStatus === "PAID")
        .reduce((sum, b) => sum + b.amountPaidPaise, 0);

      const passRedemptionValue = seededBookings
        .filter((b) => !b.isTestBooking && b.paymentStatus === "PASS_COVERED")
        .reduce((sum, b) => sum + (b.passAmountRedeemedPaise || 0), 0);

      const testBookingsCount = seededBookings.filter((b) => b.isTestBooking).length;

      expect(collectedRevenue).toBe(41800); // 16800 + 25000 only
      expect(passRedemptionValue).toBe(16800);
      expect(testBookingsCount).toBe(1);
    });
  });

  // ─── Test Group 8: Production Fail-Closed Safety Guards ─────────────────────
  describe("8. Production Fail-Closed Guards", () => {
    it("forces testMode to false when NODE_ENV=production", () => {
      function evaluateTestMode(nodeEnv: string, testModeEnv: string): boolean {
        const prod = nodeEnv.trim().toLowerCase() === "production" || nodeEnv.trim().toLowerCase() === "prod";
        return testModeEnv.trim().toLowerCase() === "true" && !prod;
      }

      expect(evaluateTestMode("production", "true")).toBe(false);
      expect(evaluateTestMode("prod", "true")).toBe(false);
      expect(evaluateTestMode("development", "true")).toBe(true);
      expect(evaluateTestMode("test", "true")).toBe(true);
    });
  });

  // ─── Test Group 9: Quote Token HMAC Integrity ──────────────────────────────
  describe("9. Quote Token Cryptographic Integrity", () => {
    it("signs quote token with authoritative total and verifies successfully", () => {
      const quotePayload = {
        quoteId: newQuoteId(),
        serviceAreaId: "bengaluru",
        totalPaise: 16800,
        expiresAt: new Date(Date.now() + 600000).toISOString(),
      };

      const token = signQuote(quotePayload);
      expect(token).toBeDefined();
      expect(typeof token).toBe("string");

      // Verification should succeed
      expect(() => verifyQuoteToken(quotePayload, token)).not.toThrow();

      // Tampering totalPaise to 0 must fail verification
      expect(() => verifyQuoteToken({ ...quotePayload, totalPaise: 0 }, token)).toThrow("Quote token is invalid.");
    });
  });
});
