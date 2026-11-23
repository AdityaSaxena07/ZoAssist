import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import { createApp } from "../app.js";
import { connectMongo } from "../lib/mongodb.js";
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { Invoice } from "../models/Invoice.js";
import { CreditNote } from "../models/CreditNote.js";
import { UserPass } from "../models/VisitPack.js";
import { Assignment } from "../models/Assignment.js";
import { PartnerProfile } from "../models/Other.js";
import {
  calculateCancellationTier,
  processCancellationRefund,
} from "../services/cancellation-refund.js";

const JWT_SECRET = process.env["JWT_SECRET"] || "test-jwt-secret-for-zoassist-dev-mode!!";
const app = createApp();

function makeCustomerToken(uid: string): string {
  return jwt.sign({ uid, role: "CUSTOMER", name: "Test Customer" }, JWT_SECRET, {
    algorithm: "HS256",
    expiresIn: "1h",
  });
}

describe("TSK-CANCELLATION-TIERS-001: Cancellation Windows & Tiered Refund Policy (Master Spec Part 18.7)", () => {
  const customerA = `cust_canc_${Date.now()}_a`;
  const customerB = `cust_canc_${Date.now()}_b`;
  const tokenA = makeCustomerToken(customerA);
  const tokenB = makeCustomerToken(customerB);

  beforeAll(async () => {
    await connectMongo();
  });

  afterAll(async () => {
    await Booking.deleteMany({ customerUid: { $in: [customerA, customerB] } });
    await Payment.deleteMany({ customerUid: { $in: [customerA, customerB] } });
    await Invoice.deleteMany({ "customer.uid": { $in: [customerA, customerB] } });
    await CreditNote.deleteMany({ "customer.uid": { $in: [customerA, customerB] } });
    await UserPass.deleteMany({ customerUid: { $in: [customerA, customerB] } });
  });

  // ─── UNIT: calculateCancellationTier ───────────────────────────────────────
  describe("1. calculateCancellationTier Math & Rules", () => {
    const fixedNow = new Date("2026-11-23T10:00:00.000+05:30"); // 10:00 AM IST

    it("evaluates Tier 1 (>2h before slot): 100% full refund and zero fee", () => {
      const breakdown = calculateCancellationTier(
        {
          status: "CONFIRMED",
          paymentStatus: "PAID",
          totalPaise: 100000, // ₹1,000
          amountPaidPaise: 100000,
          isInstant: false,
          scheduledDate: "2026-11-23",
          scheduledWindowStart: "14:00", // 4 hours away
        },
        fixedNow
      );

      expect(breakdown.tier).toBe("TIER_1");
      expect(breakdown.cancellable).toBe(true);
      expect(breakdown.paidPaise).toBe(100000);
      expect(breakdown.cancellationFeePaise).toBe(0);
      expect(breakdown.refundAmountPaise).toBe(100000);
      expect(breakdown.feeBreakdown.platformFeeRetainedPaise).toBe(0);
      expect(breakdown.feeBreakdown.partnerTravelCompensationPaise).toBe(0);
    });

    it("evaluates Tier 2 (<2h before slot): 90% refund and 10% platform reservation fee", () => {
      const breakdown = calculateCancellationTier(
        {
          status: "CONFIRMED",
          paymentStatus: "PAID",
          totalPaise: 100000, // ₹1,000
          amountPaidPaise: 100000,
          isInstant: false,
          scheduledDate: "2026-11-23",
          scheduledWindowStart: "11:30", // 1.5 hours away
        },
        fixedNow
      );

      expect(breakdown.tier).toBe("TIER_2");
      expect(breakdown.cancellable).toBe(true);
      expect(breakdown.paidPaise).toBe(100000);
      expect(breakdown.cancellationFeePaise).toBe(10000); // 10% of ₹1000 = ₹100
      expect(breakdown.refundAmountPaise).toBe(90000); // ₹900
      expect(breakdown.feeBreakdown.platformFeeRetainedPaise).toBe(10000);
      expect(breakdown.feeBreakdown.partnerTravelCompensationPaise).toBe(0);
    });

    it("evaluates Tier 3 (PARTNER_EN_ROUTE): ₹150 travel fee deduction and balance refund", () => {
      const breakdown = calculateCancellationTier(
        {
          status: "PARTNER_EN_ROUTE",
          paymentStatus: "PAID",
          totalPaise: 100000, // ₹1,000
          amountPaidPaise: 100000,
          isInstant: false,
          scheduledDate: "2026-11-23",
          scheduledWindowStart: "14:00",
        },
        fixedNow
      );

      expect(breakdown.tier).toBe("TIER_3");
      expect(breakdown.cancellable).toBe(true);
      expect(breakdown.paidPaise).toBe(100000);
      expect(breakdown.cancellationFeePaise).toBe(15000); // ₹150
      expect(breakdown.refundAmountPaise).toBe(85000); // ₹850
      expect(breakdown.feeBreakdown.partnerTravelCompensationPaise).toBe(15000);
    });

    it("evaluates Tier 3 (PARTNER_ARRIVED): ₹150 travel fee deduction and balance refund", () => {
      const breakdown = calculateCancellationTier(
        {
          status: "PARTNER_ARRIVED",
          paymentStatus: "PAID",
          totalPaise: 50000, // ₹500
          amountPaidPaise: 50000,
          isInstant: false,
          scheduledDate: "2026-11-23",
          scheduledWindowStart: "14:00",
        },
        fixedNow
      );

      expect(breakdown.tier).toBe("TIER_3");
      expect(breakdown.cancellable).toBe(true);
      expect(breakdown.paidPaise).toBe(50000);
      expect(breakdown.cancellationFeePaise).toBe(15000); // ₹150
      expect(breakdown.refundAmountPaise).toBe(35000); // ₹350
    });

    it("evaluates Tier 4 (IN_PROGRESS): service is non-cancellable and non-refundable", () => {
      const breakdown = calculateCancellationTier(
        {
          status: "IN_PROGRESS",
          paymentStatus: "PAID",
          totalPaise: 100000,
          amountPaidPaise: 100000,
          isInstant: false,
          scheduledDate: "2026-11-23",
          scheduledWindowStart: "09:00",
        },
        fixedNow
      );

      expect(breakdown.tier).toBe("TIER_4");
      expect(breakdown.cancellable).toBe(false);
      expect(breakdown.refundAmountPaise).toBe(0);
    });

    it("handles Instant Bookings: Tier 1 within 5m grace period, Tier 2 after 5m", () => {
      const created5mAgo = new Date(fixedNow.getTime() - 3 * 60 * 1000); // 3m ago
      const breakdownGrace = calculateCancellationTier(
        {
          status: "CONFIRMED",
          paymentStatus: "PAID",
          totalPaise: 60000,
          amountPaidPaise: 60000,
          isInstant: true,
          scheduledDate: "2026-11-23",
          scheduledWindowStart: "10:45",
          createdAt: created5mAgo,
        },
        fixedNow
      );
      expect(breakdownGrace.tier).toBe("TIER_1");
      expect(breakdownGrace.cancellationFeePaise).toBe(0);
      expect(breakdownGrace.refundAmountPaise).toBe(60000);

      const created15mAgo = new Date(fixedNow.getTime() - 15 * 60 * 1000); // 15m ago
      const breakdownAfter = calculateCancellationTier(
        {
          status: "CONFIRMED",
          paymentStatus: "PAID",
          totalPaise: 60000,
          amountPaidPaise: 60000,
          isInstant: true,
          scheduledDate: "2026-11-23",
          scheduledWindowStart: "10:45",
          createdAt: created15mAgo,
        },
        fixedNow
      );
      expect(breakdownAfter.tier).toBe("TIER_2");
      expect(breakdownAfter.cancellationFeePaise).toBe(6000); // 10%
      expect(breakdownAfter.refundAmountPaise).toBe(54000); // 90%
    });

    it("handles pass-covered bookings: 1 visit restored, zero cash fee", () => {
      const breakdown = calculateCancellationTier(
        {
          status: "CONFIRMED",
          paymentStatus: "PASS_COVERED",
          totalPaise: 0,
          amountPaidPaise: 0,
          isInstant: false,
          scheduledDate: "2026-11-23",
          scheduledWindowStart: "10:30", // <2h away
          appliedUserPassId: "pass-123",
        },
        fixedNow
      );

      expect(breakdown.tier).toBe("TIER_1");
      expect(breakdown.isPassCovered).toBe(true);
      expect(breakdown.passVisitsToRestore).toBe(1);
      expect(breakdown.cancellationFeePaise).toBe(0);
      expect(breakdown.refundAmountPaise).toBe(0);
    });

    it("handles unstaffed bookings (ASSIGNMENT_FAILED): 100% full refund with 0 fee", () => {
      const breakdown = calculateCancellationTier(
        {
          status: "ASSIGNMENT_FAILED",
          paymentStatus: "PAID",
          totalPaise: 75000,
          amountPaidPaise: 75000,
          isInstant: false,
          scheduledDate: "2026-11-23",
          scheduledWindowStart: "10:30", // <2h away
        },
        fixedNow
      );

      expect(breakdown.tier).toBe("TIER_1");
      expect(breakdown.cancellable).toBe(true);
      expect(breakdown.cancellationFeePaise).toBe(0);
      expect(breakdown.refundAmountPaise).toBe(75000);
    });
  });

  // ─── INTEGRATION: Cancellation Preview Endpoint ────────────────────────────
  describe("2. GET /v1/bookings/:bookingId/cancellation-preview", () => {
    it("returns accurate cancellation preview for authorized customer", async () => {
      const bId = `BK-PREVIEW-${Date.now()}`;
      await Booking.create({
        bookingId: bId,
        customerUid: customerA,
        serviceAreaId: "blr-koramangala",
        scheduledDate: "2030-11-25", // Far future (>2 hours)
        scheduledWindowStart: "14:00",
        scheduledWindowEnd: "16:00",
        availabilitySlotId: "SLOT-PREV",
        quoteId: `QTE-${bId}`,
        subtotalPaise: 60000,
        serviceFeePaise: 1900,
        totalPaise: 61900,
        amountPaidPaise: 61900,
        status: "CONFIRMED",
        paymentStatus: "PAID",
        address: {
          label: "Home",
          flatOrHouse: "101",
          locality: "Koramangala",
          city: "Bengaluru",
          state: "Karnataka",
          pinCode: "560034",
          latitude: 12.9352,
          longitude: 77.6245,
        },
        location: { type: "Point", coordinates: [77.6245, 12.9352] },
      });

      const res = await request(app)
        .get(`/v1/bookings/${bId}/cancellation-preview`)
        .set("Authorization", `Bearer ${tokenA}`);

      expect(res.status).toBe(200);
      expect(res.body.data.tier).toBe("TIER_1");
      expect(res.body.data.cancellable).toBe(true);
      expect(res.body.data.paidPaise).toBe(61900);
      expect(res.body.data.cancellationFeePaise).toBe(0);
      expect(res.body.data.refundAmountPaise).toBe(61900);
    });

    it("enforces customer IDOR protection: returns 404 for another customer", async () => {
      const bId = `BK-IDOR-${Date.now()}`;
      await Booking.create({
        bookingId: bId,
        customerUid: customerA,
        serviceAreaId: "blr-koramangala",
        scheduledDate: "2030-11-25",
        scheduledWindowStart: "14:00",
        scheduledWindowEnd: "16:00",
        availabilitySlotId: "SLOT-IDOR",
        quoteId: `QTE-${bId}`,
        subtotalPaise: 40000,
        serviceFeePaise: 1900,
        totalPaise: 41900,
        amountPaidPaise: 41900,
        status: "CONFIRMED",
        paymentStatus: "PAID",
        address: {
          label: "Home",
          flatOrHouse: "101",
          locality: "Koramangala",
          city: "Bengaluru",
          state: "Karnataka",
          pinCode: "560034",
          latitude: 12.9352,
          longitude: 77.6245,
        },
        location: { type: "Point", coordinates: [77.6245, 12.9352] },
      });

      const res = await request(app)
        .get(`/v1/bookings/${bId}/cancellation-preview`)
        .set("Authorization", `Bearer ${tokenB}`); // Customer B tries to preview Customer A's booking

      expect(res.status).toBe(404);
    });
  });

  // ─── INTEGRATION: Cancellation Execution & Statutory Credit Notes ──────────
  describe("3. POST /v1/bookings/:bookingId/cancel Lifecycle & Statutory Credit Notes", () => {
    it("cancels Tier 1 booking: processes 100% refund and generates Section 34 GST Credit Note", async () => {
      const bId = `BK-CANCEL-T1-${Date.now()}`;
      await Booking.create({
        bookingId: bId,
        customerUid: customerA,
        serviceAreaId: "blr-koramangala",
        scheduledDate: "2030-11-25", // Far future (>2 hours)
        scheduledWindowStart: "14:00",
        scheduledWindowEnd: "16:00",
        availabilitySlotId: "SLOT-T1",
        quoteId: `QTE-${bId}`,
        subtotalPaise: 80000,
        serviceFeePaise: 1900,
        totalPaise: 81900,
        amountPaidPaise: 81900,
        status: "CONFIRMED",
        paymentStatus: "PAID",
        address: {
          label: "Home",
          flatOrHouse: "302",
          locality: "Koramangala",
          city: "Bengaluru",
          state: "Karnataka",
          pinCode: "560034",
          latitude: 12.9352,
          longitude: 77.6245,
        },
        location: { type: "Point", coordinates: [77.6245, 12.9352] },
      });

      await Payment.create({
        bookingId: bId,
        customerUid: customerA,
        provider: "razorpay",
        providerOrderId: `order_${bId}`,
        providerPaymentId: `pay_${bId}`,
        amountPaise: 81900,
        currency: "INR",
        status: "CAPTURED",
        refundStatus: "NONE",
      });

      const res = await request(app)
        .post(`/v1/bookings/${bId}/cancel`)
        .set("Authorization", `Bearer ${tokenA}`)
        .send({ reason: "Change of plans" });

      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe("CANCELLED");
      expect(res.body.data.cancellationDetails.cancellationTier).toBe("TIER_1");
      expect(res.body.data.cancellationDetails.cancellationFeePaise).toBe(0);
      expect(res.body.data.cancellationDetails.refundAmountPaise).toBe(81900);
      expect(res.body.data.cancellationDetails.refundStatus).toBe("COMPLETED");

      // Verify statutory Section 34 CGST Act Credit Note generated
      const creditNoteNumber = res.body.data.cancellationDetails.creditNoteNumber;
      expect(creditNoteNumber).toMatch(/^ZA-CN-FY\d{4}-\d{6}$/);

      const cnDoc = await CreditNote.findOne({ creditNoteNumber });
      expect(cnDoc).not.toBeNull();
      expect(cnDoc?.bookingId).toBe(bId);
      expect(cnDoc?.creditPricing.refundPaise).toBe(81900);
      expect(cnDoc?.status).toBe("ISSUED");

      // Verify Booking document updated
      const updatedBooking = await Booking.findOne({ bookingId: bId });
      expect(updatedBooking?.status).toBe("CANCELLED");
      expect(updatedBooking?.paymentStatus).toBe("REFUNDED");
      expect(updatedBooking?.cancellationDetails?.cancellationTier).toBe("TIER_1");
    });

    it("cancels Tier 3 booking (PARTNER_EN_ROUTE): retains ₹150 travel fee, refunds balance, and issues credit note", async () => {
      const bId = `BK-CANCEL-T3-${Date.now()}`;
      await Booking.create({
        bookingId: bId,
        customerUid: customerA,
        serviceAreaId: "blr-koramangala",
        scheduledDate: "2030-11-25",
        scheduledWindowStart: "14:00",
        scheduledWindowEnd: "16:00",
        availabilitySlotId: "SLOT-T3",
        quoteId: `QTE-${bId}`,
        subtotalPaise: 100000, // ₹1,000
        serviceFeePaise: 1900,
        totalPaise: 101900, // ₹1,019
        amountPaidPaise: 101900,
        status: "PARTNER_EN_ROUTE", // Specialist is on the way
        paymentStatus: "PAID",
        address: {
          label: "Home",
          flatOrHouse: "405",
          locality: "Koramangala",
          city: "Bengaluru",
          state: "Karnataka",
          pinCode: "560034",
          latitude: 12.9352,
          longitude: 77.6245,
        },
        location: { type: "Point", coordinates: [77.6245, 12.9352] },
      });

      await Payment.create({
        bookingId: bId,
        customerUid: customerA,
        provider: "razorpay",
        providerOrderId: `order_${bId}`,
        providerPaymentId: `pay_${bId}`,
        amountPaise: 101900,
        currency: "INR",
        status: "CAPTURED",
        refundStatus: "NONE",
      });

      const res = await request(app)
        .post(`/v1/bookings/${bId}/cancel`)
        .set("Authorization", `Bearer ${tokenA}`)
        .send({ reason: "Emergency occurred" });

      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe("CANCELLED");
      expect(res.body.data.cancellationDetails.cancellationTier).toBe("TIER_3");
      expect(res.body.data.cancellationDetails.cancellationFeePaise).toBe(15000); // ₹150 travel fee retained
      expect(res.body.data.cancellationDetails.refundAmountPaise).toBe(86900); // ₹1019 - ₹150 = ₹869

      // Verify Credit Note matches actual partial refund amount
      const creditNoteNumber = res.body.data.cancellationDetails.creditNoteNumber;
      expect(creditNoteNumber).toMatch(/^ZA-CN-FY\d{4}-\d{6}$/);
      const cnDoc = await CreditNote.findOne({ creditNoteNumber });
      expect(cnDoc?.creditPricing.refundPaise).toBe(86900);
      expect(cnDoc?.reason).toBe("PARTIAL_REFUND");
    });

    it("rejects cancellation when booking is IN_PROGRESS (Tier 4 locked)", async () => {
      const bId = `BK-CANCEL-T4-${Date.now()}`;
      await Booking.create({
        bookingId: bId,
        customerUid: customerA,
        serviceAreaId: "blr-koramangala",
        scheduledDate: "2030-11-25",
        scheduledWindowStart: "10:00",
        scheduledWindowEnd: "12:00",
        availabilitySlotId: "SLOT-T4",
        quoteId: `QTE-${bId}`,
        subtotalPaise: 50000,
        serviceFeePaise: 1900,
        totalPaise: 51900,
        amountPaidPaise: 51900,
        status: "IN_PROGRESS", // Service already started
        paymentStatus: "PAID",
        address: {
          label: "Home",
          flatOrHouse: "101",
          locality: "Koramangala",
          city: "Bengaluru",
          state: "Karnataka",
          pinCode: "560034",
          latitude: 12.9352,
          longitude: 77.6245,
        },
        location: { type: "Point", coordinates: [77.6245, 12.9352] },
      });

      const res = await request(app)
        .post(`/v1/bookings/${bId}/cancel`)
        .set("Authorization", `Bearer ${tokenA}`);

      expect(res.status).toBe(409);
      expect(res.body.code).toBe("BOOKING_NOT_CANCELLABLE");
      expect(res.body.currentStatus).toBe("IN_PROGRESS");
    });

    it("rejects duplicate cancellation attempts (idempotent / CAS safety)", async () => {
      const bId = `BK-CANCEL-DUP-${Date.now()}`;
      await Booking.create({
        bookingId: bId,
        customerUid: customerA,
        serviceAreaId: "blr-koramangala",
        scheduledDate: "2030-11-25",
        scheduledWindowStart: "14:00",
        scheduledWindowEnd: "16:00",
        availabilitySlotId: "SLOT-DUP",
        quoteId: `QTE-${bId}`,
        subtotalPaise: 40000,
        serviceFeePaise: 1900,
        totalPaise: 41900,
        amountPaidPaise: 41900,
        status: "CONFIRMED",
        paymentStatus: "PAID",
        address: {
          label: "Home",
          flatOrHouse: "101",
          locality: "Koramangala",
          city: "Bengaluru",
          state: "Karnataka",
          pinCode: "560034",
          latitude: 12.9352,
          longitude: 77.6245,
        },
        location: { type: "Point", coordinates: [77.6245, 12.9352] },
      });

      // 1. First cancellation succeeds
      const first = await request(app)
        .post(`/v1/bookings/${bId}/cancel`)
        .set("Authorization", `Bearer ${tokenA}`);
      expect(first.status).toBe(200);

      // 2. Second cancellation fails with 409
      const second = await request(app)
        .post(`/v1/bookings/${bId}/cancel`)
        .set("Authorization", `Bearer ${tokenA}`);
      expect(second.status).toBe(409);
      expect(second.body.code).toBe("BOOKING_NOT_CANCELLABLE");
    });
  });
});
