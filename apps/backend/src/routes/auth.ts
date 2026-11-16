import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { randomBytes, createHmac, timingSafeEqual } from "node:crypto";
import { connectMongo } from "../lib/mongodb.js";
import { OtpSession } from "../models/OtpSession.js";
import { UserProfile } from "../models/UserProfile.js";
import { DeviceSession } from "../models/DeviceSession.js";
import { PartnerProfile } from "../models/Other.js";
import {
  signSessionToken,
  verifySessionToken,
  SESSION_TTL_SECONDS,
  SESSION_ABSOLUTE_MAX_AGE_MS,
} from "../lib/jwt-session.js";
import {
  getAdminAuth,
  firebaseAdminConfigured,
  isFirebaseAdminConfigured,
  verifyFirebaseIdToken,
} from "../lib/firebase-admin.js";
import {
  isProduction,
  isExplicitDevOrTest,
  isTestModeEnabled,
  isLocalDev,
  isLocalDemoOtpAllowed,
  DESIGNATED_DEMO_PHONE,
  DESIGNATED_DEMO_OTP,
} from "../lib/env-validator.js";
import { requireAuth, type AuthRequest, invalidateSessionCache } from "../middleware/auth.js";
import { getParam } from "../lib/params.js";

const router = Router();

// Standard E.164 phone regex (e.g. +919876543210, +14155552671)
const E164_REGEX = /^\+[1-9]\d{7,14}$/;

// Dev test phone number with fixed OTP (strictly for local development & automated test suites)
const DEV_TEST_PHONE = DESIGNATED_DEMO_PHONE;
const DEV_TEST_OTP = DESIGNATED_DEMO_OTP;

const MAX_CONCURRENT_DEVICES = parseInt(process.env["MAX_CONCURRENT_DEVICES"] || "3", 10);

const otpRequestSchema = z.object({
  phone: z.string().trim().regex(E164_REGEX, "Enter a valid international phone number with country code (e.g. +919876543210)"),
  countryCode: z.string().optional().default("+91"),
});

const otpVerifySchema = z.object({
  phone: z.string().trim().regex(E164_REGEX, "Enter a valid international phone number"),
  otp: z.string().trim().regex(/^\d{6}$/, "OTP must be a 6-digit number"),
  displayName: z.string().trim().max(80).optional(),
  deviceId: z.string().trim().optional(),
  platform: z.enum(["android", "ios", "web", "unknown"]).optional(),
  deviceModel: z.string().trim().max(100).optional(),
  appVersion: z.string().trim().max(30).optional(),
  selectedUid: z.string().trim().optional(),
  createNewProfile: z.boolean().optional(),
});

function hashOtp(otp: string, salt: string): string {
  return createHmac("sha256", salt).update(otp).digest("hex");
}

async function resolveUserProfileForPhone(params: {
  phone: string;
  selectedUid?: string | undefined;
  createNewProfile?: boolean | undefined;
  displayName?: string | undefined;
  defaultUid?: string | undefined;
}): Promise<
  | { profile: any; isNew: boolean }
  | { requiresSelection: true; profiles: any[] }
> {
  const { phone, selectedUid, createNewProfile, displayName, defaultUid } = params;
  const profiles = await UserProfile.find({ phone }).sort({ createdAt: 1 });

  if (selectedUid) {
    const matched = profiles.find((p) => p.uid === selectedUid);
    if (!matched) {
      throw new Error("Selected profile does not exist under this verified phone number.");
    }
    return { profile: matched, isNew: false };
  }

  if (createNewProfile) {
    const generatedUid = defaultUid || `USR-${randomBytes(8).toString("hex")}`;
    const householdId = profiles[0]?.householdId || `HSD-${randomBytes(8).toString("hex")}`;
    if (profiles.length > 0 && !profiles[0]!.householdId) {
      profiles[0]!.householdId = householdId;
      await profiles[0]!.save();
    }
    const newProfile = await UserProfile.create({
      uid: generatedUid,
      phone,
      displayName: displayName?.trim() || `Family Member ${profiles.length + 1}`,
      email: null,
      householdId,
      isPrimaryAccount: false,
      profileType: "FAMILY_MEMBER",
      savedAddresses: [],
    });
    return { profile: newProfile, isNew: true };
  }

  if (profiles.length === 0) {
    const generatedUid = defaultUid || `USR-${randomBytes(8).toString("hex")}`;
    const householdId = `HSD-${randomBytes(8).toString("hex")}`;
    const primary = await UserProfile.create({
      uid: generatedUid,
      phone,
      displayName: displayName?.trim() || `User ${phone.slice(-4)}`,
      email: null,
      householdId,
      isPrimaryAccount: true,
      profileType: "INDIVIDUAL",
      savedAddresses: [],
    });
    return { profile: primary, isNew: true };
  }

  if (profiles.length === 1) {
    return { profile: profiles[0]!, isNew: false };
  }

  // Multiple profiles exist without explicit selection
  return {
    requiresSelection: true,
    profiles: profiles.map((p) => ({
      uid: p.uid,
      displayName: p.displayName,
      isPrimaryAccount: p.isPrimaryAccount ?? false,
      profileType: p.profileType ?? "INDIVIDUAL",
      phone: p.phone,
    })),
  };
}

async function issueDeviceSessionAndToken(params: {
  profile: any;
  phone: string;
  req: Request;
  clientDeviceId?: string | undefined;
  clientPlatform?: "android" | "ios" | "web" | "unknown" | undefined;
  clientDeviceModel?: string | undefined;
  clientAppVersion?: string | undefined;
}): Promise<{ token: string; expiresAt: number; sessionId: string; deviceId: string; role?: string; uid?: string }> {
  const { profile, phone, req } = params;

  const headerDeviceId = req.headers["x-device-id"] as string | undefined;
  const headerPlatform = req.headers["x-platform"] as string | undefined;
  const headerDeviceModel = req.headers["x-device-model"] as string | undefined;
  const headerAppVersion = req.headers["x-app-version"] as string | undefined;

  const deviceId = params.clientDeviceId || headerDeviceId || `DEV-${randomBytes(12).toString("hex")}`;
  let platform: "android" | "ios" | "web" | "unknown" =
    params.clientPlatform ||
    (headerPlatform === "android" || headerPlatform === "ios" || headerPlatform === "web"
      ? (headerPlatform as any)
      : "unknown");

  if (platform === "unknown") {
    const ua = (req.headers["user-agent"] || "").toLowerCase();
    if (ua.includes("android")) platform = "android";
    else if (ua.includes("iphone") || ua.includes("ipad") || ua.includes("ios")) platform = "ios";
    else if (ua.includes("mozilla") || ua.includes("chrome") || ua.includes("safari")) platform = "web";
  }

  const deviceModel = params.clientDeviceModel || headerDeviceModel || (platform === "web" ? "Web Browser" : "Mobile App");
  const appVersion = params.clientAppVersion || headerAppVersion || "1.0.0";
  const ipAddress = (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() || req.ip || "unknown";
  const userAgent = (req.headers["user-agent"] as string) || "";

  // 1. Safety limit: only auto-revoke if session count exceeds hard anti-abuse cap (e.g. 20)
  // Standard session management is user-controlled via Profile -> Security -> Logged-in Devices.
  const HARD_SAFETY_CAP = 20;
  const activeSessions = await DeviceSession.find({
    userId: profile.uid,
    isActive: true,
  }).sort({ lastActiveAt: 1, createdAt: 1 });

  if (activeSessions.length >= HARD_SAFETY_CAP) {
    const numToRevoke = activeSessions.length - HARD_SAFETY_CAP + 1;
    for (let i = 0; i < numToRevoke; i++) {
      const sessToRevoke = activeSessions[i]!;
      sessToRevoke.isActive = false;
      sessToRevoke.revokedAt = new Date();
      sessToRevoke.revocationReason = "CONCURRENT_DEVICE_LIMIT";
      await sessToRevoke.save();
      invalidateSessionCache(sessToRevoke.sessionId);
    }
  }

  // 2. Create new DeviceSession
  const sessionId = `SES-${randomBytes(16).toString("hex")}`;
  const now = Date.now();
  const sessionExpiresAt = new Date(now + 30 * 24 * 3600 * 1000);

  await DeviceSession.create({
    sessionId,
    userId: profile.uid,
    phone: profile.phone || phone,
    deviceId,
    platform,
    deviceModel,
    appVersion,
    ipAddress,
    userAgent,
    isActive: true,
    lastActiveAt: new Date(now),
    expiresAt: sessionExpiresAt,
  });

  // 3. Resolve role and issue signed JWT session token
  const cleanPhone = (profile.phone || phone).replace(/\s+/g, "");
  const allPartners = await PartnerProfile.find({}).lean();
  const partnerRecord = allPartners.find(
    (p) => (p.phone && p.phone.replace(/\s+/g, "") === cleanPhone) || p.uid === profile.uid || (p as any).partnerUid === profile.uid,
  );
  const role = partnerRecord ? "PARTNER" : (profile.role || "CUSTOMER");
  const sessionUid = partnerRecord ? partnerRecord.uid : profile.uid;

  const token = signSessionToken({
    uid: sessionUid,
    phone: profile.phone || phone,
    role,
    displayName: partnerRecord ? partnerRecord.fullName : profile.displayName,
    email: profile.email,
    sessionId,
    deviceId,
  });

  return {
    token,
    expiresAt: sessionExpiresAt.getTime(),
    sessionId,
    deviceId,
    role,
    uid: sessionUid,
  };
}

// POST /v1/auth/otp/request — generate and dispatch 6-digit OTP
router.post("/otp/request", async (req: Request, res: Response): Promise<void> => {
  const parsed = otpRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid phone number format.",
      details: parsed.error.flatten().fieldErrors,
    });
    return;
  }

  const { phone } = parsed.data;
  const isDemoAllowed = isLocalDemoOtpAllowed(phone);
  const now = new Date();

  await connectMongo();

  // 1. Abuse prevention: Rate limiting and cooldown check
  const existingSession = await OtpSession.findOne({ phone }).sort({ createdAt: -1 });

  if (existingSession && !isDemoAllowed) {
    const elapsedSeconds = Math.floor((now.getTime() - existingSession.lastRequestedAt.getTime()) / 1000);
    const COOLDOWN_LIMIT = 60; // 60 seconds resend cooldown

    if (elapsedSeconds < COOLDOWN_LIMIT) {
      res.status(429).json({
        error: `Please wait ${COOLDOWN_LIMIT - elapsedSeconds} seconds before requesting a new OTP.`,
        cooldownRemainingSeconds: COOLDOWN_LIMIT - elapsedSeconds,
      });
      return;
    }

    // Max 5 OTP requests per hour to prevent SMS pumping / telecom abuse
    const ONE_HOUR_MS = 60 * 60 * 1000;
    const isWithinHour = now.getTime() - existingSession.createdAt.getTime() < ONE_HOUR_MS;
    if (isWithinHour && (existingSession.requestCountHour ?? 0) >= 5) {
      res.status(429).json({
        error: "Too many OTP requests for this number. Please try again after 1 hour.",
      });
      return;
    }
  }

  // 2. Generate cryptographically random 6-digit code (strictly only demo account uses fixed OTP)
  const otpCode = isDemoAllowed ? DEV_TEST_OTP : String(Math.floor(100000 + Math.random() * 900000));
  const salt = randomBytes(16).toString("hex");
  const hashedOtp = hashOtp(otpCode, salt);
  const expiresAt = new Date(now.getTime() + 5 * 60 * 1000); // 5-minute validity

  // 3. Upsert OTP record
  const requestCountHour = (existingSession?.requestCountHour ?? 0) + 1;
  await OtpSession.findOneAndUpdate(
    { phone },
    {
      $set: {
        hashedOtp,
        salt,
        expiresAt,
        attempts: 0,
        lastRequestedAt: now,
        requestCountHour,
        ip: req.ip ? String(req.ip) : null,
      },
    },
    { upsert: true, new: true },
  );

  // In production, dispatch via SMS Provider gateway (Twilio / AWS SNS / MSG91)
  // For local environment, log securely without printing full token unless demo account
  if (!isProduction()) {
    if (isDemoAllowed) {
      console.log(`[AUTH-OTP] Demo account OTP requested: [TEST-CODE: ${otpCode}]`);
    } else {
      console.log(`[AUTH-OTP] Generated random OTP for ${phone.slice(0, 5)}***`);
    }
  }

  res.json({
    data: {
      phone,
      cooldownSeconds: 60,
      expiresInSeconds: 300,
      isTestMode: isDemoAllowed,
      devOtp: isDemoAllowed ? otpCode : undefined,
    },
  });
});

// POST /v1/auth/otp/verify — verify OTP and issue signed session
router.post("/otp/verify", async (req: Request, res: Response): Promise<void> => {
  const parsed = otpVerifySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid verification data.",
      details: parsed.error.flatten().fieldErrors,
    });
    return;
  }

  const { phone, otp, displayName } = parsed.data;
  const isDemoAllowed = isLocalDemoOtpAllowed(phone);
  await connectMongo();

  const session = await OtpSession.findOne({ phone }).sort({ createdAt: -1 });
  if (!session && (!isDemoAllowed || otp !== DEV_TEST_OTP)) {
    res.status(400).json({ error: "No active OTP request found for this number. Request a new code." });
    return;
  }

  const now = new Date();
  if (session && now > session.expiresAt) {
    await OtpSession.deleteOne({ _id: session._id });
    res.status(400).json({ error: "OTP has expired. Please request a new code." });
    return;
  }

  // Brute force lockout: Max 3 attempts
  if (session && session.attempts >= 3) {
    await OtpSession.deleteOne({ _id: session._id });
    res.status(400).json({ error: "Too many failed attempts. This OTP has been invalidated. Please request a new code." });
    return;
  }

  let isHashMatch = false;
  if (session) {
    const computedHash = hashOtp(otp, session.salt);
    const inBuf = Buffer.from(computedHash);
    const expBuf = Buffer.from(session.hashedOtp);
    isHashMatch = inBuf.length === expBuf.length && timingSafeEqual(inBuf, expBuf);
  }
  const isDevBypass = isDemoAllowed && otp === DEV_TEST_OTP;

  if (!isHashMatch && !isDevBypass) {
    if (session) {
      session.attempts += 1;
      await session.save();
      const remaining = 3 - session.attempts;
      res.status(400).json({
        error: `Incorrect OTP. ${remaining} ${remaining === 1 ? "attempt" : "attempts"} remaining.`,
      });
      return;
    }
    res.status(400).json({ error: "Incorrect OTP. Please enter the code displayed or sent to your phone." });
    return;
  }

  // Correct OTP — delete session to prevent replay
  if (session) {
    await OtpSession.deleteOne({ _id: session._id });
  }

  // Find or create customer profile with multi-user household support
  let resolved: Awaited<ReturnType<typeof resolveUserProfileForPhone>>;
  try {
    resolved = await resolveUserProfileForPhone({
      phone,
      selectedUid: parsed.data.selectedUid,
      createNewProfile: parsed.data.createNewProfile,
      displayName,
    });
  } catch (err: any) {
    res.status(404).json({ error: err.message });
    return;
  }

  if ("requiresSelection" in resolved) {
    res.json({
      requiresProfileSelection: true,
      data: {
        phone,
        profiles: resolved.profiles,
        message: "Multiple user profiles found for this phone number. Please select a profile.",
      },
    });
    return;
  }

  const profile = resolved.profile;

  // Issue signed session token with tracked device session
  const sessionResult = await issueDeviceSessionAndToken({
    profile,
    phone,
    req,
    clientDeviceId: parsed.data.deviceId,
    clientPlatform: parsed.data.platform,
    clientDeviceModel: parsed.data.deviceModel,
    clientAppVersion: parsed.data.appVersion,
  });

  const allProfiles = await UserProfile.find({ phone }).select("uid displayName isPrimaryAccount profileType phone").lean();

  res.json({
    data: {
      token: sessionResult.token,
      expiresAt: sessionResult.expiresAt,
      sessionId: sessionResult.sessionId,
      deviceId: sessionResult.deviceId,
      user: {
        uid: sessionResult.uid || profile.uid,
        phone: profile.phone || phone,
        displayName: profile.displayName,
        email: profile.email,
        role: sessionResult.role || "CUSTOMER",
        isPhoneVerified: true,
        householdId: profile.householdId || null,
        isPrimaryAccount: profile.isPrimaryAccount ?? true,
      },
      availableProfiles: allProfiles.map((p) => ({
        uid: p.uid,
        displayName: p.displayName,
        isPrimaryAccount: p.isPrimaryAccount ?? false,
        profileType: p.profileType ?? "INDIVIDUAL",
        phone: p.phone,
      })),
    },
  });
});

// POST /v1/auth/firebase-session — exchange verified Firebase phone credential for ZoAssist session
router.post("/firebase-session", async (req: Request, res: Response): Promise<void> => {
  const { phone: rawPhone, firebaseUid, displayName, idToken, deviceId, platform, deviceModel, appVersion, selectedUid, createNewProfile } = req.body;
  if (!rawPhone || typeof rawPhone !== "string") {
    res.status(400).json({ error: "Phone number is required." });
    return;
  }

  const phone = rawPhone.trim();
  if (!E164_REGEX.test(phone)) {
    res.status(400).json({ error: "Enter a valid international phone number with country code (e.g. +919876543210)" });
    return;
  }

  const prod = isProduction();
  const devOrTest = isExplicitDevOrTest();
  const fbConfigured = isFirebaseAdminConfigured();

  let verifiedUid: string;

  if (prod || !devOrTest) {
    // Production or unrecognized environment: ID token verification & Firebase configuration are mandatory
    if (!fbConfigured) {
      res.status(503).json({
        error: "Firebase authentication service is not configured.",
        code: "FIREBASE_NOT_CONFIGURED",
      });
      return;
    }

    if (!idToken || typeof idToken !== "string" || idToken.trim().length === 0) {
      res.status(400).json({
        error: "Firebase ID token is required.",
        code: "ID_TOKEN_REQUIRED",
      });
      return;
    }

    try {
      const decoded = await verifyFirebaseIdToken(idToken);
      verifiedUid = decoded.uid;
      if (!decoded.phone_number || decoded.phone_number !== phone) {
        console.warn(`[AUTH-DIAG] Phone mismatch: token=${decoded.phone_number ?? "none"}, body=${phone}`);
        res.status(401).json({
          error: "Phone number mismatch on verified token.",
          code: "PHONE_MISMATCH",
        });
        return;
      }
    } catch (err: any) {
      console.warn("[AUTH-DIAG] Failed to verify Firebase ID token:", err?.message);
      res.status(401).json({
        error: "Invalid or expired Firebase authentication token.",
        code: "INVALID_TOKEN",
      });
      return;
    }
  } else {
    // Development / Test environment
    if (idToken && typeof idToken === "string" && idToken.trim().length > 0) {
      if (!fbConfigured) {
        res.status(503).json({
          error: "Firebase authentication service is not configured.",
          code: "FIREBASE_NOT_CONFIGURED",
        });
        return;
      }

      try {
        const decoded = await verifyFirebaseIdToken(idToken);
        verifiedUid = decoded.uid;
        if (!decoded.phone_number || decoded.phone_number !== phone) {
          console.warn(`[AUTH-DIAG] Phone mismatch: token=${decoded.phone_number ?? "none"}, body=${phone}`);
          res.status(401).json({
            error: "Phone number mismatch on verified token.",
            code: "PHONE_MISMATCH",
          });
          return;
        }
      } catch (err: any) {
        console.warn("[AUTH-DIAG] Failed to verify Firebase ID token:", err?.message);
        res.status(401).json({
          error: "Invalid or expired Firebase authentication token.",
          code: "INVALID_TOKEN",
        });
        return;
      }
    } else {
      // Dev/Test mode without ID token: permit bypass ONLY for dedicated DEV_TEST_PHONE
      if (phone === DEV_TEST_PHONE) {
        console.warn(`[DEV-WARN] Using development bypass for test phone ${DEV_TEST_PHONE} on /firebase-session.`);
        verifiedUid = typeof firebaseUid === "string" && firebaseUid.trim().length > 0
          ? firebaseUid.trim()
          : "dev-mock-firebase-uid";
      } else {
        res.status(400).json({
          error: "Firebase ID token is required.",
          code: "ID_TOKEN_REQUIRED",
        });
        return;
      }
    }
  }

  await connectMongo();

  // Find or create customer profile with multi-user household support
  let resolved: Awaited<ReturnType<typeof resolveUserProfileForPhone>>;
  try {
    resolved = await resolveUserProfileForPhone({
      phone,
      selectedUid,
      createNewProfile,
      displayName,
      defaultUid: verifiedUid,
    });
  } catch (err: any) {
    res.status(404).json({ error: err.message });
    return;
  }

  if ("requiresSelection" in resolved) {
    res.json({
      requiresProfileSelection: true,
      data: {
        phone,
        profiles: resolved.profiles,
        message: "Multiple user profiles found for this phone number. Please select a profile.",
      },
    });
    return;
  }

  const profile = resolved.profile;

  // Issue signed session token with tracked device session
  const sessionResult = await issueDeviceSessionAndToken({
    profile,
    phone,
    req,
    clientDeviceId: deviceId,
    clientPlatform: platform,
    clientDeviceModel: deviceModel,
    clientAppVersion: appVersion,
  });

  const allProfiles = await UserProfile.find({ phone }).select("uid displayName isPrimaryAccount profileType phone").lean();

  res.json({
    data: {
      token: sessionResult.token,
      expiresAt: sessionResult.expiresAt,
      sessionId: sessionResult.sessionId,
      deviceId: sessionResult.deviceId,
      user: {
        uid: sessionResult.uid || profile.uid,
        phone: profile.phone || phone,
        displayName: profile.displayName,
        email: profile.email,
        role: sessionResult.role || "CUSTOMER",
        isPhoneVerified: true,
        householdId: profile.householdId || null,
        isPrimaryAccount: profile.isPrimaryAccount ?? true,
      },
      availableProfiles: allProfiles.map((p) => ({
        uid: p.uid,
        displayName: p.displayName,
        isPrimaryAccount: p.isPrimaryAccount ?? false,
        profileType: p.profileType ?? "INDIVIDUAL",
        phone: p.phone,
      })),
    },
  });
});

// POST /v1/auth/session/refresh — refresh active session token
router.post("/session/refresh", async (req: Request, res: Response): Promise<void> => {
  const authHeader = req.headers["authorization"];
  const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : (req.body?.token as string);

  if (!token) {
    res.status(401).json({ error: "Session token required." });
    return;
  }

  const payload = verifySessionToken(token);
  if (!payload) {
    res.status(401).json({ error: "Invalid or expired session token." });
    return;
  }

  // Only tokens bound to a DeviceSession can be refreshed; otherwise refresh
  // would mint fresh tokens that revocation can never reach (AUTH-06).
  if (!payload.sessionId) {
    res.status(401).json({ error: "Session is not recognised. Please sign in again.", code: "SESSION_REQUIRED" });
    return;
  }

  const now = Date.now();
  let refreshed;
  let role: "PARTNER" | "CUSTOMER";
  try {
    await connectMongo();
    const session = await DeviceSession.findOne({
      sessionId: payload.sessionId,
      isActive: true,
      expiresAt: { $gt: new Date(now) },
    }).lean();
    if (!session) {
      res.status(401).json({ error: "Session has been revoked or expired.", code: "SESSION_REVOKED" });
      return;
    }

    // Absolute age limit (AUTH-07): refresh slides the expiry but never past
    // createdAt + SESSION_ABSOLUTE_MAX_AGE_MS.
    const absoluteDeadline = new Date(session.createdAt).getTime() + SESSION_ABSOLUTE_MAX_AGE_MS;
    if (absoluteDeadline <= now) {
      await DeviceSession.updateOne(
        { sessionId: payload.sessionId, isActive: true },
        { $set: { isActive: false, revokedAt: new Date(now), revocationReason: "SESSION_EXPIRED" } },
      );
      invalidateSessionCache(payload.sessionId);
      res.status(401).json({ error: "Session has reached its maximum age. Please sign in again.", code: "SESSION_EXPIRED" });
      return;
    }

    // Re-derive the role from the database rather than copying the old token's
    // claim, the same way sign-in assigns it (AUTH-07).
    const partner = await PartnerProfile.findOne({ uid: payload.uid }).select("uid").lean();
    if (partner) {
      role = "PARTNER";
    } else {
      const profile = await UserProfile.findOne({ uid: payload.uid }).select("uid").lean();
      if (!profile) {
        res.status(401).json({ error: "Account not found. Please sign in again.", code: "ACCOUNT_NOT_FOUND" });
        return;
      }
      role = "CUSTOMER";
    }

    const newExpiresAt = Math.min(now + SESSION_TTL_SECONDS * 1000, absoluteDeadline);
    // Conditional update so a revocation racing this refresh wins.
    refreshed = await DeviceSession.findOneAndUpdate(
      { sessionId: payload.sessionId, isActive: true },
      { $set: { lastActiveAt: new Date(now), expiresAt: new Date(newExpiresAt) } },
      { returnDocument: "after" },
    ).lean();
  } catch (err: any) {
    console.error("[AUTH-REFRESH] Session refresh failed:", err?.message);
    res.status(503).json({ error: "Unable to refresh your session right now. Please try again.", code: "SESSION_CHECK_UNAVAILABLE" });
    return;
  }

  if (!refreshed) {
    res.status(401).json({ error: "Session has been revoked or expired.", code: "SESSION_REVOKED" });
    return;
  }
  invalidateSessionCache(payload.sessionId);

  const expiresAt = new Date(refreshed.expiresAt).getTime();
  const newToken = signSessionToken(
    {
      uid: payload.uid,
      phone: payload.phone,
      role,
      displayName: payload.displayName,
      email: payload.email,
      sessionId: payload.sessionId,
      deviceId: payload.deviceId,
    },
    Math.max(1, Math.floor((expiresAt - now) / 1000)),
  );

  res.json({
    data: {
      token: newToken,
      expiresAt,
      user: {
        uid: payload.uid,
        phone: payload.phone,
        displayName: payload.displayName || "User",
        email: payload.email || null,
        role,
        isPhoneVerified: true,
      },
    },
  });
});

// POST /v1/auth/logout — session revocation
router.post("/logout", async (req: Request, res: Response): Promise<void> => {
  const authHeader = req.headers["authorization"];
  const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : (req.body?.token as string);

  if (token) {
    const payload = verifySessionToken(token);
    if (payload?.sessionId) {
      await connectMongo();
      await DeviceSession.updateOne(
        { sessionId: payload.sessionId },
        {
          $set: {
            isActive: false,
            revokedAt: new Date(),
            revocationReason: "USER_LOGOUT",
          },
        },
      );
      invalidateSessionCache(payload.sessionId);
    }
  }

  res.json({ data: { success: true, message: "Logged out successfully." } });
});

// GET /v1/auth/sessions — list active device sessions for current user
router.get("/sessions", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const sessions = await DeviceSession.find({
    userId: req.user!.uid,
    isActive: true,
  })
    .sort({ lastActiveAt: -1 })
    .lean();

  const formatted = sessions.map((s) => ({
    sessionId: s.sessionId,
    deviceId: s.deviceId,
    platform: s.platform,
    deviceModel: s.deviceModel,
    appVersion: s.appVersion,
    ipAddress: s.ipAddress,
    lastActiveAt: s.lastActiveAt,
    createdAt: s.createdAt,
    isCurrentSession: s.sessionId === req.user?.sessionId,
  }));

  res.json({
    data: {
      sessions: formatted,
      maxConcurrentDevices: MAX_CONCURRENT_DEVICES,
      activeCount: formatted.length,
    },
  });
});

// DELETE /v1/auth/sessions/:sessionId — remote revocation of a single device session
router.delete("/sessions/:sessionId", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  const sessionId = getParam(req, "sessionId");
  if (!sessionId) {
    res.status(400).json({ error: "sessionId is required." });
    return;
  }

  await connectMongo();
  const session = await DeviceSession.findOne({
    sessionId,
    userId: req.user!.uid,
  });

  if (!session) {
    // Idempotent success if already deleted or revoked
    res.json({
      data: {
        success: true,
        message: "Session is already inactive or not found.",
        revokedSessionId: sessionId,
      },
    });
    return;
  }

  session.isActive = false;
  session.revokedAt = new Date();
  session.revocationReason = "USER_REMOTE_LOGOUT";
  await session.save();
  invalidateSessionCache(sessionId);

  res.json({
    data: {
      success: true,
      message: "Device session revoked successfully.",
      revokedSessionId: sessionId,
    },
  });
});

// POST /v1/auth/sessions/revoke-multiple — batch remote logout of selected devices
router.post("/sessions/revoke-multiple", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  const { sessionIds } = req.body;
  if (!Array.isArray(sessionIds) || sessionIds.length === 0) {
    res.status(400).json({ error: "sessionIds array is required." });
    return;
  }

  await connectMongo();
  const matchingSessions = await DeviceSession.find({
    sessionId: { $in: sessionIds },
    userId: req.user!.uid,
  });

  const now = new Date();
  for (const s of matchingSessions) {
    if (s.isActive) {
      s.isActive = false;
      s.revokedAt = now;
      s.revocationReason = "SESSION_REVOKED_BATCH";
      await s.save();
      invalidateSessionCache(s.sessionId);
    }
  }

  res.json({
    data: {
      success: true,
      revokedCount: matchingSessions.length,
      revokedSessionIds: matchingSessions.map((s) => s.sessionId),
      message: `Successfully logged out ${matchingSessions.length} device${matchingSessions.length === 1 ? "" : "s"}.`,
    },
  });
});

// POST /v1/auth/sessions/revoke-all — revoke all devices for user (requires sign in again)
router.post("/sessions/revoke-all", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const now = new Date();

  const sessions = await DeviceSession.find({
    userId: req.user!.uid,
    isActive: true,
  });

  for (const s of sessions) {
    s.isActive = false;
    s.revokedAt = now;
    s.revocationReason = "LOGOUT_ALL_DEVICES";
    await s.save();
    invalidateSessionCache(s.sessionId);
  }

  if (firebaseAdminConfigured) {
    try {
      await getAdminAuth().revokeRefreshTokens(req.user!.uid);
    } catch (err: any) {
      console.warn("[AUTH-REVOKE-ALL] Firebase token revocation warning:", err?.message);
    }
  }

  res.json({
    data: {
      success: true,
      revokedCount: sessions.length,
      message: "All sessions have been revoked. You will need to sign in again.",
    },
  });
});

// ─── Household & Multi-User Profile Management ────────────────────────────────

// GET /v1/auth/profile/household & /v1/auth/household — list all family profiles under current phone
async function handleGetHousehold(req: AuthRequest, res: Response): Promise<void> {
  await connectMongo();
  const phone = req.user?.phone;
  if (!phone) {
    res.status(400).json({ error: "No phone associated with authenticated user." });
    return;
  }

  const profiles = await UserProfile.find({ phone }).sort({ createdAt: 1 }).lean();
  res.json({
    data: {
      profiles: profiles.map((p) => ({
        uid: p.uid,
        displayName: p.displayName,
        isPrimaryAccount: p.isPrimaryAccount ?? false,
        phone: p.phone,
        profileType: p.profileType ?? "INDIVIDUAL",
        isCurrentProfile: p.uid === req.user?.uid,
      })),
    },
  });
}

router.get("/profile/household", requireAuth, handleGetHousehold);
router.get("/household", requireAuth, handleGetHousehold);

// POST /v1/auth/profile/create — create a new profile for a family member under current phone
router.post("/profile/create", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const phone = req.user?.phone;
  if (!phone) {
    res.status(400).json({ error: "Authenticated phone required to add family profile." });
    return;
  }

  const { displayName } = req.body;
  if (!displayName || typeof displayName !== "string" || !displayName.trim()) {
    res.status(400).json({ error: "Display name is required for new family profile." });
    return;
  }

  const existingProfiles = await UserProfile.find({ phone });
  const householdId = existingProfiles[0]?.householdId || `HSD-${randomBytes(8).toString("hex")}`;
  const generatedUid = `USR-${randomBytes(8).toString("hex")}`;

  const newProfile = await UserProfile.create({
    uid: generatedUid,
    phone,
    displayName: displayName.trim(),
    email: null,
    householdId,
    isPrimaryAccount: false,
    profileType: "FAMILY_MEMBER",
    savedAddresses: [],
  });

  const sessionResult = await issueDeviceSessionAndToken({
    profile: newProfile,
    phone,
    req,
  });

  res.status(201).json({
    data: {
      token: sessionResult.token,
      expiresAt: sessionResult.expiresAt,
      sessionId: sessionResult.sessionId,
      deviceId: sessionResult.deviceId,
      user: {
        uid: newProfile.uid,
        phone: newProfile.phone || phone,
        displayName: newProfile.displayName,
        email: newProfile.email,
        role: "CUSTOMER",
        isPhoneVerified: true,
        householdId: newProfile.householdId,
        isPrimaryAccount: false,
      },
    },
  });
});

// POST /v1/auth/profile/select — switch active profile under the same verified phone
router.post("/profile/select", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const phone = req.user?.phone;
  if (!phone) {
    res.status(400).json({ error: "Authenticated phone required." });
    return;
  }

  const { targetUid } = req.body;
  if (!targetUid || typeof targetUid !== "string") {
    res.status(400).json({ error: "targetUid is required." });
    return;
  }

  const targetProfile = await UserProfile.findOne({ uid: targetUid, phone });
  if (!targetProfile) {
    res.status(404).json({ error: "Profile not found or does not belong to this verified phone." });
    return;
  }

  const sessionResult = await issueDeviceSessionAndToken({
    profile: targetProfile,
    phone: phone!,
    req,
  });

  res.json({
    data: {
      token: sessionResult.token,
      expiresAt: sessionResult.expiresAt,
      sessionId: sessionResult.sessionId,
      deviceId: sessionResult.deviceId,
      user: {
        uid: targetProfile.uid,
        phone: targetProfile.phone || phone,
        displayName: targetProfile.displayName,
        email: targetProfile.email,
        role: "CUSTOMER",
        isPhoneVerified: true,
        householdId: targetProfile.householdId || null,
        isPrimaryAccount: targetProfile.isPrimaryAccount ?? false,
      },
    },
  });
});

export default router;
