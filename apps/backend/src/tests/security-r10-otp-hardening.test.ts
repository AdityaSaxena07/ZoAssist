import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { OtpSession } from "../models/OtpSession.js";
import { DeviceSession } from "../models/DeviceSession.js";
import { UserProfile } from "../models/UserProfile.js";
import { createHmac } from "node:crypto";
import { PartnerProfile } from "../models/Other.js";

/** Same challenge hash the routes use (HMAC-SHA256 keyed by the per-challenge salt). */
function hashOtp(otp: string, salt: string): string {
  return createHmac("sha256", salt).update(otp).digest("hex");
}

/**
 * R10 — Partner and customer OTP hardening (AUTH-04, AUTH-05).
 * Real HTTP requests through createApp() against the isolated zoassist_test database.
 * The per-IP limiter case exhausts this process's partner limiter, so it runs last.
 */
describe("Remediation R10: OTP Hardening (AUTH-04, AUTH-05)", () => {
  const originalEnv = { ...process.env };
  const app = createApp();

  const partnerUid = "ptr_r10test_01";
  const partnerPhone = "+919000010001";
  const partnerPhoneStored = "+91 90000 10001"; // stored with spaces, like the seed data
  const customerPhone = "+919000010002";
  const customerPhone2 = "+919000010003";
  const customerPhone3 = "+919000010004";
  const allPhones = [partnerPhone, customerPhone, customerPhone2, customerPhone3];

  /** Inserts a challenge with a known code, bypassing the request route. */
  async function insertChallenge(opts: {
    phone: string;
    code: string;
    purpose?: "CUSTOMER_LOGIN" | "PARTNER_LOGIN";
    lastRequestedAgoMs?: number;
    createdAgoMs?: number;
    requestCountHour?: number;
  }) {
    const now = Date.now();
    const salt = "r10testsalt" + Math.floor(now % 100000);
    const createdAt = new Date(now - (opts.createdAgoMs ?? 0));
    await OtpSession.collection.insertOne({
      phone: opts.phone,
      ...(opts.purpose ? { purpose: opts.purpose } : {}),
      hashedOtp: hashOtp(opts.code, salt),
      salt,
      expiresAt: new Date(now + 10 * 60 * 1000),
      attempts: 0,
      lastRequestedAt: new Date(now - (opts.lastRequestedAgoMs ?? 5 * 60 * 1000)),
      requestCountHour: opts.requestCountHour ?? 1,
      ip: null,
      createdAt,
      updatedAt: createdAt,
    });
  }

  beforeAll(async () => {
    const mongoUri = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test";
    const dbName = process.env["MONGODB_DB_NAME"] || "zoassist_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri, { dbName });
    }
    await PartnerProfile.updateOne(
      { uid: partnerUid },
      {
        $set: {
          uid: partnerUid,
          fullName: "R10 Test Partner",
          phone: partnerPhoneStored,
          primaryService: "Home Cleaning",
          verificationStatus: "APPROVED",
        },
      },
      { upsert: true },
    );
  });

  afterAll(async () => {
    await OtpSession.deleteMany({ phone: { $in: allPhones } });
    await PartnerProfile.deleteMany({ uid: partnerUid });
    await DeviceSession.deleteMany({ phone: { $in: [partnerPhone, partnerPhoneStored, ...allPhones] } });
    await UserProfile.deleteMany({ phone: { $in: allPhones } });
  });

  beforeEach(async () => {
    // Explicitly off: the developer .env enables test mode, which skips limiters
    // and enables the local demo OTP.
    process.env = { ...originalEnv, NODE_ENV: "test", ZOASSIST_TEST_MODE: "false" };
    await OtpSession.deleteMany({ phone: { $in: allPhones } });
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  describe("AUTH-05: unpredictable codes", () => {
    it("partner codes do not come from Math.random", async () => {
      vi.spyOn(Math, "random").mockReturnValue(0); // old code: always "100000"
      const reqRes = await request(app).post("/v1/partner/auth/request-otp").send({ phone: partnerPhone });
      expect(reqRes.status).toBe(200);

      const verifyRes = await request(app)
        .post("/v1/partner/auth/verify-otp")
        .send({ phone: partnerPhone, otp: "100000" });
      expect(verifyRes.status).toBe(400);
    });

    it("customer codes do not come from Math.random", async () => {
      vi.spyOn(Math, "random").mockReturnValue(0);
      const reqRes = await request(app).post("/v1/auth/otp/request").send({ phone: customerPhone });
      expect(reqRes.status).toBe(200);

      const verifyRes = await request(app)
        .post("/v1/auth/otp/verify")
        .send({ phone: customerPhone, otp: "100000" });
      expect(verifyRes.status).toBe(400);
    });
  });

  describe("AUTH-04: abuse controls", () => {
    it("partner OTP requests have a resend cooldown", async () => {
      const first = await request(app).post("/v1/partner/auth/request-otp").send({ phone: partnerPhone });
      expect(first.status).toBe(200);
      expect(first.body.cooldownSec).toBe(60);

      const second = await request(app).post("/v1/partner/auth/request-otp").send({ phone: partnerPhone });
      expect(second.status).toBe(429);
      expect(second.body.cooldownRemainingSeconds).toBeGreaterThan(0);
    });

    it("the customer hourly request counter restarts after an hour instead of growing forever", async () => {
      await insertChallenge({
        phone: customerPhone,
        code: "111111",
        createdAgoMs: 2 * 3600 * 1000,
        lastRequestedAgoMs: 2 * 60 * 1000,
        requestCountHour: 50,
      });

      const res = await request(app).post("/v1/auth/otp/request").send({ phone: customerPhone });
      expect(res.status).toBe(200);
      const doc = await OtpSession.findOne({ phone: customerPhone }).lean();
      expect(doc?.requestCountHour).toBe(1);
    });

    it("parallel wrong guesses cannot exceed the attempt limit", async () => {
      await insertChallenge({ phone: customerPhone2, code: "424242", purpose: "CUSTOMER_LOGIN" });

      const guesses = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          request(app)
            .post("/v1/auth/otp/verify")
            .send({ phone: customerPhone2, otp: String(500000 + i) }),
        ),
      );
      const counted = guesses.filter((r) => /Incorrect OTP/.test(r.body.error ?? ""));
      expect(counted.length).toBeLessThanOrEqual(3);

      // The challenge is now locked: even the right code is refused.
      const correct = await request(app)
        .post("/v1/auth/otp/verify")
        .send({ phone: customerPhone2, otp: "424242" });
      expect(correct.status).toBe(400);
    });

    it("a correct code signs in exactly once under concurrent submission", async () => {
      await insertChallenge({ phone: partnerPhone, code: "737373", purpose: "PARTNER_LOGIN" });

      const [a, b] = await Promise.all([
        request(app).post("/v1/partner/auth/verify-otp").send({ phone: partnerPhone, otp: "737373" }),
        request(app).post("/v1/partner/auth/verify-otp").send({ phone: partnerPhone, otp: "737373" }),
      ]);
      const successes = [a, b].filter((r) => r.status === 200);
      expect(successes.length).toBe(1);
    });

    it("a customer OTP request does not overwrite a pending partner challenge", async () => {
      await insertChallenge({ phone: partnerPhone, code: "616161", purpose: "PARTNER_LOGIN" });

      const customerReq = await request(app).post("/v1/auth/otp/request").send({ phone: partnerPhone });
      expect(customerReq.status).toBe(200);

      const partnerVerify = await request(app)
        .post("/v1/partner/auth/verify-otp")
        .send({ phone: partnerPhone, otp: "616161" });
      expect(partnerVerify.status).toBe(200);
      expect(partnerVerify.body.data.partner.uid).toBe(partnerUid);
    });

    it("finds partners whose stored phone contains spaces (no full-collection scan)", async () => {
      const findSpy = vi.spyOn(PartnerProfile, "find");
      const res = await request(app).post("/v1/partner/auth/request-otp").send({ phone: partnerPhone });
      expect(res.status).toBe(200);
      expect(findSpy).not.toHaveBeenCalledWith({});
    });

    it("limits partner sign-in requests per IP (runs last)", async () => {
      let limited = false;
      for (let i = 0; i < 40 && !limited; i++) {
        const res = await request(app).post("/v1/partner/auth/request-otp").send({ phone: "invalid" });
        if (res.status === 429) limited = true;
      }
      expect(limited).toBe(true);
    });
  });
});
