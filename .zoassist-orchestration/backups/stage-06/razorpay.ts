import { createHmac, timingSafeEqual } from "node:crypto";

const keyId = process.env["RAZORPAY_KEY_ID"];
const keySecret = process.env["RAZORPAY_KEY_SECRET"];
const webhookSecret = process.env["RAZORPAY_WEBHOOK_SECRET"];

export const razorpayConfigured = Boolean(keyId && keySecret);

export interface RazorpayOrder {
  id: string;
  amount: number;
  currency: string;
  receipt: string;
  status: string;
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
 * Verifies a Razorpay webhook signature using timing-safe comparison.
 * Returns false when the webhook secret is not configured.
 */
export function verifyRazorpayWebhook(
  rawBody: string,
  signature: string | null,
): boolean {
  if (!webhookSecret || !signature) return false;
  const expected = createHmac("sha256", webhookSecret)
    .update(rawBody)
    .digest("hex");
  const expectedBuf = Buffer.from(expected, "hex");
  const signatureBuf = Buffer.from(signature, "hex");
  if (expectedBuf.length !== signatureBuf.length) return false;
  return timingSafeEqual(expectedBuf, signatureBuf);
}

export function getRazorpayKeyId(): string {
  if (!keyId) throw new Error("Razorpay key ID is not configured.");
  return keyId;
}

export function verifyRazorpayPaymentSignature(
  orderId: string,
  paymentId: string,
  signature: string,
): boolean {
  if (!keySecret || !signature) return false;
  const payload = `${orderId}|${paymentId}`;
  const expected = createHmac("sha256", keySecret).update(payload).digest("hex");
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
} as const;
