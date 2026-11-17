import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { seedCleanDemoData } from "../seed/seed-clean-demo.js";
import { verifyDatabaseInvariants } from "../scripts/verify-db-invariants.js";
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { Assignment } from "../models/Assignment.js";
import { ServicePlan } from "../models/Subscription.js";

describe("TSK-056: Admin Auth & RBAC Hardening, CSP Headers, Clean Demo Seeder, and Database Invariants", () => {
  const originalEnv = { ...process.env };
  const app = createApp();

  const TEST_ADMIN_API_KEY = "zoassist-super-admin-api-key-test-32chars!";
  const SUPPORT_ADMIN_UID = "admin-support-uid-test";
  const SUPER_ADMIN_UID = "admin-super-uid-test";

  beforeAll(async () => {
    const mongoUri = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test";
    const dbName = process.env["MONGODB_DB_NAME"] || "zoassist_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri, { dbName });
    }

    // Configure test admin environment variables
    process.env["ADMIN_API_KEY"] = TEST_ADMIN_API_KEY;
    process.env["ADMIN_UIDS"] = `${SUPPORT_ADMIN_UID},${SUPER_ADMIN_UID}`;

    // Mock Firebase verification
    (globalThis as any).__mockFirebaseVerifyIdToken = async (token: string) => {
      if (token === "token-support-admin") {
        return {
          uid: SUPPORT_ADMIN_UID,
          email: "support@zoassist.com",
          adminRole: "CUSTOMER_SUPPORT",
        };
      }
      if (token === "token-super-admin") {
        return {
          uid: SUPER_ADMIN_UID,
          email: "super@zoassist.com",
          adminRole: "SUPER_ADMIN",
        };
      }
      throw new Error("Invalid token");
    };
  });

  afterAll(async () => {
    delete (globalThis as any).__mockFirebaseVerifyIdToken;
    process.env = { ...originalEnv };
  });

  beforeEach(() => {
    process.env["ADMIN_API_KEY"] = TEST_ADMIN_API_KEY;
    process.env["ADMIN_UIDS"] = `${SUPPORT_ADMIN_UID},${SUPER_ADMIN_UID}`;
  });

  afterEach(() => {
    process.env["ADMIN_API_KEY"] = TEST_ADMIN_API_KEY;
    process.env["ADMIN_UIDS"] = `${SUPPORT_ADMIN_UID},${SUPER_ADMIN_UID}`;
  });

  // ─── 1. Content Security Policy (CSP) Headers (Priority 5) ─────────────────
  describe("1. Content Security Policy (CSP) Enforcement", () => {
    it("sets robust Content-Security-Policy headers on HTTP responses", async () => {
      const res = await request(app).get("/v1/service-areas");
      expect(res.headers["content-security-policy"]).toBeDefined();

      const csp = res.headers["content-security-policy"];
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("https://checkout.razorpay.com");
      expect(csp).toContain("https://*.tile.openstreetmap.org");
      expect(csp).toContain("https://*.cartocdn.com");
      expect(csp).toContain("https://fonts.googleapis.com");
      expect(csp).toContain("https://nominatim.openstreetmap.org");
    });
  });

  // ─── 2. Admin RBAC & Role Elevation Prevention (AUTH-09) ───────────────────
  describe("2. Admin RBAC Hardening & Elimination of Client Role Self-Selection (AUTH-09)", () => {
    it("rejects non-super admin attempting to elevate to SUPER_ADMIN via x-admin-role header with HTTP 403", async () => {
      const res = await request(app)
        .post("/v1/admin/plans")
        .set("Authorization", "Bearer token-support-admin")
        .set("x-admin-role", "SUPER_ADMIN")
        .send({
          name: "Unauthorized Plan",
          planType: "MONTHLY_RECURRING",
          serviceAreaId: "greater-noida",
          category: "general-housekeeping",
          tier: "STANDARD",
          monthlyPricePaise: 499900,
          includedVisitsPerMonth: 30,
          visitDurationMinutes: 60,
          features: ["Daily clean"],
        });

      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/Role elevation rejected|cannot elevate/i);
    });

    it("restricts CUSTOMER_SUPPORT to authorized permissions and denies write operations", async () => {
      const res = await request(app)
        .post("/v1/admin/plans")
        .set("Authorization", "Bearer token-support-admin")
        .send({
          name: "Support Plan",
          planType: "MONTHLY_RECURRING",
          serviceAreaId: "greater-noida",
          category: "general-housekeeping",
          tier: "STANDARD",
          monthlyPricePaise: 499900,
          includedVisitsPerMonth: 30,
          visitDurationMinutes: 60,
          features: ["Daily clean"],
        });

      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/Insufficient admin permissions|lacks required permission/i);
    });

    it("allows SUPER_ADMIN to deliberately downgrade privileges via x-admin-role for least-privilege auditing", async () => {
      // When super admin scopes down to READONLY_ANALYST, write operation is blocked
      const res = await request(app)
        .post("/v1/admin/plans")
        .set("Authorization", "Bearer token-super-admin")
        .set("x-admin-role", "READONLY_ANALYST")
        .send({
          name: "Downgraded Plan",
          planType: "MONTHLY_RECURRING",
          serviceAreaId: "greater-noida",
          category: "general-housekeeping",
          tier: "STANDARD",
          monthlyPricePaise: 499900,
          includedVisitsPerMonth: 30,
          visitDurationMinutes: 60,
          features: ["Daily clean"],
        });

      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/Insufficient admin permissions|lacks required permission/i);
    });

    it("strictly rejects invalid x-admin-key with HTTP 401 via timingSafeEqual", async () => {
      const res = await request(app)
        .get("/v1/admin/plans")
        .set("x-admin-key", "invalid-key-that-does-not-match-configured-api-key");

      expect(res.status).toBe(401);
      expect(res.body.error).toMatch(/Invalid x-admin-key/i);
    });

    it("allows authenticated admin requests with valid x-admin-key", async () => {
      const res = await request(app)
        .get("/v1/admin/plans")
        .set("x-admin-key", TEST_ADMIN_API_KEY);

      expect(res.status).toBe(200);
      expect(res.body.data).toBeDefined();
    });
  });

  // ─── 3. Database Invariant Verifier on Clean Demo Data (Priority 3) ────────
  describe("3. Clean Demo Data Seeder & Invariant Verification", () => {
    it("runs clean demo data seeder and asserts all database invariants hold", async () => {
      await seedCleanDemoData({ quiet: true });

      const invariantResult = await verifyDatabaseInvariants({
        scope: { customerUid: "USR-DEMO-CUSTOMER" },
      });
      expect(invariantResult.valid).toBe(true);
      expect(invariantResult.errors).toEqual([]);
    });
  });

  // ─── 4. Invariant Verifier Failure Detection (Priority 3) ──────────────────
  describe("4. Database Invariant Verifier Failure Detection", () => {
    it("detects and flags unearned confirmed bookings without payment (Invariant 1)", async () => {
      const fakeBookingId = "BK-INV-FAIL-UNEARNED-01";
      await Booking.create({
        bookingId: fakeBookingId,
        quoteId: "quote-inv-test-unearned",
        customerUid: "usr-inv-test",
        serviceAreaId: "greater-noida",
        items: [
          {
            serviceId: "test-service",
            serviceName: "Test",
            taskOptionId: "opt-1",
            taskOptionName: "Opt",
            qty: 1,
            unitPaise: 10000,
            totalPaise: 10000,
          },
        ],
        address: {
          label: "Home",
          flatOrHouse: "101",
          locality: "Alpha",
          city: "Greater Noida",
          state: "Uttar Pradesh",
          pinCode: "201310",
          latitude: 28.474,
          longitude: 77.503,
        },
        location: { type: "Point" as const, coordinates: [77.503, 28.474] },
        scheduledDate: "2026-12-01",
        scheduledWindowStart: "10:00",
        scheduledWindowEnd: "12:00",
        availabilitySlotId: new mongoose.Types.ObjectId().toString(),
        subtotalPaise: 10000,
        serviceFeePaise: 1000,
        totalPaise: 11000,
        status: "CONFIRMED",
        paymentStatus: "PENDING", // VIOLATION! CONFIRMED without payment
      });

      try {
        const result = await verifyDatabaseInvariants({
          scope: { customerUid: "usr-inv-test" },
        });
        expect(result.valid).toBe(false);
        expect(result.errors.some((e) => e.includes("Invariant 1 Violation"))).toBe(true);
      } finally {
        await Booking.deleteOne({ bookingId: fakeBookingId });
      }
    });

    it("detects and flags double partner assignments to simultaneous active jobs (Invariant 2)", async () => {
      const partnerUid = "partner-double-booked-test";
      const bk1 = "BK-INV-FAIL-PARTNER-01";
      const bk2 = "BK-INV-FAIL-PARTNER-02";

      const commonFields = {
        customerUid: "usr-inv-test",
        serviceAreaId: "greater-noida",
        items: [
          {
            serviceId: "test-service",
            serviceName: "Test",
            taskOptionId: "opt-1",
            taskOptionName: "Opt",
            qty: 1,
            unitPaise: 10000,
            totalPaise: 10000,
          },
        ],
        address: {
          label: "Home",
          flatOrHouse: "101",
          locality: "Alpha",
          city: "Greater Noida",
          state: "Uttar Pradesh",
          pinCode: "201310",
          latitude: 28.474,
          longitude: 77.503,
        },
        location: { type: "Point" as const, coordinates: [77.503, 28.474] },
        scheduledDate: "2026-12-01",
        scheduledWindowStart: "10:00",
        scheduledWindowEnd: "12:00",
        availabilitySlotId: new mongoose.Types.ObjectId().toString(),
        subtotalPaise: 10000,
        serviceFeePaise: 1000,
        totalPaise: 11000,
        status: "IN_PROGRESS" as const,
        paymentStatus: "PAID" as const,
        assignedPartner: {
          partnerUid,
          name: "Double Booked Partner",
        },
      };

      await Booking.create({ ...commonFields, bookingId: bk1, quoteId: "quote-inv-test-bk1" });
      await Booking.create({ ...commonFields, bookingId: bk2, quoteId: "quote-inv-test-bk2" });

      try {
        const result = await verifyDatabaseInvariants({
          scope: { customerUid: "usr-inv-test" },
        });
        expect(result.valid).toBe(false);
        expect(result.errors.some((e) => e.includes("Invariant 2 Violation"))).toBe(true);
      } finally {
        await Booking.deleteMany({ bookingId: { $in: [bk1, bk2] } });
      }
    });

    it("detects and flags open active bookings with past scheduled dates (Invariant 3)", async () => {
      const pastBookingId = "BK-INV-FAIL-PAST-01";
      await Booking.create({
        bookingId: pastBookingId,
        quoteId: "quote-inv-test-past",
        customerUid: "usr-inv-test",
        serviceAreaId: "greater-noida",
        items: [
          {
            serviceId: "test-service",
            serviceName: "Test",
            taskOptionId: "opt-1",
            taskOptionName: "Opt",
            qty: 1,
            unitPaise: 10000,
            totalPaise: 10000,
          },
        ],
        address: {
          label: "Home",
          flatOrHouse: "101",
          locality: "Alpha",
          city: "Greater Noida",
          state: "Uttar Pradesh",
          pinCode: "201310",
          latitude: 28.474,
          longitude: 77.503,
        },
        location: { type: "Point" as const, coordinates: [77.503, 28.474] },
        scheduledDate: "2020-01-01", // VIOLATION! In the past
        scheduledWindowStart: "10:00",
        scheduledWindowEnd: "12:00",
        availabilitySlotId: new mongoose.Types.ObjectId().toString(),
        subtotalPaise: 10000,
        serviceFeePaise: 1000,
        totalPaise: 11000,
        status: "CONFIRMED",
        paymentStatus: "PAID",
      });

      try {
        const result = await verifyDatabaseInvariants({
          scope: { customerUid: "usr-inv-test" },
        });
        expect(result.valid).toBe(false);
        expect(result.errors.some((e) => e.includes("Invariant 3 Violation"))).toBe(true);
      } finally {
        await Booking.deleteOne({ bookingId: pastBookingId });
      }
    });

    it("detects and flags orphan captured payments without a corresponding booking (Invariant 4)", async () => {
      const orphanBookingId = "BK-INV-FAIL-ORPHAN-NONEXISTENT";
      const orphanPayment = await Payment.create({
        bookingId: orphanBookingId,
        customerUid: "usr-inv-test",
        provider: "razorpay",
        providerPaymentId: "pay_orphan_test_01",
        amountPaise: 10000,
        status: "CAPTURED",
      });

      try {
        const result = await verifyDatabaseInvariants({
          scope: { customerUid: "usr-inv-test" },
        });
        expect(result.valid).toBe(false);
        expect(result.errors.some((e) => e.includes("Invariant 4 Violation"))).toBe(true);
      } finally {
        await Payment.deleteOne({ _id: orphanPayment._id });
      }
    });

    it("detects and flags orphan assignments without a corresponding booking (Invariant 5)", async () => {
      const orphanBookingId = "BK-INV-FAIL-ORPHAN-ASSIGNMENT-01";
      const orphanAssignment = await Assignment.create({
        assignmentId: "ASG-TEST-ORPHAN-01",
        bookingId: orphanBookingId,
        partnerUid: "partner-test-01",
        status: "COMPLETED",
      });

      try {
        const result = await verifyDatabaseInvariants({
          scope: { bookingIdPattern: new RegExp(orphanBookingId) },
        });
        expect(result.valid).toBe(false);
        expect(result.errors.some((e) => e.includes("Invariant 5 Violation"))).toBe(true);
      } finally {
        await Assignment.deleteOne({ _id: orphanAssignment._id });
      }
    });
  });
});
