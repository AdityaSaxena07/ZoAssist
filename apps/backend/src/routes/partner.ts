import { Router, type Response } from "express";
import { timingSafeEqual, randomUUID, randomBytes } from "node:crypto";
import { z } from "zod";
import { connectMongo } from "../lib/mongodb.js";
import { Booking } from "../models/Booking.js";
import { Assignment } from "../models/Assignment.js";
import { PartnerProfile, LocationSession } from "../models/Other.js";
import rateLimit from "express-rate-limit";
import { DeviceSession } from "../models/DeviceSession.js";
import {
  OTP_PURPOSE,
  OTP_RESEND_COOLDOWN_SECONDS,
  checkOtpRequestAllowed,
  consumeOtpChallenge,
  generateOtpCode,
  storeOtpChallenge,
} from "../lib/otp.js";
import { normalizePhone, phoneMatchRegex } from "../lib/phone.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { isProduction, isTestModeEnabled, isLocalDev } from "../lib/env-validator.js";
import { requireAuth, requireRole, requirePartnerAuth, type AuthRequest } from "../middleware/auth.js";
import { getParam } from "../lib/params.js";
import { addMinutesToTimeString, calculateExtensionPricing, checkPartnerAvailability } from "./bookings.js";
import { reassignBooking, sweepExpiredOffers } from "../services/partner-assignment.js";

const router = Router();

// Standard E.164 phone regex
const E164_REGEX = /^\+[1-9]\d{7,14}$/;

// ─── Partner Authentication Realm (Server-Authoritative) ──────────────────────

const PARTNER_OTP_MAX_ATTEMPTS = 5;

/** One database query instead of loading every partner profile per request (AUTH-04). */
function findPartnerByPhone(cleanPhone: string) {
  return PartnerProfile.findOne({ phone: phoneMatchRegex(cleanPhone) }).lean();
}

// Per-IP limit on partner sign-in (AUTH-04). Mounted here because /v1/partner is
// not behind the app-level writeLimiter; skipped in local test mode like the others.
const partnerAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => req.method === "OPTIONS" || isTestModeEnabled(),
  message: { error: "Too many sign-in attempts. Please wait a few minutes and try again." },
});
router.use("/auth", partnerAuthLimiter);

const partnerOtpRequestSchema = z.object({
  phone: z.string().trim().regex(E164_REGEX, "Enter a valid international phone number with country code (e.g. +919876543210)"),
});

const partnerOtpVerifySchema = z.object({
  phone: z.string().trim().regex(E164_REGEX, "Enter a valid international phone number"),
  otp: z.string().trim().regex(/^\d{6}$/, "Verification code must be 6 digits"),
  deviceId: z.string().trim().optional(),
  platform: z.enum(["android", "ios", "web", "unknown"]).optional(),
  deviceModel: z.string().trim().max(100).optional(),
  appVersion: z.string().trim().max(30).optional(),
});

// POST /v1/partner/auth/request-otp — request OTP for approved partner phone
router.post("/auth/request-otp", async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = partnerOtpRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid phone number format.", details: parsed.error.flatten().fieldErrors });
    return;
  }

  const { phone } = parsed.data;
  const cleanPhone = normalizePhone(phone);

  try {
    await connectMongo();

    const partner = await findPartnerByPhone(cleanPhone);

    if (!partner) {
      res.status(403).json({
        error: "Access denied. Phone number is not registered as a ZoAssist partner.",
        code: "PARTNER_NOT_REGISTERED",
      });
      return;
    }

    if (partner.verificationStatus !== "APPROVED") {
      res.status(403).json({
        error: `Access denied. Partner account status is ${partner.verificationStatus.toLowerCase().replace(/_/g, " ")}.`,
        code: `PARTNER_${partner.verificationStatus}`,
      });
      return;
    }

    // Resend cooldown and rolling hourly cap per phone (AUTH-04)
    const check = await checkOtpRequestAllowed(cleanPhone, OTP_PURPOSE.PARTNER_LOGIN);
    if (!check.allowed) {
      res.status(429).json({
        error:
          check.reason === "COOLDOWN"
            ? `Please wait ${check.retryAfterSeconds} seconds before requesting a new code.`
            : "Too many verification code requests for this number. Please try again later.",
        cooldownRemainingSeconds: check.retryAfterSeconds,
      });
      return;
    }

    // Cryptographically random 6-digit code; partners never get a static code (AUTH-05)
    await storeOtpChallenge({
      phone: cleanPhone,
      purpose: OTP_PURPOSE.PARTNER_LOGIN,
      code: generateOtpCode(),
      ttlMs: 10 * 60 * 1000,
      ip: req.ip ? String(req.ip) : null,
    });

    // Secure log in development without exposing token in HTTP response
    if (!isProduction()) {
      console.log(`[PARTNER-AUTH-OTP] Generated verification code for partner ${cleanPhone.slice(0, 5)}***`);
    }

    res.json({
      success: true,
      message: "Verification code sent to registered partner phone.",
      cooldownSec: OTP_RESEND_COOLDOWN_SECONDS,
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to dispatch partner verification code." });
  }
});

// POST /v1/partner/auth/verify-otp — verify OTP and issue dedicated partner JWT
router.post("/auth/verify-otp", async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = partnerOtpVerifySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid verification parameters.", details: parsed.error.flatten().fieldErrors });
    return;
  }

  const { phone, otp, deviceId, platform, deviceModel, appVersion } = parsed.data;
  const cleanPhone = normalizePhone(phone);

  try {
    await connectMongo();

    const partner = await findPartnerByPhone(cleanPhone);

    if (!partner) {
      res.status(403).json({
        error: "Access denied. Phone number is not registered as a ZoAssist partner.",
        code: "PARTNER_NOT_REGISTERED",
      });
      return;
    }

    if (partner.verificationStatus !== "APPROVED") {
      res.status(403).json({
        error: `Access denied. Partner account status is ${partner.verificationStatus.toLowerCase().replace(/_/g, " ")}.`,
        code: `PARTNER_${partner.verificationStatus}`,
      });
      return;
    }

    // Stored partner challenge only; attempts are claimed atomically and a correct
    // code is consumed exactly once (AUTH-04).
    const result = await consumeOtpChallenge({
      phone: cleanPhone,
      purpose: OTP_PURPOSE.PARTNER_LOGIN,
      code: otp,
      maxAttempts: PARTNER_OTP_MAX_ATTEMPTS,
    });
    if (result.status === "NO_CHALLENGE") {
      res.status(400).json({ error: "No active verification code request found. Please request a verification code." });
      return;
    }
    if (result.status === "EXPIRED") {
      res.status(400).json({ error: "Verification code has expired. Please request a new code." });
      return;
    }
    if (result.status === "LOCKED") {
      res.status(429).json({ error: "Too many failed attempts. This verification code has been invalidated. Please request a new code." });
      return;
    }
    if (result.status === "INVALID") {
      res.status(400).json({
        error: "Invalid verification code.",
        remainingAttempts: result.remainingAttempts,
      });
      return;
    }

    // Register active DeviceSession
    const sessionId = `SES-PTR-${randomBytes(8).toString("hex")}`;
    const sessionExpiresAt = new Date(Date.now() + 30 * 24 * 3600 * 1000); // 30 days
    const activeDeviceId = deviceId || `dev-${randomBytes(6).toString("hex")}`;

    await DeviceSession.create({
      sessionId,
      userId: partner.uid,
      phone: partner.phone,
      deviceId: activeDeviceId,
      platform: platform || "unknown",
      deviceModel: deviceModel || "Partner Mobile",
      appVersion: appVersion || "1.0.0",
      ipAddress: req.ip || "127.0.0.1",
      userAgent: req.headers["user-agent"] || "ZoAssistPartner/1.0",
      isActive: true,
      lastActiveAt: new Date(),
      expiresAt: sessionExpiresAt,
    });

    // Issue dedicated Partner JWT with role: "PARTNER"
    const token = signSessionToken({
      uid: partner.uid,
      phone: partner.phone,
      role: "PARTNER",
      displayName: partner.fullName,
      sessionId,
      deviceId: activeDeviceId,
    });

    res.json({
      success: true,
      data: {
        token,
        partner: {
          uid: partner.uid,
          partnerUid: partner.uid,
          fullName: partner.fullName,
          phone: partner.phone,
          role: "PARTNER",
          verificationStatus: partner.verificationStatus,
          isOnline: partner.isOnline ?? true,
          rating: partner.rating ?? 4.9,
          primaryService: partner.primaryService,
        },
        expiresAt: sessionExpiresAt.getTime(),
      },
    });
  } catch (err) {
    res.status(500).json({ error: "Partner authentication failed." });
  }
});

// ─── Unified Partner Dashboard API (ZA-PAR-002) ───────────────────────────────

// GET /v1/partner/dashboard — unified summary for mobile home view
router.get("/dashboard", requirePartnerAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const partnerUid = req.user!.uid;

    // Lazily sweep any expired offers
    await sweepExpiredOffers().catch(() => {});

    const partner = await PartnerProfile.findOne({ uid: partnerUid }).lean();
    if (!partner) {
      res.status(404).json({ error: "Partner profile not found." });
      return;
    }

    const now = new Date();

    // 1. Pending 45-second dispatch offer (if any)
    const pendingAssignment = await Assignment.findOne({
      partnerUid,
      status: "OFFERED",
      assignmentExpiresAt: { $exists: true, $ne: null, $gt: now },
    })
      .sort({ createdAt: -1 })
      .lean();

    let pendingOffer = null;
    if (pendingAssignment && pendingAssignment.assignmentExpiresAt) {
      const booking = await Booking.findOne({ bookingId: pendingAssignment.bookingId }).lean();
      if (booking) {
        const expMs = new Date(pendingAssignment.assignmentExpiresAt).getTime();
        const remainingSeconds = Math.max(0, Math.round((expMs - now.getTime()) / 1000));
        const serviceName = booking.items?.[0]?.serviceName || "Household Service";
        const estimatedEarningsPaise = Math.round(Number(booking.subtotalPaise || 0) * 0.8);

        pendingOffer = {
          assignmentId: pendingAssignment.assignmentId,
          bookingId: booking.bookingId,
          status: pendingAssignment.status,
          serviceName,
          itemsCount: booking.items?.length || 1,
          scheduledDate: booking.scheduledDate,
          scheduledWindow: `${booking.scheduledWindowStart} - ${booking.scheduledWindowEnd}`,
          address: {
            locality: booking.address?.locality || "Greater Noida",
            city: booking.address?.city || "Noida",
          },
          estimatedEarningsPaise,
          expiresAt: pendingAssignment.assignmentExpiresAt.toISOString(),
          remainingSeconds,
        };
      }
    }

    // 2. Active in-progress job (if any)
    const activeAssignment = await Assignment.findOne({
      partnerUid,
      status: { $in: ["ACCEPTED", "EN_ROUTE", "ARRIVED", "IN_PROGRESS"] },
    })
      .sort({ updatedAt: -1 })
      .lean();

    let activeJob = null;
    if (activeAssignment) {
      const booking = await Booking.findOne({ bookingId: activeAssignment.bookingId })
        .select("-startOtp -endOtp -startOtpAttempts -endOtpAttempts")
        .lean();
      if (booking) {
        activeJob = {
          assignmentId: activeAssignment.assignmentId,
          bookingId: booking.bookingId,
          status: activeAssignment.status,
          scheduledDate: booking.scheduledDate,
          scheduledWindow: `${booking.scheduledWindowStart} - ${booking.scheduledWindowEnd}`,
          locality: booking.address?.locality,
          city: booking.address?.city,
          booking,
        };
      }
    }

    // 3. Today's completed jobs and earnings stats
    const todayDateStr = now.toISOString().split("T")[0]!;
    const completedToday = await Booking.find({
      "assignedPartner.partnerUid": partnerUid,
      status: "COMPLETED",
      scheduledDate: todayDateStr,
    }).lean();

    let todayEarningsPaise = 0;
    for (const b of completedToday) {
      const jobEarnings = calculatePartnerJobEarnings(b);
      todayEarningsPaise += jobEarnings.netEarningsPaise;
    }

    res.json({
      data: {
        partner: {
          uid: partner.uid,
          fullName: partner.fullName,
          phone: partner.phone,
          primaryService: partner.primaryService,
          verificationStatus: partner.verificationStatus,
          isOnline: partner.isOnline ?? true,
          rating: partner.rating ?? 4.9,
          completedBookings: partner.completedBookings ?? 0,
        },
        pendingOffer,
        activeJob,
        todayStats: {
          completedCount: completedToday.length,
          earningsPaise: todayEarningsPaise,
        },
      },
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to load partner dashboard." });
  }
});

// ─── Partner Job Board & Lifecycle Endpoints ─────────────────────────────────

// GET /v1/partner/jobs — list jobs assigned to authenticated partner
router.get("/jobs", requirePartnerAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const partnerUid = req.user!.uid;

    // Lazily sweep expired offers
    await sweepExpiredOffers().catch(() => {});

    const assignments = await Assignment.find({
      partnerUid,
      status: { $in: ["OFFERED", "ASSIGNED", "ACCEPTED", "EN_ROUTE", "ARRIVED", "IN_PROGRESS"] },
    })
      .sort({ createdAt: -1 })
      .lean();

    const bookingIds = assignments.map((a) => a.bookingId);
    const bookings = await Booking.find({ bookingId: { $in: bookingIds } }).lean();

    const bookingMap = new Map(bookings.map((b) => [b.bookingId, b]));

    const jobs = assignments.map((a) => {
      const b = bookingMap.get(a.bookingId);
      return {
        assignmentId: a.assignmentId,
        bookingId: a.bookingId,
        status: a.status,
        scheduledDate: b?.scheduledDate,
        scheduledWindow: `${b?.scheduledWindowStart} - ${b?.scheduledWindowEnd}`,
        locality: b?.address.locality,
        city: b?.address.city,
        itemsCount: b?.items.length ?? 0,
        totalPaise: b?.totalPaise ?? 0,
        assignmentExpiresAt: a.assignmentExpiresAt,
        createdAt: a.createdAt,
      };
    });

    res.json({ data: jobs });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch partner jobs." });
  }
});

// GET /v1/partner/jobs/:bookingId — full job details (only if assigned)
router.get("/jobs/:bookingId", requirePartnerAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const bookingId = getParam(req, "bookingId");
    const partnerUid = req.user!.uid;

    const assignment = await Assignment.findOne({
      bookingId,
      partnerUid,
      status: { $nin: ["REJECTED", "CANCELLED", "EXPIRED"] },
    }).lean();

    if (!assignment && req.user!.role !== "ADMIN") {
      res.status(403).json({ error: "Forbidden: You are not assigned to this job." });
      return;
    }

    const booking = await Booking.findOne({ bookingId })
      .select("-startOtp -endOtp -startOtpAttempts -endOtpAttempts")
      .lean();
    if (!booking) {
      res.status(404).json({ error: "Booking not found." });
      return;
    }

    const { startOtp, endOtp, startOtpAttempts, endOtpAttempts, ...sanitizedBooking } = booking as any;

    res.json({
      data: {
        booking: sanitizedBooking,
        assignment,
      },
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch job details." });
  }
});

// POST /v1/partner/jobs/:bookingId/accept — partner accepts 45-second dispatch offer (Atomic CAS)
router.post("/jobs/:bookingId/accept", requirePartnerAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const bookingId = getParam(req, "bookingId");
    const partnerUid = req.user!.uid;
    const now = new Date();

    // Atomically claim the assignment before assignmentExpiresAt deadline
    // STRICT: Only status: "OFFERED" and assignmentExpiresAt strictly > now
    const assignment = await Assignment.findOneAndUpdate(
      {
        bookingId,
        partnerUid,
        status: "OFFERED",
        assignmentExpiresAt: { $exists: true, $ne: null, $gt: now },
      },
      {
        $set: {
          status: "ACCEPTED",
          acceptedAt: now,
        },
        $push: {
          statusHistory: {
            status: "ACCEPTED",
            changedBy: partnerUid,
            changedAt: now,
            note: "Partner accepted dispatch offer within 45s window",
          },
        },
      },
      { returnDocument: "after" },
    );

    if (!assignment) {
      // Inspect why acceptance failed
      const existingAssignment = await Assignment.findOne({ bookingId, partnerUid }).lean();
      if (!existingAssignment) {
        res.status(404).json({ error: "No active assignment offer found for this booking." });
        return;
      }

      // Explicitly reject ASSIGNED status through normal offer endpoint
      if (existingAssignment.status === "ASSIGNED") {
        res.status(409).json({
          error: "Cannot accept assignment with status ASSIGNED through the offer acceptance endpoint. Only OFFERED dispatch offers can be accepted.",
          code: "INVALID_ASSIGNMENT_STATUS",
        });
        return;
      }

      if (existingAssignment.status === "ACCEPTED") {
        res.status(409).json({
          error: "Assignment has already been accepted.",
          code: "ALREADY_ACCEPTED",
        });
        return;
      }

      // Check if offer expired, has null/missing expiry, or is marked EXPIRED
      if (
        existingAssignment.status === "EXPIRED" ||
        existingAssignment.status === "OFFERED"
      ) {
        const isExpired = !existingAssignment.assignmentExpiresAt || existingAssignment.assignmentExpiresAt <= now;
        if (isExpired || existingAssignment.status === "EXPIRED") {
          res.status(410).json({
            error: "Assignment offer has expired. The 45-second dispatch window has elapsed.",
            code: "OFFER_EXPIRED",
            expiredAt: existingAssignment.assignmentExpiresAt
              ? existingAssignment.assignmentExpiresAt.toISOString()
              : (existingAssignment.expiredAt ? existingAssignment.expiredAt.toISOString() : null),
          });
          return;
        }
      }

      res.status(400).json({
        error: `Cannot accept assignment in ${existingAssignment.status} state.`,
        code: "INVALID_ASSIGNMENT_STATUS",
      });
      return;
    }

    // Atomic update of booking status and winning partner assignment
    await Booking.findOneAndUpdate(
      { bookingId },
      {
        $set: {
          status: "PARTNER_ASSIGNED",
          "assignedPartner.partnerUid": partnerUid,
        },
      },
    );

    res.json({
      data: {
        bookingId,
        assignmentId: assignment.assignmentId,
        status: "ACCEPTED",
        acceptedAt: now.toISOString(),
      },
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to accept job." });
  }
});

// POST /v1/partner/jobs/:bookingId/reject — partner declines dispatch offer (triggers auto-reassignment)
router.post("/jobs/:bookingId/reject", requirePartnerAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const bookingId = getParam(req, "bookingId");
    const partnerUid = req.user!.uid;
    const now = new Date();

    const assignment = await Assignment.findOneAndUpdate(
      {
        bookingId,
        partnerUid,
        status: { $in: ["OFFERED", "ASSIGNED"] },
      },
      {
        $set: {
          status: "REJECTED",
          rejectedAt: now,
        },
        $push: {
          statusHistory: {
            status: "REJECTED",
            changedBy: partnerUid,
            changedAt: now,
            note: req.body["reason"] || "Declined by partner",
          },
        },
      },
      { returnDocument: "after" },
    );

    if (!assignment) {
      res.status(404).json({ error: "No pending assignment offer found." });
      return;
    }

    // Auto-reassign booking to the next concentric candidate
    await reassignBooking(bookingId, "PARTNER_DECLINED").catch(() => {});

    res.json({ data: { bookingId, status: "REJECTED" } });
  } catch (err) {
    res.status(500).json({ error: "Failed to decline job." });
  }
});

// ─── Dual-OTP Verification & Lifecycle Guards ───────────────────────────────

const MAX_OTP_ATTEMPTS = 5;

function secureOtpCompare(inputOtp: string, expectedOtp: string | null | undefined): boolean {
  if (!inputOtp || !expectedOtp || typeof inputOtp !== "string" || typeof expectedOtp !== "string") {
    return false;
  }
  const inBuf = Buffer.from(inputOtp.trim());
  const expBuf = Buffer.from(expectedOtp.trim());
  if (inBuf.length !== expBuf.length) {
    return false;
  }
  return timingSafeEqual(inBuf, expBuf);
}

const verifyOtpSchema = z.object({
  type: z.enum(["START", "END"]),
  otp: z.string().trim().regex(/^\d{4,6}$/, "Verification code must be 4 to 6 digits"),
});

// POST /v1/partner/jobs/:bookingId/verify-otp — check-in (START) and check-out (END) verification
async function handleVerifyOtp(req: AuthRequest, res: Response): Promise<void> {
  const parsed = verifyOtpSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid verification request.", details: parsed.error.flatten().fieldErrors });
    return;
  }

  try {
    await connectMongo();
    const bookingId = getParam(req, "bookingId");
    const partnerUid = req.user!.uid;
    const { type, otp } = parsed.data;

    // Verify authorized assignment
    const assignment = await Assignment.findOne({
      bookingId,
      partnerUid,
      status: { $nin: ["REJECTED", "CANCELLED", "COMPLETED", "EXPIRED"] },
    });

    if (!assignment && req.user!.role !== "ADMIN") {
      res.status(403).json({ error: "Forbidden: You are not assigned to this job." });
      return;
    }

    const booking = await Booking.findOne({ bookingId });
    if (!booking) {
      res.status(404).json({ error: "Booking not found." });
      return;
    }

    if (type === "START") {
      if (booking.status === "IN_PROGRESS") {
        res.status(400).json({ error: "Service is already in progress." });
        return;
      }
      if (booking.status === "COMPLETED") {
        res.status(400).json({ error: "Service has already been completed." });
        return;
      }
      if ((booking.startOtpAttempts || 0) >= MAX_OTP_ATTEMPTS) {
        res.status(429).json({ error: "Too many failed check-in attempts. Verification is locked. Please contact support." });
        return;
      }

      if (!secureOtpCompare(otp, booking.startOtp)) {
        booking.startOtpAttempts = (booking.startOtpAttempts || 0) + 1;
        await booking.save();
        res.status(400).json({
          error: "Invalid check-in verification code. Please confirm with customer.",
          remainingAttempts: Math.max(0, MAX_OTP_ATTEMPTS - booking.startOtpAttempts),
        });
        return;
      }

      booking.status = "IN_PROGRESS";
      booking.startedAt = new Date();
      booking.startOtpAttempts = 0;
      await booking.save();

      if (assignment) {
        assignment.status = "IN_PROGRESS";
        assignment.statusHistory.push({
          status: "IN_PROGRESS",
          changedBy: partnerUid,
          changedAt: new Date(),
          note: "Customer Start OTP verified successfully at doorstep",
        });
        await assignment.save();
      }

      res.json({
        success: true,
        newStatus: "IN_PROGRESS",
        startedAt: booking.startedAt.toISOString(),
      });
      return;
    }

    if (type === "END") {
      if (booking.status !== "IN_PROGRESS") {
        res.status(400).json({ error: "Service must be in progress before check-out verification." });
        return;
      }
      if ((booking.endOtpAttempts || 0) >= MAX_OTP_ATTEMPTS) {
        res.status(429).json({ error: "Too many failed check-out attempts. Verification is locked. Please contact support." });
        return;
      }

      if (!secureOtpCompare(otp, booking.endOtp)) {
        booking.endOtpAttempts = (booking.endOtpAttempts || 0) + 1;
        await booking.save();
        res.status(400).json({
          error: "Invalid completion verification code. Please confirm with customer.",
          remainingAttempts: Math.max(0, MAX_OTP_ATTEMPTS - booking.endOtpAttempts),
        });
        return;
      }

      booking.status = "COMPLETED";
      booking.completedAt = new Date();
      booking.endOtpAttempts = 0;
      await booking.save();

      if (assignment) {
        assignment.status = "COMPLETED";
        assignment.statusHistory.push({
          status: "COMPLETED",
          changedBy: partnerUid,
          changedAt: new Date(),
          note: "Customer End OTP verified successfully. Job completed.",
        });
        await assignment.save();
      }

      await LocationSession.updateMany(
        { bookingId, partnerUid },
        { $set: { status: "STOPPED" } },
      ).catch(() => {});

      res.json({
        success: true,
        newStatus: "COMPLETED",
        completedAt: booking.completedAt.toISOString(),
      });
      return;
    }
  } catch (err) {
    res.status(500).json({ error: "Failed to verify OTP." });
  }
}

router.post("/jobs/:bookingId/verify-otp", requirePartnerAuth, handleVerifyOtp);
router.post("/bookings/:bookingId/verify-otp", requirePartnerAuth, handleVerifyOtp);

// POST /v1/partner/jobs/:bookingId/status — update job execution status
const statusUpdateSchema = z.object({
  status: z.enum(["EN_ROUTE", "ARRIVED", "IN_PROGRESS", "COMPLETED"]),
  note: z.string().optional(),
});

router.post("/jobs/:bookingId/status", requirePartnerAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = statusUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid status update.", details: parsed.error.flatten().fieldErrors });
    return;
  }

  try {
    await connectMongo();
    const bookingId = getParam(req, "bookingId");
    const partnerUid = req.user!.uid;
    const { status, note } = parsed.data;

    const assignment = await Assignment.findOne({
      bookingId,
      partnerUid,
      status: { $nin: ["REJECTED", "CANCELLED", "COMPLETED", "EXPIRED"] },
    });

    if (!assignment) {
      res.status(404).json({ error: "Active assignment not found." });
      return;
    }

    const booking = await Booking.findOne({ bookingId });
    if (!booking) {
      res.status(404).json({ error: "Booking not found." });
      return;
    }

    if (status === "IN_PROGRESS" && booking.startOtp) {
      res.status(400).json({ error: "Customer Start OTP verification is required to start service. Please call /verify-otp." });
      return;
    }
    if (status === "COMPLETED" && booking.endOtp) {
      res.status(400).json({ error: "Customer End OTP verification is required to complete service. Please call /verify-otp." });
      return;
    }

    assignment.status = status;
    assignment.statusHistory.push({
      status,
      changedBy: partnerUid,
      changedAt: new Date(),
      note: note ?? `Status transitioned to ${status}`,
    });
    await assignment.save();

    const bookingStatusMap: Record<string, string> = {
      EN_ROUTE: "PARTNER_EN_ROUTE",
      ARRIVED: "PARTNER_ARRIVED",
      IN_PROGRESS: "IN_PROGRESS",
      COMPLETED: "COMPLETED",
    };

    const newBookingStatus = bookingStatusMap[status] ?? status;
    await Booking.findOneAndUpdate(
      { bookingId },
      { $set: { status: newBookingStatus } },
    );

    if (status === "COMPLETED") {
      await LocationSession.updateMany(
        { bookingId, partnerUid },
        { $set: { status: "STOPPED" } },
      );
    }

    res.json({ data: { bookingId, status: newBookingStatus } });
  } catch (err) {
    res.status(500).json({ error: "Failed to update job status." });
  }
});

// POST /v1/partner/location — authorized live tracking update
const locationUpdateSchema = z.object({
  bookingId: z.string().min(1),
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
  accuracyMetres: z.number().min(0).max(1000).optional(),
  estimatedArrivalMinutes: z.number().min(0).max(180).optional(),
  bearingDegrees: z.number().min(0).max(360).optional(),
  speedKmph: z.number().min(0).max(150).optional(),
});

router.post("/location", requirePartnerAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = locationUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid location coordinates.", details: parsed.error.flatten().fieldErrors });
    return;
  }

  const { bookingId, latitude, longitude, accuracyMetres, estimatedArrivalMinutes, bearingDegrees, speedKmph } = parsed.data;
  const partnerUid = req.user!.uid;

  try {
    await connectMongo();

    const assignment = await Assignment.findOne({
      bookingId,
      partnerUid,
      status: { $in: ["ACCEPTED", "EN_ROUTE", "ARRIVED", "IN_PROGRESS"] },
    });

    if (!assignment) {
      res.status(403).json({ error: "Location tracking is only permitted during active assigned jobs." });
      return;
    }

    await LocationSession.findOneAndUpdate(
      { assignmentId: assignment.assignmentId },
      {
        assignmentId: assignment.assignmentId,
        bookingId,
        partnerUid,
        consentedAt: new Date(),
        expiresAt: new Date(Date.now() + 2 * 3600 * 1000), // 2 hr session
        status: "ACTIVE",
        latestLocation: {
          type: "Point",
          coordinates: [longitude, latitude],
          recordedAt: new Date(),
          accuracyMetres: accuracyMetres ?? 10,
        },
      },
      { upsert: true },
    );

    const updateFields: Record<string, any> = {
      "partnerLocation.latitude": latitude,
      "partnerLocation.longitude": longitude,
      "partnerLocation.updatedAt": new Date(),
    };
    if (bearingDegrees !== undefined) {
      updateFields["partnerLocation.bearing"] = bearingDegrees;
    }
    if (speedKmph !== undefined) {
      updateFields["partnerLocation.speedKmph"] = speedKmph;
    }
    if (estimatedArrivalMinutes !== undefined) {
      updateFields["estimatedArrivalMinutes"] = estimatedArrivalMinutes;
    }
    await Booking.findOneAndUpdate({ bookingId }, { $set: updateFields });

    res.json({ success: true, recordedAt: new Date().toISOString() });
  } catch (err) {
    res.status(500).json({ error: "Failed to update location." });
  }
});

// ─── Partner Service Duration Extension Request ───────────────────────────────

const partnerExtensionRequestSchema = z.object({
  durationMinutes: z.union([z.literal(15), z.literal(30), z.literal(45), z.literal(60)]),
  reason: z.string().max(250).optional(),
});

async function handlePartnerRequestExtension(req: AuthRequest, res: Response): Promise<void> {
  try {
    await connectMongo();
    const bookingId = getParam(req, "bookingId");
    const partnerUid = req.user!.uid;

    const parsed = partnerExtensionRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid extension parameters. durationMinutes must be 15, 30, 45, or 60.",
        details: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    const { durationMinutes, reason } = parsed.data;

    const assignment = await Assignment.findOne({
      bookingId,
      partnerUid,
      status: "IN_PROGRESS",
    });

    if (!assignment && req.user!.role !== "ADMIN") {
      res.status(403).json({ error: "Extensions can only be requested by the assigned partner during active service (IN_PROGRESS)." });
      return;
    }

    const booking = await Booking.findOne({ bookingId });
    if (!booking) {
      res.status(404).json({ error: "Booking not found." });
      return;
    }

    if (booking.status !== "IN_PROGRESS") {
      res.status(400).json({ error: `Cannot request extension when service status is "${booking.status}". Service must be IN_PROGRESS.` });
      return;
    }

    const newWindowEnd = addMinutesToTimeString(booking.scheduledWindowEnd, durationMinutes);

    const availability = await checkPartnerAvailability(
      partnerUid,
      booking.bookingId,
      booking.scheduledDate,
      newWindowEnd,
    );

    if (!availability.available) {
      res.status(409).json({
        error: availability.conflictReason || "You have a conflicting scheduled appointment and cannot extend this job.",
        code: "PARTNER_UNAVAILABLE",
      });
      return;
    }

    const { additionalPaise, serviceFeePaise, totalAdditionalPaise } = calculateExtensionPricing(
      booking,
      durationMinutes,
    );

    const oldWindowEnd = booking.scheduledWindowEnd;
    const extensionRecord = {
      extensionId: `EXT-${randomUUID().replace(/-/g, "").toUpperCase().slice(0, 10)}`,
      durationMinutes,
      additionalPaise,
      serviceFeePaise,
      totalAdditionalPaise,
      previousWindowEnd: oldWindowEnd,
      newWindowEnd,
      requestedBy: "PARTNER",
      status: "PENDING",
      reason: reason || "Partner requested additional time to complete tasks",
      paymentStatus: "PENDING",
      createdAt: new Date(),
    };

    (booking as any).extensions.push(extensionRecord);
    await booking.save();

    res.status(201).json({
      success: true,
      data: {
        bookingId: booking.bookingId,
        extension: extensionRecord,
        message: "Extension request submitted for customer confirmation.",
      },
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to request service extension." });
  }
}

router.post("/jobs/:bookingId/request-extension", requirePartnerAuth, handlePartnerRequestExtension);
router.post("/bookings/:bookingId/request-extension", requirePartnerAuth, handlePartnerRequestExtension);

// ─── Partner Availability Endpoints (ZA-PAR-003) ──────────────────────────────

const availabilityToggleSchema = z.object({
  isOnline: z.boolean(),
  reason: z.string().max(250).optional(),
});

// GET /v1/partner/availability — retrieve current partner online/duty status
router.get("/availability", requirePartnerAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const partnerUid = req.user!.uid;

    const partner = await PartnerProfile.findOne({ uid: partnerUid }).lean();
    if (!partner) {
      res.status(404).json({ error: "Partner profile not found." });
      return;
    }

    const activeJobsCount = await Assignment.countDocuments({
      partnerUid,
      status: { $in: ["OFFERED", "ASSIGNED", "ACCEPTED", "EN_ROUTE", "ARRIVED", "IN_PROGRESS"] },
    });

    res.json({
      data: {
        partnerUid: partner.uid,
        isOnline: (partner as any).isOnline ?? true,
        availabilityStatus: (partner as any).availabilityStatus ?? "ONLINE",
        lastOnlineAt: (partner as any).lastOnlineAt ?? (partner as any).updatedAt ?? new Date(),
        activeJobsCount,
      },
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch partner availability." });
  }
});

// POST /v1/partner/availability — toggle online/offline availability
router.post("/availability", requirePartnerAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const parsed = availabilityToggleSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid availability request.", details: parsed.error.flatten().fieldErrors });
      return;
    }

    await connectMongo();
    const partnerUid = req.user!.uid;
    const { isOnline, reason } = parsed.data;

    const partner = await PartnerProfile.findOne({ uid: partnerUid });
    if (!partner) {
      res.status(404).json({ error: "Partner profile not found." });
      return;
    }

    if (!isOnline) {
      const activeJob = await Assignment.findOne({
        partnerUid,
        status: "IN_PROGRESS",
      });

      if (activeJob) {
        res.status(409).json({
          error: "Cannot go offline while a service is actively in progress. Complete or reassign current job first.",
          code: "ACTIVE_SERVICE_IN_PROGRESS",
        });
        return;
      }
    }

    const nextStatus = isOnline ? "ONLINE" : "OFFLINE";
    (partner as any).isOnline = isOnline;
    (partner as any).availabilityStatus = nextStatus;
    if (isOnline) {
      (partner as any).lastOnlineAt = new Date();
    }
    await partner.save();

    res.json({
      data: {
        partnerUid: partner.uid,
        isOnline: (partner as any).isOnline,
        availabilityStatus: (partner as any).availabilityStatus,
        lastOnlineAt: (partner as any).lastOnlineAt,
        message: isOnline ? "Partner is now ONLINE and ready for dispatch." : "Partner is now OFFLINE.",
      },
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to update partner availability." });
  }
});

// ─── Partner Earnings & Payout Breakdown (ZA-PAR-004 / Master Spec §4.7) ──────

export interface PartnerJobEarnings {
  bookingId: string;
  serviceName: string;
  scheduledDate: string;
  completedAt: string | null;
  baseFarePaise: number;
  extensionsFarePaise: number;
  incentivesPaise: number;
  deductionsPaise: number;
  netEarningsPaise: number;
  status: "PAID" | "PENDING_PAYOUT";
}

export interface PartnerEarningsSummary {
  partnerUid: string;
  totalEarningsPaise: number;
  pendingPayoutPaise: number;
  completedJobsCount: number;
  incentivesTotalPaise: number;
  deductionsTotalPaise: number;
  weeklyBreakdown: Array<{
    weekLabel: string;
    jobsCount: number;
    earningsPaise: number;
  }>;
  recentJobs: PartnerJobEarnings[];
}

export function calculatePartnerJobEarnings(booking: any): PartnerJobEarnings {
  const serviceName = booking.items?.[0]?.serviceName || "Household Service";
  const baseSubtotal = Number(booking.subtotalPaise || 0);
  const baseFarePaise = Math.round(baseSubtotal * 0.8);

  let extensionsTotalPaise = 0;
  if (Array.isArray(booking.extensions)) {
    for (const ext of booking.extensions) {
      if (ext.status === "COMPLETED" || ext.status === "APPROVED") {
        extensionsTotalPaise += Number(ext.additionalPaise || 0);
      }
    }
  }
  const extensionsFarePaise = Math.round(extensionsTotalPaise * 0.8);
  const incentivesPaise = baseSubtotal >= 30000 ? 5000 : 0;
  const deductionsPaise = Math.round((baseFarePaise + extensionsFarePaise) * 0.01);
  const grossPayable = baseFarePaise + extensionsFarePaise + incentivesPaise;
  const netEarningsPaise = Math.max(0, grossPayable - deductionsPaise);

  const completedAt = booking.completedAt ? new Date(booking.completedAt).toISOString() : null;

  return {
    bookingId: booking.bookingId || "unknown",
    serviceName,
    scheduledDate: booking.scheduledDate || new Date().toISOString().split("T")[0]!,
    completedAt,
    baseFarePaise,
    extensionsFarePaise,
    incentivesPaise,
    deductionsPaise,
    netEarningsPaise,
    status: "PENDING_PAYOUT",
  };
}

export function computePartnerEarningsSummary(
  partnerUid: string,
  completedBookings: any[],
): PartnerEarningsSummary {
  let totalEarningsPaise = 0;
  let incentivesTotalPaise = 0;
  let deductionsTotalPaise = 0;
  const jobEarningsList: PartnerJobEarnings[] = [];
  const weeklyMap = new Map<string, { jobsCount: number; earningsPaise: number }>();

  for (const b of completedBookings) {
    const job = calculatePartnerJobEarnings(b);
    jobEarningsList.push(job);
    totalEarningsPaise += job.netEarningsPaise;
    incentivesTotalPaise += job.incentivesPaise;
    deductionsTotalPaise += job.deductionsPaise;

    const dateStr = job.scheduledDate;
    const weekLabel = dateStr.slice(0, 7);
    const current = weeklyMap.get(weekLabel) || { jobsCount: 0, earningsPaise: 0 };
    current.jobsCount += 1;
    current.earningsPaise += job.netEarningsPaise;
    weeklyMap.set(weekLabel, current);
  }

  const weeklyBreakdown = Array.from(weeklyMap.entries()).map(([weekLabel, val]) => ({
    weekLabel,
    jobsCount: val.jobsCount,
    earningsPaise: val.earningsPaise,
  }));

  return {
    partnerUid,
    totalEarningsPaise,
    pendingPayoutPaise: totalEarningsPaise,
    completedJobsCount: completedBookings.length,
    incentivesTotalPaise,
    deductionsTotalPaise,
    weeklyBreakdown,
    recentJobs: jobEarningsList.slice(0, 20),
  };
}

// GET /v1/partner/earnings — Specialist Earnings, History & Net Payout Summary (ZA-PAR-004)
router.get("/earnings", requirePartnerAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const partnerUid = req.user!.uid;

    const completedBookings = await Booking.find({
      "assignedPartner.partnerUid": partnerUid,
      status: "COMPLETED",
    })
      .sort({ updatedAt: -1 })
      .lean();

    const summary = computePartnerEarningsSummary(partnerUid, completedBookings);

    res.json({
      data: summary,
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to calculate partner earnings." });
  }
});

export default router;
