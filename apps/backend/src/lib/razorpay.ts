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
  // Every gateway call goes through here, so a live key outside production (or a test key in
  // production) can never reach Razorpay, even from a code path that forgot to check first.
  const status = getPaymentGatewayStatus();
  if (!status.configured) {
    throw new Error(`Razorpay is unavailable: ${status.code}.`);
  }
  return { keyId: kId, keySecret: kSec };
}

/**
 * Razorpay REST base URL. Production and staging always use api.razorpay.com. In local dev/tests, a
 * loopback-only override (RAZORPAY_API_BASE_URL=http://127.0.0.1:<port>) lets local browser E2E
 * run against a stub gateway; any non-loopback value is ignored, so it can never redirect
 * payment traffic to a third party.
 */
export function getRazorpayApiBase(): string {
  const override = (process.env["RAZORPAY_API_BASE_URL"] ?? "").trim();
  // Local development / tests only: never staging, where a stub could confirm real bookings (finding #10).
  if (override && isLocalDevEnv()) {
    try {
      const u = new URL(override);
      if (u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost")) {
        return override.replace(/\/$/, "");
      }
    } catch {
      // ignored: fall back to the real gateway
    }
  }
  return "https://api.razorpay.com";
}

export type RazorpayKeyMode = "test" | "live" | "unknown";

/** Razorpay key ids carry their mode in the prefix: rzp_test_… (sandbox) or rzp_live_… (real money). */
export function getRazorpayKeyMode(keyId: string): RazorpayKeyMode {
  if (keyId.startsWith("rzp_test_")) return "test";
  if (keyId.startsWith("rzp_live_")) return "live";
  return "unknown";
}

export type PaymentGatewayUnavailableCode =
  | "PAYMENT_GATEWAY_NOT_CONFIGURED"
  | "PAYMENT_GATEWAY_LIVE_KEY_OUTSIDE_PRODUCTION"
  | "PAYMENT_GATEWAY_TEST_KEY_IN_PRODUCTION"
  | "PAYMENT_GATEWAY_KEY_UNRECOGNISED";

export interface PaymentGatewayStatus {
  configured: boolean;
  /** "test" means Razorpay sandbox: no real money moves. Null when unavailable. */
  mode: "test" | "live" | null;
  code: PaymentGatewayUnavailableCode | null;
  /** Operator-facing reason. Never contains a key or secret. */
  reason: string | null;
}

function isProductionEnv(): boolean {
  const env = (process.env["NODE_ENV"] ?? "").trim().toLowerCase();
  return env === "production" || env === "prod";
}

/** Local development / automated tests only (mirrors env-validator isLocalDev). */
function isLocalDevEnv(): boolean {
  const env = (process.env["NODE_ENV"] ?? "").trim().toLowerCase();
  return ["development", "dev", "local", "test"].includes(env);
}

/** Environments allowed to take sandbox (rzp_test_) payments: local dev and explicit pre-production. */
function isSandboxAllowedEnv(): boolean {
  const env = (process.env["NODE_ENV"] ?? "").trim().toLowerCase();
  return isLocalDevEnv() || ["staging", "stage", "preview", "qa"].includes(env);
}

/**
 * Single source of truth for whether online payment can run.
 * - Missing key id or secret: unavailable (never a simulated success).
 * - Live keys outside production: refused, so local/staging can never charge real money.
 * - Test keys in production: refused, so production can never "accept" sandbox payments.
 */
export function getPaymentGatewayStatus(): PaymentGatewayStatus {
  const kId = (process.env["RAZORPAY_KEY_ID"] ?? "").trim();
  const kSec = (process.env["RAZORPAY_KEY_SECRET"] ?? "").trim();
  if (!kId || !kSec) {
    return {
      configured: false,
      mode: null,
      code: "PAYMENT_GATEWAY_NOT_CONFIGURED",
      reason: "RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET are not set.",
    };
  }
  const mode = getRazorpayKeyMode(kId);
  const prod = isProductionEnv();
  if (mode === "unknown") {
    return {
      configured: false,
      mode: null,
      code: "PAYMENT_GATEWAY_KEY_UNRECOGNISED",
      reason: "RAZORPAY_KEY_ID must start with rzp_test_ or rzp_live_.",
    };
  }
  if (mode === "live" && !prod) {
    return {
      configured: false,
      mode: null,
      code: "PAYMENT_GATEWAY_LIVE_KEY_OUTSIDE_PRODUCTION",
      reason: "Live Razorpay keys are refused outside production. Use rzp_test_ keys locally.",
    };
  }
  // Fail closed: an unset or unknown NODE_ENV may be a production deployment (finding #5).
  if (mode === "test" && (prod || !isSandboxAllowedEnv())) {
    return {
      configured: false,
      mode: null,
      code: "PAYMENT_GATEWAY_TEST_KEY_IN_PRODUCTION",
      reason: "Razorpay test keys are accepted only in local, staging, preview or QA environments.",
    };
  }
  return { configured: true, mode, code: null, reason: null };
}

/**
 * Returns true only when Razorpay credentials are present AND their mode matches the environment.
 */
export function isRazorpayConfigured(): boolean {
  return getPaymentGatewayStatus().configured;
}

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
  const response = await fetch(`${getRazorpayApiBase()}/v1/orders`, {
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
  const response = await fetch(`${getRazorpayApiBase()}/v1/orders/${orderId}`, {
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
  const response = await fetch(`${getRazorpayApiBase()}/v1/orders/${orderId}/payments`, {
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

export interface RazorpayPaymentDetails {
  id: string;
  entity: string;
  amount: number;
  currency: string;
  status: "created" | "authorized" | "captured" | "refunded" | "failed";
  order_id: string;
  method?: string;
  captured?: boolean;
  [key: string]: any;
}

/**
 * Fetches an individual payment from Razorpay by ID.
 */
export async function fetchRazorpayPayment(paymentId: string): Promise<RazorpayPaymentDetails> {
  const { keyId, keySecret } = getRazorpayCredentials();
  const response = await fetch(`${getRazorpayApiBase()}/v1/payments/${paymentId}`, {
    method: "GET",
    headers: {
      authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`,
    },
  });
  if (!response.ok) {
    throw new Error(`Razorpay fetch payment failed with HTTP ${response.status}.`);
  }
  return response.json() as Promise<RazorpayPaymentDetails>;
}

/**
 * Issues a refund for a payment via the Razorpay REST API.
 */
/**
 * A gateway call that failed. `ambiguous` = we cannot know whether Razorpay acted on it (network error,
 * timeout, 408/429/5xx): the operation may have happened and must be verified against provider state
 * before anything is retried. A definite rejection (other 4xx) did not happen.
 */
export class RazorpayRequestError extends Error {
  constructor(
    message: string,
    readonly httpStatus: number | null,
    readonly ambiguous: boolean,
  ) {
    super(message);
    this.name = "RazorpayRequestError";
  }
}

/** Gateway calls must finish well inside the 2-minute in-doubt grace period (CDE-011). */
const RAZORPAY_REFUND_TIMEOUT_MS = 20_000;

function isAmbiguousStatus(status: number): boolean {
  return status >= 500 || status === 408 || status === 429;
}

export async function createRazorpayRefund(input: {
  paymentId: string;
  amountPaise?: number;
  notes?: Record<string, string>;
}): Promise<RazorpayRefund> {
  const { keyId, keySecret } = getRazorpayCredentials();
  let response: Response;
  try {
    response = await fetch(`${getRazorpayApiBase()}/v1/payments/${input.paymentId}/refund`, {
      method: "POST",
      signal: AbortSignal.timeout(RAZORPAY_REFUND_TIMEOUT_MS),
      headers: {
        authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        ...(input.amountPaise ? { amount: input.amountPaise } : {}),
        ...(input.notes ? { notes: input.notes } : {}),
      }),
    });
  } catch (err) {
    throw new RazorpayRequestError(`Razorpay refund request did not complete: ${(err as Error)?.message}`, null, true);
  }
  if (!response.ok) {
    throw new RazorpayRequestError(`Razorpay refund failed with HTTP ${response.status}.`, response.status, isAmbiguousStatus(response.status));
  }
  try {
    return (await response.json()) as RazorpayRefund;
  } catch (err) {
    // Accepted (2xx) but unreadable: the refund exists, its details must be read back from the provider.
    throw new RazorpayRequestError(`Razorpay refund response unreadable: ${(err as Error)?.message}`, response.status, true);
  }
}

/** Every refund Razorpay holds for a payment (provider truth for reconciliation). */
export async function fetchRazorpayRefunds(paymentId: string): Promise<RazorpayRefund[]> {
  const { keyId, keySecret } = getRazorpayCredentials();
  let response: Response;
  try {
    response = await fetch(`${getRazorpayApiBase()}/v1/payments/${paymentId}/refunds`, {
      method: "GET",
      signal: AbortSignal.timeout(RAZORPAY_REFUND_TIMEOUT_MS),
      headers: { authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}` },
    });
  } catch (err) {
    throw new RazorpayRequestError(`Razorpay refund lookup did not complete: ${(err as Error)?.message}`, null, true);
  }
  if (!response.ok) {
    throw new RazorpayRequestError(`Razorpay refund lookup failed with HTTP ${response.status}.`, response.status, isAmbiguousStatus(response.status));
  }
  const body = (await response.json()) as { items?: RazorpayRefund[] };
  return Array.isArray(body.items) ? body.items : [];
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
  if (!isRazorpayConfigured()) return false;
  let secret: string;
  try {
    secret = getRazorpayCredentials().keySecret;
  } catch {
    return false;
  }
  if (!/^[0-9a-f]{64}$/i.test(signature)) return false;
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
