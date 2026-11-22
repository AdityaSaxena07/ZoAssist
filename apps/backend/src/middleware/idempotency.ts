import type { Request, Response, NextFunction } from "express";
import { createHash } from "node:crypto";
import { connectMongo } from "../lib/mongodb.js";
import { verifySessionToken } from "../lib/jwt-session.js";
import { IdempotencyRecord } from "../models/IdempotencyRecord.js";

/**
 * Normalizes any JSON-serializable value into a canonical, deterministically
 * sorted string to produce stable hashes regardless of key insertion order.
 */
export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map(canonicalizeJson).join(",") + "]";
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  // Filter out client-supplied idempotencyKey inside body so it doesn't perturb the payload hash
  const filteredKeys = keys.filter((k) => k !== "idempotencyKey");
  return (
    "{" +
    filteredKeys
      .map((k) => JSON.stringify(k) + ":" + canonicalizeJson(obj[k]))
      .join(",") +
    "}"
  );
}

/**
 * Computes SHA-256 hash of method + path + canonicalized body.
 */
export function hashPayload(method: string, path: string, body: unknown): string {
  const normalized = `${method.toUpperCase()}:${path.toLowerCase()}:${canonicalizeJson(body ?? {})}`;
  return createHash("sha256").update(normalized).digest("hex");
}

/**
 * Resolves request scope to isolate idempotency keys per user / device (QTE-07).
 */
export function resolveRequestScope(req: Request): string {
  const user = (req as any).user;
  if (user?.uid && typeof user.uid === "string") {
    return user.uid;
  }

  const authHeader = req.headers["authorization"];
  if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    // Cryptographically verified tokens only (prevents forged JWT claims exfiltrating cached data)
    const session = verifySessionToken(token);
    if (session?.uid) {
      return session.uid;
    }
  }

  const deviceId = req.headers["x-device-id"];
  if (typeof deviceId === "string" && deviceId.trim().length > 0) {
    return `device:${deviceId.trim()}`;
  }

  return "anonymous";
}

/**
 * Middleware: Enforces backend idempotency for state-mutating requests (POST, PUT, PATCH, DELETE).
 *
 * Implements QTE-07 & Master Specification Part 25.3:
 * - Scoped strictly to calling customer / device (preventing cross-user collision).
 * - Detects duplicate requests and returns previous cached response with header x-idempotency-replayed.
 * - Rejects reused keys with different request payloads (422 IDEMPOTENCY_KEY_PAYLOAD_MISMATCH).
 * - Locks in-flight concurrent requests (409 IDEMPOTENCY_CONCURRENT_REQUEST).
 * - 24-hour TTL automatic cleanup.
 */
export async function idempotencyGuard(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  // Only state-mutating methods are eligible for idempotency guards
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return next();
  }

  const headerKey = (req.headers["idempotency-key"] || req.headers["x-idempotency-key"]) as string | undefined;
  const bodyKey =
    req.body && typeof req.body.idempotencyKey === "string" ? req.body.idempotencyKey.trim() : undefined;

  // Prefer explicit domain bodyKey (e.g. compact checkout attempt key) so the idempotency record
  // and the domain model (e.g. Booking.findOne) share the exact same canonical key.
  const rawKey = bodyKey && bodyKey.length >= 4 ? bodyKey : (headerKey ? headerKey.trim() : undefined);

  // If no idempotency key was supplied by client, pass through without guard
  if (!rawKey) {
    return next();
  }

  if (typeof rawKey !== "string" || rawKey.trim().length < 4 || rawKey.trim().length > 256) {
    res.status(400).json({
      error: {
        code: "INVALID_IDEMPOTENCY_KEY",
        message: "Idempotency key must be a valid string between 4 and 256 characters.",
        requestId: (req as any).requestId,
      },
    });
    return;
  }

  const key = rawKey.trim();
  const scope = resolveRequestScope(req);
  const targetPath = (req.baseUrl || "") + (req.path || "");

  // Critical Security Exclusion: OTP verification must remain single-use atomic CSPRNG verification
  if (
    /\/verify(-[a-z]+)?-otp/i.test(targetPath) ||
    targetPath.includes("/otp/verify") ||
    targetPath.includes("/start-otp") ||
    targetPath.includes("/end-otp")
  ) {
    return next();
  }

  const requestHash = hashPayload(method, targetPath, req.body);

  try {
    await connectMongo();

    // 1. Attempt atomic reservation of idempotency key
    try {
      await IdempotencyRecord.create({
        key,
        scope,
        requestPath: targetPath,
        requestMethod: method,
        requestHash,
        status: "PENDING",
        lockedUntil: new Date(Date.now() + 60_000), // 60s in-flight lock
      });
    } catch (err: any) {
      if (err?.code === 11000) {
        // Key collision: check existing record
        const existing = await IdempotencyRecord.findOne({ scope, key }).lean();
        if (!existing) {
          return next();
        }

        // A. Payload Mismatch Check
        if (existing.requestHash !== requestHash) {
          res.status(422).json({
            error: {
              code: "IDEMPOTENCY_KEY_PAYLOAD_MISMATCH",
              message: "Idempotency key has already been used with a different request payload.",
              requestId: (req as any).requestId,
            },
          });
          return;
        }

        // B. In-flight Concurrent Request & Expired Lock Check
        if (existing.status === "PENDING") {
          if (new Date(existing.lockedUntil).getTime() > Date.now()) {
            res.status(409).json({
              error: {
                code: "IDEMPOTENCY_CONCURRENT_REQUEST",
                message: "A request with this idempotency key is currently processing. Please retry shortly.",
                requestId: (req as any).requestId,
              },
            });
            return;
          }

          // Lock has expired! Attempt atomic re-acquisition
          const reacquired = await IdempotencyRecord.findOneAndUpdate(
            {
              scope,
              key,
              status: "PENDING",
              lockedUntil: existing.lockedUntil,
            },
            {
              $set: {
                lockedUntil: new Date(Date.now() + 60_000),
                requestHash,
              },
            },
            { returnDocument: "after" },
          );

          if (!reacquired) {
            res.status(409).json({
              error: {
                code: "IDEMPOTENCY_CONCURRENT_REQUEST",
                message: "A request with this idempotency key is currently processing. Please retry shortly.",
                requestId: (req as any).requestId,
              },
            });
            return;
          }
        }

        // C. Completed Request Cache Replay
        if (existing.status === "COMPLETED" && existing.statusCode) {
          res.setHeader("x-idempotency-replayed", "true");
          res.setHeader("x-idempotency-key", key);
          res.status(existing.statusCode).json(existing.responseBody);
          return;
        }
      } else {
        // Non-collision DB error: fail open so DB issues don't block critical transactions
        return next();
      }
    }

    // 2. Intercept response to capture output upon completion
    let capturedBody: unknown = undefined;
    const originalJson = res.json.bind(res);
    const originalSend = res.send.bind(res);

    res.json = function (body: unknown) {
      capturedBody = body;
      return originalJson(body);
    };

    res.send = function (body: unknown) {
      if (capturedBody === undefined && typeof body === "string") {
        try {
          capturedBody = JSON.parse(body);
        } catch {
          capturedBody = body;
        }
      }
      return originalSend(body);
    };

    res.on("finish", async () => {
      try {
        const statusCode = res.statusCode;
        // Only 2xx responses are cached as idempotent results (IETF specification)
        // Transient client errors (401, 403, 408, 429) or 5xx server errors must
        // never be cached so client can refresh auth, respect rate limits, and retry safely
        if (statusCode >= 200 && statusCode < 300) {
          await IdempotencyRecord.updateOne(
            { scope, key },
            {
              $set: {
                status: "COMPLETED",
                statusCode,
                responseBody: capturedBody,
              },
            },
          );
        } else {
          await IdempotencyRecord.deleteOne({ scope, key });
        }
      } catch {
        // Ignore persistence errors during finish event
      }
    });

    next();
  } catch {
    // Fail-safe pass-through on unexpected errors
    next();
  }
}
