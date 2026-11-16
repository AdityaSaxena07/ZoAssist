import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { connectMongo } from "../lib/mongodb.js";
import { ServicePlan, Subscription, ScheduledVisit } from "../models/Subscription.js";
import { VisitPack, UserPass } from "../models/VisitPack.js";
import { PartnerProfile } from "../models/Other.js";
import { requireAuth, requireRole, type AuthRequest } from "../middleware/auth.js";
import { calculateDistanceKm } from "../services/partner-assignment.js";
import { isTestModeEnabled } from "../lib/env-validator.js";
import { verifyRazorpayPaymentSignature } from "../lib/razorpay.js";

const router = Router();

// ─── Public / Customer Catalogue Endpoints ────────────────────────────────────

// GET /v1/subscriptions/plans — list active plans
router.get("/plans", async (req: Request, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const serviceId = req.query["serviceId"] as string | undefined;
    const frequency = req.query["frequency"] as string | undefined;

    const query: Record<string, unknown> = { isActive: true };
    if (serviceId) query["serviceId"] = serviceId;
    if (frequency) query["billingFrequency"] = frequency.toUpperCase();

    const plans = await ServicePlan.find(query).sort({ sortOrder: 1, pricePaise: 1 }).lean();
    res.json({ data: plans });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch service plans." });
  }
});

function maskPartnerPhone(phone?: string): string {
  if (!phone) return "";
  const clean = phone.replace(/[^\d+]/g, "");
  if (clean.length <= 4) return "****";
  const last4 = clean.slice(-4);
  return clean.startsWith("+") ? `+91 ******${last4}` : `******${last4}`;
}

// GET /v1/subscriptions/partners — list verified specialists for customer subscription selection
router.get("/partners", async (req: Request, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const serviceId = req.query["serviceId"] as string | undefined;
    const genderFilter = req.query["gender"] as string | undefined;

    const query: Record<string, unknown> = { verificationStatus: "APPROVED" };
    if (serviceId) {
      query["$or"] = [{ primaryService: serviceId }, { skills: serviceId }, { primaryService: "general-housekeeping" }];
    }
    if (genderFilter && ["FEMALE", "MALE"].includes(genderFilter.toUpperCase())) {
      query["gender"] = genderFilter.toUpperCase();
    }

    const partners = await PartnerProfile.find(query)
      .select("uid fullName phone primaryService gender rating reviewCount experienceYears completedBookings hourlyRatePaise monthlyRatePaise bio zones skills location serviceRadiusKm")
      .sort({ rating: -1, completedBookings: -1 })
      .lean();

    const custLat = req.query["lat"] ? Number(req.query["lat"]) : 28.479;
    const custLon = req.query["lng"] ? Number(req.query["lng"]) : 77.514;
    const custLocality = ((req.query["locality"] as string) || "").toLowerCase();

    const mapped = partners.map((p: any) => {
      const coords = p.location?.coordinates ?? [77.503, 28.474];
      const partnerLon = coords[0] ?? 77.503;
      const partnerLat = coords[1] ?? 28.474;
      const distanceKm = Math.round(calculateDistanceKm(custLat, custLon, partnerLat, partnerLon) * 10) / 10;

      const partnerZones = (p.zones || []).map((z: string) => z.toLowerCase());
      const zoneMatch = partnerZones.includes("greater-noida") || partnerZones.some((z: string) => custLocality && custLocality.includes(z));
      const radiusKm = p.serviceRadiusKm ?? 15;
      const isReachable = distanceKm <= radiusKm || zoneMatch;

      return {
        partnerUid: p.uid,
        uid: p.uid,
        name: p.fullName,
        fullName: p.fullName,
        phone: maskPartnerPhone(p.phone),
        gender: p.gender || (p.fullName.includes("Rajesh") || p.fullName.includes("Vikram") ? "MALE" : "FEMALE"),
        primaryService: p.primaryService,
        rating: p.rating ?? 4.9,
        reviewCount: p.reviewCount ?? 50,
        experienceYears: p.experienceYears ?? 3,
        completedBookings: p.completedBookings ?? 100,
        hourlyRatePaise: p.hourlyRatePaise ?? 14900,
        monthlyRatePaise: p.monthlyRatePaise ?? 349900,
        bio: p.bio ?? "",
        zones: p.zones ?? [],
        skills: p.skills ?? [],
        distanceKm,
        isReachable,
      };
    });

    res.json({ data: mapped });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch specialists." });
  }
});

const createSubscriptionSchema = z.object({
  planId: z.string().min(1),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Format: YYYY-MM-DD"),
  preferredSlot: z.string().min(1),
  serviceAreaId: z.string().min(1),
  preferredPartnerUid: z.string().optional(),
  preferredGender: z.enum(["ANY", "FEMALE", "MALE"]).default("ANY").optional(),
  address: z.object({
    flatOrHouse: z.string().min(1),
    societyOrBuilding: z.string().default(""),
    streetAddress: z.string().default(""),
    locality: z.string().min(1),
    city: z.string().min(1),
    state: z.string().min(1),
    pinCode: z.string().min(1),
    landmark: z.string().default(""),
    gateInstructions: z.string().default(""),
  }),
});

// POST /v1/subscriptions — create customer subscription
router.post("/", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = createSubscriptionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid subscription data.", details: parsed.error.flatten().fieldErrors });
    return;
  }

  const { planId, startDate, preferredSlot, serviceAreaId, preferredPartnerUid, preferredGender, address } = parsed.data;
  const userId = req.user!.uid;

  try {
    await connectMongo();
    const plan = await ServicePlan.findById(planId).lean();
    if (!plan || !plan.isActive) {
      res.status(404).json({ error: "Service plan not found or inactive." });
      return;
    }

    // For Monthly plans: Customer MUST select a service partner first
    if (plan.billingFrequency === "MONTHLY" && !preferredPartnerUid) {
      res.status(400).json({
        error: "For monthly subscriptions, please choose your dedicated service partner first.",
      });
      return;
    }

    // Resolve customer's chosen partner or auto-assign highest-rated matching specialist
    let assignedPartnerData = null;
    if (preferredPartnerUid) {
      const pt = await PartnerProfile.findOne({ uid: preferredPartnerUid }).lean();
      if (pt) {
        // Verify reachability to customer location
        const partnerZones = (pt.zones || []).map((z: string) => z.toLowerCase());
        const custLocality = (address.locality || "").toLowerCase();
        const custSociety = (address.societyOrBuilding || "").toLowerCase();
        const custCity = (address.city || "").toLowerCase();

        const isReachable =
          partnerZones.includes("greater-noida") ||
          partnerZones.some((z: string) => custLocality.includes(z) || custSociety.includes(z) || custCity.includes(z));

        if (!isReachable) {
          res.status(400).json({
            error: `Specialist ${pt.fullName} is not currently available for dispatch in ${address.locality}. Please choose a nearby specialist.`,
          });
          return;
        }

        assignedPartnerData = {
          partnerUid: pt.uid,
          name: pt.fullName,
          phone: pt.phone,
          gender: (pt as any).gender ?? "FEMALE",
          rating: (pt as any).rating ?? 4.9,
          hourlyRatePaise: (pt as any).hourlyRatePaise ?? 14900,
          monthlyRatePaise: (pt as any).monthlyRatePaise ?? 349900,
          bio: (pt as any).bio ?? "",
        };
      }
    }

    if (!assignedPartnerData) {
      // Auto-assign top matching partner for this service (with gender filter if specified)
      const autoQuery: Record<string, unknown> = {
        verificationStatus: "APPROVED",
        $or: [{ primaryService: plan.serviceId }, { skills: plan.serviceId }, { primaryService: "general-housekeeping" }],
      };
      if (preferredGender && preferredGender !== "ANY") {
        autoQuery["gender"] = preferredGender;
      }

      const pt = await PartnerProfile.findOne(autoQuery).sort({ rating: -1 }).lean();

      if (pt) {
        assignedPartnerData = {
          partnerUid: pt.uid,
          name: pt.fullName,
          phone: pt.phone,
          gender: (pt as any).gender ?? "FEMALE",
          rating: (pt as any).rating ?? 4.9,
          hourlyRatePaise: (pt as any).hourlyRatePaise ?? 14900,
          monthlyRatePaise: (pt as any).monthlyRatePaise ?? 349900,
          bio: (pt as any).bio ?? "",
        };
      }
    }

    // Determine final price: Monthly plans depend upon chosen partner's monthly rate!
    let finalPricePaise = plan.pricePaise;
    if (plan.billingFrequency === "MONTHLY" && assignedPartnerData?.monthlyRatePaise) {
      finalPricePaise = assignedPartnerData.monthlyRatePaise;
    }

    // Compute end date based on frequency and visits
    const start = new Date(startDate);
    const end = new Date(start);
    if (plan.billingFrequency === "DAILY") {
      end.setDate(start.getDate() + plan.totalVisits - 1);
    } else if (plan.billingFrequency === "WEEKLY") {
      end.setDate(start.getDate() + plan.totalVisits * 7 - 1);
    } else {
      end.setMonth(start.getMonth() + plan.totalVisits);
    }
    const endDateStr = end.toISOString().split("T")[0]!;

    const testMode = isTestModeEnabled();
    const subscription = new Subscription({
      userId,
      planId: plan._id,
      planName: plan.name,
      serviceId: plan.serviceId,
      address,
      serviceAreaId,
      status: testMode ? "ACTIVE" : "PENDING",
      startDate,
      endDate: endDateStr,
      preferredSlot,
      preferredGender: preferredGender ?? "ANY",
      assignedPartner: assignedPartnerData,
      visitsTotal: plan.totalVisits,
      visitsCompleted: 0,
      pricePaise: finalPricePaise,
      paymentStatus: testMode ? "WAIVED" : "PENDING",
    });

    await subscription.save();

    // Generate scheduled visits
    const visits = [];
    for (let i = 0; i < plan.totalVisits; i++) {
      const visitDate = new Date(start);
      if (plan.billingFrequency === "DAILY") {
        visitDate.setDate(start.getDate() + i);
      } else if (plan.billingFrequency === "WEEKLY") {
        visitDate.setDate(start.getDate() + i * 7);
      } else {
        visitDate.setDate(start.getDate() + i * 15);
      }

      visits.push({
        subscriptionId: subscription._id,
        userId,
        visitNumber: i + 1,
        date: visitDate.toISOString().split("T")[0],
        timeWindow: preferredSlot,
        assignedPartner: assignedPartnerData,
        status: "SCHEDULED",
      });
    }

    await ScheduledVisit.insertMany(visits);

    res.status(201).json({
      data: {
        subscription,
        visitsCount: visits.length,
      },
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to create subscription." });
  }
});

// GET /v1/subscriptions/my — list user's subscriptions
router.get("/my", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const subscriptions = await Subscription.find({ userId: req.user!.uid })
      .sort({ createdAt: -1 })
      .lean();
    res.json({ data: subscriptions });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch your subscriptions." });
  }
});

// ─── Multi-Visit Packs (Pre-purchased visit bundles & passes) ───────────────

export const DEFAULT_VISIT_PACKS = [
  {
    packId: "pack-hk-3",
    name: "3-Visit Saver Pack",
    description: "Ideal for flexible weekly housekeeping and cleaning",
    serviceId: "general-housekeeping",
    serviceAreaId: "all",
    totalVisits: 3,
    pricePaise: 59900,
    originalPricePaise: 74700,
    validityDays: 30,
    discountPercent: 20,
    perks: ["Valid 30 Days", "Priority Dispatch", "Zero Surge Fees"],
    isActive: true,
    sortOrder: 1,
  },
  {
    packId: "pack-hk-5",
    name: "5-Visit Super Saver",
    description: "Best value bundle for regular household assistance",
    serviceId: "general-housekeeping",
    serviceAreaId: "all",
    totalVisits: 5,
    pricePaise: 89900,
    originalPricePaise: 124500,
    validityDays: 45,
    discountPercent: 28,
    perks: ["Valid 45 Days", "Verified Top Specialist", "Free Rescheduling"],
    isActive: true,
    sortOrder: 2,
  },
  {
    packId: "pack-hk-10",
    name: "10-Visit Premium Pass",
    description: "Maximum savings for busy homes needing continuous support",
    serviceId: "general-housekeeping",
    serviceAreaId: "all",
    totalVisits: 10,
    pricePaise: 159900,
    originalPricePaise: 249000,
    validityDays: 60,
    discountPercent: 36,
    perks: ["Valid 60 Days", "Dedicated Pro Available", "Zero Cancellation Fees"],
    isActive: true,
    sortOrder: 3,
  },
  {
    packId: "pack-all-5",
    name: "5-Visit Multi-Service Bundle",
    description: "Universal pass valid across Housekeeping, Deep Cleaning and Care",
    serviceId: "all",
    serviceAreaId: "all",
    totalVisits: 5,
    pricePaise: 119900,
    originalPricePaise: 175000,
    validityDays: 60,
    discountPercent: 31,
    perks: ["Valid 60 Days", "Any Service Allowed", "Priority Support"],
    isActive: true,
    sortOrder: 4,
  },
];

// GET /v1/subscriptions/packs — list available multi-visit packs
router.get("/packs", async (req: Request, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const serviceId = req.query["serviceId"] as string | undefined;
    const query: Record<string, unknown> = { isActive: true };
    if (serviceId && serviceId !== "all") {
      query["$or"] = [{ serviceId }, { serviceId: "all" }];
    }

    const packs = await VisitPack.find(query).sort({ sortOrder: 1, pricePaise: 1 }).lean();
    if (packs && packs.length > 0) {
      res.json({ data: packs });
      return;
    }

    // Fallback to default catalog if DB is unseeded
    const filteredDefaults = serviceId && serviceId !== "all"
      ? DEFAULT_VISIT_PACKS.filter((p) => p.serviceId === serviceId || p.serviceId === "all")
      : DEFAULT_VISIT_PACKS;
    res.json({ data: filteredDefaults });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch multi-visit packs." });
  }
});

// POST /v1/subscriptions/packs/purchase — purchase and activate a multi-visit pass
router.post("/packs/purchase", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const { packId, paymentMethod, razorpayOrderId, razorpayPaymentId, razorpaySignature } = req.body;
    if (!packId || typeof packId !== "string") {
      res.status(400).json({ error: "Valid packId is required." });
      return;
    }

    let pack = await VisitPack.findOne({ packId, isActive: true }).lean();
    if (!pack) {
      pack = DEFAULT_VISIT_PACKS.find((p) => p.packId === packId) as any;
    }

    if (!pack) {
      res.status(404).json({ error: "Multi-visit pack not found." });
      return;
    }

    const testMode = isTestModeEnabled();
    let paymentId: string | null = null;
    let isTestPass = false;

    if (testMode) {
      paymentId = paymentMethod ? `PAY-${randomUUID().slice(0, 8).toUpperCase()}` : "PAY-TEST-WAIVED";
      isTestPass = true;
    } else {
      if (razorpayOrderId && razorpayPaymentId && razorpaySignature) {
        const isValid = verifyRazorpayPaymentSignature(razorpayOrderId, razorpayPaymentId, razorpaySignature);
        if (!isValid) {
          res.status(400).json({ error: "Invalid payment signature." });
          return;
        }
        paymentId = razorpayPaymentId;
      } else {
        res.status(402).json({
          error: "Payment verification required to purchase a visit pack.",
          pack: { packId: pack.packId, pricePaise: pack.pricePaise },
        });
        return;
      }
    }

    const validityDays = pack.validityDays || 30;
    const validUntil = new Date(Date.now() + validityDays * 24 * 60 * 60 * 1000);
    const userPassId = `PASS-${randomUUID().slice(0, 8).toUpperCase()}`;

    const userPass = await UserPass.create({
      userPassId,
      customerUid: req.user!.uid,
      packId: pack.packId,
      packName: pack.name,
      serviceId: pack.serviceId,
      totalVisits: pack.totalVisits,
      remainingVisits: pack.totalVisits,
      pricePaidPaise: pack.pricePaise,
      purchasedAt: new Date(),
      validUntil,
      status: "ACTIVE",
      paymentId,
      isTestPass,
      history: [],
    });

    res.status(201).json({
      data: userPass,
      message: `Successfully purchased ${pack.name} with ${pack.totalVisits} visits!`,
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to purchase visit pack." });
  }
});

// GET /v1/subscriptions/passes/my — list customer's active and historical passes
router.get("/passes/my", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const now = new Date();

    // Auto-update expired passes
    await UserPass.updateMany(
      { customerUid: req.user!.uid, status: "ACTIVE", validUntil: { $lt: now } },
      { $set: { status: "EXPIRED" } }
    );

    // Auto-update exhausted passes
    await UserPass.updateMany(
      { customerUid: req.user!.uid, status: "ACTIVE", remainingVisits: { $lte: 0 } },
      { $set: { status: "EXHAUSTED" } }
    );

    const passes = await UserPass.find({ customerUid: req.user!.uid })
      .sort({ createdAt: -1 })
      .lean();

    res.json({ data: passes });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch customer passes." });
  }
});

// GET /v1/subscriptions/passes/:userPassId — get specific pass details
router.get("/passes/:userPassId", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const userPassId = req.params["userPassId"];
    if (!userPassId) {
      res.status(400).json({ error: "Missing userPassId." });
      return;
    }
    await connectMongo();
    const pass = await UserPass.findOne({
      userPassId,
      customerUid: req.user!.uid,
    }).lean();

    if (!pass) {
      res.status(404).json({ error: "Pass not found." });
      return;
    }

    res.json({ data: pass });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch pass details." });
  }
});

// ─── Admin Endpoints ──────────────────────────────────────────────────────────

// GET /v1/subscriptions/admin/plans — list all plans
router.get("/admin/plans", requireAuth, requireRole("ADMIN"), async (_req: Request, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const plans = await ServicePlan.find().sort({ createdAt: -1 }).lean();
    res.json({ data: plans });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch plans." });
  }
});

// POST /v1/subscriptions/admin/plans — create or update plan
router.post("/admin/plans", requireAuth, requireRole("ADMIN"), async (req: Request, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const plan = new ServicePlan(req.body);
    await plan.save();
    res.status(201).json({ data: plan });
  } catch (err) {
    res.status(500).json({ error: "Failed to save plan." });
  }
});

// ─── Parameterized Subscription Endpoints (must come after static sub-routes) ─

// GET /v1/subscriptions/:id — get subscription with scheduled visits
router.get("/:id", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const subscription = await Subscription.findById(req.params["id"]).lean();
    if (!subscription) {
      res.status(404).json({ error: "Subscription not found." });
      return;
    }

    if (subscription.userId !== req.user!.uid && req.user!.role !== "ADMIN") {
      res.status(403).json({ error: "Forbidden: You cannot view this subscription." });
      return;
    }

    const visits = await ScheduledVisit.find({ subscriptionId: subscription._id })
      .sort({ visitNumber: 1 })
      .lean();

    res.json({ data: { ...subscription, visits } });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch subscription details." });
  }
});

// POST /v1/subscriptions/:id/pause
router.post("/:id/pause", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const sub = await Subscription.findOne({ _id: req.params["id"], userId: req.user!.uid });
    if (!sub) {
      res.status(404).json({ error: "Subscription not found." });
      return;
    }
    sub.status = "PAUSED";
    await sub.save();
    res.json({ data: sub });
  } catch (err) {
    res.status(500).json({ error: "Failed to pause subscription." });
  }
});

// POST /v1/subscriptions/:id/resume
router.post("/:id/resume", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const sub = await Subscription.findOne({ _id: req.params["id"], userId: req.user!.uid });
    if (!sub) {
      res.status(404).json({ error: "Subscription not found." });
      return;
    }
    sub.status = "ACTIVE";
    await sub.save();
    res.json({ data: sub });
  } catch (err) {
    res.status(500).json({ error: "Failed to resume subscription." });
  }
});

export default router;
