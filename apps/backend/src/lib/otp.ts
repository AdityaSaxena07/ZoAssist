import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { OtpSession } from "../models/OtpSession.js";

/**
 * Shared OTP lifecycle for customer and partner sign-in (R10: AUTH-04, AUTH-05).
 *
 * - Codes come from crypto.randomInt, never Math.random.
 * - Each purpose has its own record, so a customer request cannot overwrite or
 *   satisfy a partner challenge for the same phone, and vice versa.
 * - Requests are throttled per phone: a resend cooldown and a rolling hourly cap.
 * - Verification claims an attempt atomically before comparing, and a correct code
 *   is consumed with a conditional delete, so concurrent guesses cannot exceed the
 *   attempt limit and a code signs in at most once.
 */

export const OTP_PURPOSE = {
  CUSTOMER_LOGIN: "CUSTOMER_LOGIN",
  PARTNER_LOGIN: "PARTNER_LOGIN",
} as const;
export type OtpPurpose = (typeof OTP_PURPOSE)[keyof typeof OTP_PURPOSE];

export const OTP_RESEND_COOLDOWN_SECONDS = 60;
export const OTP_MAX_REQUESTS_PER_HOUR = 5;
const ONE_HOUR_MS = 60 * 60 * 1000;

/** Records created before purposes existed have none; they belong to the customer flow. */
function purposeFilter(phone: string, purpose: OtpPurpose) {
  return purpose === OTP_PURPOSE.CUSTOMER_LOGIN
    ? { phone, purpose: { $ne: OTP_PURPOSE.PARTNER_LOGIN } }
    : { phone, purpose };
}

export function generateOtpCode(): string {
  return String(randomInt(100000, 1000000));
}

export function hashOtp(otp: string, salt: string): string {
  return createHmac("sha256", salt).update(otp).digest("hex");
}

export type OtpRequestCheck =
  | { allowed: true }
  | { allowed: false; reason: "COOLDOWN"; retryAfterSeconds: number }
  | { allowed: false; reason: "HOURLY_LIMIT"; retryAfterSeconds: number };

/** Applies the resend cooldown and the rolling hourly cap for one phone and purpose. */
export async function checkOtpRequestAllowed(
  phone: string,
  purpose: OtpPurpose,
  now: Date = new Date(),
): Promise<OtpRequestCheck> {
  const existing = await OtpSession.findOne(purposeFilter(phone, purpose)).sort({ createdAt: -1 }).lean();
  if (!existing) return { allowed: true };

  const sinceLastSeconds = Math.floor((now.getTime() - new Date(existing.lastRequestedAt).getTime()) / 1000);
  if (sinceLastSeconds < OTP_RESEND_COOLDOWN_SECONDS) {
    return { allowed: false, reason: "COOLDOWN", retryAfterSeconds: OTP_RESEND_COOLDOWN_SECONDS - sinceLastSeconds };
  }

  const windowStart = new Date((existing as any).windowStartedAt ?? existing.createdAt).getTime();
  const windowAgeMs = now.getTime() - windowStart;
  if (windowAgeMs < ONE_HOUR_MS && (existing.requestCountHour ?? 0) >= OTP_MAX_REQUESTS_PER_HOUR) {
    return { allowed: false, reason: "HOURLY_LIMIT", retryAfterSeconds: Math.ceil((ONE_HOUR_MS - windowAgeMs) / 1000) };
  }
  return { allowed: true };
}

/**
 * Stores a new challenge for the phone and purpose, replacing any previous code.
 * The hourly request window restarts once it is an hour old.
 */
export async function storeOtpChallenge(params: {
  phone: string;
  purpose: OtpPurpose;
  code: string;
  ttlMs: number;
  ip?: string | null;
  now?: Date;
}): Promise<void> {
  const now = params.now ?? new Date();
  const filter = purposeFilter(params.phone, params.purpose);
  const existing = await OtpSession.findOne(filter).sort({ createdAt: -1 }).lean();

  const windowStart = existing ? new Date((existing as any).windowStartedAt ?? existing.createdAt) : now;
  const windowExpired = now.getTime() - windowStart.getTime() >= ONE_HOUR_MS;
  const requestCountHour = !existing || windowExpired ? 1 : (existing.requestCountHour ?? 0) + 1;

  const salt = randomBytes(16).toString("hex");
  await OtpSession.findOneAndUpdate(
    filter,
    {
      $set: {
        phone: params.phone,
        purpose: params.purpose,
        hashedOtp: hashOtp(params.code, salt),
        salt,
        expiresAt: new Date(now.getTime() + params.ttlMs),
        attempts: 0,
        lastRequestedAt: now,
        requestCountHour,
        windowStartedAt: !existing || windowExpired ? now : windowStart,
        ip: params.ip ?? null,
      },
    },
    { upsert: true },
  );
}

export type OtpConsumeResult =
  | { status: "VERIFIED" }
  | { status: "NO_CHALLENGE" }
  | { status: "EXPIRED" }
  | { status: "LOCKED" }
  | { status: "INVALID"; remainingAttempts: number };

/**
 * Checks a submitted code against the stored challenge and consumes it on success.
 * Safe under concurrency: each guess claims an attempt with a conditional $inc,
 * and only one request can delete (and therefore redeem) a correct challenge.
 */
export async function consumeOtpChallenge(params: {
  phone: string;
  purpose: OtpPurpose;
  code: string;
  maxAttempts: number;
  now?: Date;
}): Promise<OtpConsumeResult> {
  const now = params.now ?? new Date();
  const session = await OtpSession.findOne(purposeFilter(params.phone, params.purpose)).sort({ createdAt: -1 }).lean();
  if (!session) return { status: "NO_CHALLENGE" };

  if (now > new Date(session.expiresAt)) {
    await OtpSession.deleteOne({ _id: session._id });
    return { status: "EXPIRED" };
  }

  const claimed = await OtpSession.findOneAndUpdate(
    { _id: session._id, attempts: { $lt: params.maxAttempts } },
    { $inc: { attempts: 1 } },
    { returnDocument: "after" },
  ).lean();
  if (!claimed) {
    await OtpSession.deleteOne({ _id: session._id });
    return { status: "LOCKED" };
  }

  const computed = Buffer.from(hashOtp(params.code, claimed.salt));
  const expected = Buffer.from(claimed.hashedOtp);
  const matches = computed.length === expected.length && timingSafeEqual(computed, expected);

  if (!matches) {
    return { status: "INVALID", remainingAttempts: Math.max(0, params.maxAttempts - claimed.attempts) };
  }

  // Single use: only the request that deletes this exact challenge signs in.
  const { deletedCount } = await OtpSession.deleteOne({ _id: claimed._id, hashedOtp: claimed.hashedOtp });
  return deletedCount === 1 ? { status: "VERIFIED" } : { status: "NO_CHALLENGE" };
}
