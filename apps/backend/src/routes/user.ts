import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { connectMongo } from "../lib/mongodb.js";
import { getParam } from "../lib/params.js";
import { UserProfile } from "../models/UserProfile.js";
import { Notification, type INotification } from "../models/Notification.js";
import { WaitlistRegistration } from "../models/Other.js";
import { SupportTicket } from "../models/SupportTicket.js";
import { requireAuth, optionalAuth, type AuthRequest } from "../middleware/auth.js";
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

const notifPrefSchema = z
  .object({
    bookingUpdates: z.boolean().optional(),
    promotions: z.boolean().optional(),
    reminders: z.boolean().optional(),
    push: z.boolean().optional(),
    sms: z.boolean().optional(),
    whatsapp: z.boolean().optional(),
    email: z.boolean().optional(),
  })
  .strict();

const profileUpdateSchema = z.object({
  displayName: z.string().min(1).max(80).optional(),
  email: z.union([z.string().email(), z.literal(""), z.null()]).optional(),
  phone: z.string().max(20).optional(),
  notificationPreferences: notifPrefSchema.optional(),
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
      notificationPreferences: parsed.data.notificationPreferences || {},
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
    if (parsed.data.notificationPreferences !== undefined) {
      existing.notificationPreferences = {
        ...(existing.notificationPreferences || {}),
        ...parsed.data.notificationPreferences,
      };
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

// ─── Notification preferences & device tokens ────────────────────────────────

export async function createInAppNotification(params: {
  recipientUid: string;
  type: INotification["type"];
  title: string;
  body: string;
  data?: Record<string, unknown>;
  id?: string;
}): Promise<INotification> {
  await connectMongo();
  const id = params.id ?? `NOTIF-${randomUUID().replace(/-/g, "").toUpperCase().slice(0, 12)}`;
  const doc = {
    id,
    recipientUid: params.recipientUid,
    type: params.type,
    title: params.title,
    body: params.body,
    data: params.data ?? {},
    read: false,
  };
  const notification = await Notification.findOneAndUpdate(
    { id },
    { $setOnInsert: doc },
    { upsert: true, returnDocument: "after" },
  );
  return notification!;
}

userRouter.put("/notifications/preferences", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = notifPrefSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid notification preferences.", details: parsed.error.flatten() });
    return;
  }
  await connectMongo();
  const profile = await UserProfile.findOne({ uid: req.user!.uid });
  if (!profile) {
    res.status(404).json({ error: "User profile not found." });
    return;
  }

  const current = profile.notificationPreferences || {};
  profile.notificationPreferences = {
    ...current,
    ...parsed.data,
  };

  await profile.save();
  res.json({ data: profile.notificationPreferences });
});

const deviceTokenSchema = z
  .object({
    token: z.string().min(5).max(500),
    platform: z.enum(["ios", "android", "web"]).optional(),
  })
  .strict();

userRouter.post("/device-token", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = deviceTokenSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid device token payload.", details: parsed.error.flatten() });
    return;
  }
  await connectMongo();
  // Disassociate device token from any previous user account on this physical device
  await UserProfile.updateMany(
    { uid: { $ne: req.user!.uid }, fcmTokens: parsed.data.token },
    { $pull: { fcmTokens: parsed.data.token } },
  );
  await UserProfile.updateOne(
    { uid: req.user!.uid },
    { $addToSet: { fcmTokens: parsed.data.token } },
  );
  res.status(201).json({ data: { success: true, token: parsed.data.token } });
});

userRouter.delete("/device-token", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  const tokenCandidate = req.body?.token || req.query?.token;
  const parsed = z.string().min(5).max(500).safeParse(tokenCandidate);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid device token payload.", details: parsed.error.flatten() });
    return;
  }
  await connectMongo();
  await UserProfile.updateOne(
    { uid: req.user!.uid },
    { $pull: { fcmTokens: parsed.data } },
  );
  res.json({ data: { success: true } });
});

// ─── In-app Notifications Feed ───────────────────────────────────────────────

const notificationPaginationSchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  skip: z.coerce.number().int().min(0).default(0),
});

userRouter.get("/notifications", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  const parsedQuery = notificationPaginationSchema.safeParse(req.query);
  if (!parsedQuery.success) {
    res.status(400).json({ error: "Invalid pagination parameters.", details: parsedQuery.error.flatten() });
    return;
  }
  const { limit, skip } = parsedQuery.data;

  await connectMongo();
  const [notifications, unreadCount, total] = await Promise.all([
    Notification.find({ recipientUid: req.user!.uid })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Notification.countDocuments({ recipientUid: req.user!.uid, read: false }),
    Notification.countDocuments({ recipientUid: req.user!.uid }),
  ]);

  res.json({
    data: notifications,
    meta: {
      unreadCount,
      total,
      limit,
      skip,
    },
  });
});

userRouter.patch("/notifications/:notificationId/read", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const notificationId = getParam(req, "notificationId");
  const notification = await Notification.findOneAndUpdate(
    { id: notificationId, recipientUid: req.user!.uid },
    { $set: { read: true } },
    { returnDocument: "after" },
  );

  if (!notification) {
    res.status(404).json({ error: "Notification not found." });
    return;
  }

  res.json({ data: notification });
});

userRouter.post("/notifications/read-all", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const result = await Notification.updateMany(
    { recipientUid: req.user!.uid, read: false },
    { $set: { read: true } },
  );

  res.json({ data: { updatedCount: result.modifiedCount } });
});

// ─── Waitlist ─────────────────────────────────────────────────────────────────

const waitlistSchema = z.object({
  customerUid: z.string().optional(),
  name: z.string().max(80).optional(),
  phone: z.string().max(20).optional(),
  email: z.string().email().optional(),
  city: z.string().min(1).max(60),
  locality: z.string().min(1).max(100),
  pinCode: z.string().regex(/^\d{6}$/).optional(),
  services: z.array(z.string()).optional(),
  consentGiven: z.literal(true),
});

waitlistRouter.post("/", optionalAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = waitlistSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid waitlist request.", details: parsed.error.flatten() });
    return;
  }

  const { name, phone, email, city, locality, pinCode, services, customerUid } = parsed.data;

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
    res.json({
      data: {
        message: "You're already registered for this area. We'll notify you when we launch.",
        alreadyRegistered: true,
      },
    });
    return;
  }

  const resolvedUid = customerUid || req.user?.uid || null;

  await WaitlistRegistration.create({
    customerUid: resolvedUid,
    name: name ?? null,
    phone: phone ?? null,
    email: email ?? null,
    city,
    locality,
    pinCode: pinCode ?? null,
    services: services ?? [],
    consentGiven: true,
  });

  res.status(201).json({
    data: {
      message: "You're on the list! We'll notify you when ZoAssist launches in your area.",
      alreadyRegistered: false,
    },
  });
});

waitlistRouter.get("/check", async (req: Request, res: Response): Promise<void> => {
  const phone = typeof req.query.phone === "string" ? req.query.phone.trim() : undefined;
  const email = typeof req.query.email === "string" ? req.query.email.trim() : undefined;
  const city = typeof req.query.city === "string" ? req.query.city.trim() : undefined;

  if (!city || (!phone && !email)) {
    res.status(400).json({ error: "Provide city and at least phone or email." });
    return;
  }

  await connectMongo();
  const dupeFilter: Record<string, unknown>[] = [];
  if (phone) dupeFilter.push({ phone, city });
  if (email) dupeFilter.push({ email, city });

  const exists = await WaitlistRegistration.findOne({ $or: dupeFilter }).lean();
  res.json({
    data: {
      isRegistered: Boolean(exists),
      locality: exists ? (exists as any).locality : null,
      registeredAt: exists ? (exists as any).createdAt : null,
    },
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
