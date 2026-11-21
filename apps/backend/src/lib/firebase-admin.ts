import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth, type DecodedIdToken } from "firebase-admin/auth";
import { getMessaging, type Messaging } from "firebase-admin/messaging";
import type { Request } from "express";
import { isProduction } from "./env-validator.js";

/**
 * Checks dynamically whether Firebase Admin credentials are fully configured in the environment.
 */
export function isFirebaseAdminConfigured(): boolean {
  const pId = (process.env["FIREBASE_ADMIN_PROJECT_ID"] ?? "").trim();
  const clientEmail = (process.env["FIREBASE_ADMIN_CLIENT_EMAIL"] ?? "").trim();
  const privateKey = (process.env["FIREBASE_ADMIN_PRIVATE_KEY"] ?? "").trim();
  return Boolean(pId && clientEmail && privateKey);
}

/**
 * Backward-compatible boolean export. Note: for dynamic environment checks in tests/runtime,
 * prefer calling isFirebaseAdminConfigured().
 */
export const firebaseAdminConfigured = isFirebaseAdminConfigured();

export function getAdminAuth() {
  // Test hook (AUTH-08): never honoured in production.
  if (!isProduction() && typeof (globalThis as any).__mockFirebaseVerifyIdToken === "function") {
    return {
      verifyIdToken: (token: string, checkRevoked?: boolean) =>
        (globalThis as any).__mockFirebaseVerifyIdToken(token, checkRevoked),
      revokeRefreshTokens: () => Promise.resolve(),
    } as any;
  }

  const pId = (process.env["FIREBASE_ADMIN_PROJECT_ID"] ?? "").trim();
  const clientEmail = (process.env["FIREBASE_ADMIN_CLIENT_EMAIL"] ?? "").trim();
  const rawKey = process.env["FIREBASE_ADMIN_PRIVATE_KEY"] ?? "";
  const privateKey = rawKey.replace(/\\n/g, "\n").trim();

  if (!pId || !clientEmail || !privateKey) {
    throw new Error("Firebase Admin credentials are not configured.");
  }
  const app =
    getApps()[0] ??
    initializeApp({
      credential: cert({ projectId: pId, clientEmail, privateKey }),
    });
  return getAuth(app);
}

export function getAdminMessaging(): Messaging {
  if (!isProduction() && typeof (globalThis as any).__mockFirebaseMessaging === "function") {
    return (globalThis as any).__mockFirebaseMessaging();
  }

  const pId = (process.env["FIREBASE_ADMIN_PROJECT_ID"] ?? "").trim();
  const clientEmail = (process.env["FIREBASE_ADMIN_CLIENT_EMAIL"] ?? "").trim();
  const rawKey = process.env["FIREBASE_ADMIN_PRIVATE_KEY"] ?? "";
  const privateKey = rawKey.replace(/\\n/g, "\n").trim();

  if (!pId || !clientEmail || !privateKey) {
    throw new Error("Firebase Admin credentials are not configured.");
  }
  const app =
    getApps()[0] ??
    initializeApp({
      credential: cert({ projectId: pId, clientEmail, privateKey }),
    });
  return getMessaging(app);
}

/**
 * Directly verifies a raw Firebase ID token string, including revocation
 * (`checkRevoked`), so "log out of all devices" also invalidates ID tokens (AUTH-06).
 * Throws if missing, malformed, expired, revoked, or invalid.
 */
export async function verifyFirebaseIdToken(token: string): Promise<DecodedIdToken> {
  if (typeof token !== "string" || token.trim().length === 0) {
    throw new Error("Firebase ID token must be a non-empty string.");
  }
  return getAdminAuth().verifyIdToken(token.trim(), true);
}

/**
 * Extracts and verifies the Firebase ID token from the Authorization header.
 * Throws if missing, malformed, or invalid.
 */
export async function verifyBearerToken(req: Request): Promise<DecodedIdToken> {
  const authorization = req.headers["authorization"];
  if (!authorization?.startsWith("Bearer ")) {
    throw new Error("Missing bearer token.");
  }
  const token = authorization.slice("Bearer ".length);
  return verifyFirebaseIdToken(token);
}

/**
 * Returns the decoded token or null — use for optional-auth endpoints.
 */
export async function tryVerifyBearerToken(
  req: Request,
): Promise<DecodedIdToken | null> {
  try {
    return await verifyBearerToken(req);
  } catch {
    return null;
  }
}

