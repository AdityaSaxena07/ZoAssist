import { createHmac, createHash, randomUUID, timingSafeEqual } from "node:crypto";

function getSecret(): string {
  const secret = (process.env["QUOTE_SECRET"] ?? "").trim();
  if (!secret) throw new Error("QUOTE_SECRET is not configured.");
  return secret;
}

export const quoteSigningConfigured = Boolean(process.env["QUOTE_SECRET"]);

export interface QuoteTokenPayload {
  quoteId: string;
  serviceAreaId: string;
  totalPaise: number;
  expiresAt: string; // ISO datetime
  customerUid?: string | null;
  itemsHash?: string;
  couponCode?: string | null;
  appliedUserPassId?: string | null;
  demandPoolId?: string | null;
}

/**
 * Computes a deterministic canonical items hash (SHA-256) for a list of items.
 * Items are normalized and sorted by serviceId, optionId, qty.
 */
export function computeCanonicalItemsHash(
  items: Array<{
    serviceId: string;
    durationMinutes?: number;
    optionId?: string;
    taskOptionId?: string;
    quantity?: number;
    qty?: number;
    pricePaise?: number;
    unitPaise?: number;
    [key: string]: any;
  }>,
): string {
  if (!items || !Array.isArray(items) || items.length === 0) {
    return "";
  }
  const normalized = items.map((i) => ({
    serviceId: String(i.serviceId ?? ""),
    optionId: String(i.taskOptionId ?? i.optionId ?? ""),
    qty: Number(i.qty ?? i.quantity ?? 1),
    durationMinutes: i.durationMinutes !== undefined ? Number(i.durationMinutes) : undefined,
  }));

  normalized.sort((a, b) => {
    if (a.serviceId !== b.serviceId) return a.serviceId.localeCompare(b.serviceId);
    if (a.optionId !== b.optionId) return a.optionId.localeCompare(b.optionId);
    return (a.qty || 0) - (b.qty || 0);
  });

  return createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
}

function canonicalizePayload(payload: QuoteTokenPayload): Record<string, unknown> {
  const out: Record<string, unknown> = {
    quoteId: payload.quoteId,
    serviceAreaId: payload.serviceAreaId,
    totalPaise: payload.totalPaise,
    expiresAt: payload.expiresAt,
  };
  if (payload.customerUid !== undefined && payload.customerUid !== null) {
    out["customerUid"] = payload.customerUid;
  }
  if (payload.itemsHash !== undefined && payload.itemsHash !== null && payload.itemsHash !== "") {
    out["itemsHash"] = payload.itemsHash;
  }
  if (payload.couponCode !== undefined && payload.couponCode !== null) {
    out["couponCode"] = payload.couponCode;
  }
  if (payload.appliedUserPassId !== undefined && payload.appliedUserPassId !== null) {
    out["appliedUserPassId"] = payload.appliedUserPassId;
  }
  if (payload.demandPoolId !== undefined && payload.demandPoolId !== null) {
    out["demandPoolId"] = payload.demandPoolId;
  }
  return out;
}

/**
 * Signs a quote payload with HMAC-SHA256 using QUOTE_SECRET.
 * Encodes the canonical payload as base64url and appends the HMAC signature.
 */
export function signQuote(payload: QuoteTokenPayload): string {
  const secret = getSecret();
  const canonical = canonicalizePayload(payload);
  const data = JSON.stringify(canonical);
  const sig = createHmac("sha256", secret).update(data).digest("hex");
  const encodedData = Buffer.from(data, "utf8").toString("base64url");
  return `${encodedData}.${sig}`;
}

/**
 * Verifies a quote token and returns the verified decoded payload.
 * Throws if the token is invalid or the quote has expired.
 * Supports packed base64url tokens as well as legacy raw hex tokens for backward compatibility.
 */
export function verifyQuoteToken(
  payload: QuoteTokenPayload,
  token: string,
): QuoteTokenPayload {
  const secret = getSecret();
  if (!token || typeof token !== "string") {
    throw new Error("Quote token is invalid.");
  }

  // Packed token: base64url(JSON).sig
  if (token.includes(".")) {
    const parts = token.split(".");
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      throw new Error("Quote token is invalid.");
    }
    const [encodedData, sig] = parts;
    const rawData = Buffer.from(encodedData!, "base64url").toString("utf8");
    const expectedSig = createHmac("sha256", secret).update(rawData).digest("hex");

    const expectedBuf = Buffer.from(expectedSig, "hex");
    const tokenBuf = Buffer.from(sig!, "hex");
    if (expectedBuf.length !== tokenBuf.length || !timingSafeEqual(expectedBuf, tokenBuf)) {
      throw new Error("Quote token is invalid.");
    }

    let decodedPayload: QuoteTokenPayload;
    try {
      decodedPayload = JSON.parse(rawData);
    } catch {
      throw new Error("Quote token is invalid.");
    }

    if (
      decodedPayload.quoteId !== payload.quoteId ||
      decodedPayload.serviceAreaId !== payload.serviceAreaId ||
      decodedPayload.totalPaise !== payload.totalPaise
    ) {
      throw new Error("Quote token is invalid.");
    }

    if (new Date(decodedPayload.expiresAt) < new Date()) {
      throw new Error("Quote has expired. Please request a new quote.");
    }

    return decodedPayload;
  }

  // Legacy raw HMAC path (direct hex string)
  const canonical = canonicalizePayload(payload);
  const data = JSON.stringify(canonical);
  const expected = createHmac("sha256", secret).update(data).digest("hex");

  const expectedBuf = Buffer.from(expected, "hex");
  const tokenBuf = Buffer.from(token, "hex");

  let isValid = expectedBuf.length === tokenBuf.length && timingSafeEqual(expectedBuf, tokenBuf);

  if (!isValid) {
    const minimal = JSON.stringify({
      quoteId: payload.quoteId,
      serviceAreaId: payload.serviceAreaId,
      totalPaise: payload.totalPaise,
      expiresAt: payload.expiresAt,
    });
    const expectedMinimal = createHmac("sha256", secret).update(minimal).digest("hex");
    const expMinBuf = Buffer.from(expectedMinimal, "hex");
    if (expMinBuf.length === tokenBuf.length && timingSafeEqual(expMinBuf, tokenBuf)) {
      isValid = true;
    }
  }

  if (!isValid) {
    throw new Error("Quote token is invalid.");
  }

  if (new Date(payload.expiresAt) < new Date()) {
    throw new Error("Quote has expired. Please request a new quote.");
  }

  return payload;
}

/** Quote TTL in milliseconds (10 minutes). */
export const QUOTE_TTL_MS = 10 * 60 * 1000;

/** Generates a new quote ID. */
export function newQuoteId(): string {
  return `QT-${randomUUID().replace(/-/g, "").toUpperCase().slice(0, 12)}`;
}
