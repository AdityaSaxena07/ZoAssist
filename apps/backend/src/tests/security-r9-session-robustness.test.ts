import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { DeviceSession } from "../models/DeviceSession.js";
import { UserProfile } from "../models/UserProfile.js";
import { signSessionToken, verifySessionToken } from "../lib/jwt-session.js";

/**
 * R9 — Session robustness (AUTH-06, AUTH-07, AUTH-08).
 * Real HTTP requests through createApp() against the isolated zoassist_test database.
 * Every case below fails on the pre-R9 code and passes after it.
 */
describe("Remediation R9: Session Robustness (AUTH-06, AUTH-07, AUTH-08)", () => {
  const originalEnv = { ...process.env };
  const app = createApp();

  const DAY_MS = 24 * 3600 * 1000;
  const customerUid = "usr_r9test_customer";
  const customerPhone = "+919888800901";
  let seq = 0;

  /** Inserts a DeviceSession directly so createdAt/expiresAt can be controlled. */
  async function insertSession(opts: { createdAgoMs?: number; expiresInMs?: number; isActive?: boolean } = {}) {
    const now = Date.now();
    const sessionId = `SES-R9TEST-${now}-${++seq}`;
    const createdAt = new Date(now - (opts.createdAgoMs ?? 0));
    await DeviceSession.collection.insertOne({
      sessionId,
      userId: customerUid,
      phone: customerPhone,
      deviceId: `DEV-R9TEST-${seq}`,
      platform: "unknown",
      deviceModel: "R9 Test",
      appVersion: "1.0.0",
      ipAddress: "127.0.0.1",
      userAgent: "vitest",
      isActive: opts.isActive ?? true,
      lastActiveAt: new Date(now),
      expiresAt: new Date(now + (opts.expiresInMs ?? 30 * DAY_MS)),
      revokedAt: null,
      revocationReason: null,
      createdAt,
      updatedAt: createdAt,
    });
    return sessionId;
  }

  function tokenFor(sessionId?: string, role: any = "CUSTOMER") {
    return signSessionToken({
      uid: customerUid,
      phone: customerPhone,
      role,
      ...(sessionId ? { sessionId } : {}),
    });
  }

  beforeAll(async () => {
    const mongoUri = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test";
    const dbName = process.env["MONGODB_DB_NAME"] || "zoassist_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri, { dbName });
    }
    await UserProfile.updateOne(
      { uid: customerUid },
      { $set: { uid: customerUid, phone: customerPhone, displayName: "R9 Test Customer" } },
      { upsert: true },
    );
  });

  afterAll(async () => {
    await DeviceSession.deleteMany({ sessionId: /^SES-R9TEST-/ });
    await UserProfile.deleteMany({ uid: customerUid });
  });

  beforeEach(() => {
    process.env = { ...originalEnv, NODE_ENV: "test" };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
    delete (globalThis as any).__mockFirebaseVerifyIdToken;
  });

  describe("AUTH-06: revocation fails closed", () => {
    it("returns 503 (not access) when the session store cannot be read", async () => {
      const sessionId = await insertSession();
      vi.spyOn(DeviceSession, "findOne").mockImplementation((() => ({
        select: () => ({ lean: () => Promise.reject(new Error("simulated database outage")) }),
      })) as any);

      const res = await request(app)
        .get("/v1/auth/sessions")
        .set("Authorization", `Bearer ${tokenFor(sessionId)}`);

      expect(res.status).toBe(503);
      expect(res.body.code).toBe("SESSION_CHECK_UNAVAILABLE");
    });

    it("rejects a session token without a sessionId outside local dev", async () => {
      process.env["NODE_ENV"] = "production";
      const res = await request(app)
        .get("/v1/auth/sessions")
        .set("Authorization", `Bearer ${tokenFor(undefined)}`);

      expect(res.status).toBe(401);
      expect(res.body.code).toBe("SESSION_REQUIRED");
    });

    it("still accepts sessionless tokens in explicit local test mode (fixture compatibility)", async () => {
      const res = await request(app)
        .get("/v1/auth/sessions")
        .set("Authorization", `Bearer ${tokenFor(undefined)}`);

      expect(res.status).toBe(200);
    });

    it("verifies Firebase ID tokens with checkRevoked on the bearer fallback", async () => {
      const mock = vi.fn().mockResolvedValue({ uid: customerUid, phone_number: customerPhone });
      (globalThis as any).__mockFirebaseVerifyIdToken = mock;

      const res = await request(app)
        .get("/v1/auth/sessions")
        .set("Authorization", "Bearer firebase-id-token-r9");

      expect(res.status).toBe(200);
      expect(mock).toHaveBeenCalledWith("firebase-id-token-r9", true);
    });
  });

  describe("AUTH-07: session lifetime is bounded", () => {
    it("rejects an active session whose sliding expiry has passed", async () => {
      const sessionId = await insertSession({ expiresInMs: -60 * 1000 });
      const res = await request(app)
        .get("/v1/auth/sessions")
        .set("Authorization", `Bearer ${tokenFor(sessionId)}`);

      expect(res.status).toBe(401);
      expect(res.body.code).toBe("SESSION_REVOKED");
    });

    it("rejects an active session older than the absolute age limit", async () => {
      const sessionId = await insertSession({ createdAgoMs: 100 * DAY_MS });
      const res = await request(app)
        .get("/v1/auth/sessions")
        .set("Authorization", `Bearer ${tokenFor(sessionId)}`);

      expect(res.status).toBe(401);
      expect(res.body.code).toBe("SESSION_REVOKED");
    });

    it("refuses to refresh a session past the absolute age limit and deactivates it", async () => {
      const sessionId = await insertSession({ createdAgoMs: 95 * DAY_MS });
      const res = await request(app)
        .post("/v1/auth/session/refresh")
        .set("Authorization", `Bearer ${tokenFor(sessionId)}`);

      expect(res.status).toBe(401);
      expect(res.body.code).toBe("SESSION_EXPIRED");
      const doc = await DeviceSession.findOne({ sessionId }).lean();
      expect(doc?.isActive).toBe(false);
      expect(doc?.revocationReason).toBe("SESSION_EXPIRED");
    });

    it("caps a refreshed session at createdAt + 90 days", async () => {
      const sessionId = await insertSession({ createdAgoMs: 80 * DAY_MS });
      const before = Date.now();
      const res = await request(app)
        .post("/v1/auth/session/refresh")
        .set("Authorization", `Bearer ${tokenFor(sessionId)}`);

      expect(res.status).toBe(200);
      const cap = before - 80 * DAY_MS + 90 * DAY_MS;
      expect(res.body.data.expiresAt).toBeLessThanOrEqual(cap + 5000);
      const payload = verifySessionToken(res.body.data.token);
      expect(payload!.exp * 1000).toBeLessThanOrEqual(cap + 5000);
      const doc = await DeviceSession.findOne({ sessionId }).lean();
      expect(new Date(doc!.expiresAt).getTime()).toBeLessThanOrEqual(cap + 5000);
    });

    it("re-derives the role from the database instead of copying the token claim", async () => {
      const sessionId = await insertSession();
      const res = await request(app)
        .post("/v1/auth/session/refresh")
        .set("Authorization", `Bearer ${tokenFor(sessionId, "ADMIN")}`);

      expect(res.status).toBe(200);
      expect(res.body.data.user.role).toBe("CUSTOMER");
      expect(verifySessionToken(res.body.data.token)!.role).toBe("CUSTOMER");
    });

    it("refuses to refresh a token that is not bound to a session", async () => {
      const res = await request(app)
        .post("/v1/auth/session/refresh")
        .set("Authorization", `Bearer ${tokenFor(undefined)}`);

      expect(res.status).toBe(401);
      expect(res.body.code).toBe("SESSION_REQUIRED");
    });
  });

  describe("AUTH-08: test hook is inert in production", () => {
    it("ignores __mockFirebaseVerifyIdToken when NODE_ENV=production", async () => {
      process.env["NODE_ENV"] = "production";
      (globalThis as any).__mockFirebaseVerifyIdToken = vi
        .fn()
        .mockResolvedValue({ uid: customerUid, phone_number: customerPhone });

      const res = await request(app)
        .get("/v1/auth/sessions")
        .set("Authorization", "Bearer forged-firebase-token");

      expect(res.status).toBe(401);
    });
  });
});
