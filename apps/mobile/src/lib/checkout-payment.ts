/**
 * Customer checkout payment orchestration (TSK-PAYMENT-WORKER-UX-001, P0).
 *
 * One awaited flow from "gateway order created" to a server-verified outcome:
 *   open Razorpay Checkout → customer pays / cancels / fails → server verifies → outcome.
 *
 * Rules this module enforces on the client:
 *  - Success is reported ONLY when the backend says the booking is live and PAID.
 *    A gateway callback, a dismissed modal or a missing SDK is never success.
 *  - The promise does not settle while the payment window is open, so the caller keeps its
 *    "submitting" lock for the whole payment (no double taps behind the modal).
 *  - A missing SDK or missing gateway configuration is an explicit outcome, never a fallback.
 *
 * The SDK loaders and API calls are injected so the flow is unit-tested without a browser.
 */

export interface GatewayOrder {
  bookingId: string;
  orderId: string;
  amountPaise: number;
  currency: string;
  keyId: string;
  /** "test" = Razorpay sandbox: no real money moves. */
  mode: "test" | "live" | null;
  merchantName?: string;
  description?: string;
}

export interface GatewaySuccessResponse {
  razorpay_order_id?: string;
  razorpay_payment_id?: string;
  razorpay_signature?: string;
}

export type CheckoutOutcome =
  | { kind: "paid"; bookingId: string; bookingStatus: string }
  /** Customer closed the payment window. Nothing was charged; the order stays payable. */
  | { kind: "cancelled"; lastFailure: string | null }
  /** The gateway declined or errored. Nothing was confirmed. */
  | { kind: "failed"; message: string }
  /** The gateway reported success but the server has not confirmed it yet. Do not show success. */
  | { kind: "verification_pending"; message: string }
  /** No payment window could be opened (SDK missing/blocked). */
  | { kind: "unavailable"; message: string };

export interface VerifyResult {
  data: { bookingId: string; status: string; paymentStatus?: string };
}

export interface CheckoutDeps {
  platform: "web" | "ios" | "android" | string;
  /** Resolves the browser Razorpay constructor, or null if the script could not load. */
  loadWebCheckout: () => Promise<any | null>;
  /** Returns react-native-razorpay's module, or null when not linked (e.g. Expo Go). */
  loadNativeCheckout: () => any | null;
  verify: (body: {
    bookingId: string;
    razorpayOrderId: string;
    razorpayPaymentId: string;
    razorpaySignature: string;
  }) => Promise<any>;
  /** Server-side success test for the verify response. Defaults to "booking live and PAID". */
  isPaid?: (verifyResponse: any) => boolean;
  /** Optional gateway poll used once when client verification itself errors. */
  reconcile?: (bookingId: string) => Promise<{ reconciled: boolean; status: string }>;
  brandColor?: string;
  prefill?: { contact?: string; name?: string };
}

const LIVE_PAID_STATUSES = new Set([
  "CONFIRMED",
  "PARTNER_ASSIGNED",
  "PARTNER_EN_ROUTE",
  "PARTNER_ARRIVED",
  "IN_PROGRESS",
  "COMPLETED",
]);

export function isConfirmedAndPaid(result: VerifyResult["data"] | undefined | null): boolean {
  if (!result) return false;
  return LIVE_PAID_STATUSES.has(result.status) && result.paymentStatus === "PAID";
}

/**
 * The payment succeeded but the booked time could no longer be kept (CDE-007): the booking sits in
 * ASSIGNMENT_FAILED with paymentStatus PAID and an open recovery case (new time or full refund).
 * This is a successful payment, never "verifying with the bank" and never "pay again".
 */
export function isPaidNeedsRecovery(result: VerifyResult["data"] | undefined | null): boolean {
  return Boolean(result && result.status === "ASSIGNMENT_FAILED" && result.paymentStatus === "PAID");
}

/** True for unconfigured gateway credentials where retry is impossible without server-side configuration. */
export function isGatewayConfigurationError(err: unknown): boolean {
  const e = err as { status?: number; code?: string } | null;
  if (!e) return false;
  const code = typeof e.code === "string" ? e.code : "";
  return (
    code === "PAYMENT_GATEWAY_NOT_CONFIGURED" ||
    code === "PAYMENT_GATEWAY_KEY_UNRECOGNISED" ||
    code === "PAYMENT_GATEWAY_LIVE_KEY_OUTSIDE_PRODUCTION" ||
    code === "PAYMENT_GATEWAY_TEST_KEY_IN_PRODUCTION"
  );
}

/** True for the explicit "gateway cannot run here" errors from POST /payments/orders. */
export function isGatewayUnavailableError(err: unknown): boolean {
  const e = err as { status?: number; code?: string } | null;
  if (!e) return false;
  return (
    isGatewayConfigurationError(err) ||
    e.status === 503 ||
    (typeof e.code === "string" && e.code.startsWith("PAYMENT_GATEWAY_"))
  );
}

type GatewayResult =
  | { type: "success"; response: GatewaySuccessResponse }
  | { type: "dismissed"; lastFailure: string | null }
  | { type: "uncertain"; message: string }
  | { type: "unavailable"; message: string };

function checkoutOptions(order: GatewayOrder, deps: CheckoutDeps) {
  return {
    key: order.keyId,
    amount: order.amountPaise,
    currency: order.currency || "INR",
    name: order.merchantName || "ZoAssist",
    description: order.description || `Booking ${order.bookingId}`,
    order_id: order.orderId,
    theme: { color: deps.brandColor || "#0d5c58" },
    ...(deps.prefill ? { prefill: deps.prefill } : {}),
    notes: { bookingId: order.bookingId },
  };
}

async function openWeb(order: GatewayOrder, deps: CheckoutDeps): Promise<GatewayResult> {
  const Razorpay = await deps.loadWebCheckout();
  if (!Razorpay) {
    return {
      type: "unavailable",
      message: "We couldn't open the secure payment window. Check your connection or disable content blockers, then try again.",
    };
  }
  return new Promise<GatewayResult>((resolve) => {
    let settled = false;
    let lastFailure: string | null = null;
    const finish = (r: GatewayResult) => {
      if (settled) return;
      settled = true;
      resolve(r);
    };
    let rzp: any;
    try {
      rzp = new Razorpay({
        ...checkoutOptions(order, deps),
        handler: (response: GatewaySuccessResponse) => finish({ type: "success", response }),
        modal: {
          // Razorpay keeps the window open after a declined attempt so the customer can retry;
          // remember why, so a later close can say what happened.
          ondismiss: () => finish({ type: "dismissed", lastFailure }),
          confirm_close: true,
        },
      });
      rzp.on?.("payment.failed", (resp: any) => {
        lastFailure = resp?.error?.description || "The payment was declined.";
      });
      rzp.open();
    } catch {
      finish({ type: "unavailable", message: "We couldn't open the secure payment window. Please try again." });
    }
  });
}

/** Trims and ends the text with a full stop so joined messages read correctly. */
function sentence(text: string): string {
  const t = text.trim();
  return t && !/[.!?]$/.test(t) ? `${t}.` : t;
}

async function openNative(order: GatewayOrder, deps: CheckoutDeps): Promise<GatewayResult> {
  const mod = deps.loadNativeCheckout();
  const RazorpayCheckout = mod?.default ?? mod;
  if (!RazorpayCheckout || typeof RazorpayCheckout.open !== "function") {
    return {
      type: "unavailable",
      message: "Payments need the full ZoAssist app build. This preview build can't open the payment window.",
    };
  }
  try {
    const response = await RazorpayCheckout.open(checkoutOptions(order, deps));
    return { type: "success", response: response ?? {} };
  } catch (err: any) {
    const description = String(err?.description ?? err?.error?.description ?? "");
    // Numeric SDK error codes differ by platform (a network error can share a "cancel" code), so
    // only an explicit cancellation counts as one; anything else never claims "not charged".
    if (/cancel/i.test(description)) return { type: "dismissed", lastFailure: null };
    return {
      type: "uncertain",
      message: `${sentence(description) || "We couldn't check the payment status."} Don't pay again until you've checked whether the payment went through.`,
    };
  }
}

/**
 * Opens the gateway for an already-created order and resolves only with a server-verified outcome.
 */
export async function payForBooking(order: GatewayOrder, deps: CheckoutDeps): Promise<CheckoutOutcome> {
  const result = deps.platform === "web" ? await openWeb(order, deps) : await openNative(order, deps);

  if (result.type === "unavailable") return { kind: "unavailable", message: result.message };
  if (result.type === "dismissed") return { kind: "cancelled", lastFailure: result.lastFailure };
  if (result.type === "uncertain") return { kind: "verification_pending", message: result.message };

  const r = result.response;
  if (!r.razorpay_payment_id || !r.razorpay_signature) {
    return {
      kind: "verification_pending",
      message: "We couldn't verify the result from the payment window. Don't pay again until you've checked whether the payment went through.",
    };
  }

  try {
    const verified = await deps.verify({
      bookingId: order.bookingId,
      razorpayOrderId: r.razorpay_order_id || order.orderId,
      razorpayPaymentId: r.razorpay_payment_id,
      razorpaySignature: r.razorpay_signature,
    });
    const paid = deps.isPaid
      ? deps.isPaid(verified)
      : verified?.data?.bookingId === order.bookingId &&
        (isConfirmedAndPaid(verified.data) || isPaidNeedsRecovery(verified.data));
    if (paid) {
      return { kind: "paid", bookingId: order.bookingId, bookingStatus: String(verified?.data?.status ?? "CONFIRMED") };
    }
    return {
      kind: "verification_pending",
      message: "We couldn't confirm the payment yet. Don't pay again. Check the status in My Bookings.",
    };
  } catch (err: any) {
    // The gateway said the payment succeeded, so money may have moved even when the server
    // rejects it (e.g. the booking expired and the capture was flagged for refund). Never offer
    // "pay again" here: report the server's message as a pending outcome (review #9).
    if (err?.status && err.status >= 400 && err.status < 500 && err.status !== 401 && err.status !== 408 && err.status !== 429) {
      return {
        kind: "verification_pending",
        message: `${sentence(String(err?.message || "")) || "We couldn't confirm this payment."} Don't pay again. If you were charged, it will be refunded.`,
      };
    }
    if (deps.reconcile) {
      try {
        const rec = await deps.reconcile(order.bookingId);
        if (rec?.reconciled && (LIVE_PAID_STATUSES.has(rec.status) || rec.status === "ASSIGNMENT_FAILED")) {
          return { kind: "paid", bookingId: order.bookingId, bookingStatus: rec.status };
        }
      } catch {
        // fall through to pending
      }
    }
    return {
      kind: "verification_pending",
      message: "We couldn't confirm whether your payment went through. Don't pay again. Check the status in My Bookings.",
    };
  }
}

/** Loads Razorpay's hosted checkout.js once per page. Resolves the constructor or null. */
export function loadRazorpayWebCheckout(): Promise<any | null> {
  return new Promise((resolve) => {
    const g = globalThis as any;
    if (typeof g.window === "undefined" || typeof g.document === "undefined") return resolve(null);
    if (g.window.Razorpay) return resolve(g.window.Razorpay);
    const doc = g.document;
    const src = "https://checkout.razorpay.com/v1/checkout.js";
    let finished = false;
    const done = (ok: boolean) => {
      if (finished) return;
      finished = true;
      resolve(ok && g.window.Razorpay ? g.window.Razorpay : null);
    };
    // Never leave checkout locked: an existing tag that already failed fires no further events.
    setTimeout(() => done(Boolean(g.window.Razorpay)), 15000);
    const existing = doc.querySelector(`script[src="${src}"]`);
    if (existing) {
      existing.addEventListener("load", () => done(true));
      existing.addEventListener("error", () => done(false));
      return;
    }
    const script = doc.createElement("script");
    script.src = src;
    script.async = true;
    script.onload = () => done(true);
    script.onerror = () => done(false);
    doc.body.appendChild(script);
  });
}
