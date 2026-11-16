import { createHmac, timingSafeEqual } from "node:crypto";

const keyId = process.env["RAZORPAY_KEY_ID"];
const keySecret = process.env["RAZORPAY_KEY_SECRET"];
const webhookSecret = process.env["RAZORPAY_WEBHOOK_SECRET"];

export function isRazorpayConfigured(): boolean {
  const kId = process.env["RAZORPAY_KEY_ID"] || keyId;
  const kSec = process.env["RAZORPAY_KEY_SECRET"] || keySecret;
  return Boolean(kId && kSec);
}

export const razorpayConfigured = Boolean(keyId && keySecret);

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
  if (!keyId || !keySecret) {
    throw new Error("Razorpay credentials are not configured.");
  }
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
  if (!keyId || !keySecret) {
    throw new Error("Razorpay credentials are not configured.");
  }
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
  if (!keyId || !keySecret) {
    throw new Error("Razorpay credentials are not configured.");
  }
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
  if (!keyId || !keySecret) {
    throw new Error("Razorpay credentials are not configured.");
  }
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
  const secret = process.env["RAZORPAY_WEBHOOK_SECRET"] || webhookSecret;
  if (!secret || !signature) return false;
  const expected = createHmac("sha256", secret)
    .update(rawBody)
    .digest("hex");
  const expectedBuf = Buffer.from(expected, "hex");
  const signatureBuf = Buffer.from(signature, "hex");
  if (expectedBuf.length !== signatureBuf.length) return false;
  return timingSafeEqual(expectedBuf, signatureBuf);
}

export function getRazorpayKeyId(): string {
  const id = process.env["RAZORPAY_KEY_ID"] || keyId;
  if (!id) throw new Error("Razorpay key ID is not configured.");
  return id;
}

export function verifyRazorpayPaymentSignature(
  orderId: string,
  paymentId: string,
  signature: string,
): boolean {
  const secret = process.env["RAZORPAY_KEY_SECRET"] || keySecret;
  if (!secret || !signature) return false;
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
