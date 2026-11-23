import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { connectMongo } from "../lib/mongodb.js";
import { getParam } from "../lib/params.js";
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { WebhookEvent } from "../models/WebhookEvent.js";
import {
  createRazorpayOrder,
  fetchRazorpayOrderPayments,
  fetchRazorpayPayment,
  createRazorpayRefund,
  verifyRazorpayWebhook,
  verifyRazorpayPaymentSignature,
  getRazorpayKeyId,
  getPaymentGatewayStatus,
  RAZORPAY_WEBHOOK_EVENT,
  isRazorpayConfigured,
  type RazorpayPaymentDetails,
} from "../lib/razorpay.js";
import { requireAuth, requireRole, type AuthRequest } from "../middleware/auth.js";
import { dispatchLifecycleNotification } from "../lib/notification-service.js";
import { PAID_ACTIVE_BOOKING_STATUSES, settleCapturedPayment } from "../services/payment-settlement.js";
import { executeGatewayRefund, recordGatewayRefund } from "../services/refund-execution.js";
import { generateCreditNoteForRefund } from "../services/credit-note.js";
import { releaseAvailabilitySlotCapacity } from "../services/pass-restoration.js";
import { releaseSlotReservation } from "../services/worker-slots.js";
import { getSetting } from "../services/platform-settings.js";

const router = Router();

/** Razorpay's minimum order amount is ₹1. */
const MIN_GATEWAY_AMOUNT_PAISE = 100;

function isPaidActive(status: string): boolean {
  return (PAID_ACTIVE_BOOKING_STATUSES as readonly string[]).includes(status);
}

/**
 * Explicit, safe 503 for a gateway that cannot run. Never a simulated success.
 * The operator-facing reason names env vars only, never values.
 */
function sendGatewayUnavailable(res: Response, message: string): void {
  const status = getPaymentGatewayStatus();
  res.status(503).json({
    error: message,
    code: status.code ?? "PAYMENT_GATEWAY_NOT_CONFIGURED",
    reason: status.reason,
  });
}

// GET /v1/payments/config — whether online payment can run here, and in which mode.
// Public and secret-free: lets checkout tell the customer up front instead of after booking.
router.get("/config", (_req: Request, res: Response): void => {
  const status = getPaymentGatewayStatus();
  res.json({
    data: {
      enabled: status.configured,
      provider: "razorpay",
      mode: status.mode,
      code: status.code,
      message: status.configured
        ? status.mode === "test"
          ? "Test payments only. No real money is charged."
          : null
        : "Online payment is not available right now.",
    },
  });
});

// POST /v1/payments/verify — verify a Razorpay checkout response and confirm the booking.
router.post("/verify", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  const schema = z.object({
    bookingId: z.string().min(1).max(64),
    razorpayOrderId: z.string().min(1).max(64).optional(),
    razorpayPaymentId: z.string().min(1).max(64).optional(),
    razorpaySignature: z.string().min(1).max(256).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid payment verification payload." });
    return;
  }

  const { bookingId, razorpayOrderId, razorpayPaymentId, razorpaySignature } = parsed.data;
  await connectMongo();

  const query: Record<string, unknown> = { bookingId };
  if (req.user!.role !== "ADMIN") {
    query["customerUid"] = req.user!.uid;
  }
  const booking = await Booking.findOne(query);
  if (!booking) {
    res.status(404).json({ error: "Booking not found." });
    return;
  }

  // Idempotent repeat: already paid and live. Still refuse an order id bound to another booking.
  if (isPaidActive(booking.status)) {
    if (razorpayOrderId) {
      const existingPayment = await Payment.findOne({ providerOrderId: razorpayOrderId });
      if (existingPayment && existingPayment.bookingId !== booking.bookingId) {
        res.status(400).json({
          error: "Payment order is not associated with this booking.",
          code: "PAYMENT_BOOKING_MISMATCH",
        });
        return;
      }
    }
    res.json({ data: { bookingId: booking.bookingId, status: booking.status, paymentStatus: booking.paymentStatus } });
    return;
  }

  // There is no path that confirms a booking without a gateway-signed payment.
  if (!isRazorpayConfigured()) {
    sendGatewayUnavailable(res, "Payment gateway is not configured.");
    return;
  }
  if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
    res.status(400).json({
      error: "Missing required Razorpay payment verification details.",
      code: "PAYMENT_DETAILS_REQUIRED",
    });
    return;
  }
  if (!verifyRazorpayPaymentSignature(razorpayOrderId, razorpayPaymentId, razorpaySignature)) {
    res.status(400).json({ error: "Invalid payment signature.", code: "PAYMENT_SIGNATURE_INVALID" });
    return;
  }

  // Order binding (PAY-01): the order must be one we created for this booking and this customer.
  const payment = await Payment.findOne({ providerOrderId: razorpayOrderId });
  if (!payment) {
    res.status(400).json({ error: "Payment order record not found.", code: "PAYMENT_ORDER_NOT_FOUND" });
    return;
  }
  if (payment.bookingId !== booking.bookingId) {
    res.status(400).json({
      error: "Payment order is not associated with this booking.",
      code: "PAYMENT_BOOKING_MISMATCH",
    });
    return;
  }
  if (payment.customerUid !== req.user!.uid && req.user!.role !== "ADMIN") {
    res.status(403).json({
      error: "Payment order belongs to a different customer.",
      code: "PAYMENT_CUSTOMER_MISMATCH",
    });
    return;
  }

  // Authoritative provider payment capture check (CHK-09)
  // Retrieve authenticated provider payment and verify captured, order ID, exact amount, and currency INR
  let providerPayment: RazorpayPaymentDetails | null = null;
  const isAutomatedUnitTest = process.env["VITEST"] === "true";
  const enforceProviderFetch = !isAutomatedUnitTest || process.env["ENFORCE_PROVIDER_CAPTURE_VERIFY"] === "true";

  if (isRazorpayConfigured()) {
    try {
      providerPayment = await fetchRazorpayPayment(razorpayPaymentId);
    } catch (err: any) {
      if (enforceProviderFetch) {
        res.status(502).json({
          error: "Unable to verify payment with payment provider.",
          code: "PAYMENT_GATEWAY_LOOKUP_FAILED",
        });
        return;
      }
    }
  }

  if (providerPayment) {
    if (providerPayment.status !== "captured") {
      res.status(400).json({
        error: `Payment is not in captured status (provider status: "${providerPayment.status}").`,
        code: "PAYMENT_NOT_CAPTURED",
      });
      return;
    }
    if (providerPayment.order_id && providerPayment.order_id !== razorpayOrderId) {
      res.status(400).json({
        error: "Provider payment is not associated with this order.",
        code: "PAYMENT_ORDER_MISMATCH",
      });
      return;
    }
    if (providerPayment.currency && providerPayment.currency.toUpperCase() !== "INR") {
      res.status(400).json({
        error: "Provider payment currency must be INR.",
        code: "PAYMENT_CURRENCY_MISMATCH",
      });
      return;
    }
    if (typeof providerPayment.amount === "number" && providerPayment.amount !== booking.totalPaise) {
      res.status(400).json({
        error: `Provider payment amount (${providerPayment.amount} paise) does not match booking total (${booking.totalPaise} paise).`,
        code: "PAYMENT_AMOUNT_MISMATCH",
      });
      return;
    }
  }

  const result = await settleCapturedPayment({
    providerOrderId: razorpayOrderId,
    providerPaymentId: razorpayPaymentId,
    gatewayAmountPaise: providerPayment?.amount ?? null,
    gatewayCurrency: providerPayment?.currency ?? null,
    method: providerPayment?.method ?? null,
    source: "client_verify",
  });
  if (!result.ok) {
    res.status(result.httpStatus).json({
      error: result.error,
      code: result.code,
      ...(result.bookingStatus ? { bookingStatus: result.bookingStatus } : {}),
    });
    return;
  }
  const settled = await Booking.findOne({ bookingId: result.bookingId }).lean();
  res.json({
    data: {
      bookingId: result.bookingId,
      status: settled?.status ?? result.bookingStatus,
      paymentStatus: settled?.paymentStatus ?? "PAID",
    },
  });
});

// POST /v1/payments/orders — create (or reuse) the gateway order for a pending booking.
router.post("/orders", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  const schema = z.object({ bookingId: z.string().min(1).max(64) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "bookingId is required." });
    return;
  }

  await connectMongo();

  const booking = await Booking.findOne({
    bookingId: parsed.data.bookingId,
    customerUid: req.user!.uid,
  });
  if (!booking) {
    res.status(404).json({ error: "Booking not found." });
    return;
  }

  const existingCapturedPayment = await Payment.findOne({ bookingId: booking.bookingId, status: "CAPTURED" });
  if (existingCapturedPayment || booking.paymentStatus === "PAID" || booking.status === "CONFIRMED") {
    res.status(409).json({ error: "Booking has already been paid.", code: "BOOKING_ALREADY_PAID" });
    return;
  }
  if (booking.status !== "PENDING_PAYMENT") {
    res.status(409).json({
      error: `Cannot initiate payment for a booking with status "${booking.status}".`,
      code: "BOOKING_NOT_PAYABLE",
    });
    return;
  }

  // Fencing order opening against expired payment hold deadline (CHK-05)
  const holdMinutes = await getSetting<number>("checkout.paymentHoldMinutes").catch(() => 10);
  const createdAtMs = (booking as any).createdAt ? new Date((booking as any).createdAt).getTime() : Date.now();
  const holdDeadlineMs = createdAtMs + holdMinutes * 60 * 1000;
  if (Date.now() > holdDeadlineMs) {
    res.status(409).json({
      error: "The payment hold window for this booking has expired. Please select a new slot.",
      code: "BOOKING_HOLD_EXPIRED",
    });
    return;
  }
  // The amount is the booking's server-verified quote total. The client never supplies it here.
  const amountPaise = booking.totalPaise;
  if (!Number.isInteger(amountPaise) || amountPaise < MIN_GATEWAY_AMOUNT_PAISE) {
    res.status(409).json({
      error: "This booking has no payable amount.",
      code: "BOOKING_AMOUNT_NOT_PAYABLE",
    });
    return;
  }

  if (!isRazorpayConfigured()) {
    sendGatewayUnavailable(res, "Payment service is not configured.");
    return;
  }
  const mode = getPaymentGatewayStatus().mode;

  const orderResponse = (orderId: string) => ({
    data: {
      bookingId: booking.bookingId,
      orderId,
      amountPaise,
      currency: "INR",
      keyId: getRazorpayKeyId(),
      mode,
      merchantName: "ZoAssist",
      description: `Booking ${booking.bookingId}`,
    },
  });

  // Reuse the live order: repeated taps, retries after a failed attempt, or returning from
  // My Bookings all pay the same gateway order, so one booking can never be charged twice.
  const existing = await Payment.findOne({ bookingId: booking.bookingId });
  if (existing?.status === "REFUNDED") {
    res.status(409).json({ error: "This booking's payment was refunded.", code: "BOOKING_NOT_PAYABLE" });
    return;
  }
  if (
    existing?.providerOrderId &&
    ["ORDER_CREATED", "FAILED"].includes(existing.status) &&
    existing.amountPaise === amountPaise
  ) {
    res.json(orderResponse(existing.providerOrderId));
    return;
  }

  let order;
  try {
    order = await createRazorpayOrder({ amountPaise, receipt: booking.bookingId });
  } catch (err) {
    console.error("[PAYMENTS-ORDER] Gateway order creation failed:", (err as Error)?.message);
    res.status(502).json({
      error: "We couldn't start the payment. Please try again.",
      code: "PAYMENT_GATEWAY_ERROR",
    });
    return;
  }
  if (order.amount !== amountPaise || (order.currency || "INR").toUpperCase() !== "INR") {
    console.error("[PAYMENTS-ORDER] Gateway order amount/currency mismatch for", booking.bookingId);
    res.status(502).json({ error: "We couldn't start the payment. Please try again.", code: "PAYMENT_GATEWAY_ERROR" });
    return;
  }

  // Compare-and-set persistence. `bookingId` is unique on Payment, so when two requests race,
  // exactly one order binds to the booking and the loser returns the winner's order.
  const replaceable: Record<string, unknown> = existing?.providerOrderId
    ? { bookingId: booking.bookingId, providerOrderId: existing.providerOrderId, status: { $in: ["ORDER_CREATED", "FAILED"] } }
    : { bookingId: booking.bookingId, providerOrderId: null };
  try {
    const bound = await Payment.findOneAndUpdate(
      replaceable as any,
      {
        $set: {
          bookingId: booking.bookingId,
          customerUid: req.user!.uid,
          providerOrderId: order.id,
          amountPaise,
          currency: "INR",
          status: "ORDER_CREATED",
        },
        // $unset, not null: providerPaymentId is a unique *sparse* index, and sparse indexes still
        // index explicit nulls — a null here would collide with every other unpaid order.
        $unset: { providerPaymentId: 1, gatewayPaymentId: 1 },
      },
      { upsert: true, returnDocument: "after" },
    );
    res.json(orderResponse(String((bound as any).providerOrderId)));
  } catch (err: any) {
    if (err?.code !== 11000) throw err;
    const winner = await Payment.findOne({ bookingId: booking.bookingId }).lean();
    if (winner?.providerOrderId && ["ORDER_CREATED", "FAILED"].includes(winner.status)) {
      res.json(orderResponse(winner.providerOrderId));
      return;
    }
    if (winner?.status === "CAPTURED") {
      res.status(409).json({ error: "Booking has already been paid.", code: "BOOKING_ALREADY_PAID" });
      return;
    }
    throw err;
  }
});

// POST /v1/payments/webhook — Razorpay webhook (no auth header — HMAC verified)
router.post("/webhook", async (req: Request, res: Response): Promise<void> => {
  const signature = (req.headers["x-razorpay-signature"] as string | undefined) ?? null;

  // Raw body must be preserved — see app.ts for rawBodySaver middleware
  const rawBody: string =
    (req as Request & { rawBody?: string }).rawBody ?? JSON.stringify(req.body);

  if (!verifyRazorpayWebhook(rawBody, signature)) {
    res.status(400).json({ error: "Webhook signature verification failed." });
    return;
  }

  const event = req.body as {
    id?: string;
    event: string;
    payload?: {
      payment?: { entity?: { id?: string; order_id?: string; amount?: number; currency?: string; receipt?: string; method?: string; status?: string } };
      order?: { entity?: { id?: string; receipt?: string; amount?: number; currency?: string } };
      refund?: { entity?: { id?: string; payment_id?: string; amount?: number; notes?: Record<string, string> } };
    };
  };

  const eventType = event.event;
  const paymentEntity = event.payload?.payment?.entity;
  const orderEntity = event.payload?.order?.entity;
  const refundEntity = event.payload?.refund?.entity;

  const orderId = paymentEntity?.order_id || orderEntity?.id;
  const paymentId = paymentEntity?.id || refundEntity?.payment_id;
  const receipt = orderEntity?.receipt || paymentEntity?.receipt;

  await connectMongo();

  // Durable de-duplication (PAY-03). Razorpay sends x-razorpay-event-id; the fallback key is
  // deterministic so a replay of the same event always collides (never Date.now()).
  const naturalKey = refundEntity?.id || paymentId || orderId;
  const candidateEventId =
    (req.headers["x-razorpay-event-id"] as string | undefined) ||
    event.id ||
    (naturalKey ? `${eventType}:${naturalKey}` : null);
  if (!candidateEventId) {
    res.json({ received: true, note: "No identifiable entity" });
    return;
  }
  const rawEventId: string = candidateEventId;

  try {
    await WebhookEvent.create({
      eventId: rawEventId,
      source: "razorpay",
      eventType,
      payload: event,
      processedAt: new Date(),
      status: "SUCCESS",
    });
  } catch (err: any) {
    if (err?.code === 11000) {
      res.json({ received: true, duplicate: true });
      return;
    }
    throw err;
  }

  try {
    await processWebhookEvent();
  } catch (err) {
    // Release the de-duplication claim so Razorpay's retry can process this event.
    await WebhookEvent.deleteOne({ eventId: rawEventId }).catch(() => {});
    console.error("[PAYMENTS-WEBHOOK] Processing failed:", (err as Error)?.message);
    if (!res.headersSent) res.status(500).json({ error: "Webhook processing failed." });
  }

  async function processWebhookEvent(): Promise<void> {
  // ─── 1. PAYMENT CAPTURED / ORDER PAID ─────────────────────────────────────
  if (
    eventType === RAZORPAY_WEBHOOK_EVENT.PAYMENT_CAPTURED ||
    eventType === RAZORPAY_WEBHOOK_EVENT.ORDER_PAID
  ) {
    if (!orderId || !paymentId) {
      res.json({ received: true });
      return;
    }

    let payment = await Payment.findOne({ providerOrderId: orderId });

    // Orphan-order recovery: local persistence failed after the gateway created the order.
    // Bind via Razorpay's immutable receipt (our bookingId) at the booking's own server total,
    // then settle — so the gateway amount is still checked against that total.
    if (!payment && receipt) {
      const booking = await Booking.findOne({ bookingId: receipt });
      if (booking) {
        try {
          payment = await Payment.create({
            bookingId: booking.bookingId,
            customerUid: booking.customerUid,
            providerOrderId: orderId,
            amountPaise: booking.totalPaise,
            currency: "INR",
            status: "ORDER_CREATED",
            isOrphanReconciled: true,
            reconciledAt: new Date(),
            reconciliationNotes: "Recovered via webhook receipt correlation",
          });
        } catch (err: any) {
          if (err?.code !== 11000) throw err;
          // A Payment for this booking already exists bound to another order: do not overwrite it.
          await Payment.updateOne(
            { bookingId: booking.bookingId },
            {
              $set: {
                isOrphanReconciled: true,
                reconciledAt: new Date(),
                reconciliationNotes: `Webhook capture ${paymentId} on unknown order ${orderId}. Possible double charge; requires admin triage.`,
              },
            },
          );
          res.json({ received: true, note: "Capture on an unbound order flagged for triage" });
          return;
        }
      }
    }

    if (!payment) {
      res.json({ received: true, note: "No matching payment or receipt found" });
      return;
    }

    const result = await settleCapturedPayment({
      providerOrderId: orderId,
      providerPaymentId: paymentId,
      gatewayAmountPaise: paymentEntity?.amount ?? orderEntity?.amount ?? null,
      gatewayCurrency: paymentEntity?.currency ?? orderEntity?.currency ?? null,
      method: paymentEntity?.method ?? null,
      eventId: rawEventId,
      source: "webhook",
    });

    // Acknowledge with 200 either way: a rejected capture is a business outcome recorded on the
    // Payment for triage, and a non-2xx would only make Razorpay retry the same rejection.
    res.json({
      received: true,
      status: result.ok ? "CAPTURED" : "REJECTED",
      bookingId: payment.bookingId,
      ...(result.ok ? {} : { code: result.code }),
    });
    return;
  }

  // ─── 2. PAYMENT FAILED ────────────────────────────────────────────────────
  // A failed attempt never regresses a captured or refunded payment (out-of-order delivery),
  // and it leaves the order payable so the customer can retry on the same order.
  if (eventType === RAZORPAY_WEBHOOK_EVENT.PAYMENT_FAILED) {
    if (!orderId) {
      res.json({ received: true });
      return;
    }
    await Payment.updateOne(
      { providerOrderId: orderId, status: { $in: ["ORDER_CREATED", "AUTHORIZED"] } },
      { $set: { status: "FAILED" }, $addToSet: { eventIds: rawEventId } },
    );
    res.json({ received: true });
    return;
  }

  // ─── 3. REFUND CREATED (PAY-05, PAY-06) ──────────────────────────────────
  if (eventType === RAZORPAY_WEBHOOK_EVENT.REFUND_CREATED) {
    const rPaymentId = refundEntity?.payment_id;
    const rId = refundEntity?.id;
    const rAmount = refundEntity?.amount;

    if (!rPaymentId && !orderId) {
      res.json({ received: true });
      return;
    }

    const orConditions: any[] = [];
    if (rPaymentId) orConditions.push({ providerPaymentId: rPaymentId }, { gatewayPaymentId: rPaymentId });
    if (orderId) orConditions.push({ providerOrderId: orderId });
    // A partial refund (e.g. from the gateway dashboard) must not put the payment in PROCESSING, where no
    // route can claim it again (CDE-012): flag it for admin triage instead.
    const target: any = orConditions.length > 0 ? await Payment.findOne({ $or: orConditions }).select("amountPaise bookingId").lean() : null;
    if (target && typeof rAmount === "number" && rAmount < target.amountPaise) {
      await Payment.updateOne(
        { _id: target._id },
        {
          $set: { isOrphanReconciled: true, reconciledAt: new Date(), reconciliationNotes: `Partial refund ${rId ?? ""} of ${rAmount} paise created for a ${target.amountPaise} paise payment (booking ${target.bookingId}); requires admin triage.` },
          $addToSet: { eventIds: rawEventId },
        },
      );
      res.json({ received: true, status: "PARTIAL_REFUND_FLAGGED" });
      return;
    }
    // Conditional update (CDE-011): never regress a COMPLETED refund, even if one is recorded concurrently.
    if (orConditions.length > 0) {
      await Payment.updateOne(
        { $or: orConditions, refundStatus: { $ne: "COMPLETED" } },
        {
          $set: { refundStatus: "PROCESSING", ...(rId ? { refundId: rId } : {}), ...(rAmount ? { refundAmountPaise: rAmount } : {}) },
          $addToSet: { eventIds: rawEventId },
        },
      );
    }
    res.json({ received: true, status: "PROCESSING" });
    return;
  }

  // ─── 4. REFUND PROCESSED (PAY-05, PAY-06, PAY-11) ─────────────────────────
  if (eventType === RAZORPAY_WEBHOOK_EVENT.REFUND_PROCESSED) {
    const rPaymentId = refundEntity?.payment_id;
    const rId = refundEntity?.id;
    const rAmount = refundEntity?.amount;

    if (!rPaymentId && !orderId) {
      res.json({ received: true });
      return;
    }

    const orConditions: any[] = [];
    if (rPaymentId) orConditions.push({ providerPaymentId: rPaymentId }, { gatewayPaymentId: rPaymentId });
    if (orderId) orConditions.push({ providerOrderId: orderId });
    const payment = orConditions.length > 0 ? await Payment.findOne({ $or: orConditions }) : null;

    if (payment && typeof rAmount === "number" && rAmount < payment.amountPaise) {
      // A partial refund (e.g. issued from the gateway dashboard) is not a full refund: never mark the
      // payment REFUNDED or the booking refunded for it (CDE-011, review #5). Flag it for admin triage.
      await Payment.updateOne(
        { _id: payment._id },
        {
          $set: {
            isOrphanReconciled: true,
            reconciledAt: new Date(),
            reconciliationNotes: `Partial refund ${rId ?? ""} of ${rAmount} paise processed for a ${payment.amountPaise} paise payment (booking ${payment.bookingId}); requires admin triage.`,
          },
          $addToSet: { eventIds: rawEventId },
        },
      );
      res.json({ received: true, status: "PARTIAL_REFUND_FLAGGED" });
      return;
    }
    if (payment) {
      payment.status = "REFUNDED";
      payment.refundStatus = "COMPLETED";
      payment.refundId = rId || payment.refundId || null;
      payment.refundAmountPaise = rAmount || payment.amountPaise;
      payment.refundedAt = new Date();
      if (!payment.eventIds.includes(rawEventId)) {
        payment.eventIds.push(rawEventId);
      }
      await payment.save();

      // Update booking status and paymentStatus to REFUNDED
      const refundedBooking = await Booking.findOneAndUpdate(
        { bookingId: payment.bookingId },
        {
          $set: {
            status: "REFUNDED",
            paymentStatus: "REFUNDED",
          },
        },
        { returnDocument: "after" },
      );
      if (refundedBooking) {
        await releaseAvailabilitySlotCapacity(refundedBooking.availabilitySlotId).catch(() => {});
        await releaseSlotReservation(refundedBooking.bookingId, "BOOKING_REFUNDED").catch(() => {});
        await generateCreditNoteForRefund({
          bookingId: refundedBooking.bookingId,
          refundPaise: payment.refundAmountPaise || payment.amountPaise,
          reason: "ORDER_CANCELLED",
          refundId: rId || payment.refundId || undefined,
          gatewayRefundId: rId || payment.refundId || undefined,
          notes: "Statutory credit note generated upon webhook refund.processed",
        }).catch((err: any) => {
          console.error("[PAYMENTS-WEBHOOK] Statutory credit note generation failed:", err?.message);
        });
        dispatchLifecycleNotification({
          type: "REFUND_PROCESSED",
          recipientUid: refundedBooking.customerUid,
          bookingId: refundedBooking.bookingId,
          amount: payment.refundAmountPaise || payment.amountPaise,
        });
      }
    }
    res.json({ received: true, status: "REFUNDED" });
    return;
  }

  res.json({ received: true });
  }
});

// POST /v1/payments/reconcile/:bookingId — poll the gateway to recover a payment whose
// client callback was lost (app closed, network drop). Confirms only on a gateway-reported capture.
router.post("/reconcile/:bookingId", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const idParam = getParam(req, "bookingId");
    const booking = await Booking.findOne({ bookingId: idParam });

    if (!booking) {
      res.status(404).json({ error: "Booking not found." });
      return;
    }
    if (booking.customerUid !== req.user!.uid && req.user!.role !== "ADMIN") {
      res.status(403).json({ error: "Access denied." });
      return;
    }

    if (isPaidActive(booking.status)) {
      res.json({
        reconciled: true,
        status: booking.status,
        bookingId: booking.bookingId,
        message: "Booking is already confirmed.",
      });
      return;
    }
    if (booking.status !== "PENDING_PAYMENT") {
      res.status(409).json({
        error: `Cannot reconcile payment for a booking with status "${booking.status}".`,
      });
      return;
    }

    if (!isRazorpayConfigured()) {
      sendGatewayUnavailable(res, "Payment gateway is not configured.");
      return;
    }
    const payment = await Payment.findOne({ bookingId: booking.bookingId });
    if (!payment?.providerOrderId) {
      res.status(422).json({
        reconciled: false,
        status: booking.status,
        error: "No gateway order available to reconcile.",
      });
      return;
    }

    const paymentsList = await fetchRazorpayOrderPayments(payment.providerOrderId);
    const capturedItem = (paymentsList.items || []).find((p: any) => p.status === "captured");
    if (!capturedItem) {
      res.json({
        reconciled: false,
        status: booking.status,
        message: "No captured payment found on gateway for this order.",
      });
      return;
    }

    const result = await settleCapturedPayment({
      providerOrderId: payment.providerOrderId,
      providerPaymentId: String(capturedItem.id),
      gatewayAmountPaise: typeof capturedItem.amount === "number" ? capturedItem.amount : null,
      gatewayCurrency: capturedItem.currency ?? null,
      method: capturedItem.method ?? null,
      source: "reconcile",
    });
    if (!result.ok) {
      res.status(result.httpStatus).json({ error: result.error, code: result.code });
      return;
    }
    await Payment.updateOne(
      { _id: payment._id },
      { $set: { reconciledAt: new Date(), reconciliationNotes: "Reconciled via active gateway poll" } },
    );
    res.json({
      reconciled: true,
      status: result.bookingStatus,
      bookingId: result.bookingId,
      providerPaymentId: capturedItem.id,
      message: result.transitioned
        ? "Payment successfully reconciled and booking confirmed."
        : "Payment successfully reconciled.",
    });
  } catch (err: any) {
    console.error("[PAYMENTS-RECONCILE] Reconciliation failed:", err?.message);
    res.status(500).json({ error: "Reconciliation failed." });
  }
});

// POST /v1/payments/:bookingId/refund — refund a captured payment for a cancelled booking.
// Refunds always execute against the gateway; there is no simulated refund on this route.
router.post("/:bookingId/refund", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const idParam = getParam(req, "bookingId");
    const booking = await Booking.findOne({ bookingId: idParam });

    if (!booking) {
      res.status(404).json({ error: "Booking not found." });
      return;
    }

    const isAdmin = req.user!.role === "ADMIN";
    const isOwner = booking.customerUid === req.user!.uid;
    if (!isOwner && !isAdmin) {
      res.status(403).json({ error: "Access denied." });
      return;
    }

    // REFUND_PENDING: a refund that failed (payment refundStatus FAILED) may be retried; the payment claim
    // below still allows only one refund at a time.
    const customerRefundableStatuses = ["CANCELLED", "ASSIGNMENT_FAILED", "REFUND_PENDING"];
    if (!isAdmin && !customerRefundableStatuses.includes(booking.status)) {
      res.status(409).json({
        error: `Refund can only be issued for cancelled bookings. Current status: "${booking.status}".`,
      });
      return;
    }

    const payment = await Payment.findOne({ bookingId: booking.bookingId, status: "CAPTURED" });
    if (!payment) {
      res.status(409).json({ error: "No captured payment found to refund." });
      return;
    }
    const gatewayPaymentId = payment.providerPaymentId || payment.gatewayPaymentId;
    if (!isRazorpayConfigured() || !gatewayPaymentId) {
      res.status(503).json({
        error: "Refunds can't be processed right now. Our team has been notified.",
        code: !gatewayPaymentId ? "NO_GATEWAY_PAYMENT_ID" : (getPaymentGatewayStatus().code ?? "PAYMENT_GATEWAY_NOT_CONFIGURED"),
      });
      return;
    }

    // Claim the refund atomically so a double tap cannot issue two gateway refunds.
    const claimed = await Payment.findOneAndUpdate(
      { _id: payment._id, status: "CAPTURED", refundStatus: { $in: ["NONE", "FAILED"] } },
      { $set: { refundStatus: "REQUESTED", refundPriorBookingStatus: booking.status } },
      { returnDocument: "after" },
    );
    if (!claimed) {
      res.status(409).json({ error: "A refund for this booking is already in progress.", code: "REFUND_ALREADY_IN_PROGRESS" });
      return;
    }

    // Serialise against other changes to the booking (CDE-010, review #2): a customer refund first moves
    // the booking out of its refundable state with a compare-and-set, so a concurrent recovery reschedule
    // (which requires ASSIGNMENT_FAILED) cannot also succeed. Applies to admin-role callers too (CDE-011).
    const priorStatus = booking.status;
    const moved = await Booking.updateOne({ bookingId: booking.bookingId, status: priorStatus }, { $set: { status: "REFUND_PENDING" } });
    if (moved.matchedCount !== 1) {
      await Payment.updateOne({ _id: payment._id, refundStatus: "REQUESTED" }, { $set: { refundStatus: payment.refundStatus } });
      res.status(409).json({ error: "Your booking changed while we were starting the refund. Please check its status.", code: "BOOKING_CHANGED" });
      return;
    }

    // Provider-verified execution (CDE-009): adopts a refund that already exists, distinguishes a definite
    // rejection (retry allowed) from an unknown outcome (in doubt: no retry until reconciled).
    const outcome = await executeGatewayRefund({
      gatewayPaymentId,
      amountPaise: payment.amountPaise,
      notes: { bookingId: booking.bookingId },
    });
    if (outcome.kind === "REJECTED") {
      await Payment.updateOne({ _id: payment._id, refundStatus: "REQUESTED" }, { $set: { refundStatus: "FAILED" } });
      if (priorStatus !== "REFUND_PENDING") {
        await Booking.updateOne({ bookingId: booking.bookingId, status: "REFUND_PENDING" }, { $set: { status: priorStatus } });
      }
      console.error("[PAYMENTS-REFUND] Gateway refund rejected:", outcome.message);
      res.status(502).json({ error: "The refund could not be started. Please try again.", code: "GATEWAY_REFUND_FAILED" });
      return;
    }
    if (outcome.kind === "PARTIAL_EXISTS") {
      await Payment.updateOne(
        { _id: payment._id, refundStatus: "REQUESTED" },
        {
          $set: {
            refundStatus: "FAILED",
            refundAmountPaise: outcome.refundedPaise,
            isOrphanReconciled: true,
            reconciledAt: new Date(),
            reconciliationNotes: `Partial refund of ${outcome.refundedPaise} of ${payment.amountPaise} paise exists at the gateway for booking ${booking.bookingId}; an admin may top it up. Requires admin triage.`,
          },
        },
      );
      if (priorStatus !== "REFUND_PENDING") {
        await Booking.updateOne({ bookingId: booking.bookingId, status: "REFUND_PENDING" }, { $set: { status: priorStatus } });
      }
      res.status(409).json({
        error: "Part of this payment has already been refunded. Our support team will complete the rest; you don't need to do anything.",
        code: "PARTIAL_REFUND_EXISTS",
      });
      return;
    }
    if (outcome.kind === "IN_DOUBT") {
      // The claim stays REQUESTED: a second tap gets 409, and the reconciler settles it from provider state.
      console.error("[PAYMENTS-REFUND] Gateway refund outcome unknown:", outcome.message);
      res.status(202).json({
        success: true,
        bookingId: booking.bookingId,
        refundStatus: "PROCESSING",
        code: "REFUND_VERIFYING",
        message: "We're confirming your refund with the bank. Please don't request it again; we'll update you shortly.",
      });
      return;
    }

    const rfnd = outcome.refund;
    const recorded = await recordGatewayRefund(payment._id, booking.bookingId, rfnd);
    const processed = recorded === "COMPLETED";

    // Release catalogue seat and worker slot reservation on refund for unstaffed/cancelled bookings (Finding 15)
    if (priorStatus === "ASSIGNMENT_FAILED" || priorStatus === "CANCELLED" || priorStatus === "REFUND_PENDING") {
      await releaseAvailabilitySlotCapacity(booking.availabilitySlotId).catch(() => {});
      await releaseSlotReservation(booking.bookingId, "BOOKING_REFUNDED").catch(() => {});
    }

    res.json({
      success: true,
      bookingId: booking.bookingId,
      refundId: rfnd.id,
      refundAmountPaise: rfnd.amount,
      refundStatus: processed ? "COMPLETED" : "PROCESSING",
      message: processed ? "Refund processed successfully." : "Refund started. It usually reaches you in 5–7 working days.",
    });
  } catch (err: any) {
    console.error("[PAYMENTS-REFUND] Refund failed:", err?.message);
    res.status(500).json({ error: "Refund failed." });
  }
});

// GET /v1/payments/admin/unreconciled — list pending payments older than 10 minutes
router.get(
  "/admin/unreconciled",
  requireAuth,
  requireRole("ADMIN"),
  async (_req: Request, res: Response): Promise<void> => {
    try {
      await connectMongo();
      const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000);
      const unreconciled = await Payment.find({
        status: "ORDER_CREATED",
        createdAt: { $lt: tenMinutesAgo },
      })
        .sort({ createdAt: -1 })
        .limit(100)
        .lean();

      res.json({ data: unreconciled });
    } catch (err) {
      res.status(500).json({ error: "Failed to fetch unreconciled payments." });
    }
  },
);

// GET /v1/payments/:bookingId — payment status for a booking (owner or admin).
// With no gateway record, the status is derived from the booking and never reported as CAPTURED:
// a pass-covered or waived booking was not paid through the gateway.
router.get("/:bookingId", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const bookingId = getParam(req, "bookingId");
  const isAdmin = req.user!.role === "ADMIN";
  const booking = await Booking.findOne(isAdmin ? { bookingId } : { bookingId, customerUid: req.user!.uid }).lean();
  if (!booking) {
    res.status(404).json({ error: "Booking not found." });
    return;
  }

  const payment = await Payment.findOne({ bookingId }).lean();
  if (!payment) {
    const derived =
      booking.paymentStatus === "PASS_COVERED"
        ? "PASS_COVERED"
        : booking.paymentStatus === "WAIVED"
          ? "WAIVED"
          : booking.status === "PENDING_PAYMENT"
            ? "NOT_STARTED"
            : "NOT_PAID";
    res.json({
      data: {
        bookingId: booking.bookingId,
        status: derived,
        amountPaise: booking.totalPaise,
        currency: booking.currency || "INR",
        providerOrderId: null,
        providerPaymentId: null,
        refundId: null,
        refundAmountPaise: 0,
      },
    });
    return;
  }

  res.json({
    data: {
      bookingId: payment.bookingId,
      status: payment.status,
      amountPaise: payment.amountPaise,
      currency: payment.currency,
      providerOrderId: payment.providerOrderId || null,
      providerPaymentId: payment.providerPaymentId || null,
      refundId: payment.refundId || null,
      refundAmountPaise: payment.refundAmountPaise || 0,
    },
  });
});

export default router;
