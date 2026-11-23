import { Router, type Response } from "express";
import { calculatePartnerJobEarnings, loadPartnerEarningsSummary } from "../services/partner-earnings.js";
import { timingSafeEqual, randomUUID, randomBytes } from "node:crypto";
import { z } from "zod";
import { connectMongo } from "../lib/mongodb.js";
import { Booking } from "../models/Booking.js";
import { Assignment } from "../models/Assignment.js";
import { PartnerProfile, LocationSession, PartnerLocationBreadcrumb } from "../models/Other.js";
import { calculateDistanceKm } from "../services/buffer-rules.js";
import { PartnerKyc } from "../models/PartnerKyc.js";
import {
  maskAccountNumber,
  encryptBankAccount,
  hasBankAccount,
  maskedOf,
} from "../lib/bank-crypto.js";
import { PartnerPayout } from "../models/Payout.js";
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
import {
  isProduction,
  isTestModeEnabled,
  isLocalDev,
  isLocalDemoPartnerOtpAllowed,
  isLocalDemoPartnerLoginAllowed,
  DESIGNATED_DEMO_OTP,
  DESIGNATED_DEMO_PARTNER_PHONE,
} from "../lib/env-validator.js";
import { requireAuth, requireRole, requirePartnerAuth, type AuthRequest } from "../middleware/auth.js";
import { getParam } from "../lib/params.js";
import { addMinutesToTimeString, calculateExtensionPricing, checkPartnerAvailability } from "./bookings.js";
import { reassignBooking, sweepExpiredOffers } from "../services/partner-assignment.js";
import { partnerReviewStats } from "../services/partner-metrics.js";
import { dispatchLifecycleNotification } from "../lib/notification-service.js";
import {
  getWorkerSchedule,
  updateWorkerSchedule,
  addDateOverride,
  removeDateOverride,
  getPartnerReservations,
} from "../services/worker-slots.js";
import { SocietyPass } from "../models/SocietyPass.js";
import {
  createOrUpdateSocietyPass,
  clearGatePass,
  formatPassForWorker,
} from "../services/society-pass.js";
import { generateInvoiceForBooking } from "../services/invoice.js";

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

    // Cryptographically random 6-digit code; partners never get a static code (AUTH-05),
    // except the seeded local DEMO worker (gated in isLocalDemoPartnerOtpAllowed). Even then the
    // challenge is stored, expiring, attempt-limited and single-use like any other.
    const demoLogin = isLocalDemoPartnerOtpAllowed(cleanPhone, partner as any);
    await storeOtpChallenge({
      phone: cleanPhone,
      purpose: OTP_PURPOSE.PARTNER_LOGIN,
      code: demoLogin ? DESIGNATED_DEMO_OTP : generateOtpCode(),
      ttlMs: 10 * 60 * 1000,
      ip: req.ip ? String(req.ip) : null,
    });

    // Secure log in development without exposing token in HTTP response
    if (!isProduction()) {
      console.log(`[PARTNER-AUTH-OTP] Generated verification code for partner ${cleanPhone.slice(0, 5)}***`);
    }

    res.json({
      success: true,
      message: demoLogin
        ? "Demo worker account (local development only)."
        : "Verification code sent to registered partner phone.",
      cooldownSec: OTP_RESEND_COOLDOWN_SECONDS,
      ...(demoLogin ? { demoAccount: true } : {}),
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
          rating: partner.rating ?? null,
          primaryService: partner.primaryService,
          isDemoAccount: (partner as any).isDemoAccount === true,
        },
        expiresAt: sessionExpiresAt.getTime(),
      },
    });
  } catch (err) {
    res.status(500).json({ error: "Partner authentication failed." });
  }
});

// GET /v1/partner/auth/demo-config — retrieve development demo worker configuration & status
router.get("/auth/demo-config", async (_req: AuthRequest, res: Response): Promise<void> => {
  if (!isLocalDemoPartnerLoginAllowed()) {
    res.json({ enabled: false });
    return;
  }

  try {
    await connectMongo();
    const partner = await PartnerProfile.findOne({
      phone: phoneMatchRegex(DESIGNATED_DEMO_PARTNER_PHONE),
      isDemoAccount: true,
    }).lean();

    res.json({
      enabled: true,
      phone: "9000000001",
      formattedPhone: "+91 90000 00001",
      fullPhone: DESIGNATED_DEMO_PARTNER_PHONE,
      name: partner?.fullName || "Meera (Demo)",
      primaryService: partner?.primaryService || "Household Specialist",
      otp: DESIGNATED_DEMO_OTP,
      isSeeded: !!partner && partner.verificationStatus === "APPROVED",
      seedCommand: "npm run seed:demo-worker --workspace=apps/backend",
    });
  } catch {
    res.status(500).json({ error: "Failed to load demo configuration." });
  }
});

const partnerDemoLoginSchema = z.object({
  deviceId: z.string().trim().optional(),
  platform: z.enum(["android", "ios", "web", "unknown"]).optional(),
  deviceModel: z.string().trim().max(100).optional(),
  appVersion: z.string().trim().max(30).optional(),
});

// POST /v1/partner/auth/demo-login — safe one-click dev authentication for seeded demo worker
router.post("/auth/demo-login", async (req: AuthRequest, res: Response): Promise<void> => {
  if (!isLocalDemoPartnerLoginAllowed()) {
    res.status(403).json({
      error: "Demo worker login is restricted to local development environments.",
      code: "DEV_DEMO_DISABLED",
    });
    return;
  }

  const parsed = partnerDemoLoginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid demo login parameters.", details: parsed.error.flatten().fieldErrors });
    return;
  }

  const { deviceId, platform, deviceModel, appVersion } = parsed.data;

  try {
    await connectMongo();

    const partner = await PartnerProfile.findOne({
      phone: phoneMatchRegex(DESIGNATED_DEMO_PARTNER_PHONE),
      isDemoAccount: true,
    }).lean();

    if (!partner) {
      res.status(404).json({
        error: "Demo worker account not found in database. Please run: npm run seed:demo-worker --workspace=apps/backend",
        code: "DEMO_WORKER_NOT_SEEDED",
      });
      return;
    }

    if (partner.verificationStatus !== "APPROVED") {
      res.status(403).json({
        error: `Access denied. Demo worker account status is ${partner.verificationStatus.toLowerCase().replace(/_/g, " ")}.`,
        code: `PARTNER_${partner.verificationStatus}`,
      });
      return;
    }

    // Register active DeviceSession
    const sessionId = `SES-PTR-${randomBytes(8).toString("hex")}`;
    const sessionExpiresAt = new Date(Date.now() + 30 * 24 * 3600 * 1000); // 30 days
    const activeDeviceId = deviceId || `dev-demo-${randomBytes(6).toString("hex")}`;

    await DeviceSession.create({
      sessionId,
      userId: partner.uid,
      phone: partner.phone,
      deviceId: activeDeviceId,
      platform: platform || "unknown",
      deviceModel: deviceModel || "Partner Mobile (Demo)",
      appVersion: appVersion || "1.0.0",
      ipAddress: req.ip || "127.0.0.1",
      userAgent: req.headers["user-agent"] || "ZoAssistPartnerDemo/1.0",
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
      message: "Demo worker authenticated successfully (local development only).",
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
          rating: partner.rating ?? null,
          primaryService: partner.primaryService,
          isDemoAccount: true,
        },
        expiresAt: sessionExpiresAt.getTime(),
      },
    });
  } catch {
    res.status(500).json({ error: "Demo worker authentication failed." });
  }
});

// ─── Partner Profile & KYC Onboarding Endpoints (Part 4.1 / TSK-063) ──────────────

const bankAccountSubmissionSchema = z.object({
  accountNumber: z
    .string()
    .trim()
    .regex(/^\d{9,18}$/, "Bank account number must be between 9 and 18 numeric digits"),
  ifscCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, "Invalid IFSC code format (e.g. HDFC0001234)"),
  accountHolderName: z.string().trim().min(1, "Account holder name is required"),
  bankName: z.string().trim().min(1, "Bank name is required"),
  branchName: z.string().trim().optional(),
});

const documentSubmissionSchema = z.object({
  documentType: z.enum([
    "AADHAAR",
    "PAN",
    "DRIVING_LICENSE",
    "VOTER_ID",
    "POLICE_VERIFICATION",
  ]),
  documentNumber: z.string().trim().min(1, "Document number is required"),
  documentUrl: z.string().trim().min(1, "Document URL is required"),
});

const partnerProfileUpdateSchema = z.object({
  fullName: z.string().trim().min(1).optional(),
  gender: z.enum(["FEMALE", "MALE", "OTHER"]).optional(),
  bio: z.string().trim().max(1000).optional(),
  experienceYears: z.number().min(0).max(50).optional(),
  skills: z.array(z.string().trim()).optional(),
  zones: z.array(z.string().trim()).optional(),
  serviceRadiusKm: z.number().min(1).max(100).optional(),
});

// GET /v1/partner/profile — partner profile + KYC status summary with masked bank details
router.get("/profile", requirePartnerAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const partnerUid = req.user!.uid;

    const partner = await PartnerProfile.findOne({ uid: partnerUid }).lean();
    if (!partner) {
      res.status(404).json({ error: "Partner profile not found." });
      return;
    }

    const kyc = await PartnerKyc.findOne({ partnerUid }).lean();

    const sanitizedBankAccount = kyc?.bankAccount
      ? {
          maskedAccountNumber:
            maskedOf(kyc.bankAccount) ||
            kyc.bankAccount.maskedAccountNumber ||
            null,
          ifscCode: kyc.bankAccount.ifscCode || null,
          accountHolderName: kyc.bankAccount.accountHolderName || null,
          bankName: kyc.bankAccount.bankName || null,
          branchName: kyc.bankAccount.branchName || null,
          verificationStatus: kyc.bankAccount.verificationStatus || "NOT_SUBMITTED",
          rejectionReason: kyc.bankAccount.rejectionReason || null,
          submittedAt: kyc.bankAccount.submittedAt || null,
          verifiedAt: kyc.bankAccount.verifiedAt || null,
        }
      : {
          maskedAccountNumber: null,
          ifscCode: null,
          accountHolderName: null,
          bankName: null,
          branchName: null,
          verificationStatus: "NOT_SUBMITTED",
          rejectionReason: null,
          submittedAt: null,
          verifiedAt: null,
        };

    res.json({
      data: {
        profile: partner,
        kyc: {
          partnerUid,
          bankAccount: sanitizedBankAccount,
          documents: kyc?.documents || [],
          backgroundCheck: kyc?.backgroundCheck || {
            status: "NOT_SUBMITTED",
            policeVerificationStatus: "NOT_SUBMITTED",
          },
          onboardingStep: kyc?.onboardingStep || "PROFILE_DETAILS",
          auditTrail: kyc?.auditTrail || [],
        },
      },
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch partner profile." });
  }
});

// PUT /v1/partner/profile — update profile fields
router.put("/profile", requirePartnerAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = partnerProfileUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid profile data.",
      details: parsed.error.flatten().fieldErrors,
    });
    return;
  }

  try {
    await connectMongo();
    const partnerUid = req.user!.uid;

    const partner = await PartnerProfile.findOneAndUpdate(
      { uid: partnerUid },
      { $set: parsed.data },
      { returnDocument: "after" },
    ).lean();

    if (!partner) {
      res.status(404).json({ error: "Partner profile not found." });
      return;
    }

    const kyc = await PartnerKyc.findOne({ partnerUid });
    if (kyc && kyc.onboardingStep === "PROFILE_DETAILS") {
      kyc.onboardingStep = "DOCUMENTS_PENDING";
      await kyc.save();
    }

    res.json({ data: partner });
  } catch (err) {
    res.status(500).json({ error: "Failed to update partner profile." });
  }
});

// POST /v1/partner/kyc/bank-account — submit bank account details (stores masked account number)
router.post(
  "/kyc/bank-account",
  requirePartnerAuth,
  async (req: AuthRequest, res: Response): Promise<void> => {
    const parsed = bankAccountSubmissionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid bank account details.",
        details: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    try {
      await connectMongo();
      const partnerUid = req.user!.uid;
      const { accountNumber, ifscCode, accountHolderName, bankName, branchName } =
        parsed.data;
      const cleanIfsc = ifscCode.toUpperCase().trim();
      const encrypted = encryptBankAccount(partnerUid, accountNumber);
      const masked = encrypted.maskedAccountNumber;
      const now = new Date();

      let kyc = await PartnerKyc.findOne({ partnerUid });
      if (!kyc) {
        kyc = new PartnerKyc({ partnerUid });
      }

      const prevStatus = kyc.bankAccount?.verificationStatus || "NOT_SUBMITTED";

      kyc.bankAccount = {
        accountNumber, // Retained for phase 1 dual-read/write compatibility
        accountNumberCiphertext: encrypted.accountNumberCiphertext,
        accountNumberIv: encrypted.accountNumberIv,
        accountNumberTag: encrypted.accountNumberTag,
        accountNumberKeyVersion: encrypted.accountNumberKeyVersion,
        accountNumberFingerprint: encrypted.accountNumberFingerprint,
        last4: encrypted.last4,
        maskedAccountNumber: masked,
        ifscCode: cleanIfsc,
        accountHolderName,
        bankName,
        branchName: branchName || null,
        verificationStatus: "PENDING",
        rejectionReason: null,
        submittedAt: now,
        verifiedAt: null,
        verifiedBy: null,
      };

      if (kyc.onboardingStep === "BANK_PENDING") {
        kyc.onboardingStep = "VERIFICATION_IN_PROGRESS";
      }

      kyc.auditTrail.push({
        action: "BANK_ACCOUNT_SUBMITTED",
        actorUid: partnerUid,
        actorRole: "PARTNER",
        fromStatus: prevStatus,
        toStatus: "PENDING",
        timestamp: now,
        notes: `Submitted bank account ${masked} at ${bankName} (${cleanIfsc})`,
      });

      await kyc.save();

      res.status(200).json({
        data: {
          maskedAccountNumber: masked,
          ifscCode: cleanIfsc,
          accountHolderName,
          bankName,
          branchName: branchName || null,
          verificationStatus: "PENDING",
          submittedAt: now,
        },
      });
    } catch (err) {
      res.status(500).json({ error: "Failed to submit bank account details." });
    }
  },
);

// POST /v1/partner/kyc/documents — submit identity document
router.post(
  "/kyc/documents",
  requirePartnerAuth,
  async (req: AuthRequest, res: Response): Promise<void> => {
    const parsed = documentSubmissionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid document details.",
        details: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    const { documentType, documentNumber, documentUrl } = parsed.data;

    // Strict validation per document type
    if (documentType === "PAN") {
      const panRegex = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
      if (!panRegex.test(documentNumber.toUpperCase().trim())) {
        res.status(400).json({
          error: "Invalid PAN format. Expected format: ABCDE1234F",
          code: "INVALID_PAN_FORMAT",
        });
        return;
      }
    } else if (documentType === "AADHAAR") {
      const aadhaarRegex = /^\d{12}$/;
      if (!aadhaarRegex.test(documentNumber.trim())) {
        res.status(400).json({
          error: "Invalid Aadhaar format. Expected 12 numeric digits.",
          code: "INVALID_AADHAAR_FORMAT",
        });
        return;
      }
    }

    try {
      await connectMongo();
      const partnerUid = req.user!.uid;
      const cleanDocNum = documentNumber.trim().toUpperCase();
      const now = new Date();

      let kyc = await PartnerKyc.findOne({ partnerUid });
      if (!kyc) {
        kyc = new PartnerKyc({ partnerUid });
      }

      const existingIdx = kyc.documents.findIndex(
        (d) => d.documentType === documentType,
      );
      if (existingIdx >= 0) {
        kyc.documents[existingIdx] = {
          documentType,
          documentNumber: cleanDocNum,
          documentUrl,
          verificationStatus: "PENDING_VERIFICATION",
          rejectionReason: null,
          submittedAt: now,
          verifiedAt: null,
          verifiedBy: null,
        };
      } else {
        kyc.documents.push({
          documentType,
          documentNumber: cleanDocNum,
          documentUrl,
          verificationStatus: "PENDING_VERIFICATION",
          rejectionReason: null,
          submittedAt: now,
          verifiedAt: null,
          verifiedBy: null,
        });
      }

      if (kyc.onboardingStep === "DOCUMENTS_PENDING") {
        kyc.onboardingStep = "BANK_PENDING";
      }

      kyc.auditTrail.push({
        action: "DOCUMENT_SUBMITTED",
        actorUid: partnerUid,
        actorRole: "PARTNER",
        toStatus: "PENDING_VERIFICATION",
        timestamp: now,
        notes: `Submitted ${documentType} document for verification.`,
      });

      await kyc.save();

      res.status(200).json({
        data: kyc.documents,
      });
    } catch (err) {
      res.status(500).json({ error: "Failed to submit document." });
    }
  },
);

// POST /v1/partner/kyc/submit — finalize and submit partner KYC for admin approval
router.post(
  "/kyc/submit",
  requirePartnerAuth,
  async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      await connectMongo();
      const partnerUid = req.user!.uid;

      const partner = await PartnerProfile.findOne({ uid: partnerUid });
      if (!partner) {
        res.status(404).json({ error: "Partner profile not found." });
        return;
      }

      const kyc = await PartnerKyc.findOne({ partnerUid });
      if (!kyc) {
        res.status(400).json({
          error: "KYC details not found. Please submit documents and bank details first.",
          code: "KYC_INCOMPLETE",
        });
        return;
      }

      const missingRequirements: string[] = [];
      if (!partner.fullName || !partner.phone || !partner.primaryService) {
        missingRequirements.push("Complete profile details (full name, phone, primary service)");
      }
      if (!kyc.documents || kyc.documents.length === 0) {
        missingRequirements.push("At least one identity document (e.g. Aadhaar, PAN)");
      }
      if (
        !kyc.bankAccount ||
        !hasBankAccount(kyc.bankAccount) ||
        kyc.bankAccount.verificationStatus === "NOT_SUBMITTED"
      ) {
        missingRequirements.push("Bank account details for payout processing");
      }

      if (missingRequirements.length > 0) {
        res.status(400).json({
          error: "Cannot submit KYC. Missing required onboarding information.",
          missing: missingRequirements,
          code: "KYC_PREREQUISITES_MISSING",
        });
        return;
      }

      const prevStatus = partner.verificationStatus;
      if (prevStatus === "DRAFT" || prevStatus === "ADDITIONAL_INFO_REQUIRED") {
        partner.verificationStatus = "SUBMITTED";
        partner.submittedAt = new Date();
        await partner.save();
      }

      kyc.onboardingStep = "VERIFICATION_IN_PROGRESS";
      kyc.auditTrail.push({
        action: "KYC_APPLICATION_SUBMITTED",
        actorUid: partnerUid,
        actorRole: "PARTNER",
        fromStatus: prevStatus,
        toStatus: partner.verificationStatus,
        timestamp: new Date(),
        notes: "Partner submitted all KYC documents and bank account for verification.",
      });
      await kyc.save();

      res.status(200).json({
        data: {
          partnerUid,
          verificationStatus: partner.verificationStatus,
          onboardingStep: kyc.onboardingStep,
          message:
            "KYC application submitted successfully. Your profile is now pending admin verification.",
        },
      });
    } catch (err) {
      res.status(500).json({ error: "Failed to submit KYC application." });
    }
  },
);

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

    const isOnline = partner.isOnline ?? true;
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

      const isTerminalBooking =
        booking && ["CANCELLED", "REFUNDED", "FAILED", "ASSIGNMENT_FAILED"].includes(booking.status);

      if (booking && !isTerminalBooking) {
        activeJob = {
          assignmentId: activeAssignment.assignmentId,
          bookingId: booking.bookingId,
          status: activeAssignment.status,
          scheduledDate: booking.scheduledDate,
          scheduledWindow: `${booking.scheduledWindowStart} - ${booking.scheduledWindowEnd}`,
          locality: booking.address?.locality,
          city: booking.address?.city,
          booking: maskBookingForWorker(booking, activeAssignment.status),
        };
      } else if (isTerminalBooking) {
        // Self-heal: parent booking is cancelled/refunded, so auto-cancel the lingering assignment
        await Assignment.updateOne(
          { _id: activeAssignment._id },
          {
            $set: { status: "CANCELLED" },
            $push: {
              statusHistory: {
                status: "CANCELLED",
                changedBy: "system:dashboard-self-heal",
                changedAt: new Date(),
                note: `Auto-cancelled in partner dashboard: parent booking #${booking!.bookingId} is ${booking!.status}`,
              },
            },
          },
        ).catch(() => {});

        // Release partner state
        await PartnerProfile.updateOne(
          { $or: [{ uid: partnerUid }, { partnerUid }], activeAssignment: activeAssignment.assignmentId },
          { $set: { activeAssignment: null, dutyState: isOnline ? "AVAILABLE" : "OFFLINE" } },
        ).catch(() => {});
      }
    }

    // 3. Next scheduled upcoming assignment (if any, excluding activeJob)
    const nextAssignment = await Assignment.findOne({
      partnerUid,
      status: { $in: ["ASSIGNED", "ACCEPTED"] },
      bookingId: { $ne: activeJob?.bookingId || "" },
    })
      .sort({ createdAt: 1 })
      .lean();

    let nextScheduledAssignment = null;
    if (nextAssignment) {
      const nextBooking = await Booking.findOne({ bookingId: nextAssignment.bookingId })
        .select("-startOtp -endOtp -startOtpAttempts -endOtpAttempts")
        .lean();
      if (nextBooking) {
        nextScheduledAssignment = {
          assignmentId: nextAssignment.assignmentId,
          bookingId: nextBooking.bookingId,
          status: nextAssignment.status,
          serviceName: nextBooking.items?.[0]?.serviceName || "Household Service",
          scheduledDate: nextBooking.scheduledDate,
          scheduledWindow: `${nextBooking.scheduledWindowStart} - ${nextBooking.scheduledWindowEnd}`,
          locality: nextBooking.address?.locality || "Customer Locality",
          city: nextBooking.address?.city || "Noida",
        };
      }
    }

    // 4. Completed jobs & earnings aggregations: Today, This Week, This Month

    // Same numbers as the earnings screen: payable visits only, India-time day/month (CDE-001).
    const earn = await loadPartnerEarningsSummary(partnerUid, now);
    const todayEarningsPaise = earn.todayEarningsPaise;
    const todayCount = earn.todayJobsCount;
    const todayGrossPaise = earn.todayGrossPaise;
    const weeklyEarningsPaise = earn.weeklyEarningsPaise;
    const weeklyCount = earn.weeklyJobsCount;
    const monthlyEarningsPaise = earn.monthlyEarningsPaise;
    const monthlyCount = earn.monthlyJobsCount;

    // Shift telemetry
    const lastOnlineDate = partner.lastOnlineAt ? new Date(partner.lastOnlineAt) : null;
    const shiftMinutes =
      isOnline && lastOnlineDate
        ? Math.max(0, Math.round((now.getTime() - lastOnlineDate.getTime()) / 60000))
        : 0;

    // Recent activity: newest completed visits from the same summary, with their real payout state,
    // so it can never contradict the totals above (CDE-001 review #4).
    const recentActivity = earn.recentJobs.slice(0, 5).map((j) => ({
      bookingId: j.bookingId,
      serviceName: j.serviceName,
      scheduledDate: j.scheduledDate,
      status: "COMPLETED",
      netEarningsPaise: j.netEarningsPaise,
      completedAt: j.completedAt,
      payoutStatus: j.status,
    }));

    // Actionable alerts
    const alerts: Array<{
      type: "INFO" | "WARNING" | "ERROR";
      code: string;
      title: string;
      message: string;
      action?: string;
    }> = [];

    if (partner.verificationStatus === "DRAFT") {
      alerts.push({
        type: "WARNING",
        code: "KYC_INCOMPLETE",
        title: "Complete Onboarding",
        message: "Upload your Aadhaar/PAN and bank account details to unlock on-duty dispatch shifts.",
        action: "/partner/profile",
      });
    } else if (
      partner.verificationStatus === "SUBMITTED" ||
      partner.verificationStatus === "UNDER_REVIEW"
    ) {
      alerts.push({
        type: "INFO",
        code: "KYC_UNDER_REVIEW",
        title: "Verification Under Review",
        message: "Your specialist documents and bank account are being verified by ZoAssist operations.",
        action: "/partner/profile",
      });
    } else if (partner.verificationStatus === "ADDITIONAL_INFO_REQUIRED") {
      alerts.push({
        type: "WARNING",
        code: "KYC_ACTION_REQUIRED",
        title: "Action Required on KYC",
        message: "Operations requested additional document clarity. Please review your profile.",
        action: "/partner/profile",
      });
    } else if (partner.verificationStatus === "SUSPENDED") {
      alerts.push({
        type: "ERROR",
        code: "ACCOUNT_SUSPENDED",
        title: "Account Suspended",
        message: "Your partner account has been temporarily restricted. Contact support to resolve.",
        action: "/support",
      });
    }

    const reviewStatsMap = await partnerReviewStats([partnerUid]);
    const revStats = reviewStatsMap.get(partnerUid);
    const realReviewCount = revStats ? revStats.count : (partner.reviewCount || 0);
    const realRating = revStats ? revStats.average : (realReviewCount > 0 ? (partner.rating ?? null) : null);
    const hasEstablishedRating = Boolean(realRating !== null && realReviewCount > 0);
    const completedBookingsCount = earn.completedJobsCount > 0 ? earn.completedJobsCount : (partner.completedBookings ?? 0);

    res.json({
      data: {
        serverNow: now.toISOString(),
        partner: {
          uid: partner.uid,
          fullName: partner.fullName,
          phone: partner.phone,
          primaryService: partner.primaryService,
          gender: partner.gender,
          zones: partner.zones || [],
          skills: partner.skills || [],
          verificationStatus: partner.verificationStatus,
          isOnline,
          rating: realRating,
          reviewCount: realReviewCount,
          completedBookings: completedBookingsCount,
          lastOnlineAt: partner.lastOnlineAt,
          isDemoAccount: (partner as any).isDemoAccount === true,
        },
        shift: {
          isOnline,
          shiftStartedAt: isOnline && lastOnlineDate ? lastOnlineDate.toISOString() : null,
          shiftDurationMinutes: shiftMinutes,
        },
        pendingOffer,
        activeJob,
        nextScheduledAssignment,
        todayStats: {
          completedCount: todayCount,
          completedJobsCount: todayCount,
          earningsPaise: todayEarningsPaise,
          earnedTodayPaise: todayEarningsPaise,
          grossServicePaise: todayGrossPaise,
        },
        weeklyStats: {
          completedCount: weeklyCount,
          earningsPaise: weeklyEarningsPaise,
        },
        monthlyStats: {
          completedCount: monthlyCount,
          earningsPaise: monthlyEarningsPaise,
        },
        performance: {
          rating: realRating,
          reviewCount: realReviewCount,
          completedBookings: completedBookingsCount,
          completionRate: null,
          onTimeRate: null,
          hasEstablishedRating,
        },
        recentActivity,
        alerts,
      },
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to load partner dashboard." });
  }
});

// ─── Partner Job Board & Lifecycle Endpoints ─────────────────────────────────

// GET /v1/partner/jobs — list jobs assigned to authenticated partner with status filtering & pagination
router.get("/jobs", requirePartnerAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const partnerUid = req.user!.uid;

    // Lazily sweep expired offers
    await sweepExpiredOffers().catch(() => {});

    const statusQuery =
      typeof req.query["status"] === "string" ? req.query["status"].toUpperCase() : "ACTIVE";
    const page = Math.max(1, parseInt(String(req.query["page"] || 1), 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(String(req.query["limit"] || 20), 10) || 20));
    const skip = (page - 1) * limit;

    let statusFilter: any;
    if (statusQuery === "UPCOMING") {
      statusFilter = { $in: ["ASSIGNED", "ACCEPTED"] };
    } else if (statusQuery === "IN_PROGRESS" || statusQuery === "ACTIVE") {
      statusFilter = { $in: ["OFFERED", "ASSIGNED", "ACCEPTED", "EN_ROUTE", "ARRIVED", "IN_PROGRESS"] };
    } else if (statusQuery === "COMPLETED") {
      statusFilter = "COMPLETED";
    } else if (statusQuery === "CANCELLED") {
      statusFilter = { $in: ["CANCELLED", "REJECTED", "EXPIRED"] };
    } else if (statusQuery === "OFFERED") {
      statusFilter = "OFFERED";
    } else if (statusQuery === "ALL") {
      statusFilter = { $exists: true };
    } else {
      statusFilter = statusQuery;
    }

    const query: Record<string, any> = { partnerUid };
    if (statusFilter) {
      query["status"] = statusFilter;
    }

    const [assignments, totalCount] = await Promise.all([
      Assignment.find(query).sort({ updatedAt: -1, createdAt: -1 }).skip(skip).limit(limit).lean(),
      Assignment.countDocuments(query),
    ]);

    const bookingIds = assignments.map((a) => a.bookingId);
    const bookings = await Booking.find({ bookingId: { $in: bookingIds } }).lean();

    const bookingMap = new Map(bookings.map((b) => [b.bookingId, b]));

    const jobs = assignments.map((a) => {
      const b = bookingMap.get(a.bookingId);
      const isCompleted = a.status === "COMPLETED" || b?.status === "COMPLETED";
      const partnerEarnings = b && isCompleted ? calculatePartnerJobEarnings(b) : null;
      const dataIncomplete = Boolean(!b || !b.scheduledDate || !b.address);
      return {
        assignmentId: a.assignmentId,
        bookingId: a.bookingId,
        status: a.status,
        serviceName: b?.items?.[0]?.serviceName || "Household Service",
        scheduledDate: b?.scheduledDate,
        scheduledWindow: b ? `${b.scheduledWindowStart} - ${b.scheduledWindowEnd}` : undefined,
        locality: b?.address?.locality,
        city: b?.address?.city,
        itemsCount: b?.items?.length ?? 0,
        totalPaise: b?.totalPaise ?? 0,
        assignmentExpiresAt: a.assignmentExpiresAt,
        createdAt: a.createdAt,
        completedAt: b?.completedAt || a.updatedAt,
        partnerEarnings: partnerEarnings || undefined,
        dataIncomplete,
      };
    });

    res.json({
      data: jobs,
      pagination: {
        page,
        limit,
        totalCount,
        totalPages: Math.ceil(totalCount / limit),
      },
    });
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

    let pass = await SocietyPass.findOne({ bookingId }).lean();
    if (!pass && (booking.isGatedSociety || booking.address?.societyOrBuilding)) {
      const partnerProfile = await PartnerProfile.findOne({ uid: partnerUid }).lean();
      const created = await createOrUpdateSocietyPass(booking, {
        partnerUid,
        name: partnerProfile?.fullName || null,
        phone: partnerProfile?.phone || null,
      });
      if (created) {
        pass = (created as any).toObject ? (created as any).toObject() : created;
      }
    }

    const isRevealed = isDoorstepRevealed(assignment?.status, booking.status);
    const payload = {
      ...maskBookingForWorker(booking, assignment?.status),
      societyPass: formatPassForWorker(pass, isRevealed),
      serverNow: new Date().toISOString(),
    };

    res.json({
      data: {
        ...payload,
        booking: payload,
        assignment,
        serverNow: payload.serverNow,
      },
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch job details." });
  }
});

// GET /v1/partner/jobs/:bookingId/gate-pass — retrieve society gate pass for assigned specialist
router.get("/jobs/:bookingId/gate-pass", requirePartnerAuth, async (req: AuthRequest, res: Response): Promise<void> => {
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

    const booking = await Booking.findOne({ bookingId }).lean();
    if (!booking) {
      res.status(404).json({ error: "Booking not found." });
      return;
    }

    let pass = await SocietyPass.findOne({ bookingId }).lean();
    if (!pass && (booking.isGatedSociety || booking.address?.societyOrBuilding)) {
      const partnerProfile = await PartnerProfile.findOne({ uid: partnerUid }).lean();
      const created = await createOrUpdateSocietyPass(booking, {
        partnerUid,
        name: partnerProfile?.fullName || null,
        phone: partnerProfile?.phone || null,
      });
      if (created) {
        pass = (created as any).toObject ? (created as any).toObject() : created;
      }
    }

    const isRevealed = isDoorstepRevealed(assignment?.status, booking.status);
    res.json({ data: formatPassForWorker(pass, isRevealed) });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch gate pass." });
  }
});

// POST /v1/partner/jobs/:bookingId/gate-pass/clear — specialist confirms security gate clearance
router.post("/jobs/:bookingId/gate-pass/clear", requirePartnerAuth, async (req: AuthRequest, res: Response): Promise<void> => {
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

    const booking = await Booking.findOne({ bookingId }).lean();
    const isRevealed = isDoorstepRevealed(assignment?.status, booking?.status);
    const pass = await clearGatePass(bookingId, partnerUid);
    res.json({ data: formatPassForWorker(pass, isRevealed) });
  } catch (err: any) {
    if (err?.message?.includes("not found")) {
      res.status(404).json({ error: err.message });
      return;
    }
    if (err?.message?.includes("expired")) {
      res.status(409).json({ error: err.message });
      return;
    }
    res.status(500).json({ error: "Failed to clear gate pass." });
  }
});

// ─── Doorstep privacy (single policy for every worker response carrying a booking) ──
// Before the worker is at the door they see where to go (society, locality, city, pin) but not
// the flat/house number, the customer's phone or any instructions.
const DOORSTEP_REVEAL_ASSIGNMENT = ["ARRIVED", "IN_PROGRESS", "COMPLETION_REQUESTED", "COMPLETED"];
const DOORSTEP_REVEAL_BOOKING = ["PARTNER_ARRIVED", "IN_PROGRESS", "COMPLETED"];

export function isDoorstepRevealed(assignmentStatus?: string | null, bookingStatus?: string | null): boolean {
  return DOORSTEP_REVEAL_ASSIGNMENT.includes(String(assignmentStatus || "")) || DOORSTEP_REVEAL_BOOKING.includes(String(bookingStatus || ""));
}

/** Strips OTP material always, and doorstep-private fields until arrival. Returns a new object. */
export function maskBookingForWorker(booking: any, assignmentStatus?: string | null): any {
  if (!booking) return booking;
  const { startOtp, endOtp, startOtpAttempts, endOtpAttempts, ...rest } = booking;
  void startOtp; void endOtp; void startOtpAttempts; void endOtpAttempts;
  if (isDoorstepRevealed(assignmentStatus, booking.status)) return rest;
  const out: any = { ...rest };
  if (rest.address) {
    const { flatOrHouse, serviceInstructions, gateInstructions, contactPhone, ...address } = rest.address;
    void flatOrHouse; void serviceInstructions; void gateInstructions; void contactPhone;
    out.address = address;
  }
  delete out.contactPhone;
  delete out.specialInstructions;
  return out;
}

// POST /v1/partner/jobs/:bookingId/accept — partner accepts 45-second dispatch offer (Atomic CAS)
router.post("/jobs/:bookingId/accept", requirePartnerAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const bookingId = getParam(req, "bookingId");
    const partnerUid = req.user!.uid;
    const now = new Date();

    const partner = await PartnerProfile.findOne({ uid: partnerUid }).lean();
    if (!partner || partner.verificationStatus !== "APPROVED") {
      res.status(403).json({
        error: `Partner account is not approved for active duty. Current status: ${partner?.verificationStatus || "NOT_FOUND"}`,
        code: "PARTNER_NOT_VERIFIED",
      });
      return;
    }

    if (partner.isOnline === false) {
      res.status(400).json({
        error: "Cannot accept dispatch offers while offline. Please toggle online first.",
        code: "PARTNER_OFFLINE",
      });
      return;
    }

    if (partner.dutyState === "BUSY") {
      res.status(409).json({
        error: "Specialist is already busy with an active job.",
        code: "PARTNER_ALREADY_BUSY",
      });
      return;
    }

    // Atomically claim the assignment before assignmentExpiresAt deadline
    // STRICT: Only status: "OFFERED" and assignmentExpiresAt strictly > now.
    //
    // Mutual exclusion (Stage 47 P0): the partial unique index `uniq_active_booking_assignment`
    // admits ONE ACCEPTED+ assignment per booking, so the first worker whose claim lands wins.
    // A concurrent claimant gets E11000 here; it is answered with OFFER_TAKEN and its offer closed.
    const closeOwnOffer = (note: string) =>
      Assignment.updateOne(
        { bookingId, partnerUid, status: "OFFERED" },
        {
          $set: { status: "CANCELLED" },
          $push: { statusHistory: { status: "CANCELLED", changedBy: "system:accept-guard", changedAt: new Date(), note } },
        },
      );
    let assignment;
    try {
      assignment = await Assignment.findOneAndUpdate(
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
    } catch (claimErr: any) {
      const bookingSlotTaken =
        claimErr?.code === 11000 &&
        (claimErr?.keyPattern?.bookingId !== undefined || String(claimErr?.message).includes("uniq_active_booking_assignment"));
      if (bookingSlotTaken) {
        await closeOwnOffer("Offer closed: another specialist accepted this booking first");
        res.status(409).json({ error: "Another specialist accepted this job first.", code: "OFFER_TAKEN" });
        return;
      }
      throw claimErr; // partner-level conflicts are answered by the outer handler (ALREADY_ASSIGNED)
    }

    if (!assignment) {
      // Taken by someone else (this worker's offer was closed when they won): a clear conflict.
      const winnerHolds = await Assignment.exists({
        bookingId,
        partnerUid: { $ne: partnerUid },
        status: { $in: ["ACCEPTED", "EN_ROUTE", "ARRIVED", "IN_PROGRESS", "COMPLETION_REQUESTED", "COMPLETED"] },
      });
      if (winnerHolds) {
        await closeOwnOffer("Offer closed: another specialist accepted this booking first");
        res.status(409).json({ error: "Another specialist accepted this job first.", code: "OFFER_TAKEN" });
        return;
      }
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

    // The offer is claimed; now confirm against the booking. The booking must still be dispatchable
    // and still name this worker as the offered candidate (dispatch writes assignedPartner at offer
    // time). Cancellation writes the booking before closing assignments, so any cancellation that
    // commits before this check is seen here; one that commits after it closes this ACCEPTED
    // assignment itself.
    // No check on booking.assignedPartner here: dispatch writes the LAST offered candidate there,
    // so requiring a match made the first (legitimate) claimant lose whenever two offers were live.
    // Exclusivity is already guaranteed by the unique index claim above.
    const confirmed = await Booking.findOneAndUpdate(
      {
        bookingId,
        status: { $in: ["CONFIRMED", "PARTNER_ASSIGNED"] },
      },
      {
        $set: {
          status: "PARTNER_ASSIGNED",
          assignedPartner: {
            partnerUid,
            name: partner.fullName,
            phone: partner.phone,
            rating: partner.rating ?? null,
            avatarUrl: (partner as any).avatarUrl ?? null,
            verificationStatus: partner.verificationStatus ?? "VERIFIED",
          },
        },
      },
      { returnDocument: "after" },
    ).lean();
    if (!confirmed) {
      await Assignment.updateOne(
        { _id: assignment._id, status: "ACCEPTED" },
        {
          $set: { status: "CANCELLED" },
          $push: {
            statusHistory: {
              status: "CANCELLED",
              changedBy: "system:accept-guard",
              changedAt: new Date(),
              note: "Acceptance withdrawn: the booking was cancelled or is held by another specialist",
            },
          },
        },
      );
      await PartnerProfile.updateOne(
        { uid: partnerUid, activeAssignment: assignment.assignmentId },
        { $set: { dutyState: "AVAILABLE", activeAssignment: null } },
      );
      res.status(409).json({ error: "This booking is no longer available.", code: "BOOKING_NOT_ACCEPTABLE" });
      return;
    }

    // Atomically link active assignment and transition duty state to BUSY
    await PartnerProfile.updateOne(
      { uid: partnerUid },
      { $set: { dutyState: "BUSY", activeAssignment: assignment.assignmentId } },
    );

    // Close every other live offer on this booking so losing workers' dashboards clear.
    await Assignment.updateMany(
      { bookingId, _id: { $ne: assignment._id }, status: "OFFERED" },
      {
        $set: { status: "CANCELLED" },
        $push: {
          statusHistory: {
            status: "CANCELLED",
            changedBy: "system:accept-guard",
            changedAt: new Date(),
            note: `Offer closed: accepted by ${partnerUid}`,
          },
        },
      },
    );

    dispatchLifecycleNotification({
      type: "PARTNER_ASSIGNED",
      recipientUid: confirmed.customerUid,
      bookingId: confirmed.bookingId,
      partnerName: partner.fullName,
    });

    createOrUpdateSocietyPass(confirmed, {
      partnerUid,
      name: partner.fullName,
      phone: partner.phone,
    }).catch(() => {});

    res.json({
      data: {
        bookingId,
        assignmentId: assignment.assignmentId,
        status: "ACCEPTED",
        acceptedAt: now.toISOString(),
      },
    });
  } catch (err: any) {
    if (err?.code === 11000) {
      const isPartnerConflict =
        err?.keyPattern?.partnerUid !== undefined ||
        err?.message?.includes("uniq_active_partner_execution");
      if (isPartnerConflict) {
        res.status(409).json({
          error: "Specialist already has an active in-flight assignment.",
          code: "ALREADY_ASSIGNED",
        });
        return;
      }
      res.status(409).json({
        error: "This booking has already been accepted by another specialist.",
        code: "ALREADY_ACCEPTED",
      });
      return;
    }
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

    // Both checks below are race-safe: an attempt is claimed atomically (bounded by
    // MAX_OTP_ATTEMPTS) before the code is compared, and the lifecycle transition is a
    // compare-and-set on the expected status, so parallel requests transition at most once and
    // parallel guesses cannot exceed the attempt limit.
    const step = type === "START"
      ? { from: "PARTNER_ARRIVED", to: "IN_PROGRESS", otpField: "startOtp", attemptsField: "startOtpAttempts", stampField: "startedAt", label: "check-in" }
      : { from: "IN_PROGRESS", to: "COMPLETED", otpField: "endOtp", attemptsField: "endOtpAttempts", stampField: "completedAt", label: "completion" };

    if (type === "START") {
      if (booking.status === "IN_PROGRESS") {
        res.status(400).json({ error: "Service is already in progress." });
        return;
      }
      if (booking.status === "COMPLETED") {
        res.status(400).json({ error: "Service has already been completed." });
        return;
      }
      if (booking.status !== "PARTNER_ARRIVED") {
        res.status(400).json({
          error: "Partner must mark ARRIVED at doorstep before verifying Start OTP.",
          code: "PARTNER_NOT_ARRIVED",
        });
        return;
      }
    } else if (booking.status !== "IN_PROGRESS") {
      res.status(400).json({ error: "Service must be in progress before check-out verification." });
      return;
    }

    // Fail closed: a booking without an issued OTP can never be started or completed by a worker.
    if (!(booking as any)[step.otpField]) {
      res.status(409).json({
        error: `No ${step.label} code was issued for this booking. Contact operations support.`,
        code: "OTP_NOT_ISSUED",
      });
      return;
    }

    const claimed: any = await Booking.findOneAndUpdate(
      { bookingId, status: step.from as any, [step.attemptsField]: { $not: { $gte: MAX_OTP_ATTEMPTS } } },
      { $inc: { [step.attemptsField]: 1 } },
      { returnDocument: "after" },
    ).lean();
    if (!claimed) {
      const now = await Booking.findOne({ bookingId }).lean();
      if (now && now.status === step.from) {
        res.status(429).json({ error: `Too many failed ${step.label} attempts. Verification is locked. Please contact support.` });
      } else {
        res.status(409).json({ error: "The job changed while verifying. Reload and try again.", code: "BOOKING_STATE_CONFLICT" });
      }
      return;
    }

    if (!secureOtpCompare(otp, claimed[step.otpField])) {
      res.status(400).json({
        error: type === "START"
          ? "Invalid check-in verification code. Please confirm with customer."
          : "Invalid completion verification code. Please confirm with customer.",
        remainingAttempts: Math.max(0, MAX_OTP_ATTEMPTS - (claimed[step.attemptsField] || 0)),
      });
      return;
    }

    const stamp = new Date();
    const transitioned: any = await Booking.findOneAndUpdate(
      { bookingId, status: step.from as any },
      { $set: { status: step.to, [step.stampField]: stamp, [step.attemptsField]: 0 } },
      { returnDocument: "after" },
    ).lean();
    if (!transitioned) {
      res.status(409).json({ error: "This step was already recorded or the job changed. Reload the job.", code: "BOOKING_STATE_CONFLICT" });
      return;
    }

    if (assignment) {
      await Assignment.updateOne(
        { _id: assignment._id, status: { $nin: ["REJECTED", "CANCELLED", "COMPLETED", "EXPIRED"] } },
        {
          $set: { status: step.to },
          $push: {
            statusHistory: {
              status: step.to,
              changedBy: partnerUid,
              changedAt: stamp,
              note: type === "START" ? "Customer Start OTP verified successfully at doorstep" : "Customer End OTP verified successfully. Job completed.",
            },
          },
        },
      );
    }

    if (type === "START") {
      dispatchLifecycleNotification({
        type: "JOB_STARTED",
        recipientUid: transitioned.customerUid,
        bookingId: transitioned.bookingId,
      });
      res.json({ success: true, newStatus: "IN_PROGRESS", startedAt: stamp.toISOString(), serverNow: new Date().toISOString() });
      return;
    }

    dispatchLifecycleNotification({
      type: "JOB_COMPLETED",
      recipientUid: transitioned.customerUid,
      bookingId: transitioned.bookingId,
    });
    // Authoritatively generate immutable GST-compliant tax invoice (Master Spec 18.3 #4)
    generateInvoiceForBooking(transitioned.bookingId).catch(() => {});
    await LocationSession.updateMany({ bookingId, partnerUid }, { $set: { status: "STOPPED" } }).catch(() => {});
    await PartnerProfile.updateOne(
      { uid: partnerUid },
      { $set: { activeAssignment: null, dutyState: "AVAILABLE" } },
    ).catch(() => {});
    res.json({ success: true, newStatus: "COMPLETED", completedAt: stamp.toISOString() });
    return;
  } catch (err) {
    res.status(500).json({ error: "Failed to verify OTP." });
  }
}

router.post(
  [
    "/jobs/:bookingId/verify-otp",
    "/jobs/:bookingId/verify-start-otp",
    "/jobs/:bookingId/verify-end-otp",
    "/bookings/:bookingId/verify-otp",
    "/bookings/:bookingId/verify-end-otp",
  ],
  requirePartnerAuth,
  (req: AuthRequest, res: Response) => {
    if (req.path.includes("verify-start-otp") && !req.body.type) {
      req.body.type = "START";
    } else if (req.path.includes("verify-end-otp") && !req.body.type) {
      req.body.type = "END";
    }
    return handleVerifyOtp(req, res);
  },
);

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

    // Start and completion are only ever reached through the customer's OTP (/verify-otp), whether
    // or not an OTP is stored — a missing OTP must never open a bypass.
    if (status === "IN_PROGRESS" || status === "COMPLETED") {
      res.status(400).json({
        error: `${status === "IN_PROGRESS" ? "Starting" : "Completing"} a service requires the customer's ${status === "IN_PROGRESS" ? "Start" : "End"} OTP. Use /verify-otp.`,
        code: "OTP_REQUIRED",
      });
      return;
    }

    const bookingStatusMap: Record<string, string> = { EN_ROUTE: "PARTNER_EN_ROUTE", ARRIVED: "PARTNER_ARRIVED" };
    const allowedFrom: Record<string, string[]> = {
      EN_ROUTE: ["PARTNER_ASSIGNED", "PARTNER_EN_ROUTE"],
      ARRIVED: ["PARTNER_ASSIGNED", "PARTNER_EN_ROUTE", "PARTNER_ARRIVED"],
    };
    const newBookingStatus = bookingStatusMap[status]!;

    // Compare-and-set on the booking first: a cancelled/refunded/completed booking, or one held by
    // another specialist, is never moved by a worker status update.
    const moved = await Booking.findOneAndUpdate(
      { bookingId, status: { $in: allowedFrom[status]! as any[] }, "assignedPartner.partnerUid": partnerUid },
      { $set: { status: newBookingStatus } },
      { returnDocument: "after" },
    ).lean();
    if (!moved) {
      res.status(409).json({ error: `This job can no longer be marked ${status} (booking is ${booking.status}).`, code: "BOOKING_NOT_ACTIVE" });
      return;
    }

    if (status === "EN_ROUTE") {
      dispatchLifecycleNotification({
        type: "PARTNER_EN_ROUTE",
        recipientUid: moved.customerUid,
        bookingId: moved.bookingId,
        partnerName: moved.assignedPartner?.name || undefined,
      });
    } else if (status === "ARRIVED") {
      dispatchLifecycleNotification({
        type: "PARTNER_ARRIVED",
        recipientUid: moved.customerUid,
        bookingId: moved.bookingId,
        startOtp: moved.startOtp || undefined,
        partnerName: moved.assignedPartner?.name || undefined,
      });

      // Ephemeral Location Governance: Finalize aggregated travel metrics on Booking (Master Spec 21.2 / ZA-PRI-004)
      try {
        const breadcrumbs = await PartnerLocationBreadcrumb.find({ bookingId })
          .sort({ createdAt: 1 })
          .lean();
        if (breadcrumbs.length > 0) {
          let totalDistKm = 0;
          for (let i = 1; i < breadcrumbs.length; i++) {
            const prev = breadcrumbs[i - 1];
            const curr = breadcrumbs[i];
            const prevCoords = prev?.location?.coordinates;
            const currCoords = curr?.location?.coordinates;
            if (
              Array.isArray(prevCoords) &&
              Array.isArray(currCoords) &&
              typeof prevCoords[1] === "number" &&
              typeof prevCoords[0] === "number" &&
              typeof currCoords[1] === "number" &&
              typeof currCoords[0] === "number"
            ) {
              totalDistKm += calculateDistanceKm(
                prevCoords[1],
                prevCoords[0],
                currCoords[1],
                currCoords[0]
              );
            }
          }
          const firstBreadcrumb = breadcrumbs[0];
          const lastBreadcrumb = breadcrumbs[breadcrumbs.length - 1];
          if (firstBreadcrumb?.createdAt && lastBreadcrumb?.createdAt) {
            const firstTime = firstBreadcrumb.createdAt.getTime();
            const lastTime = lastBreadcrumb.createdAt.getTime();
            const durationMinutes = Math.max(1, Math.round((lastTime - firstTime) / 60000));
            const durationHours = durationMinutes / 60;
            const avgSpeed = durationHours > 0 ? Math.round((totalDistKm / durationHours) * 10) / 10 : 0;

            await Booking.updateOne(
              { bookingId },
              {
                $set: {
                  travelMetrics: {
                    totalDistanceKm: Math.round(totalDistKm * 100) / 100,
                    travelDurationMinutes: durationMinutes,
                    averageSpeedKmph: avgSpeed,
                    finalizedAt: new Date(),
                  },
                },
              }
            );
          }

        }
      } catch {
        // Non-blocking telemetry calculation
      }
    }


    await Assignment.updateOne(
      { _id: assignment._id, status: { $nin: ["REJECTED", "CANCELLED", "COMPLETED", "EXPIRED"] } },
      {
        $set: { status },
        $push: { statusHistory: { status, changedBy: partnerUid, changedAt: new Date(), note: note ?? `Status transitioned to ${status}` } },
      },
    );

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

    await PartnerProfile.updateOne(
      { uid: partnerUid },
      {
        $set: {
          location: {
            type: "Point",
            coordinates: [longitude, latitude],
          },
          locationUpdatedAt: new Date(),
          lastOnlineAt: new Date(),
        },
      },
    ).catch(() => {});

    // Ephemeral Location Data Governance (Master Spec 21.2 / ZA-PRI-004):
    // Record raw coordinate breadcrumb with 24h automatic MongoDB TTL eviction
    await PartnerLocationBreadcrumb.create({
      bookingId,
      assignmentId: assignment.assignmentId,
      partnerUid,
      location: {
        type: "Point",
        coordinates: [longitude, latitude],
      },
      accuracyMetres: accuracyMetres ?? null,
      bearingDegrees: bearingDegrees ?? null,
      speedKmph: speedKmph ?? null,
      createdAt: new Date(),
    }).catch(() => {});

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

    // Single-pending invariant: the customer answers one extension request at a time.
    const pendingExtensionConflict = {
      error: "An extension request is already pending customer approval.",
      code: "EXTENSION_ALREADY_PENDING",
    };
    if (((booking as any).extensions ?? []).some((e: any) => e.status === "PENDING")) {
      res.status(409).json(pendingExtensionConflict);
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

    // Conditional push: matches only while no extension is PENDING (`$ne` on an array field means
    // "no element equals"), so two concurrent requests cannot both create a pending extension.
    const pushed = await Booking.updateOne(
      { _id: booking._id, status: "IN_PROGRESS", "extensions.status": { $ne: "PENDING" } },
      { $push: { extensions: extensionRecord } },
    );
    if (pushed.modifiedCount !== 1) {
      const latest = await Booking.findById(booking._id).select("status").lean();
      if (latest && latest.status !== "IN_PROGRESS") {
        res.status(400).json({ error: `Cannot request extension when service status is "${latest.status}". Service must be IN_PROGRESS.` });
        return;
      }
      res.status(409).json(pendingExtensionConflict);
      return;
    }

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

const availabilityToggleSchema = z
  .object({
    isOnline: z.boolean().optional(),
    isAvailable: z.boolean().optional(),
    reason: z.string().max(250).optional(),
  })
  .refine((data) => data.isOnline !== undefined || data.isAvailable !== undefined, {
    message: "Must specify isOnline or isAvailable boolean flag.",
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

// POST & PUT /v1/partner/availability — toggle online/offline availability
async function handlePartnerAvailabilityToggle(req: AuthRequest, res: Response): Promise<void> {
  try {
    const parsed = availabilityToggleSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid availability request.", details: parsed.error.flatten().fieldErrors });
      return;
    }

    await connectMongo();
    const partnerUid = req.user!.uid;
    const isOnline = Boolean(parsed.data.isOnline ?? parsed.data.isAvailable);
    const { reason } = parsed.data;

    const partner = await PartnerProfile.findOne({ uid: partnerUid });
    if (!partner) {
      res.status(404).json({ error: "Partner profile not found." });
      return;
    }

    if (isOnline && partner.verificationStatus !== "APPROVED") {
      res.status(403).json({
        error: `Partner account is not approved for active duty. Current status: ${partner.verificationStatus}`,
        code: "PARTNER_NOT_VERIFIED",
      });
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
          code: "ACTIVE_JOB_IN_PROGRESS",
        });
        return;
      }
    }

    const nextStatus = isOnline ? "ONLINE" : "OFFLINE";
    (partner as any).isOnline = isOnline;
    (partner as any).availabilityStatus = nextStatus;
    if (isOnline) {
      (partner as any).lastOnlineAt = new Date();
      (partner as any).locationUpdatedAt = new Date();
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
}

router.post("/availability", requirePartnerAuth, handlePartnerAvailabilityToggle);
router.put("/availability", requirePartnerAuth, handlePartnerAvailabilityToggle);

// ─── Worker Availability & Schedule Management (Domain 5.3 / Master Spec §4.3) ───

const updateScheduleSchema = z.object({
  weeklySchedule: z
    .array(
      z.object({
        dayOfWeek: z.number().int().min(0).max(6),
        isWorking: z.boolean(),
        shifts: z.array(
          z
            .object({
              start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Invalid HH:mm format"),
              end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Invalid HH:mm format"),
            })
            .refine((s) => s.start < s.end, {
              message: "Shift end must be after shift start",
            }),
        ),
      }),
    )
    .optional(),
  bufferMinutes: z.number().int().min(0).max(120).optional(),
  maxDailyBookings: z.number().int().min(1).max(20).optional(),
  isActive: z.boolean().optional(),
});

const dateOverrideSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be in YYYY-MM-DD format"),
  type: z.enum(["OFF", "HOLIDAY", "LEAVE", "CUSTOM_HOURS"]),
  shifts: z
    .array(
      z
        .object({
          start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Invalid HH:mm format"),
          end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Invalid HH:mm format"),
        })
        .refine((s) => s.start < s.end, {
          message: "Shift end must be after shift start",
        }),
    )
    .optional(),
  reason: z.string().max(200).optional(),
});

// GET /v1/partner/schedule — specialist's weekly shift configuration and date overrides
router.get("/schedule", requirePartnerAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const partnerUid = req.user!.uid;
    const schedule = await getWorkerSchedule(partnerUid);
    res.json({ data: schedule });
  } catch (err: any) {
    res.status(500).json({ error: "Failed to fetch worker schedule." });
  }
});

// PUT /v1/partner/schedule — update weekly shift configuration
router.put("/schedule", requirePartnerAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const partnerUid = req.user!.uid;
    const parsed = updateScheduleSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid schedule payload.",
        details: parsed.error.flatten().fieldErrors,
      });
      return;
    }
    const updated = await updateWorkerSchedule(partnerUid, parsed.data);
    res.json({ data: updated });
  } catch (err: any) {
    res.status(500).json({ error: "Failed to update worker schedule." });
  }
});

// POST /v1/partner/schedule/overrides — add date override (LEAVE, HOLIDAY, OFF, CUSTOM_HOURS)
router.post("/schedule/overrides", requirePartnerAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const partnerUid = req.user!.uid;
    const parsed = dateOverrideSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid date override payload.",
        details: parsed.error.flatten().fieldErrors,
      });
      return;
    }
    const result = await addDateOverride(partnerUid, parsed.data);
    if (!result.success) {
      res.status(409).json({
        error: "Existing active reservations conflict with requested leave.",
        code: result.error,
        conflictingReservations: result.conflictingReservations,
      });
      return;
    }
    res.json({ data: result.schedule });
  } catch (err: any) {
    res.status(500).json({ error: "Failed to add date override." });
  }
});

// DELETE /v1/partner/schedule/overrides/:date — remove date override
router.delete("/schedule/overrides/:date", requirePartnerAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const partnerUid = req.user!.uid;
    const date = getParam(req, "date");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      res.status(400).json({ error: "Date parameter must be in YYYY-MM-DD format." });
      return;
    }
    const updated = await removeDateOverride(partnerUid, date);
    res.json({ data: updated });
  } catch (err: any) {
    res.status(500).json({ error: "Failed to remove date override." });
  }
});

// GET /v1/partner/schedule/reservations — view specialist's held and confirmed reservations
router.get("/schedule/reservations", requirePartnerAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const partnerUid = req.user!.uid;
    const dateQuery = typeof req.query.date === "string" ? req.query.date : undefined;
    if (dateQuery && !/^\d{4}-\d{2}-\d{2}$/.test(dateQuery)) {
      res.status(400).json({ error: "Date query parameter must be in YYYY-MM-DD format." });
      return;
    }
    const reservations = await getPartnerReservations(partnerUid, dateQuery);
    res.json({ data: reservations });
  } catch (err: any) {
    res.status(500).json({ error: "Failed to fetch reservations." });
  }
});

// ─── Partner Earnings & Payout Breakdown (ZA-PAR-004 / Master Spec §4.7) ──────

// Earnings formula, summary and payout logic live in services/partner-earnings.ts (CDE-001).
// Re-exported here so existing importers (admin routes, tests) keep working.
export {
  calculatePartnerJobEarnings,
  computePartnerEarningsSummary,
  type PartnerJobEarnings,
  type PartnerEarningsSummary,
} from "../services/partner-earnings.js";

// GET /v1/partner/earnings — Specialist Earnings, History & Net Payout Summary (ZA-PAR-004)
router.get("/earnings", requirePartnerAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const partnerUid = req.user!.uid;

    // All payouts and line items: settled/pending are exact, never truncated (CDE-001).
    const summary = await loadPartnerEarningsSummary(partnerUid);

    res.json({
      data: summary,
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to calculate partner earnings." });
  }
});

export default router;
