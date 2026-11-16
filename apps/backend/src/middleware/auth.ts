import type { Request, Response, NextFunction } from "express";
import { verifyBearerToken } from "../lib/firebase-admin.js";
import { verifySessionToken, SESSION_ABSOLUTE_MAX_AGE_MS } from "../lib/jwt-session.js";
import { DeviceSession } from "../models/DeviceSession.js";
import { PartnerProfile } from "../models/Other.js";
import { connectMongo } from "../lib/mongodb.js";
import { isLocalDev } from "../lib/env-validator.js";
import type { UserRole } from "@zoassist/shared";

export interface AuthRequest extends Request {
  user?: {
    uid: string;
    email?: string | undefined;
    phone?: string | undefined;
    role?: UserRole | undefined;
    sessionId?: string | undefined;
    deviceId?: string | undefined;
  };
  partner?: any;
}

const sessionCache = new Map<string, { isActive: boolean; cachedAt: number }>();
const CACHE_TTL_MS = 15000; // 15s in-memory cache for fast lookups

export function invalidateSessionCache(sessionId: string): void {
  sessionCache.delete(sessionId);
}

/** Thrown when the session store cannot be read; callers must fail closed (AUTH-06). */
export class SessionLookupError extends Error {
  constructor(cause: unknown) {
    super("Session store lookup failed.", { cause });
    this.name = "SessionLookupError";
  }
}

/**
 * Returns whether a DeviceSession is usable: present, active, not past its
 * sliding expiry, and younger than the absolute age limit (AUTH-07).
 * Throws SessionLookupError when the database cannot be read.
 */
export async function isSessionActive(sessionId: string): Promise<boolean> {
  const now = Date.now();
  const cached = sessionCache.get(sessionId);
  if (cached && now - cached.cachedAt < CACHE_TTL_MS) {
    return cached.isActive;
  }

  let doc;
  try {
    await connectMongo();
    doc = await DeviceSession.findOne({ sessionId })
      .select("isActive lastActiveAt expiresAt createdAt")
      .lean();
  } catch (err) {
    throw new SessionLookupError(err);
  }

  const isActive = Boolean(
    doc &&
      doc.isActive &&
      (!doc.expiresAt || new Date(doc.expiresAt).getTime() > now) &&
      (!doc.createdAt || now - new Date(doc.createdAt).getTime() < SESSION_ABSOLUTE_MAX_AGE_MS),
  );
  sessionCache.set(sessionId, { isActive, cachedAt: now });

  // Throttled update of lastActiveAt
  if (isActive && (!doc!.lastActiveAt || now - new Date(doc!.lastActiveAt).getTime() > 5 * 60 * 1000)) {
    DeviceSession.updateOne({ sessionId }, { lastActiveAt: new Date() }).catch(() => {});
  }

  return isActive;
}

type SessionCheck = "ACTIVE" | "MISSING_SESSION" | "REVOKED" | "UNAVAILABLE";

/**
 * Every issued session token carries a sessionId. Tokens without one bypass
 * revocation, so they are refused everywhere except explicit local dev/test,
 * where existing fixtures and dev scripts still mint them (AUTH-06).
 */
async function checkTokenSession(sessionId: string | undefined): Promise<SessionCheck> {
  if (!sessionId) {
    return isLocalDev() ? "ACTIVE" : "MISSING_SESSION";
  }
  try {
    return (await isSessionActive(sessionId)) ? "ACTIVE" : "REVOKED";
  } catch (err) {
    console.error("[AUTH] Session lookup failed; refusing request:", (err as Error)?.message);
    return "UNAVAILABLE";
  }
}

/**
 * Middleware: requires a valid authentication token.
 * Supports:
 * 1. ZoAssist Signed JWT session tokens (primary passwordless mobile auth with session revocation)
 * 2. Firebase ID tokens (backward-compatible federation)
 */
export async function requireAuth(
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const authorization = req.headers["authorization"];
  if (!authorization?.startsWith("Bearer ")) {
    res.status(401).json({ error: "Unauthorized. Bearer token required." });
    return;
  }

  const token = authorization.slice(7);

  // 1. Try ZoAssist JWT Session Token
  const session = verifySessionToken(token);
  if (session) {
    const check = await checkTokenSession(session.sessionId);
    if (check === "UNAVAILABLE") {
      res.status(503).json({
        error: "Unable to verify your session right now. Please try again.",
        code: "SESSION_CHECK_UNAVAILABLE",
      });
      return;
    }
    if (check === "MISSING_SESSION") {
      res.status(401).json({
        error: "Session is not recognised. Please sign in again.",
        code: "SESSION_REQUIRED",
      });
      return;
    }
    if (check === "REVOKED") {
      res.status(401).json({
        error: "Session has been revoked or expired. Please sign in again.",
        code: "SESSION_REVOKED",
      });
      return;
    }

    req.user = {
      uid: session.uid,
      phone: session.phone,
      role: session.role,
      ...(session.sessionId ? { sessionId: session.sessionId } : {}),
      ...(session.deviceId ? { deviceId: session.deviceId } : {}),
      ...(session.email ? { email: session.email } : {}),
    };
    next();
    return;
  }

  // 2. Fall back to Firebase Admin token verification
  try {
    const decoded = await verifyBearerToken(req);
    req.user = {
      uid: decoded.uid,
      ...(decoded.email ? { email: decoded.email } : {}),
      ...(decoded.phone_number ? { phone: decoded.phone_number } : {}),
    };
    next();
  } catch {
    res.status(401).json({ error: "Unauthorized. Invalid or expired authentication token." });
  }
}

/**
 * Middleware: populates req.user if Bearer token is present and valid, without failing if missing.
 */
export async function optionalAuth(
  req: AuthRequest,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const authorization = req.headers["authorization"];
  if (!authorization?.startsWith("Bearer ")) {
    next();
    return;
  }

  const token = authorization.slice(7);
  const session = verifySessionToken(token);
  if (session) {
    // Anything short of a confirmed active session is treated as anonymous.
    if ((await checkTokenSession(session.sessionId)) !== "ACTIVE") {
      next();
      return;
    }

    req.user = {
      uid: session.uid,
      phone: session.phone,
      role: session.role,
      ...(session.sessionId ? { sessionId: session.sessionId } : {}),
      ...(session.deviceId ? { deviceId: session.deviceId } : {}),
      ...(session.email ? { email: session.email } : {}),
    };
    next();
    return;
  }

  try {
    const decoded = await verifyBearerToken(req);
    req.user = {
      uid: decoded.uid,
      ...(decoded.email ? { email: decoded.email } : {}),
      ...(decoded.phone_number ? { phone: decoded.phone_number } : {}),
    };
  } catch {
    // Ignore invalid token for optional auth
  }
  next();
}

/**
 * Middleware: requires the authenticated user to be an admin (in ADMIN_UIDS or role === 'ADMIN').
 * Must be used after requireAuth.
 */
export async function requireAdmin(
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const adminUids = (process.env["ADMIN_UIDS"] ?? "")
    .split(",")
    .map((u) => u.trim())
    .filter(Boolean);

  const isAdmin =
    req.user?.role === "ADMIN" ||
    (req.user?.uid && adminUids.includes(req.user.uid));

  if (!isAdmin) {
    res.status(403).json({ error: "Forbidden. Admin access required." });
    return;
  }
  next();
}

/**
 * Middleware: requires specific user role.
 */
export function requireRole(requiredRole: UserRole) {
  return (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: "Unauthorized." });
      return;
    }
    if (req.user.role !== requiredRole && req.user.role !== "ADMIN") {
      res.status(403).json({ error: `Forbidden. Requires ${requiredRole} role.` });
      return;
    }
    next();
  };
}

/**
 * Middleware: requires authenticated partner with an approved, active partner profile.
 * - Enforces valid JWT token with role === 'PARTNER'.
 * - Rejects customer JWTs with HTTP 403.
 * - Rejects unverified, suspended, or rejected partners.
 * - Attaches req.partner to AuthRequest.
 */
export async function requirePartnerAuth(
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  await requireAuth(req, res, async () => {
    if (!req.user) {
      res.status(401).json({ error: "Unauthorized." });
      return;
    }
    if (req.user.role !== "PARTNER" && req.user.role !== "ADMIN") {
      res.status(403).json({ error: "Forbidden. Requires PARTNER role." });
      return;
    }

    try {
      await connectMongo();
      const partner = await PartnerProfile.findOne({ uid: req.user.uid }).lean();
      if (!partner && req.user.role !== "ADMIN") {
        res.status(403).json({ error: "Forbidden. Partner profile not found or not registered." });
        return;
      }
      if (partner && partner.verificationStatus !== "APPROVED" && req.user.role !== "ADMIN") {
        res.status(403).json({
          error: `Forbidden. Partner account is ${partner.verificationStatus.toLowerCase().replace(/_/g, " ")}.`,
          code: `PARTNER_${partner.verificationStatus}`,
        });
        return;
      }
      req.partner = partner;
      next();
    } catch {
      res.status(500).json({ error: "Failed to verify partner credentials." });
    }
  });
}
