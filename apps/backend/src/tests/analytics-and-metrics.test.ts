import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { Booking } from "../models/Booking.js";
import { PartnerProfile, SupportTicket, Review } from "../models/Other.js";
import { computeProductMetrics, computeAnalyticsSummary } from "../services/analytics.js";
import { signSessionToken } from "../lib/jwt-session.js";

const TEST_DB_URI = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test";

describe("TSK-ANALYTICS-001: Authoritative Product Analytics & Operational Metrics Engine (Domain 5.9 / Part 26)", () => {
  const TEST_ADMIN_KEY = "zoassist-super-admin-api-key-test-32chars!";
  const TEST_ZONE = "analytics-isolated-zone";
  const BOOKING_PREFIX = "BK-ANALYTICS-";
  let app: any;

  beforeAll(async () => {
    process.env["NODE_ENV"] = "test";
    process.env["ZOASSIST_TEST_MODE"] = "true";
    process.env["ADMIN_API_KEY"] = TEST_ADMIN_KEY;
    app = createApp();

    if (mongoose.connection.readyState !== 1) {
      await mongoose.connect(TEST_DB_URI);
    }
  });

  afterAll(async () => {
    await Booking.deleteMany({ bookingId: { $regex: /^BK-ANALYTICS-/ } });
    await PartnerProfile.deleteMany({ uid: { $regex: /^PTR-ANALYTICS-/ } });
    await SupportTicket.deleteMany({ ticketId: { $regex: /^TCK-ANALYTICS-/ } });
    await Review.deleteMany({ bookingId: { $regex: /^BK-ANALYTICS-/ } });
  });

  beforeEach(async () => {
    await Booking.deleteMany({ bookingId: { $regex: /^BK-ANALYTICS-/ } });
    await PartnerProfile.deleteMany({ uid: { $regex: /^PTR-ANALYTICS-/ } });
    await SupportTicket.deleteMany({ ticketId: { $regex: /^TCK-ANALYTICS-/ } });
    await Review.deleteMany({ bookingId: { $regex: /^BK-ANALYTICS-/ } });
  });

  function createBookingFixture(overrides: Record<string, any> = {}): any {
    const id = `${BOOKING_PREFIX}${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    return {
      bookingId: id,
      customerUid: "USR-ANALYTICS-CUST-1",
      serviceAreaId: TEST_ZONE,
      availabilitySlotId: "SLOT-001",
      scheduledDate: "2026-11-25",
      scheduledWindowStart: "10:00",
      scheduledWindowEnd: "11:00",
      status: "COMPLETED",
      paymentStatus: "PAID",
      subtotalPaise: 100000,
      discountPaise: 0,
      serviceFeePaise: 0,
      totalPaise: 100000,
      quoteId: `Q-${id}`,
      startOtp: "1234",
      endOtp: "5678",
      items: [
        {
          serviceId: "cleaning-bathroom",
          serviceName: "Bathroom Clean",
          taskOptionId: "opt-1",
          taskOptionName: "Standard",
          qty: 1,
          unitPaise: 100000,
          totalPaise: 100000,
        },
      ],
      address: {
        label: "Home",
        flatOrHouse: "101",
        locality: "Alpha 1",
        city: "Greater Noida",
        state: "Uttar Pradesh",
        pinCode: "201308",
        latitude: 28.474,
        longitude: 77.503,
      },
      location: {
        type: "Point",
        coordinates: [77.503, 28.474],
      },
      startedAt: new Date(Date.now() - 3600000), // 1 hour ago
      completedAt: new Date(),
      ...overrides,
    };
  }

  describe("1. Mathematical Invariant & Precision Verification", () => {
    it("computes exact GMV, Net Platform Revenue, Take Rate, Utilization, Fulfillment, Cancellation, and Dispute rates", async () => {
      const now = new Date();
      const startTime1 = new Date(now.getTime() - 90 * 60 * 1000); // 1.5 hours ago
      const endTime1 = now;

      const startTime2 = new Date(now.getTime() - 60 * 60 * 1000); // 1.0 hour ago
      const endTime2 = now;

      // 1. Booking 1: COMPLETED, total: 100000 paise (₹1000), discount: 5000 paise (₹50), duration: 1.5h
      const b1 = await Booking.create(
        createBookingFixture({
          totalPaise: 100000,
          discountPaise: 5000,
          startedAt: startTime1,
          completedAt: endTime1,
        }),
      );

      // 2. Booking 2: COMPLETED, total: 50000 paise (₹500), discount: 0 paise, duration: 1.0h
      const b2 = await Booking.create(
        createBookingFixture({
          totalPaise: 50000,
          discountPaise: 0,
          startedAt: startTime2,
          completedAt: endTime2,
        }),
      );

      // 3. Booking 3: CANCELLED, total: 80000 paise
      await Booking.create(
        createBookingFixture({
          status: "CANCELLED",
          totalPaise: 80000,
        }),
      );

      // 4. Booking 4: CONFIRMED (in flight), total: 120000 paise
      await Booking.create(
        createBookingFixture({
          status: "CONFIRMED",
          totalPaise: 120000,
        }),
      );

      // 5. Booking 5: PENDING_PAYMENT (draft — must not count as confirmed request)
      await Booking.create(
        createBookingFixture({
          status: "PENDING_PAYMENT",
          paymentStatus: "PENDING",
          totalPaise: 70000,
        }),
      );

      // 6. Booking 6: COMPLETED test booking (must be excluded from commercial GMV)
      await Booking.create(
        createBookingFixture({
          isTestBooking: true,
          totalPaise: 999999,
        }),
      );

      // 7. Dispute Ticket linked to Booking 1
      await SupportTicket.create({
        ticketId: `TCK-ANALYTICS-1`,
        customerUid: "USR-ANALYTICS-CUST-1",
        bookingId: b1.bookingId,
        category: "SERVICE_QUALITY",
        subject: "Dispute regarding cleaning quality",
        description: "Floors were not thoroughly cleaned",
        status: "OPEN",
      });

      // 8. Supply: 2 approved active partners
      await PartnerProfile.create([
        {
          uid: "PTR-ANALYTICS-1",
          fullName: "Specialist Alpha",
          phone: "+919876543201",
          primaryService: "cleaning-bathroom",
          verificationStatus: "APPROVED",
          isOnline: true,
          dutyState: "AVAILABLE",
          zones: [TEST_ZONE],
        },
        {
          uid: "PTR-ANALYTICS-2",
          fullName: "Specialist Beta",
          phone: "+919876543202",
          primaryService: "cleaning-bathroom",
          verificationStatus: "APPROVED",
          isOnline: true,
          dutyState: "BUSY",
          zones: [TEST_ZONE],
        },
      ]);

      const metrics = await computeProductMetrics({
        timeframe: "day",
        serviceAreaId: TEST_ZONE,
        bookingIdPrefix: BOOKING_PREFIX,
      });

      // Invariant 1: GMV = SUM(Booking.totalPaise WHERE status = 'COMPLETED')
      // 100000 + 50000 = 150000 paise (test booking 999999 excluded)
      expect(metrics.gmvPaise).toBe(150000);

      // Invariant 2: Total Commission = Math.round(150000 * 0.20) = 30000 paise
      expect(metrics.totalPlatformCommissionPaise).toBe(30000);

      // Total Discounts = 5000 paise
      expect(metrics.totalDiscountPaise).toBe(5000);

      // Net Platform Revenue = 30000 - 5000 = 25000 paise
      expect(metrics.netPlatformRevenuePaise).toBe(25000);

      // Invariant 3: Platform Take Rate = (25000 / 150000) * 100 = 16.67%
      expect(metrics.platformTakeRatePercentage).toBe(16.67);

      // Invariant 4: Confirmed Bookings count = 4 (b1, b2, b3, b4)
      expect(metrics.totalConfirmedBookings).toBe(4);
      expect(metrics.completedBookings).toBe(2);
      expect(metrics.cancelledBookings).toBe(1);

      // Invariant 5: Dispatch Fulfillment Rate = (2 / 4) * 100 = 50.00%
      expect(metrics.dispatchFulfillmentRatePercentage).toBe(50.0);

      // Invariant 6: Cancellation Rate = (1 / 4) * 100 = 25.00%
      expect(metrics.cancellationRatePercentage).toBe(25.0);

      // Invariant 7: Dispute Rate = (1 / 2) * 100 = 50.00% (b1 disputed out of 2 completed)
      expect(metrics.disputedBookings).toBe(1);
      expect(metrics.disputeRatePercentage).toBe(50.0);

      // Invariant 8: Active Service Hours = 1.5 + 1.0 = 2.5 hours
      expect(metrics.activeServiceHours).toBe(2.5);

      // 2 online partners * 8 shift hours (day) = 16.0 hours
      expect(metrics.onlineShiftHours).toBe(16.0);

      // Partner Utilization Rate = (2.5 / 16.0) * 100 = 15.63%
      expect(metrics.partnerUtilizationRatePercentage).toBe(15.63);
    });

    it("verifies negative reviews also trigger dispute counting on completed bookings", async () => {
      const b1 = await Booking.create(
        createBookingFixture({
          totalPaise: 50000,
        }),
      );

      // Create a 1-star review for b1
      await Review.create({
        bookingId: b1.bookingId,
        customerUid: "USR-ANALYTICS-CUST-1",
        rating: 1,
        text: "Very poor service",
        isPublished: true,
      });

      const metrics = await computeProductMetrics({
        timeframe: "all",
        serviceAreaId: TEST_ZONE,
        bookingIdPrefix: BOOKING_PREFIX,
      });
      expect(metrics.completedBookings).toBe(1);
      expect(metrics.disputedBookings).toBe(1);
      expect(metrics.disputeRatePercentage).toBe(100.0);
    });
  });

  describe("2. Division by Zero Safety & Edge Cases", () => {
    it("handles empty database gracefully with 0 rates and zero paise", async () => {
      const metrics = await computeProductMetrics({
        timeframe: "all",
        serviceAreaId: TEST_ZONE,
        bookingIdPrefix: BOOKING_PREFIX,
      });

      expect(metrics.gmvPaise).toBe(0);
      expect(metrics.netPlatformRevenuePaise).toBe(0);
      expect(metrics.platformTakeRatePercentage).toBe(0);
      expect(metrics.partnerUtilizationRatePercentage).toBe(0);
      expect(metrics.dispatchFulfillmentRatePercentage).toBe(0);
      expect(metrics.cancellationRatePercentage).toBe(0);
      expect(metrics.disputeRatePercentage).toBe(0);
      expect(metrics.completedBookings).toBe(0);
      expect(metrics.totalConfirmedBookings).toBe(0);
      expect(metrics.activeServiceHours).toBe(0);
      expect(metrics.onlineShiftHours).toBe(0);
      expect(Number.isNaN(metrics.platformTakeRatePercentage)).toBe(false);
      expect(Number.isFinite(metrics.platformTakeRatePercentage)).toBe(true);
    });

    it("handles net revenue floor at 0 when platform discounts exceed 20% commission", async () => {
      // GMV = 100000 (commission = 20000), but discount = 30000
      await Booking.create(
        createBookingFixture({
          totalPaise: 100000,
          discountPaise: 30000,
        }),
      );

      const metrics = await computeProductMetrics({
        timeframe: "all",
        serviceAreaId: TEST_ZONE,
        bookingIdPrefix: BOOKING_PREFIX,
      });
      expect(metrics.gmvPaise).toBe(100000);
      expect(metrics.totalPlatformCommissionPaise).toBe(20000);
      expect(metrics.totalDiscountPaise).toBe(30000);
      expect(metrics.netPlatformRevenuePaise).toBe(0); // floored at 0
      expect(metrics.platformTakeRatePercentage).toBe(0);
    });
  });

  describe("3. Timeframe Filtering & Area Isolation", () => {
    it("correctly isolates bookings by service area", async () => {
      await Booking.create(
        createBookingFixture({
          serviceAreaId: "analytics-zone-alpha",
          totalPaise: 60000,
        }),
      );
      await Booking.create(
        createBookingFixture({
          serviceAreaId: "analytics-zone-beta",
          totalPaise: 90000,
        }),
      );

      const alphaMetrics = await computeProductMetrics({
        serviceAreaId: "analytics-zone-alpha",
        bookingIdPrefix: BOOKING_PREFIX,
      });
      expect(alphaMetrics.gmvPaise).toBe(60000);
      expect(alphaMetrics.completedBookings).toBe(1);

      const betaMetrics = await computeProductMetrics({
        serviceAreaId: "analytics-zone-beta",
        bookingIdPrefix: BOOKING_PREFIX,
      });
      expect(betaMetrics.gmvPaise).toBe(90000);
      expect(betaMetrics.completedBookings).toBe(1);

      const allAreaMetrics = await computeProductMetrics({
        bookingIdPrefix: BOOKING_PREFIX,
      });
      expect(allAreaMetrics.gmvPaise).toBe(150000);
      expect(allAreaMetrics.completedBookings).toBe(2);
    });

    it("correctly applies timeframe boundary filters (day vs all)", async () => {
      const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);

      // Old booking from 10 days ago
      await Booking.create(
        createBookingFixture({
          totalPaise: 75000,
          createdAt: tenDaysAgo,
          startedAt: tenDaysAgo,
          completedAt: tenDaysAgo,
        }),
      );

      // Fresh booking from today
      await Booking.create(
        createBookingFixture({
          totalPaise: 25000,
          createdAt: new Date(),
          startedAt: new Date(Date.now() - 3600000),
          completedAt: new Date(),
        }),
      );

      // 'day' query should only include today's booking
      const dayMetrics = await computeProductMetrics({
        timeframe: "day",
        serviceAreaId: TEST_ZONE,
        bookingIdPrefix: BOOKING_PREFIX,
      });
      expect(dayMetrics.gmvPaise).toBe(25000);
      expect(dayMetrics.completedBookings).toBe(1);

      // 'all' query should include both
      const allMetrics = await computeProductMetrics({
        timeframe: "all",
        serviceAreaId: TEST_ZONE,
        bookingIdPrefix: BOOKING_PREFIX,
      });
      expect(allMetrics.gmvPaise).toBe(100000);
      expect(allMetrics.completedBookings).toBe(2);
    });

    it("computes executive summary across all 4 timeframes", async () => {
      await Booking.create(
        createBookingFixture({
          totalPaise: 80000,
        }),
      );

      const summary = await computeAnalyticsSummary(TEST_ZONE, BOOKING_PREFIX);
      expect(summary).toHaveProperty("day");
      expect(summary).toHaveProperty("week");
      expect(summary).toHaveProperty("month");
      expect(summary).toHaveProperty("all");
      expect(summary.all.gmvPaise).toBe(80000);
    });
  });

  describe("4. API Endpoint & RBAC Authorization", () => {
    it("GET /v1/admin/analytics/metrics requires authentication (fails closed without admin key)", async () => {
      const res = await request(app).get("/v1/admin/analytics/metrics");
      expect(res.status).toBe(401);
      expect(res.body.error).toContain("Unauthorized");
    });

    it("GET /v1/admin/analytics/metrics succeeds with valid admin key and returns authoritative metrics", async () => {
      await Booking.create(
        createBookingFixture({
          totalPaise: 50000,
        }),
      );

      const res = await request(app)
        .get(`/v1/admin/analytics/metrics?timeframe=all&serviceAreaId=${TEST_ZONE}&bookingIdPrefix=${BOOKING_PREFIX}`)
        .set("x-admin-key", TEST_ADMIN_KEY);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toBeDefined();
      expect(res.body.data.gmvPaise).toBe(50000);
      expect(res.body.data.platformTakeRatePercentage).toBe(20.0);
      expect(res.body.data.dispatchFulfillmentRatePercentage).toBe(100.0);
    });

    it("GET /v1/admin/analytics/summary returns executive multi-timeframe dashboard data", async () => {
      const res = await request(app)
        .get(`/v1/admin/analytics/summary?serviceAreaId=${TEST_ZONE}&bookingIdPrefix=${BOOKING_PREFIX}`)
        .set("x-admin-key", TEST_ADMIN_KEY);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.day).toBeDefined();
      expect(res.body.data.week).toBeDefined();
      expect(res.body.data.month).toBeDefined();
      expect(res.body.data.all).toBeDefined();
    });

    it("verifies RBAC: allows roles with overview:read (SUPER_ADMIN, OPERATIONS_MANAGER, READONLY_ANALYST, FINANCE) and rejects unauthenticated", async () => {
      // 1. OPERATIONS_MANAGER role via x-admin-role
      const opsRes = await request(app)
        .get(`/v1/admin/analytics/metrics?serviceAreaId=${TEST_ZONE}&bookingIdPrefix=${BOOKING_PREFIX}`)
        .set("x-admin-key", TEST_ADMIN_KEY)
        .set("x-admin-role", "OPERATIONS_MANAGER");

      expect(opsRes.status).toBe(200);
      expect(opsRes.body.success).toBe(true);

      // 2. READONLY_ANALYST role via x-admin-role
      const analystRes = await request(app)
        .get(`/v1/admin/analytics/metrics?serviceAreaId=${TEST_ZONE}&bookingIdPrefix=${BOOKING_PREFIX}`)
        .set("x-admin-key", TEST_ADMIN_KEY)
        .set("x-admin-role", "READONLY_ANALYST");

      expect(analystRes.status).toBe(200);
      expect(analystRes.body.success).toBe(true);

      // 3. FINANCE role via x-admin-role
      const finRes = await request(app)
        .get(`/v1/admin/analytics/metrics?serviceAreaId=${TEST_ZONE}&bookingIdPrefix=${BOOKING_PREFIX}`)
        .set("x-admin-key", TEST_ADMIN_KEY)
        .set("x-admin-role", "FINANCE");

      expect(finRes.status).toBe(200);
      expect(finRes.body.success).toBe(true);

      // 4. Invalid admin key -> 401
      const badKeyRes = await request(app)
        .get("/v1/admin/analytics/metrics")
        .set("x-admin-key", "invalid-admin-key-less-than-32-chars");

      expect(badKeyRes.status).toBe(401);
    });
  });
});
