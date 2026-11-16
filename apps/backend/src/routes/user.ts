import { Router, type Response } from "express";
import { z } from "zod";
import { connectMongo } from "../lib/mongodb.js";
import { getParam } from "../lib/params.js";
import { UserProfile } from "../models/UserProfile.js";
import { WaitlistRegistration } from "../models/Other.js";
import { SupportTicket } from "../models/SupportTicket.js";
import { requireAuth, type AuthRequest } from "../middleware/auth.js";
import { randomUUID } from "node:crypto";

export const userRouter = Router();
export const waitlistRouter = Router();
export const supportRouter = Router();

// ─── User profile ─────────────────────────────────────────────────────────────

async function handleGetProfile(req: AuthRequest, res: Response): Promise<void> {
  await connectMongo();
  const orClauses: Record<string, unknown>[] = [{ uid: req.user!.uid }];
  if (req.user?.phone) orClauses.push({ phone: req.user.phone });
  if (req.user?.email) orClauses.push({ email: req.user.email });

  let profile = await UserProfile.findOne({ $or: orClauses }).lean();
  if (!profile) {
    profile = await UserProfile.create({
      uid: req.user!.uid,
      displayName: req.user!.email?.split("@")[0] ?? "Customer",
      email: req.user!.email ?? null,
      phone: req.user!.phone ?? "",
    });
  }
  res.json({ data: profile });
}

userRouter.get("/", requireAuth, handleGetProfile);
userRouter.get("/profile", requireAuth, handleGetProfile);

const profileUpdateSchema = z.object({
  displayName: z.string().min(1).max(80).optional(),
  email: z.union([z.string().email(), z.literal(""), z.null()]).optional(),
  phone: z.string().max(20).optional(),
});

userRouter.put("/profile", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = profileUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid profile update.", details: parsed.error.flatten() });
    return;
  }
  await connectMongo();
  const orClauses: Record<string, unknown>[] = [{ uid: req.user!.uid }];
  if (req.user?.phone) orClauses.push({ phone: req.user.phone });
  if (req.user?.email) orClauses.push({ email: req.user.email });

  let existing = await UserProfile.findOne({ $or: orClauses });
  if (!existing) {
    existing = new UserProfile({
      uid: req.user!.uid,
      displayName: parsed.data.displayName || "Customer",
      email: parsed.data.email || null,
      phone: req.user?.phone || "",
    });
  } else {
    if (parsed.data.displayName !== undefined) {
      existing.displayName = parsed.data.displayName;
    }
    if (parsed.data.email !== undefined) {
      existing.email = parsed.data.email || null;
    }
    if (parsed.data.phone !== undefined) {
      existing.phone = parsed.data.phone;
    }
  }

  await existing.save();
  res.json({ data: existing });
});

// ─── Saved addresses ──────────────────────────────────────────────────────────

const addressInputSchema = z.object({
  label: z.string().min(1).max(30),
  flatOrHouse: z.string().min(1).max(60),
  societyOrBuilding: z.string().max(80).default(""),
  streetAddress: z.string().max(120).optional(),
  locality: z.string().min(1).max(80),
  city: z.string().min(1).max(60),
  state: z.string().min(1).max(60),
  pinCode: z.string().regex(/^\d{6}$/, "PIN code must be 6 digits"),
  countryCode: z.string().default("IN"),
  landmark: z.string().max(80).default(""),
  latitude: z.number().finite(),
  longitude: z.number().finite(),
  isDefault: z.boolean().default(false),
  gateInstructions: z.string().max(300).default(""),
  serviceInstructions: z.string().max(300).default(""),
  contactName: z.string().max(80).default(""),
  contactPhone: z.string().max(20).default(""),
  bookingFor: z.enum(["SELF", "SOMEONE_ELSE"]).default("SELF"),
});

userRouter.get("/addresses", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const profile = await UserProfile.findOne({ uid: req.user!.uid }).lean();
  res.json({ data: profile?.savedAddresses ?? [] });
});

userRouter.post("/addresses", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = addressInputSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid address.", details: parsed.error.flatten().fieldErrors });
    return;
  }
  await connectMongo();
  const profile = await UserProfile.findOne({ uid: req.user!.uid });
  if (!profile) {
    res.status(404).json({ error: "User profile not found." });
    return;
  }

  const newAddress = {
    ...parsed.data,
    id: `addr-${randomUUID().slice(0, 8)}`,
  };

  if (newAddress.isDefault) {
    profile.savedAddresses.forEach((a) => (a.isDefault = false));
  } else if (profile.savedAddresses.length === 0) {
    newAddress.isDefault = true;
  }

  profile.savedAddresses.push(newAddress as any);
  await profile.save();

  res.status(201).json({ data: newAddress });
});

userRouter.delete("/addresses/:addressId", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const addressId = getParam(req, "addressId");
  const profile = await UserProfile.findOne({ uid: req.user!.uid });
  if (!profile) {
    res.status(404).json({ error: "User profile not found." });
    return;
  }

  profile.savedAddresses = profile.savedAddresses.filter((a) => a.id !== addressId) as any;
  await profile.save();

  res.json({ data: { success: true } });
});

userRouter.put("/addresses/:addressId/default", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const addressId = getParam(req, "addressId");
  const profile = await UserProfile.findOne({ uid: req.user!.uid });
  if (!profile) {
    res.status(404).json({ error: "User profile not found." });
    return;
  }

  let found = false;
  profile.savedAddresses.forEach((a) => {
    if (a.id === addressId) {
      a.isDefault = true;
      found = true;
    } else {
      a.isDefault = false;
    }
  });

  if (!found) {
    res.status(404).json({ error: "Address not found." });
    return;
  }

  await profile.save();
  res.json({ data: profile.savedAddresses });
});

// ─── Waitlist ─────────────────────────────────────────────────────────────────

const waitlistSchema = z.object({
  name: z.string().max(80).optional(),
  phone: z.string().max(20).optional(),
  email: z.string().email().optional(),
  city: z.string().min(1).max(60),
  locality: z.string().min(1).max(100),
  pinCode: z.string().regex(/^\d{6}$/).optional(),
  consentGiven: z.literal(true),
});

waitlistRouter.post("/", async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = waitlistSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid waitlist request.", details: parsed.error.flatten() });
    return;
  }

  const { name, phone, email, city, locality, pinCode } = parsed.data;

  if (!phone && !email) {
    res.status(400).json({ error: "Provide at least a phone number or email address." });
    return;
  }

  await connectMongo();

  // Duplicate check by phone or email + city
  const dupeFilter: Record<string, unknown>[] = [];
  if (phone) dupeFilter.push({ phone, city });
  if (email) dupeFilter.push({ email, city });

  const exists = await WaitlistRegistration.findOne({ $or: dupeFilter }).lean();
  if (exists) {
    res.json({ data: { message: "You're already registered for this area. We'll notify you when we launch." } });
    return;
  }

  await WaitlistRegistration.create({
    name: name ?? null,
    phone: phone ?? null,
    email: email ?? null,
    city,
    locality,
    pinCode: pinCode ?? null,
    consentGiven: true,
  });

  res.status(201).json({
    data: { message: "You're on the list! We'll notify you when ZoAssist launches in your area." },
  });
});

// ─── Support tickets ──────────────────────────────────────────────────────────

const ticketSchema = z.object({
  bookingId: z.string().optional(),
  category: z.enum([
    "BOOKING_PROBLEM", "LATE_ARRIVAL", "NO_SHOW", "SERVICE_QUALITY",
    "PAYMENT_REFUND", "CANCELLATION", "SAFETY", "ACCOUNT", "OTHER",
  ]),
  subject: z.string().min(3).max(140),
  description: z.string().min(10).max(5000),
});

supportRouter.get("/tickets", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const tickets = await SupportTicket.find({ customerUid: req.user!.uid })
    .sort({ createdAt: -1 })
    .lean();
  res.json({ data: tickets });
});

supportRouter.post("/tickets", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = ticketSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid ticket.", details: parsed.error.flatten() });
    return;
  }

  await connectMongo();
  const ticket = await SupportTicket.create({
    ticketId: `TKT-${randomUUID().replace(/-/g, "").toUpperCase().slice(0, 10)}`,
    customerUid: req.user!.uid,
    bookingId: parsed.data.bookingId ?? null,
    category: parsed.data.category,
    subject: parsed.data.subject,
    description: parsed.data.description,
  });

  res.status(201).json({ data: ticket });
});

supportRouter.get("/tickets/:ticketId", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const ticket = await SupportTicket.findOne({
    ticketId: getParam(req, "ticketId"),
    customerUid: req.user!.uid,
  }).lean();

  if (!ticket) {
    res.status(404).json({ error: "Ticket not found." });
    return;
  }
  res.json({ data: ticket });
});
