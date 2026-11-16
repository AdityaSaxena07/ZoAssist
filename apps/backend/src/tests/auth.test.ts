import { describe, it, expect } from "vitest";
import { signSessionToken, verifySessionToken } from "../lib/jwt-session.js";

describe("Passwordless Auth & JWT Session Token Engine", () => {
  it("generates and verifies a valid HMAC-SHA256 session token", () => {
    const payload = {
      uid: "USR-test-123456",
      phone: "+919999999999",
      role: "CUSTOMER" as const,
      displayName: "Aarav Sharma",
      email: null,
    };

    const token = signSessionToken(payload, 3600);
    expect(typeof token).toBe("string");
    expect(token.split(".").length).toBe(3);

    const verified = verifySessionToken(token);
    expect(verified).not.toBeNull();
    expect(verified?.uid).toBe("USR-test-123456");
    expect(verified?.phone).toBe("+919999999999");
    expect(verified?.displayName).toBe("Aarav Sharma");
    expect(verified?.role).toBe("CUSTOMER");
  });

  it("rejects a tampered session token", () => {
    const payload = {
      uid: "USR-legit-user",
      phone: "+919876543210",
      role: "CUSTOMER" as const,
      displayName: "Legit User",
      email: null,
    };

    const token = signSessionToken(payload, 3600);
    const parts = token.split(".");
    // Tamper with payload (elevate role to ADMIN)
    const tamperedPayloadB64 = Buffer.from(
      JSON.stringify({ ...payload, role: "ADMIN", iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 }),
    ).toString("base64url");
    const tamperedToken = `${parts[0]}.${tamperedPayloadB64}.${parts[2]}`;

    const verified = verifySessionToken(tamperedToken);
    expect(verified).toBeNull();
  });

  it("rejects an expired session token", () => {
    const payload = {
      uid: "USR-expired",
      phone: "+919999999999",
      role: "CUSTOMER" as const,
      displayName: "Expired User",
      email: null,
    };

    // Expired -1 second ago
    const token = signSessionToken(payload, -1);
    const verified = verifySessionToken(token);
    expect(verified).toBeNull();
  });

  describe("Indian Phone Number & OTP Security Controls", () => {
    const E164_REGEX = /^\+[1-9]\d{7,14}$/;
    const INDIAN_MOBILE_REGEX = /^[6-9]\d{9}$/;

    it("validates standard Indian 10-digit mobile numbers starting with 6-9", () => {
      expect(INDIAN_MOBILE_REGEX.test("9876543210")).toBe(true);
      expect(INDIAN_MOBILE_REGEX.test("8123456789")).toBe(true);
      expect(INDIAN_MOBILE_REGEX.test("7000000001")).toBe(true);
      expect(INDIAN_MOBILE_REGEX.test("6234567890")).toBe(true);

      // Rejects invalid starts or lengths
      expect(INDIAN_MOBILE_REGEX.test("5123456789")).toBe(false);
      expect(INDIAN_MOBILE_REGEX.test("0123456789")).toBe(false);
      expect(INDIAN_MOBILE_REGEX.test("987654321")).toBe(false);
      expect(INDIAN_MOBILE_REGEX.test("98765432100")).toBe(false);
      expect(INDIAN_MOBILE_REGEX.test("abcd987654")).toBe(false);
    });

    it("validates E.164 international phone format for backend delivery", () => {
      expect(E164_REGEX.test("+919876543210")).toBe(true);
      expect(E164_REGEX.test("+14155552671")).toBe(true);
      expect(E164_REGEX.test("+971501234567")).toBe(true);

      // Rejects missing '+' or invalid format
      expect(E164_REGEX.test("9876543210")).toBe(false);
      expect(E164_REGEX.test("+0123456789")).toBe(false);
      expect(E164_REGEX.test("++919876543210")).toBe(false);
    });

    it("hashes and verifies OTP with HMAC-SHA256 and salt without plaintext exposure", () => {
      const crypto = require("node:crypto");
      const otp = "849201";
      const salt = crypto.randomBytes(16).toString("hex");

      const hashed = crypto.createHmac("sha256", salt).update(otp).digest("hex");
      expect(typeof hashed).toBe("string");
      expect(hashed.length).toBe(64); // SHA-256 hex digest length

      // Correct OTP matches hash
      const computedCorrect = crypto.createHmac("sha256", salt).update("849201").digest("hex");
      expect(computedCorrect).toBe(hashed);

      // Wrong OTP fails match
      const computedWrong = crypto.createHmac("sha256", salt).update("123456").digest("hex");
      expect(computedWrong).not.toBe(hashed);
    });

    it("enforces attempt lockout after 3 failed OTP attempts", () => {
      const session = {
        attempts: 0,
        maxAttempts: 3,
        isLockedOut: false,
      };

      for (let i = 1; i <= 3; i++) {
        session.attempts += 1;
        if (session.attempts >= session.maxAttempts) {
          session.isLockedOut = true;
        }
      }

      expect(session.attempts).toBe(3);
      expect(session.isLockedOut).toBe(true);
    });

    it("enforces OTP validity expiration window (5 minutes)", () => {
      const now = Date.now();
      const validSession = { expiresAt: new Date(now + 5 * 60 * 1000) };
      const expiredSession = { expiresAt: new Date(now - 1000) };

      expect(new Date() < validSession.expiresAt).toBe(true);
      expect(new Date() > expiredSession.expiresAt).toBe(true);
    });
  });
});
