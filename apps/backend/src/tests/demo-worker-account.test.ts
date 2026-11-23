/**
 * TSK-PAYMENT-WORKER-UX-001 · P2: development-only DEMO worker account.
 *
 *  - The seeder refuses production, non-local NODE_ENVs and non-loopback databases.
 *  - The demo data is synthetic and financially inert: WAIVED, isTestBooking, no Payment / payout.
 *  - Re-seeding is idempotent and never touches any other partner.
 *  - The demo login is the normal OTP flow (stored, expiring, single-use challenge) whose code is
 *    the demo code only for the dedicated phone + isDemoAccount profile + local test mode.
 */
import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { connectMongo } from "../lib/mongodb.js";
import { DESIGNATED_DEMO_OTP, DESIGNATED_DEMO_PARTNER_PHONE } from "../lib/env-validator.js";
import { assertDemoSeedAllowed, DEMO_WORKER_UID, resetDemoWorker, seedDemoWorker } from "../seed/seed-demo-worker.js";
import { PartnerProfile, Review } from "../models/Other.js";
import { PartnerKyc } from "../models/PartnerKyc.js";
import { Booking } from "../models/Booking.js";
import { Assignment } from "../models/Assignment.js";
import { Payment } from "../models/Payment.js";
import { PartnerPayout } from "../models/Payout.js";
import { OtpSession } from "../models/OtpSession.js";

const app = createApp();
const NON_DEMO_UID = "partner-pgi-nondemo";
const NON_DEMO_PHONE = "+919000000077";

describe("TSK-PAYMENT-WORKER-UX-001 · P2 DEMO worker account", () => {
  const originalEnv = { ...process.env };

  beforeAll(async () => {
    await connectMongo();
    expect(mongoose.connection.name).not.toBe("zoassist");
  });

  afterAll(async () => {
    process.env = { ...originalEnv };
    await resetDemoWorker();
    await PartnerPayout.deleteMany({ partnerUid: DEMO_WORKER_UID });
    await PartnerProfile.deleteMany({ uid: { $in: [DEMO_WORKER_UID, NON_DEMO_UID] } });
    await OtpSession.deleteMany({ phone: { $in: [DESIGNATED_DEMO_PARTNER_PHONE, NON_DEMO_PHONE] } });
  });

  beforeEach(async () => {
    process.env = { ...originalEnv };
    process.env["NODE_ENV"] = "development";
    process.env["ZOASSIST_TEST_MODE"] = "true";
    await OtpSession.deleteMany({ phone: { $in: [DESIGNATED_DEMO_PARTNER_PHONE, NON_DEMO_PHONE] } });
  });

  describe("1. Seed safety gate", () => {
    it.each([
      ["production", "mongodb://127.0.0.1:27017/zoassist"],
      ["prod", "mongodb://127.0.0.1:27017/zoassist"],
      ["staging", "mongodb://127.0.0.1:27017/zoassist"],
      ["", "mongodb://127.0.0.1:27017/zoassist"],
    ])("refuses NODE_ENV=%s", (nodeEnv, uri) => {
      process.env["NODE_ENV"] = nodeEnv;
      process.env["MONGODB_URI"] = uri;
      expect(() => assertDemoSeedAllowed()).toThrow(/Refusing/);
    });

    it.each([
      "mongodb://db.internal:27017/zoassist",
      "mongodb+srv://cluster0.example.mongodb.net/zoassist",
      "mongodb://10.0.0.5:27017/zoassist",
      "",
    ])("refuses a non-loopback database (%s)", (uri) => {
      process.env["MONGODB_URI"] = uri;
      expect(() => assertDemoSeedAllowed()).toThrow(/loopback/);
    });

    it("allows local development against loopback MongoDB", () => {
      process.env["MONGODB_URI"] = "mongodb://127.0.0.1:27017/zoassist_e2e";
      expect(() => assertDemoSeedAllowed()).not.toThrow();
    });
  });

  describe("2. Seeded data", () => {
    it("creates a labelled, financially inert demo worker and is idempotent", async () => {
      await PartnerPayout.deleteMany({ partnerUid: DEMO_WORKER_UID });
      const othersBefore = await PartnerProfile.countDocuments({ uid: { $ne: DEMO_WORKER_UID }, verificationStatus: "APPROVED" });
      const first = await seedDemoWorker({ quiet: true });
      const second = await seedDemoWorker({ quiet: true });
      expect(second.bookings.map((b) => b.bookingId)).toEqual(first.bookings.map((b) => b.bookingId));

      const p = await PartnerProfile.findOne({ uid: DEMO_WORKER_UID }).lean();
      expect(p).toMatchObject({ isDemoAccount: true, verificationStatus: "APPROVED", phone: DESIGNATED_DEMO_PARTNER_PHONE, serviceAreaId: "greater-noida" });
      expect(p?.fullName).toMatch(/Demo/);

      const bookings = await Booking.find({ "assignedPartner.partnerUid": DEMO_WORKER_UID }).lean();
      expect(bookings).toHaveLength(6);
      for (const b of bookings) {
        expect(b.bookingId).toMatch(/^BK-DEMOW-/);
        expect(b.isTestBooking).toBe(true);
        expect(b.paymentStatus).toBe("WAIVED");
        expect(b.amountPaidPaise ?? 0).toBe(0);
      }
      expect(bookings.filter((b) => b.status === "COMPLETED")).toHaveLength(4);
      expect(await Assignment.countDocuments({ partnerUid: DEMO_WORKER_UID, status: "ACCEPTED" })).toBe(1);
      expect(await Review.countDocuments({ bookingId: /^BK-DEMOW-/ })).toBe(3);

      // Nothing financial exists for the demo account.
      expect(await Payment.countDocuments({ bookingId: /^BK-DEMOW-/ })).toBe(0);
      expect(await PartnerPayout.countDocuments({ partnerUid: DEMO_WORKER_UID })).toBe(0);
      // Payout generation must never pick up demo visits (regression: it used to).
      const gen = await request(app).post("/v1/admin/payouts/generate").set({ "x-admin-key": process.env["ADMIN_API_KEY"]!, "x-admin-role": "SUPER_ADMIN" }).send({});
      expect(gen.status).toBeLessThan(500);
      expect(await PartnerPayout.countDocuments({ partnerUid: DEMO_WORKER_UID })).toBe(0);
      const kyc = await PartnerKyc.findOne({ partnerUid: DEMO_WORKER_UID }).lean();
      expect(kyc?.bankAccount?.accountNumber ?? null).toBeNull();

      // No other partner was approved or modified.
      expect(await PartnerProfile.countDocuments({ uid: { $ne: DEMO_WORKER_UID }, verificationStatus: "APPROVED" })).toBe(othersBefore);
      expect(await PartnerProfile.countDocuments({ uid: { $ne: DEMO_WORKER_UID }, isDemoAccount: true })).toBe(0);
    });
  });

  describe("3. Demo login (normal OTP flow, demo code only for the demo account)", () => {
    beforeEach(async () => {
      await seedDemoWorker({ quiet: true });
    });

    it("logs in with the demo code and reaches the dashboard labelled DEMO", async () => {
      const r1 = await request(app).post("/v1/partner/auth/request-otp").send({ phone: DESIGNATED_DEMO_PARTNER_PHONE });
      expect(r1.status).toBe(200);
      expect(r1.body.demoAccount).toBe(true);
      expect(r1.body.devOtp).toBeUndefined(); // the code itself is never returned

      const r2 = await request(app).post("/v1/partner/auth/verify-otp").send({ phone: DESIGNATED_DEMO_PARTNER_PHONE, otp: DESIGNATED_DEMO_OTP, deviceId: "dev-demo-test" });
      expect(r2.status).toBe(200);
      expect(r2.body.data.partner).toMatchObject({ uid: DEMO_WORKER_UID, isDemoAccount: true });

      const dash = await request(app).get("/v1/partner/dashboard").set("Authorization", `Bearer ${r2.body.data.token}`);
      expect(dash.status).toBe(200);
      expect(dash.body.data.partner.isDemoAccount).toBe(true);
    });

    it("the demo challenge is single-use, like any OTP", async () => {
      await request(app).post("/v1/partner/auth/request-otp").send({ phone: DESIGNATED_DEMO_PARTNER_PHONE });
      const ok = await request(app).post("/v1/partner/auth/verify-otp").send({ phone: DESIGNATED_DEMO_PARTNER_PHONE, otp: DESIGNATED_DEMO_OTP });
      expect(ok.status).toBe(200);
      const replay = await request(app).post("/v1/partner/auth/verify-otp").send({ phone: DESIGNATED_DEMO_PARTNER_PHONE, otp: DESIGNATED_DEMO_OTP });
      expect(replay.status).toBe(400);
    });

    it("without local test mode the demo phone gets a random code", async () => {
      process.env["ZOASSIST_TEST_MODE"] = "false";
      const r1 = await request(app).post("/v1/partner/auth/request-otp").send({ phone: DESIGNATED_DEMO_PARTNER_PHONE });
      expect(r1.status).toBe(200);
      expect(r1.body.demoAccount).toBeUndefined();
      const r2 = await request(app).post("/v1/partner/auth/verify-otp").send({ phone: DESIGNATED_DEMO_PARTNER_PHONE, otp: DESIGNATED_DEMO_OTP });
      expect(r2.status).toBe(400);
    });

    it("a non-demo partner never gets the demo code", async () => {
      await PartnerProfile.findOneAndUpdate(
        { uid: NON_DEMO_UID },
        { $set: { uid: NON_DEMO_UID, fullName: "Real Partner", phone: NON_DEMO_PHONE, primaryService: "cleaning-regular", verificationStatus: "APPROVED" } },
        { upsert: true },
      );
      const r1 = await request(app).post("/v1/partner/auth/request-otp").send({ phone: NON_DEMO_PHONE });
      expect(r1.status).toBe(200);
      expect(r1.body.demoAccount).toBeUndefined();
      const r2 = await request(app).post("/v1/partner/auth/verify-otp").send({ phone: NON_DEMO_PHONE, otp: DESIGNATED_DEMO_OTP });
      expect(r2.status).toBe(400);
    });

    it("the demo phone without the isDemoAccount flag gets a random code", async () => {
      await PartnerProfile.updateOne({ uid: DEMO_WORKER_UID }, { $set: { isDemoAccount: false } });
      const r1 = await request(app).post("/v1/partner/auth/request-otp").send({ phone: DESIGNATED_DEMO_PARTNER_PHONE });
      expect(r1.body.demoAccount).toBeUndefined();
      const r2 = await request(app).post("/v1/partner/auth/verify-otp").send({ phone: DESIGNATED_DEMO_PARTNER_PHONE, otp: DESIGNATED_DEMO_OTP });
      expect(r2.status).toBe(400);
    });
  });

  describe("4. One-click demo login & dev configuration (/v1/partner/auth/demo-login & demo-config)", () => {
    beforeEach(async () => {
      await seedDemoWorker({ quiet: true });
    });

    it("GET /v1/partner/auth/demo-config returns credentials and seed status in local dev", async () => {
      const res = await request(app).get("/v1/partner/auth/demo-config");
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        enabled: true,
        phone: "9000000001",
        fullPhone: DESIGNATED_DEMO_PARTNER_PHONE,
        otp: DESIGNATED_DEMO_OTP,
        name: "Meera (Demo)",
        isSeeded: true,
      });
    });

    it("GET /v1/partner/auth/demo-config returns enabled: false in production or non-test mode", async () => {
      process.env["ZOASSIST_TEST_MODE"] = "false";
      const r1 = await request(app).get("/v1/partner/auth/demo-config");
      expect(r1.status).toBe(200);
      expect(r1.body.enabled).toBe(false);

      process.env["ZOASSIST_TEST_MODE"] = "true";
      process.env["NODE_ENV"] = "production";
      const r2 = await request(app).get("/v1/partner/auth/demo-config");
      expect(r2.status).toBe(200);
      expect(r2.body.enabled).toBe(false);
    });

    it("POST /v1/partner/auth/demo-login grants valid partner session and reaches dashboard", async () => {
      const res = await request(app).post("/v1/partner/auth/demo-login").send({
        deviceId: "dev-test-device-1",
        platform: "web",
      });
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.partner).toMatchObject({
        uid: DEMO_WORKER_UID,
        phone: DESIGNATED_DEMO_PARTNER_PHONE,
        role: "PARTNER",
        isDemoAccount: true,
      });
      expect(typeof res.body.data.token).toBe("string");

      // Verify dashboard access
      const dash = await request(app)
        .get("/v1/partner/dashboard")
        .set("Authorization", `Bearer ${res.body.data.token}`);
      expect(dash.status).toBe(200);
      expect(dash.body.data.partner.uid).toBe(DEMO_WORKER_UID);
      expect(dash.body.data.partner.isDemoAccount).toBe(true);
    });

    it("POST /v1/partner/auth/demo-login independently rejects in production or non-test mode", async () => {
      process.env["ZOASSIST_TEST_MODE"] = "false";
      const r1 = await request(app).post("/v1/partner/auth/demo-login").send({});
      expect(r1.status).toBe(403);
      expect(r1.body.code).toBe("DEV_DEMO_DISABLED");

      process.env["ZOASSIST_TEST_MODE"] = "true";
      process.env["NODE_ENV"] = "production";
      const r2 = await request(app).post("/v1/partner/auth/demo-login").send({});
      expect(r2.status).toBe(403);
      expect(r2.body.code).toBe("DEV_DEMO_DISABLED");
    });

    it("POST /v1/partner/auth/demo-login returns 404 DEMO_WORKER_NOT_SEEDED when demo worker missing", async () => {
      await resetDemoWorker();
      await PartnerProfile.deleteOne({ uid: DEMO_WORKER_UID });
      const res = await request(app).post("/v1/partner/auth/demo-login").send({});
      expect(res.status).toBe(404);
      expect(res.body.code).toBe("DEMO_WORKER_NOT_SEEDED");
    });

    it("demo worker JWT cannot access privileged admin operations", async () => {
      const loginRes = await request(app).post("/v1/partner/auth/demo-login").send({});
      const token = loginRes.body.data.token;

      // Admin route must reject partner session
      const adminRes = await request(app)
        .get("/v1/admin/bookings")
        .set("Authorization", `Bearer ${token}`);
      expect(adminRes.status).toBe(401);
    });
  });
});
