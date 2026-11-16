import { createHmac, timingSafeEqual } from "node:crypto";

export interface RazorpayCredentials {
  keyId: string;
  keySecret: string;
}

/**
 * Authoritative helper for reading Razorpay credentials dynamically.
 * Fails fast with descriptive error if credentials are not configured.
 */
export function getRazorpayCredentials(): RazorpayCredentials {
  const kId = (process.env["RAZORPAY_KEY_ID"] ?? "").trim();
  const kSec = (process.env["RAZORPAY_KEY_SECRET"] ?? "").trim();
  if (!kId || !kSec) {
    throw new Error("Razorpay credentials are not configured.");
  }
  return { keyId: kId, keySecret: kSec };
}

/**
 * Returns true if Razorpay key ID and secret are configured.
 */
export function isRazorpayConfigured(): boolean {
  const kId = (process.env["RAZORPAY_KEY_ID"] ?? "").trim();
  const kSec = (process.env["RAZORPAY_KEY_SECRET"] ?? "").trim();
  return Boolean(kId && kSec);
}

export const razorpayConfigured = isRazorpayConfigured();

export function getRazorpayKeyId(): string {
  const { keyId } = getRazorpayCredentials();
  return keyId;
}

export function getRazorpayWebhookSecret(): string | null {
  const secret = (process.env["RAZORPAY_WEBHOOK_SECRET"] ?? "").trim();
  return secret.length > 0 ? secret : null;
}

export interface RazorpayOrder {
  id: string;
  amount: number;
  currency: string;
  receipt: string;
  status: string;
}

export interface RazorpayRefund {
  id: string;
  payment_id: string;
  amount: number;
  currency: string;
  status: string;
  notes?: Record<string, string>;
}

/**
 * Creates a Razorpay order via the REST API.
 * Throws if credentials are not configured or the API call fails.
 */
export async function createRazorpayOrder(input: {
  amountPaise: number;
  receipt: string;
}): Promise<RazorpayOrder> {
  const { keyId, keySecret } = getRazorpayCredentials();
  const response = await fetch("https://api.razorpay.com/v1/orders", {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      amount: input.amountPaise,
      currency: "INR",
      receipt: input.receipt,
      payment_capture: 1,
    }),
  });
  if (!response.ok) {
    throw new Error(
      `Razorpay order creation failed with HTTP ${response.status}.`,
    );
  }
  return response.json() as Promise<RazorpayOrder>;
}

/**
 * Fetches an existing order from Razorpay to verify live status.
 */
export async function fetchRazorpayOrder(orderId: string): Promise<RazorpayOrder> {
  const { keyId, keySecret } = getRazorpayCredentials();
  const response = await fetch(`https://api.razorpay.com/v1/orders/${orderId}`, {
    method: "GET",
    headers: {
      authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`,
    },
  });
  if (!response.ok) {
    throw new Error(`Razorpay fetch order failed with HTTP ${response.status}.`);
  }
  return response.json() as Promise<RazorpayOrder>;
}

/**
 * Fetches payments associated with a Razorpay order.
 */
export async function fetchRazorpayOrderPayments(orderId: string): Promise<{ items: any[] }> {
  const { keyId, keySecret } = getRazorpayCredentials();
  const response = await fetch(`https://api.razorpay.com/v1/orders/${orderId}/payments`, {
    method: "GET",
    headers: {
      authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`,
    },
  });
  if (!response.ok) {
    throw new Error(`Razorpay fetch order payments failed with HTTP ${response.status}.`);
  }
  return response.json() as Promise<{ items: any[] }>;
}

/**
 * Issues a refund for a payment via the Razorpay REST API.
 */
export async function createRazorpayRefund(input: {
  paymentId: string;
  amountPaise?: number;
  notes?: Record<string, string>;
}): Promise<RazorpayRefund> {
  const { keyId, keySecret } = getRazorpayCredentials();
  const response = await fetch(`https://api.razorpay.com/v1/payments/${input.paymentId}/refund`, {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      ...(input.amountPaise ? { amount: input.amountPaise } : {}),
      ...(input.notes ? { notes: input.notes } : {}),
    }),
  });
  if (!response.ok) {
    throw new Error(`Razorpay refund failed with HTTP ${response.status}.`);
  }
  return response.json() as Promise<RazorpayRefund>;
}

/**
 * Verifies a Razorpay webhook signature using timing-safe comparison.
 * Returns false when the webhook secret is not configured.
 */
export function verifyRazorpayWebhook(
  rawBody: string,
  signature: string | null,
): boolean {
  const secret = getRazorpayWebhookSecret();
  if (!secret || !signature) return false;
  const expected = createHmac("sha256", secret)
    .update(rawBody)
    .digest("hex");
  const expectedBuf = Buffer.from(expected, "hex");
  const signatureBuf = Buffer.from(signature, "hex");
  if (expectedBuf.length !== signatureBuf.length) return false;
  return timingSafeEqual(expectedBuf, signatureBuf);
}

export function verifyRazorpayPaymentSignature(
  orderId: string,
  paymentId: string,
  signature: string,
): boolean {
  if (!signature) return false;
  let secret: string;
  try {
    secret = getRazorpayCredentials().keySecret;
  } catch {
    return false;
  }
  const payload = `${orderId}|${paymentId}`;
  const expected = createHmac("sha256", secret).update(payload).digest("hex");
  const expectedBuf = Buffer.from(expected, "hex");
  const signatureBuf = Buffer.from(signature, "hex");
  if (expectedBuf.length !== signatureBuf.length) return false;
  return timingSafeEqual(expectedBuf, signatureBuf);
}

export const RAZORPAY_WEBHOOK_EVENT = {
  PAYMENT_CAPTURED: "payment.captured",
  PAYMENT_FAILED: "payment.failed",
  REFUND_CREATED: "refund.created",
  REFUND_PROCESSED: "refund.processed",
  ORDER_PAID: "order.paid",
} as const;
