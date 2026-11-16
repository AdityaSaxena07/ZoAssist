import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { connectMongo } from "../lib/mongodb.js";
import { getParam } from "../lib/params.js";
import { requireAuth, optionalAuth, type AuthRequest } from "../middleware/auth.js";
import {
  findMatchingPools,
  getPoolWithDynamics,
  commitToPool,
  cancelPoolCommitment,
} from "../services/demand-pooling.js";
import { PoolCommitment } from "../models/DemandPool.js";

const router = Router();

// GET /v1/demand-pools — list active demand pools matching customer's neighborhood
router.get("/", async (req: Request, res: Response): Promise<void> => {
  await connectMongo();
  const { serviceAreaId, locality, society, lat, lng } = req.query as {
    serviceAreaId?: string;
    locality?: string;
    society?: string;
    lat?: string;
    lng?: string;
  };

  const pools = await findMatchingPools({
    serviceAreaId,
    locality,
    society,
    latitude: lat ? parseFloat(lat) : undefined,
    longitude: lng ? parseFloat(lng) : undefined,
  });

  res.json({ data: pools });
});

// GET /v1/demand-pools/my-commitments — list user's active pool memberships
router.get("/my-commitments", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const commitments = await PoolCommitment.find({
    customerUid: req.user!.uid,
    status: { $ne: "CANCELLED" },
  })
    .sort({ createdAt: -1 })
    .lean();

  res.json({ data: commitments });
});

// GET /v1/demand-pools/:poolId — get pool details with dynamic tiered pricing status
router.get("/:poolId", optionalAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const poolId = getParam(req, "poolId");
  const customerUid = req.user?.uid;

  const details = await getPoolWithDynamics(poolId, customerUid);
  if (!details) {
    res.status(404).json({ error: "Demand pool not found." });
    return;
  }

  res.json({ data: details });
});

const joinPoolSchema = z.object({
  address: z.object({
    flatOrHouse: z.string().min(1),
    societyOrBuilding: z.string().default(""),
    locality: z.string().min(1),
    city: z.string().min(1),
    state: z.string().min(1),
    pinCode: z.string().min(6),
    latitude: z.number(),
    longitude: z.number(),
  }),
  isPrioritySlot: z.boolean().default(false),
  preferredTimeSlot: z.string().optional(),
  bookingId: z.string().optional(),
});

// POST /v1/demand-pools/:poolId/join — commit to pool or join waitlist
router.post("/:poolId/join", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = joinPoolSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid join pool request.",
      details: parsed.error.flatten().fieldErrors,
    });
    return;
  }

  await connectMongo();
  const poolId = getParam(req, "poolId");
  const user = req.user!;

  try {
    const result = await commitToPool({
      poolId,
      customerUid: user.uid,
      customerName: user.email || (user.phone ? `Customer ${user.phone.slice(-4)}` : "ZoAssist Customer"),
      customerPhone: user.phone || "+91 9999999999",
      address: parsed.data.address,
      isPrioritySlot: parsed.data.isPrioritySlot,
      preferredTimeSlot: parsed.data.preferredTimeSlot,
      bookingId: parsed.data.bookingId,
    });

    res.json({ data: result });
  } catch (err: any) {
    res.status(400).json({ error: err.message || "Unable to join pool." });
  }
});

// POST /v1/demand-pools/:poolId/cancel — cancel commitment and promote waitlist
router.post("/:poolId/cancel", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const poolId = getParam(req, "poolId");

  try {
    const cancelled = await cancelPoolCommitment(poolId, req.user!.uid);
    res.json({ data: { success: true, commitment: cancelled } });
  } catch (err: any) {
    res.status(400).json({ error: err.message || "Unable to cancel pool commitment." });
  }
});

export default router;
