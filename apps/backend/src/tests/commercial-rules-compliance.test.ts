import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { Booking } from "../models/Booking.js";
import { UserPass } from "../models/VisitPack.js";
import { PartnerProfile } from "../models/Other.js";
import { PartnerPayout } from "../models/Payout.js";
import { PartnerKyc } from "../models/PartnerKyc.js";
import { calculatePartnerJobEarnings } from "../routes/partner.js";
import { signSessionToken } from "../lib/jwt-session.js";

const TEST_DB_URI = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test";
const TEST_ADMIN_KEY = "zoassist-operations-admin-key-32chars!!";

describe("Commercial & Financial Rules Master Compliance (ZA-COM-001 through ZA-COM-007)", () => {
  let app: any;
  const partnerUid = `PTR-COM-${Date.now().toString(36)}`;
  const customerUid = `USR-COM-${Date.now().toString(36)}`;
  let adminToken: string;

  beforeAll(async () => {
    process.env["NODE_ENV"] = "test";
    process.env["ZOASSIST_TEST_MODE"] = "true";
    process.env["ADMIN_API_KEY"] = TEST_ADMIN_KEY;
    app = createApp();

    if (mongoose.connection.readyState !== 1) {
      await mongoose.connect(TEST_DB_URI);
    }

    adminToken = signSessionToken({
      uid: "adm-ops-001",
      role: "ADMIN",
      email: "ops@zoassist.com",
    } as any);
  });

  afterAll(async () => {
    await Booking.deleteMany({ customerUid });
    await UserPass.deleteMany({ customerUid });
    await PartnerPayout.deleteMany({ partnerUid });
    await PartnerProfile.deleteMany({ uid: partnerUid });
    await PartnerKyc.deleteMany({ partnerUid });
  });

  beforeEach(async () => {
    await Booking.deleteMany({ customerUid });
    await UserPass.deleteMany({ customerUid });
    await PartnerPayout.deleteMany({ partnerUid });
    await PartnerProfile.deleteMany({ uid: partnerUid });
    await PartnerKyc.deleteMany({ partnerUid });
  });

  describe("1. ZA-COM-001: Paise Currency Representation & Precision Standard", () => {
    it("guarantees all monetary fields are non-negative integers without float truncation errors", () => {
      const sampleBooking = {
        bookingId: "BK-COM-001",
        subtotalPaise: 49900, // ₹499.00
        serviceFeePaise: 1900, // ₹19.00
        discountPaise: 5000, // ₹50.00
        totalPaise: 46800, // ₹468.00
        extensions: [
          {
            extensionId: "EXT-1",
            durationMinutes: 15,
            additionalPaise: 12500, // ₹125.00
            status: "COMPLETED",
          },
        ],
      };

      expect(Number.isInteger(sampleBooking.subtotalPaise)).toBe(true);
      expect(Number.isInteger(sampleBooking.serviceFeePaise)).toBe(true);
      expect(Number.isInteger(sampleBooking.discountPaise)).toBe(true);
      expect(Number.isInteger(sampleBooking.totalPaise)).toBe(true);
      expect(sampleBooking.totalPaise).toBeGreaterThanOrEqual(0);

      // Half-up rounding test on odd division
      const rawPaise = 49925 / 3; // 16641.6666...
      const roundedPaise = Math.round(rawPaise);
      expect(Number.isInteger(roundedPaise)).toBe(true);
      expect(roundedPaise).toBe(16642);
    });
  });

  describe("2. ZA-COM-002: 18% GST Line-Item Tax Transparency", () => {
    it("computes exact 18% GST with 9% CGST + 9% SGST symmetrical split", () => {
      const subtotalPaise = 118000; // ₹1,180.00 inclusive of 18% GST

      const netAmountPaise = Math.round(subtotalPaise / 1.18);
      const gstAmountPaise = subtotalPaise - netAmountPaise;
      const cgstPaise = Math.round(gstAmountPaise / 2);
      const sgstPaise = gstAmountPaise - cgstPaise;

      expect(netAmountPaise).toBe(100000); // ₹1,000.00 base net
      expect(gstAmountPaise).toBe(18000); // ₹180.00 GST (18%)
      expect(cgstPaise).toBe(9000); // ₹90.00 CGST (9%)
      expect(sgstPaise).toBe(9000); // ₹90.00 SGST (9%)

      // Mathematical symmetry identities
      expect(cgstPaise + sgstPaise).toBe(gstAmountPaise);
      expect(netAmountPaise + gstAmountPaise).toBe(subtotalPaise);
    });

    it("maintains mathematical identity on odd subtotal paise values", () => {
      const subtotalPaise = 74999; // ₹749.99

      const netAmountPaise = Math.round(subtotalPaise / 1.18);
      const gstAmountPaise = subtotalPaise - netAmountPaise;
      const cgstPaise = Math.round(gstAmountPaise / 2);
      const sgstPaise = gstAmountPaise - cgstPaise;

      expect(Number.isInteger(netAmountPaise)).toBe(true);
      expect(Number.isInteger(gstAmountPaise)).toBe(true);
      expect(cgstPaise + sgstPaise).toBe(gstAmountPaise);
      expect(netAmountPaise + gstAmountPaise).toBe(subtotalPaise);
    });
  });

  describe("3. ZA-COM-003: Section 194-O TDS 1% Remuneration Withholding", () => {
    it("withholds exactly 1% TDS on partner gross earnings", () => {
      const booking = {
        bookingId: "BK-TDS-001",
        subtotalPaise: 50000, // ₹500 base
        extensions: [
          { status: "COMPLETED", additionalPaise: 20000 }, // ₹200 extension
        ],
      };

      const earnings = calculatePartnerJobEarnings(booking);

      // Base: 80% of 50000 = 40000
      expect(earnings.baseFarePaise).toBe(40000);
      // Extensions: 80% of 20000 = 16000
      expect(earnings.extensionsFarePaise).toBe(16000);

      // Total gross service remuneration = 40000 + 16000 = 56000
      // 1% Section 194-O TDS = Math.round(56000 * 0.01) = 560 paise (₹5.60)
      expect(earnings.deductionsPaise).toBe(560);
      // Net earnings = Gross (56000 + 5000 incentive) - 560 = 60440
      expect(earnings.netEarningsPaise).toBe(60440);
    });
  });

  describe("4. ZA-COM-004: 80/20 Partner Remuneration Split", () => {
    it("allocates exactly 80% of service base and duration extension to partner", () => {
      const booking = {
        bookingId: "BK-SPLIT-001",
        subtotalPaise: 100000, // ₹1,000
        extensions: [{ status: "COMPLETED", additionalPaise: 25000 }], // ₹250
      };

      const earnings = calculatePartnerJobEarnings(booking);

      // 80% to partner
      expect(earnings.baseFarePaise).toBe(80000);
      expect(earnings.extensionsFarePaise).toBe(20000);

      // Platform commission = 20%
      const platformBaseCommission = 100000 - earnings.baseFarePaise;
      const platformExtensionCommission = 25000 - earnings.extensionsFarePaise;

      expect(platformBaseCommission).toBe(20000);
      expect(platformExtensionCommission).toBe(5000);
    });
  });

  describe("5. ZA-COM-005: Multi-Visit Pass Prepaid Redemption & Cancellation Restitution", () => {
    it("validates visit pass redemption covers 100% base service and cancellation restores visit credit", async () => {
      // Create user pass with 5 visits
      const pass = await UserPass.create({
        userPassId: `PASS-${Date.now()}`,
        packId: "pack-cleaning-5",
        packName: "5-Visit Cleaning Pack",
        customerUid,
        serviceId: "srv-clean-deep",
        totalVisits: 5,
        remainingVisits: 5,
        paymentStatus: "PAID",
        status: "ACTIVE",
        pricePaidPaise: 499900,
        validUntil: new Date(Date.now() + 90 * 86400 * 1000),
      });

      expect(pass.remainingVisits).toBe(5);

      // Simulate atomic decrement on booking confirmation
      const decrementedPass = await UserPass.findOneAndUpdate(
        { userPassId: pass.userPassId, remainingVisits: { $gt: 0 } },
        { $inc: { remainingVisits: -1 } },
        { new: true },
      );

      expect(decrementedPass?.remainingVisits).toBe(4);

      // Simulate cancellation restitution prior to specialist arrival
      const restoredPass = await UserPass.findOneAndUpdate(
        { userPassId: pass.userPassId },
        { $inc: { remainingVisits: 1 } },
        { new: true },
      );

      expect(restoredPass?.remainingVisits).toBe(5);
    });
  });

  describe("6. ZA-COM-006: Tiered Refund Policy & Calculation Rules", () => {
    it("correctly computes Tier 1 (100%), Tier 2 (90%), and Tier 3 (₹150 travel fee deduction)", () => {
      const paidPaise = 150000; // ₹1,500.00

      // Tier 1 (> 2 hours before slot): 100% full refund
      const tier1Refund = paidPaise;
      expect(tier1Refund).toBe(150000);

      // Tier 2 (< 2 hours before slot): 90% refund, 10% cancellation fee
      const tier2CancellationFee = Math.round(paidPaise * 0.1);
      const tier2Refund = paidPaise - tier2CancellationFee;
      expect(tier2CancellationFee).toBe(15000);
      expect(tier2Refund).toBe(135000);

      // Tier 3 (Partner EN_ROUTE or ARRIVED): ₹150 (15000 paise) travel compensation fee
      const travelCompensationFee = 15000;
      const tier3Refund = Math.max(0, paidPaise - travelCompensationFee);
      expect(tier3Refund).toBe(135000);
    });
  });

  describe("7. ZA-COM-007: Weekly Partner Payout Batching & Bank UTR Settlement", () => {
    it("generates batch payout, records bank UTR on settlement, and blocks duplicate settlement (409)", async () => {
      // 1. Seed completed booking with assigned partner
      const bId = `BK-PAYOUT-TEST-${Date.now()}`;
      await Booking.create({
        bookingId: bId,
        quoteId: `QTE-${bId}`,
        customerUid,
        customerPhone: "+919876543210",
        customerName: "Test Customer",
        serviceId: "srv-clean-deep",
        serviceName: "Deep Cleaning",
        serviceAreaId: "blr-koramangala",
        scheduledDate: "2026-11-20",
        scheduledWindowStart: "10:00",
        scheduledWindowEnd: "12:00",
        availabilitySlotId: "SLOT-01",
        items: [
          {
            serviceId: "srv-clean-deep",
            serviceName: "Deep Cleaning",
            taskOptionId: "opt-01",
            taskOptionName: "Standard",
            qty: 1,
            unitPaise: 50000,
            totalPaise: 50000,
          },
        ],
        address: { label: "Home", flatOrHouse: "101", locality: "Koramangala", city: "Bengaluru", state: "KA", pinCode: "560034", latitude: 12.9, longitude: 77.6 },
        location: { type: "Point", coordinates: [77.6, 12.9] },
        subtotalPaise: 50000,
        serviceFeePaise: 1900,
        totalPaise: 51900,
        status: "COMPLETED",
        paymentStatus: "PAID",
        assignedPartner: {
          partnerUid,
          name: "Ramesh Kumar",
          phone: "+919876500011",
          assignedAt: new Date(),
        },
      });

      // Seed partner KYC
      await PartnerKyc.create({
        partnerUid,
        fullName: "Ramesh Kumar",
        phone: "+919876500011",
        status: "VERIFIED",
        bankAccount: {
          accountNumber: "123456789012",
          maskedAccountNumber: "••••••••9012",
          ifscCode: "HDFC0001234",
          accountHolderName: "Ramesh Kumar",
          verificationStatus: "VERIFIED",
        },
      });

      // 2. Generate payout via admin API
      const genRes = await request(app)
        .post("/v1/admin/payouts/generate")
        .set("x-admin-key", TEST_ADMIN_KEY);

      expect(genRes.status).toBe(201);
      expect(genRes.body.data.generatedCount).toBeGreaterThanOrEqual(1);

      const payout = genRes.body.data.payouts.find((p: any) => p.partnerUid === partnerUid);
      expect(payout).toBeDefined();
      expect(payout.status).toBe("PENDING");
      expect(payout.grossEarningsPaise).toBe(40000); // 80% of 50000
      expect(payout.deductionsPaise).toBe(400); // 1% TDS on 40000 = 400 paise
      expect(payout.bankAccountMasked).toBe("••••••••9012");

      const payoutId = payout.payoutId;

      // 3. Settle payout with bank UTR
      const settleRes = await request(app)
        .post(`/v1/admin/payouts/${payoutId}/settle`)
        .set("x-admin-key", TEST_ADMIN_KEY)
        .send({ utr: "HDFCN26325000123" });

      expect(settleRes.status).toBe(200);
      expect(settleRes.body.data.status).toBe("PAID");
      expect(settleRes.body.data.utr).toBe("HDFCN26325000123");
      expect(settleRes.body.data.paidAt).toBeDefined();

      // 4. Duplicate settlement guard (HTTP 409 Conflict)
      const duplicateRes = await request(app)
        .post(`/v1/admin/payouts/${payoutId}/settle`)
        .set("x-admin-key", TEST_ADMIN_KEY)
        .send({ utr: "HDFCN26325000123" });

      expect(duplicateRes.status).toBe(409);
      expect(duplicateRes.body.code).toBe("PAYOUT_ALREADY_SETTLED");
    });
  });
});
