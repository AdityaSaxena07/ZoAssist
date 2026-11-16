import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

const secret = process.env["QUOTE_SECRET"];

export const quoteSigningConfigured = Boolean(secret);

export interface QuoteTokenPayload {
  quoteId: string;
  serviceAreaId: string;
  totalPaise: number;
  expiresAt: string; // ISO datetime
}

/**
 * Signs a quote payload with HMAC-SHA256 using QUOTE_SECRET.
 * The token is returned to the client and must be echoed back on booking creation.
 */
export function signQuote(payload: QuoteTokenPayload): string {
  if (!secret) throw new Error("QUOTE_SECRET is not configured.");
  const data = JSON.stringify(payload);
  return createHmac("sha256", secret).update(data).digest("hex");
}

/**
 * Verifies a quote token and returns the decoded payload.
 * Throws if the token is invalid or the quote has expired.
 */
export function verifyQuoteToken(
  payload: QuoteTokenPayload,
  token: string,
): void {
  if (!secret) throw new Error("QUOTE_SECRET is not configured.");
  const expected = createHmac("sha256", secret)
    .update(JSON.stringify(payload))
    .digest("hex");

  const expectedBuf = Buffer.from(expected, "hex");
  const tokenBuf = Buffer.from(token, "hex");

  if (
    expectedBuf.length !== tokenBuf.length ||
    !timingSafeEqual(expectedBuf, tokenBuf)
  ) {
    throw new Error("Quote token is invalid.");
  }

  if (new Date(payload.expiresAt) < new Date()) {
    throw new Error("Quote has expired. Please request a new quote.");
  }
}

/** Quote TTL in milliseconds (10 minutes). */
export const QUOTE_TTL_MS = 10 * 60 * 1000;

/** Generates a new quote ID. */
export function newQuoteId(): string {
  return `QT-${randomUUID().replace(/-/g, "").toUpperCase().slice(0, 12)}`;
}
