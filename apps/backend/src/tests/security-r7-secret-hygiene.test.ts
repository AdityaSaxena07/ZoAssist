import "dotenv/config";
import { describe, it, expect, beforeAll, beforeEach, afterEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createHmac } from "node:crypto";
import { createApp } from "../app.js";
import { validateBootEnvironment } from "../lib/env-validator.js";
import { DEV_FALLBACK_SECRET, getJwtSecret, signSessionToken, verifySessionToken } from "../lib/jwt-session.js";
import { DEV_ADMIN_API_KEY_FALLBACK } from "../routes/admin.js";

/**
 * R7 — Secret hygiene (JWT-01, JWT-03, JWT-04). ENV-04 (compose) and ENV-05
 * (hard-coded script key) are configuration changes verified separately.
 */
describe("Remediation R7: Secret Hygiene (JWT-01, JWT-03, JWT-04)", () => {
  const originalEnv = { ...process.env };
  const app = createApp();

  /** A deployable configuration; each case breaks one part of it. */
  const STRONG_PROD_ENV = {
    NODE_ENV: "production",
    ZOASSIST_TEST_MODE: "false",
    JWT_SECRET: "Jw7#kP2mQx9vL4tR8nZ3bY6cF1hD5gS0aEu",
    ADMIN_API_KEY: "Ad9$uN3qW7eR2tY6iO1pL5kJ8hG4fD0sXzv",
    QUOTE_SECRET: "Qt4@zX8cV2bN6mL1kJ9hG3fD7sA5pO0iUyw",
    MONGODB_URI: "mongodb://db.internal:27017/zoassist",
    RAZORPAY_KEY_ID: "rzp_live_r7test",
    RAZORPAY_KEY_SECRET: "r7-test-key-secret",
    RAZORPAY_WEBHOOK_SECRET: "r7-test-webhook-secret",
  };

  function bootWith(overrides: Record<string, string | undefined>): boolean {
    process.env = { ...originalEnv, ...STRONG_PROD_ENV } as NodeJS.ProcessEnv;
    for (const [k, v] of Object.entries(overrides)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    return validateBootEnvironment({ exitOnFailure: false });
  }

  function b64url(obj: unknown): string {
    return Buffer.from(JSON.stringify(obj)).toString("base64url");
  }

  /** Signs an arbitrary header/payload with the configured secret, as an attacker holding it could. */
  function craftToken(header: object, payload: object): string {
    const h = b64url(header);
    const p = b64url(payload);
    const sig = createHmac("sha256", process.env["JWT_SECRET"]!).update(`${h}.${p}`).digest("base64url");
    return `${h}.${p}.${sig}`;
  }

  beforeAll(async () => {
    const mongoUri = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test";
    const dbName = process.env["MONGODB_DB_NAME"] || "zoassist_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri, { dbName });
    }
  });

  beforeEach(() => {
    process.env = { ...originalEnv, NODE_ENV: "test" };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  describe("JWT-01: published and weak secrets are refused outside local dev", () => {
    it("boots with a strong, complete production configuration", () => {
      expect(bootWith({})).toBe(true);
    });

    it("refuses the published JWT fallback secret in production", () => {
      expect(bootWith({ JWT_SECRET: DEV_FALLBACK_SECRET })).toBe(false);
    });

    it("refuses the published admin key fallback in production", () => {
      expect(bootWith({ ADMIN_API_KEY: DEV_ADMIN_API_KEY_FALLBACK })).toBe(false);
    });

    it("refuses a long but trivially repetitive secret", () => {
      expect(bootWith({ JWT_SECRET: "a".repeat(48) })).toBe(false);
    });

    it("refuses the published fallback in a staging deployment too", () => {
      expect(bootWith({ NODE_ENV: "staging", JWT_SECRET: DEV_FALLBACK_SECRET })).toBe(false);
    });

    it("getJwtSecret never hands out the published fallback in production", () => {
      process.env = { ...originalEnv, ...STRONG_PROD_ENV, JWT_SECRET: DEV_FALLBACK_SECRET } as NodeJS.ProcessEnv;
      expect(() => getJwtSecret()).toThrow();
    });
  });

  describe("JWT-04: money and data secrets are required at boot", () => {
    it("refuses to boot without QUOTE_SECRET", () => {
      expect(bootWith({ QUOTE_SECRET: undefined })).toBe(false);
    });

    it("refuses to boot without MONGODB_URI", () => {
      expect(bootWith({ MONGODB_URI: undefined })).toBe(false);
    });

    it("refuses a partial Razorpay configuration", () => {
      expect(bootWith({ RAZORPAY_WEBHOOK_SECRET: undefined })).toBe(false);
    });
  });

  describe("JWT-03: token payloads are validated before trust", () => {
    const base = { uid: "usr_r7test", phone: "+919000070001", role: "CUSTOMER", iat: Math.floor(Date.now() / 1000) };

    it("still verifies tokens the server issues", () => {
      const token = signSessionToken({ uid: "usr_r7test", phone: "+919000070001", role: "CUSTOMER" });
      expect(verifySessionToken(token)?.uid).toBe("usr_r7test");
    });

    it("rejects a token without exp", () => {
      expect(verifySessionToken(craftToken({ alg: "HS256", typ: "JWT" }, base))).toBeNull();
    });

    it("rejects a token with an unknown role", () => {
      const exp = Math.floor(Date.now() / 1000) + 3600;
      expect(verifySessionToken(craftToken({ alg: "HS256", typ: "JWT" }, { ...base, role: "SUPERUSER", exp }))).toBeNull();
    });

    it("rejects a token whose header declares another algorithm", () => {
      const exp = Math.floor(Date.now() / 1000) + 3600;
      expect(verifySessionToken(craftToken({ alg: "none", typ: "JWT" }, { ...base, exp }))).toBeNull();
    });

    it("an exp-less token is refused over HTTP", async () => {
      const res = await request(app)
        .get("/v1/auth/sessions")
        .set("Authorization", `Bearer ${craftToken({ alg: "HS256", typ: "JWT" }, base)}`);
      expect(res.status).toBe(401);
    });
  });
});
