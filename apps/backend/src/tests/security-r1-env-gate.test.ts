import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import {
  isProduction,
  isTestModeEnabled,
  isLocalDev,
  isExplicitDevOrTest,
  isLocalDemoOtpAllowed,
  validateBootEnvironment,
  DESIGNATED_DEMO_PHONE,
  DESIGNATED_DEMO_OTP,
} from "../lib/env-validator.js";
import { OtpSession } from "../models/OtpSession.js";
import { PartnerProfile } from "../models/Other.js";
import { createHmac, randomBytes } from "node:crypto";

describe("Remediation Wave 1 (R1): Canonical Environment Gate & OTP Security", () => {
  const originalEnv = { ...process.env };

  beforeAll(async () => {
    const mongoUri = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test";
    const dbName = process.env["MONGODB_DB_NAME"] || "zoassist_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri, { dbName });
    }
    await PartnerProfile.updateOne(
      { phone: "+919876543210" },
      {
        $set: {
          partnerUid: "part_test_r1_01",
          name: "Test Specialist",
          phone: "+919876543210",
          status: "APPROVED",
          isActive: true,
          verificationStatus: "APPROVED",
          skills: ["cleaning-regular"],
          serviceAreaId: "bengaluru",
        },
      },
      { upsert: true },
    );
  });

  afterAll(async () => {
    // Keep connection open or clean up
  });

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  // ─── 1. Canonical Environment Validator Tests ─────────────────────────────
  describe("1. Canonical Environment Invariants", () => {
    it("correctly identifies production and its prod alias (case-insensitive)", () => {
      process.env["NODE_ENV"] = "production";
      expect(isProduction()).toBe(true);

      process.env["NODE_ENV"] = "prod";
      expect(isProduction()).toBe(true);

      process.env["NODE_ENV"] = "PROD";
      expect(isProduction()).toBe(true);

      process.env["NODE_ENV"] = "Production";
      expect(isProduction()).toBe(true);

      process.env["NODE_ENV"] = "development";
      expect(isProduction()).toBe(false);

      process.env["NODE_ENV"] = "staging";
      expect(isProduction()).toBe(false);
    });

    it("strictly rejects ZOASSIST_TEST_MODE in production and prod aliases", () => {
      process.env["NODE_ENV"] = "production";
      process.env["ZOASSIST_TEST_MODE"] = "true";
      expect(isProduction()).toBe(true);
      expect(isTestModeEnabled()).toBe(false); // MUST FAIL-CLOSED

      process.env["NODE_ENV"] = "prod";
      process.env["ZOASSIST_TEST_MODE"] = "true";
      expect(isProduction()).toBe(true);
      expect(isTestModeEnabled()).toBe(false);
    });

    it("strictly rejects test mode shortcuts in staging and preview environments", () => {
      process.env["NODE_ENV"] = "staging";
      process.env["ZOASSIST_TEST_MODE"] = "true";
      expect(isLocalDev()).toBe(false);
      expect(isLocalDemoOtpAllowed(DESIGNATED_DEMO_PHONE)).toBe(false);

      process.env["NODE_ENV"] = "preview";
      process.env["ZOASSIST_TEST_MODE"] = "true";
      expect(isLocalDev()).toBe(false);
      expect(isLocalDemoOtpAllowed(DESIGNATED_DEMO_PHONE)).toBe(false);
    });

    it("fatal boot check terminates process if ZOASSIST_TEST_MODE=true in production", () => {
      process.env["NODE_ENV"] = "production";
      process.env["ZOASSIST_TEST_MODE"] = "true";
      process.env["JWT_SECRET"] = "a_very_long_secure_jwt_secret_32_chars_minimum!";
      process.env["ADMIN_API_KEY"] = "a_very_long_secure_admin_key_32_chars_minimum!";

      const isValid = validateBootEnvironment({ exitOnFailure: false });
      expect(isValid).toBe(false);
    });

    it("fatal boot check terminates process if ZOASSIST_TEST_MODE=true in staging", () => {
      process.env["NODE_ENV"] = "staging";
      process.env["ZOASSIST_TEST_MODE"] = "true";
      process.env["JWT_SECRET"] = "a_very_long_secure_jwt_secret_32_chars_minimum!";
      process.env["ADMIN_API_KEY"] = "a_very_long_secure_admin_key_32_chars_minimum!";

      const isValid = validateBootEnvironment({ exitOnFailure: false });
      expect(isValid).toBe(false);
    });
  });

  // ─── 2. Local-Only Demo Account Exception Tests ───────────────────────────
  describe("2. Local-Only Demo Account Boundaries", () => {
    it("permits demo OTP exception ONLY for the designated phone (+919999999999)", () => {
      process.env["NODE_ENV"] = "development";
      process.env["ZOASSIST_TEST_MODE"] = "true";

      expect(isLocalDemoOtpAllowed("+919999999999")).toBe(true);
      expect(isLocalDemoOtpAllowed("9999999999")).toBe(true);

      // Arbitrary customer numbers MUST BE REJECTED
      expect(isLocalDemoOtpAllowed("+919876543210")).toBe(false);
      expect(isLocalDemoOtpAllowed("+919811122334")).toBe(false);
      expect(isLocalDemoOtpAllowed("+919999999998")).toBe(false);
    });

    it("rejects designated demo account if test mode is disabled", () => {
      process.env["NODE_ENV"] = "development";
      delete process.env["ZOASSIST_TEST_MODE"];

      expect(isLocalDemoOtpAllowed(DESIGNATED_DEMO_PHONE)).toBe(false);
    });

    it("rejects designated demo account in production, regardless of test mode flag", () => {
      process.env["NODE_ENV"] = "production";
      process.env["ZOASSIST_TEST_MODE"] = "true";

      expect(isLocalDemoOtpAllowed(DESIGNATED_DEMO_PHONE)).toBe(false);
    });
  });

  // ─── 3. HTTP Integration Tests (Supertest) ────────────────────────────────
  describe("3. HTTP Security & Endpoint Enforcement", () => {
    const app = createApp();

    it("GET /admin/config.js never returns admin key in production or staging", async () => {
      process.env["NODE_ENV"] = "production";
      process.env["ADMIN_API_KEY"] = "super-secret-production-admin-key-2026!";

      const resProd = await request(app).get("/admin/config.js");
      expect(resProd.status).toBe(200);
      expect(resProd.text).toContain("__ADMIN_KEY__ = null");
      expect(resProd.text).not.toContain("super-secret-production-admin-key-2026!");

      process.env["NODE_ENV"] = "staging";
      const resStaging = await request(app).get("/admin/config.js");
      expect(resStaging.status).toBe(200);
      expect(resStaging.text).toContain("__ADMIN_KEY__ = null");
      expect(resStaging.text).not.toContain("super-secret-production-admin-key-2026!");
    });

    it("POST /v1/partner/auth/request-otp never leaks devOtp in HTTP response", async () => {
      process.env["NODE_ENV"] = "development";
      process.env["ZOASSIST_TEST_MODE"] = "true";
      // Partner OTP requests have a 60-second resend cooldown (R10); start clean so
      // repeated suite runs do not hit it.
      await OtpSession.deleteMany({ phone: "+919876543210" });

      const res = await request(app)
        .post("/v1/partner/auth/request-otp")
        .send({ phone: "+919876543210" });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.devOtp).toBeUndefined(); // MUST NOT BE EXPOSED
    });

    it("POST /v1/partner/auth/verify-otp rejects static code 123456 without stored session (AUTH-03 Closed)", async () => {
      process.env["NODE_ENV"] = "development";
      process.env["ZOASSIST_TEST_MODE"] = "true";

      // Ensure no active session exists
      await OtpSession.deleteMany({ phone: "+919876543210" });

      const res = await request(app)
        .post("/v1/partner/auth/verify-otp")
        .send({
          phone: "+919876543210",
          otp: "123456",
        });

      // Must be rejected with HTTP 400 (not bypassed!)
      expect(res.status).toBe(400);
      expect(res.body.error).toContain("No active verification code request found");
    });

    it("POST /v1/auth/otp/verify rejects static code 123456 for arbitrary customer without session", async () => {
      process.env["NODE_ENV"] = "development";
      process.env["ZOASSIST_TEST_MODE"] = "true";

      const arbitraryCustomer = "+919888877777";
      await OtpSession.deleteMany({ phone: arbitraryCustomer });

      const res = await request(app)
        .post("/v1/auth/otp/verify")
        .send({
          phone: arbitraryCustomer,
          otp: "123456",
        });

      expect(res.status).toBe(400);
      expect(res.body.error).toContain("No active OTP request found");
    });

    it("GET /v1/subscriptions/partners masks specialist phone numbers in public responses", async () => {
      const res = await request(app).get("/v1/subscriptions/partners");
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.data)).toBe(true);

      for (const partner of res.body.data) {
        if (partner.phone) {
          // Verify phone is masked: e.g. +91 ******3210
          expect(partner.phone).toMatch(/\*{4,}/);
          expect(partner.phone).not.toMatch(/^\+91\s*\d{10}$/);
        }
      }
    });

    it("GET /admin/config.js returns null when NODE_ENV is unset or set to unknown environment (qa)", async () => {
      delete process.env["NODE_ENV"];
      const resUnset = await request(app).get("/admin/config.js");
      expect(resUnset.status).toBe(200);
      expect(resUnset.text).toContain("__ADMIN_KEY__ = null;");

      process.env["NODE_ENV"] = "qa";
      const resQa = await request(app).get("/admin/config.js");
      expect(resQa.status).toBe(200);
      expect(resQa.text).toContain("__ADMIN_KEY__ = null;");
    });

    it("POST /v1/auth/firebase-session strictly requires ID token when NODE_ENV is unset or qa (even with test flag)", async () => {
      delete process.env["NODE_ENV"];
      process.env["ZOASSIST_TEST_MODE"] = "true";

      const resUnset = await request(app)
        .post("/v1/auth/firebase-session")
        .send({ phone: DESIGNATED_DEMO_PHONE });

      expect([400, 503]).toContain(resUnset.status);
      expect(resUnset.body.token).toBeUndefined();

      process.env["NODE_ENV"] = "qa";
      process.env["ZOASSIST_TEST_MODE"] = "true";

      const resQa = await request(app)
        .post("/v1/auth/firebase-session")
        .send({ phone: DESIGNATED_DEMO_PHONE });

      expect([400, 503]).toContain(resQa.status);
      expect(resQa.body.token).toBeUndefined();
    });
  });
});
