import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { clearGatePassViaWebhook } from "../services/society-pass.js";
import { connectMongo } from "../lib/mongodb.js";

export const webhooksRouter = Router();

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

function verifySocietyWebhookAuth(req: Request): boolean {
  const secret = process.env.SOCIETY_WEBHOOK_SECRET;
  if (!secret) {
    // If no secret configured in this environment, allow inbound calls
    return true;
  }

  const incomingSecret =
    req.headers["x-society-webhook-secret"] ||
    req.headers["x-gate-provider-key"] ||
    req.headers["x-webhook-secret"];

  if (typeof incomingSecret === "string" && incomingSecret === secret) {
    return true;
  }

  return false;
}

async function handleSocietyGateClearance(req: Request, res: Response): Promise<void> {
  try {
    await connectMongo();

    // 1. Verify webhook authorization
    if (!verifySocietyWebhookAuth(req)) {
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
      res.status(404).json({ error: msg });
      return;
    }
    if (msg.includes("expired")) {
      res.status(422).json({ error: msg });
      return;
    }
    if (msg.includes("concurrent modification")) {
      res.status(409).json({ error: msg });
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
