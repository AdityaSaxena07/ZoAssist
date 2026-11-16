import { createHmac, timingSafeEqual } from "node:crypto";
import type { UserRole } from "@zoassist/shared";
import { isExplicitDevOrTest, weakSecretReason, DEV_JWT_FALLBACK_SECRET } from "./env-validator.js";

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

export const DEV_FALLBACK_SECRET = DEV_JWT_FALLBACK_SECRET;

const VALID_ROLES: ReadonlySet<string> = new Set<UserRole>(["CUSTOMER", "PARTNER", "ADMIN", "DISPATCHER"]);

export function getJwtSecret(): string {
  const raw = process.env["JWT_SECRET"];
  const secret = typeof raw === "string" ? raw.trim() : "";

  if (isExplicitDevOrTest()) {
    return secret.length >= 32 ? secret : DEV_FALLBACK_SECRET;
  }

  // Production, staging and any non-local NODE_ENV: a strong, unpublished secret only (JWT-01).
  const reason = weakSecretReason(secret);
  if (reason) {
    throw new Error(
      `FATAL: JWT_SECRET is ${reason}. A strong, unique secret is required outside local development (NODE_ENV "${process.env["NODE_ENV"] ?? ""}").`,
    );
  }
  return secret;
}

/** Structural check of a decoded payload before any field is trusted (JWT-03). */
function isValidPayload(value: unknown, nowSeconds: number): value is AuthTokenPayload {
  if (!value || typeof value !== "object") return false;
  const p = value as Record<string, unknown>;
  return (
    typeof p["exp"] === "number" &&
    Number.isFinite(p["exp"]) &&
    p["exp"] > nowSeconds &&
    typeof p["uid"] === "string" &&
    p["uid"].length > 0 &&
    typeof p["role"] === "string" &&
    VALID_ROLES.has(p["role"]) &&
    (p["sessionId"] === undefined || typeof p["sessionId"] === "string")
  );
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

    // Only HS256 tokens are issued; refuse any other declared algorithm.
    const header = JSON.parse(base64UrlDecode(headerB64)) as { alg?: unknown };
    if (header?.alg !== "HS256") {
      return null;
    }

    // Require a numeric, unexpired exp and a well-formed payload (JWT-03).
    const payload: unknown = JSON.parse(base64UrlDecode(payloadB64));
    if (!isValidPayload(payload, Math.floor(Date.now() / 1000))) {
      return null;
    }

    return payload;
  } catch {
    return null;
  }
}
