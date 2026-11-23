import { Router, type Request, type Response } from "express";
import crypto from "crypto";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { clearGatePassViaWebhook } from "../services/society-pass.js";
import { connectMongo } from "../lib/mongodb.js";
import { isProduction } from "../lib/env-validator.js";

export const webhooksRouter = Router();

// Rate limiter to prevent PIN brute-force and code enumeration attacks (60 requests/minute per IP)
const societyWebhookLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many webhook requests. Please throttle your society gateway client." },
});

webhooksRouter.use(societyWebhookLimiter);

const societyGateWebhookSchema = z
  .object({
    event: z
      .enum(["VISITOR_ENTRY_CLEARED", "VISITOR_ENTRY_APPROVED", "GATE_IN", "GATE_CLEARED", "ENTRY"])
      .default("VISITOR_ENTRY_CLEARED"),
    provider: z
      .enum(["MYGATE", "MY_GATE", "NOBROKERHOOD", "NO_BROKER_HOOD", "APNA_COMPLEX", "SOCIETY_GUARD", "GATEHUB", "MANUAL"])
      .default("MYGATE"),
    gatePassCode: z.string().trim().min(4).max(10).optional(),
    passId: z.string().trim().optional(),
    bookingId: z.string().trim().optional(),
    societyId: z.string().trim().optional(),
    guardId: z.string().trim().optional(),
    gateNumber: z.string().trim().optional(),
    entryTimestamp: z.string().trim().optional(),
  })
  .refine((data) => Boolean(data.gatePassCode || data.passId || data.bookingId), {
    message: "Must provide at least one identifier: gatePassCode, passId, or bookingId.",
  });

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    // Perform dummy compare to mitigate length timing leaks
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function verifySocietyWebhookAuth(req: Request): { authorized: boolean; reason?: string } {
  const secret = process.env.SOCIETY_WEBHOOK_SECRET?.trim();

  // In production, an unconfigured secret MUST FAIL CLOSED immediately
  if (isProduction()) {
    if (!secret) {
      return {
        authorized: false,
        reason: "CONFIGURATION_ERROR: Inbound society gate webhooks are disabled because SOCIETY_WEBHOOK_SECRET is not configured.",
      };
    }
  } else if (!secret) {
    // In non-production only, permit unauthenticated local test calls with logged warning
    return { authorized: true };
  }

  // 1. Check HMAC signature if provider sent signature header (x-society-signature or x-mygate-signature)
  const signatureHeader =
    req.headers["x-society-signature"] ||
    req.headers["x-mygate-signature"] ||
    req.headers["x-hub-signature-256"];

  if (typeof signatureHeader === "string" && signatureHeader.trim()) {
    const rawSig = signatureHeader.replace(/^sha256=/i, "").trim();
    // Compute HMAC-SHA256 over stringified body
    const expectedSig = crypto
      .createHmac("sha256", secret!)
      .update(typeof req.body === "string" ? req.body : JSON.stringify(req.body))
      .digest("hex");

    if (timingSafeStringEqual(rawSig, expectedSig)) {
      return { authorized: true };
    }
    return { authorized: false, reason: "INVALID_SIGNATURE" };
  }

  // 2. Check static secret token headers (x-society-webhook-secret, x-gate-provider-key, or Bearer auth)
  let incomingToken =
    req.headers["x-society-webhook-secret"] ||
    req.headers["x-gate-provider-key"] ||
    req.headers["x-webhook-secret"];

  if (!incomingToken && typeof req.headers.authorization === "string" && req.headers.authorization.startsWith("Bearer ")) {
    incomingToken = req.headers.authorization.slice(7).trim();
  }

  if (typeof incomingToken === "string" && timingSafeStringEqual(incomingToken.trim(), secret!)) {
    return { authorized: true };
  }

  return { authorized: false, reason: "INVALID_SECRET" };
}

async function handleSocietyGateClearance(req: Request, res: Response): Promise<void> {
  try {
    await connectMongo();

    // 1. Verify webhook authorization
    const authCheck = verifySocietyWebhookAuth(req);
    if (!authCheck.authorized) {
      if (authCheck.reason?.startsWith("CONFIGURATION_ERROR")) {
        res.status(503).json({
          error: "Service Unavailable: Society gate entry webhooks are not configured for production use.",
        });
        return;
      }
      res.status(401).json({
        error: "Unauthorized: Invalid or missing society webhook secret.",
      });
      return;
    }

    // 2. Validate payload
    const parsed = societyGateWebhookSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid society gate entry payload.",
        details: parsed.error.flatten(),
      });
      return;
    }

    const payload = parsed.data;

    // 3. Clear gate pass via webhook service
    const result = await clearGatePassViaWebhook({
      gatePassCode: payload.gatePassCode,
      passId: payload.passId,
      bookingId: payload.bookingId,
      provider: payload.provider,
      guardId: payload.guardId,
      gateNumber: payload.gateNumber,
      entryTimestamp: payload.entryTimestamp,
    });

    res.status(200).json({
      success: true,
      data: {
        status: result.status,
        alreadyCleared: Boolean(result.alreadyCleared),
        passId: result.passId,
        bookingId: result.bookingId,
        societyName: result.societyName,
        clearedAt: result.clearedAt.toISOString(),
      },
    });
  } catch (err: any) {
    const msg = err?.message || "Failed to process society gate webhook";
    if (msg.includes("not found")) {
      res.status(404).json({ error: "Society gate pass not found." });
      return;
    }
    if (msg.includes("expired")) {
      res.status(422).json({ error: "Society gate pass is expired." });
      return;
    }
    if (msg.includes("concurrent modification")) {
      res.status(409).json({ error: "Concurrent gate pass modification. Please retry." });
      return;
    }
    res.status(500).json({ error: "Internal server error processing society gate entry." });
  }
}

// Inbound webhook routes for society gate visitor systems
webhooksRouter.post(["/society-gate", "/gate-pass"], handleSocietyGateClearance);

webhooksRouter.get(["/society-gate/health", "/health"], (_req: Request, res: Response) => {
  res.json({ status: "OK", service: "society-gate-webhooks" });
});

export default webhooksRouter;
