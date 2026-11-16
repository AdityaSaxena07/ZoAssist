import { createHmac, timingSafeEqual } from "node:crypto";
import type { UserRole } from "@zoassist/shared";
import { isProduction, isExplicitDevOrTest } from "./env-validator.js";

export interface AuthTokenPayload {
  uid: string;
  phone: string;
  role: UserRole;
  displayName?: string | undefined;
  email?: string | null | undefined;
  sessionId?: string | undefined;
  deviceId?: string | undefined;
  iat: number;
  exp: number;
}

/** Sliding lifetime of a session token and its DeviceSession (30 days). */
export const SESSION_TTL_SECONDS = 30 * 24 * 3600;

/**
 * Absolute session age limit (AUTH-07). Refreshing extends a session only up to
 * this age measured from the DeviceSession's creation; after that the user must
 * sign in again.
 */
export const SESSION_ABSOLUTE_MAX_AGE_MS = 90 * 24 * 3600 * 1000;

export const DEV_FALLBACK_SECRET =
  "zoassist-dev-only-secret-do-not-use-in-production-min-32-chars";

export function getJwtSecret(): string {
  const raw = process.env["JWT_SECRET"];
  const secret = typeof raw === "string" ? raw.trim() : "";
  if (secret.length >= 32) {
    return secret;
  }

  if (isProduction()) {
    throw new Error(
      "FATAL: JWT_SECRET is missing or shorter than 32 characters in production.",
    );
  }

  if (!isExplicitDevOrTest()) {
    throw new Error(
      `FATAL: Unrecognized NODE_ENV "${process.env["NODE_ENV"] ?? ""}" requires an explicit JWT_SECRET of at least 32 characters.`,
    );
  }

  return DEV_FALLBACK_SECRET;
}

function base64UrlEncode(str: string): string {
  return Buffer.from(str)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function base64UrlDecode(str: string): string {
  let base64 = str.replace(/-/g, "+").replace(/_/g, "/");
  while (base64.length % 4) {
    base64 += "=";
  }
  return Buffer.from(base64, "base64").toString("utf-8");
}

/**
 * Signs a JWT session token with HMAC-SHA256.
 * Standard 30-day mobile session token.
 */
export function signSessionToken(
  payload: Omit<AuthTokenPayload, "iat" | "exp">,
  expiresInSeconds: number = SESSION_TTL_SECONDS,
): string {
  const secret = getJwtSecret();
  const now = Math.floor(Date.now() / 1000);
  const fullPayload: AuthTokenPayload = {
    ...payload,
    iat: now,
    exp: now + expiresInSeconds,
  };

  const header = { alg: "HS256", typ: "JWT" };
  const headerB64 = base64UrlEncode(JSON.stringify(header));
  const payloadB64 = base64UrlEncode(JSON.stringify(fullPayload));

  const signature = createHmac("sha256", secret)
    .update(`${headerB64}.${payloadB64}`)
    .digest("base64url");

  return `${headerB64}.${payloadB64}.${signature}`;
}

/**
 * Cryptographically verifies and decodes a JWT session token.
 * Returns decoded payload if valid and unexpired; otherwise null.
 */
export function verifySessionToken(token: string): AuthTokenPayload | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;

    const [headerB64, payloadB64, signature] = parts;
    if (!headerB64 || !payloadB64 || !signature) return null;

    const secret = getJwtSecret();
    const expectedSignature = createHmac("sha256", secret)
      .update(`${headerB64}.${payloadB64}`)
      .digest("base64url");

    // Timing-safe signature comparison to prevent timing attacks
    const sigBuf = Buffer.from(signature);
    const expectedBuf = Buffer.from(expectedSignature);
    if (sigBuf.length !== expectedBuf.length || !timingSafeEqual(sigBuf, expectedBuf)) {
      return null;
    }

    const payload = JSON.parse(base64UrlDecode(payloadB64)) as AuthTokenPayload;
    const now = Math.floor(Date.now() / 1000);

    // Verify token expiration
    if (payload.exp && payload.exp < now) {
      return null;
    }

    return payload;
  } catch {
    return null;
  }
}
