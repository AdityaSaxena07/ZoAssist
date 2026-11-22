import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { autoAssignPartner } from "./partner-assignment.js";
import { securePaidBookingSlot } from "./fulfilment-recovery.js";
import { createOrUpdateSocietyPass } from "./society-pass.js";
import { dispatchLifecycleNotification } from "../lib/notification-service.js";
import { executeGatewayRefund, recordGatewayRefund } from "./refund-execution.js";
import { isRazorpayConfigured } from "../lib/razorpay.js";

/**
 * Booking statuses that already represent a paid, live booking. A capture that arrives for one of
 * these is a duplicate (client verify and webhook both report the same payment) and is a no-op.
 */
export const PAID_ACTIVE_BOOKING_STATUSES = [
  "CONFIRMED",
  "PARTNER_ASSIGNED",
  "PARTNER_EN_ROUTE",
  "PARTNER_ARRIVED",
  "IN_PROGRESS",
  "COMPLETED",
] as const;

export type SettlementSource = "client_verify" | "webhook" | "reconcile";

export interface SettleCaptureInput {
  /** Gateway order id. The Payment record bound to it at order creation is the source of truth. */
  providerOrderId: string;
  providerPaymentId: string;
  /** Amount and currency as reported by the gateway, when the caller has them (webhook, reconcile). */
  gatewayAmountPaise?: number | null;
  gatewayCurrency?: string | null;
  method?: string | null;
  eventId?: string | null;
  source: SettlementSource;
}

export type SettleCaptureResult =
  | { ok: true; bookingId: string; bookingStatus: string; transitioned: boolean }
  | {
      ok: false;
      httpStatus: number;
      code:
        | "PAYMENT_ORDER_NOT_FOUND"
        | "PAYMENT_AMOUNT_MISMATCH"
        | "PAYMENT_CURRENCY_MISMATCH"
        | "PAYMENT_TERMINAL_STATE"
        | "PAYMENT_ID_CONFLICT"
        | "BOOKING_NOT_FOUND"
        | "PAYMENT_CAPTURED_FOR_INACTIVE_BOOKING";
      error: string;
      bookingId?: string;
      bookingStatus?: string;
    };

async function flagForTriage(paymentId: any, note: string): Promise<void> {
  await Payment.updateOne(
    { _id: paymentId },
    { $set: { isOrphanReconciled: true, reconciledAt: new Date(), reconciliationNotes: note } },
  );
}

/**
 * Records a gateway-verified capture and, only if every invariant holds, confirms the booking.
 *
 * Callers must already have proved authenticity (checkout signature or webhook HMAC, or a direct
 * gateway poll). This function enforces what the proof does not cover:
 * - the order is one we created, for this booking, for the booking's server-computed total, in INR;
 * - a REFUNDED payment is never revived, and a captured payment is never re-bound to another id;
 * - the booking moves PENDING_PAYMENT → CONFIRMED with a compare-and-set, so concurrent client
 *   verification and webhook delivery confirm (and dispatch) exactly once;
 * - money received for a booking that is no longer payable (expired / cancelled) is flagged for
 *   a refund, never silently attached to a dead booking.
 */
export async function settleCapturedPayment(input: SettleCaptureInput): Promise<SettleCaptureResult> {
  const payment = await Payment.findOne({ providerOrderId: input.providerOrderId });
  if (!payment) {
    return { ok: false, httpStatus: 400, code: "PAYMENT_ORDER_NOT_FOUND", error: "Payment order record not found." };
  }

  const booking = await Booking.findOne({ bookingId: payment.bookingId });
  if (!booking) {
    await flagForTriage(payment._id, `Capture ${input.providerPaymentId} has no booking. Requires admin triage.`);
    return { ok: false, httpStatus: 404, code: "BOOKING_NOT_FOUND", error: "Booking not found." };
  }

  if (payment.amountPaise !== booking.totalPaise) {
    return {
      ok: false,
      httpStatus: 400,
      code: "PAYMENT_AMOUNT_MISMATCH",
      error: `Payment amount (${payment.amountPaise} paise) does not match booking total (${booking.totalPaise} paise).`,
      bookingId: booking.bookingId,
    };
  }
  if (typeof input.gatewayAmountPaise === "number" && input.gatewayAmountPaise !== payment.amountPaise) {
    await flagForTriage(
      payment._id,
      `Gateway reported ${input.gatewayAmountPaise} paise for an order of ${payment.amountPaise} paise (${input.source}). Requires admin triage.`,
    );
    return {
      ok: false,
      httpStatus: 400,
      code: "PAYMENT_AMOUNT_MISMATCH",
      error: `Payment amount (${input.gatewayAmountPaise} paise) does not match booking total (${booking.totalPaise} paise).`,
      bookingId: booking.bookingId,
    };
  }
  const currency = (input.gatewayCurrency ?? payment.currency ?? "INR").toUpperCase();
  if (currency !== "INR" || payment.currency !== "INR") {
    await flagForTriage(payment._id, `Gateway reported currency ${currency} (${input.source}). Requires admin triage.`);
    return { ok: false, httpStatus: 400, code: "PAYMENT_CURRENCY_MISMATCH", error: "Payment currency does not match.", bookingId: booking.bookingId };
  }

  // Atomic capture. Allowed predecessors: a fresh order, an authorised payment, a FAILED earlier
  // attempt (Razorpay lets the customer retry on the same order), or this same capture again.
  // REFUNDED is terminal, and a capture is never re-bound to a different gateway payment id.
  const captured = await Payment.findOneAndUpdate(
    {
      _id: payment._id,
      status: { $in: ["ORDER_CREATED", "AUTHORIZED", "FAILED", "CAPTURED"] },
      $or: [{ providerPaymentId: null }, { providerPaymentId: input.providerPaymentId }],
    },
    {
      $set: {
        status: "CAPTURED",
        providerPaymentId: input.providerPaymentId,
        gatewayPaymentId: input.providerPaymentId,
        ...(input.method ? { method: input.method } : {}),
      },
      ...(input.eventId ? { $addToSet: { eventIds: input.eventId } } : {}),
    },
    { returnDocument: "after" },
  );
  if (!captured) {
    const fresh = await Payment.findById(payment._id).lean();
    if (fresh?.status === "REFUNDED") {
      return {
        ok: false,
        httpStatus: 400,
        code: "PAYMENT_TERMINAL_STATE",
        error: `Payment is already in terminal state "REFUNDED" and cannot be captured.`,
        bookingId: booking.bookingId,
      };
    }
    await flagForTriage(
      payment._id,
      `Second capture ${input.providerPaymentId} reported for an order already captured as ${fresh?.providerPaymentId}. Possible double charge; requires admin triage.`,
    );
    return {
      ok: false,
      httpStatus: 409,
      code: "PAYMENT_ID_CONFLICT",
      error: "This order was already paid with a different payment.",
      bookingId: booking.bookingId,
    };
  }

  const confirmed = await Booking.findOneAndUpdate(
    { bookingId: booking.bookingId, status: "PENDING_PAYMENT" },
    {
      $set: {
        status: "CONFIRMED",
        paymentStatus: "PAID",
        amountPaidPaise: payment.amountPaise,
        paymentId: payment._id.toString(),
      },
    },
    { returnDocument: "after" },
  );

  if (confirmed) {
    // Keep the worker capacity this booking was sold with, even if its hold expired before capture
    // (CDE-006). If that is impossible, a customer recovery case opens (CDE-007): the booking moves to the
    // existing ASSIGNMENT_FAILED state and the customer is offered a new time or the standard refund.
    // The money is captured either way; nothing is refused or refunded automatically here.
    const slot = await securePaidBookingSlot(confirmed, payment._id.toString()).catch((err: unknown) => {
      console.warn(`[payment-settlement] slot securing failed for ${confirmed.bookingId}:`, (err as Error)?.message);
      return null; // the recovery sweeper detects a lapsed hold and retries
    });
    createOrUpdateSocietyPass(confirmed).catch(() => {});
    if (slot?.outcome === "EXCEPTION_OPENED") {
      return { ok: true, bookingId: confirmed.bookingId, bookingStatus: "ASSIGNMENT_FAILED", transitioned: true };
    }
    await autoAssignPartner(confirmed.bookingId).catch(() => {});
    dispatchLifecycleNotification({
      type: "BOOKING_CONFIRMED",
      recipientUid: confirmed.customerUid,
      bookingId: confirmed.bookingId,
      serviceName: confirmed.items?.[0]?.serviceName,
    });
    return { ok: true, bookingId: confirmed.bookingId, bookingStatus: confirmed.status, transitioned: true };
  }

  const fresh = await Booking.findOne({ bookingId: booking.bookingId });
  // Repeat of a capture this booking already settled (late webhook / retried verify) after the
  // booking moved on (e.g. cancelled, refund pending): a no-op, never a refund flag (finding #4).
  if (
    fresh &&
    payment.status === "CAPTURED" &&
    payment.providerPaymentId === input.providerPaymentId &&
    String((fresh as any).paymentId ?? "") === payment._id.toString()
  ) {
    return { ok: true, bookingId: fresh.bookingId, bookingStatus: fresh.status, transitioned: false };
  }
  if (fresh && (PAID_ACTIVE_BOOKING_STATUSES as readonly string[]).includes(fresh.status)) {
    if (fresh.paymentStatus !== "PAID") {
      await Booking.updateOne(
        { bookingId: fresh.bookingId, paymentStatus: { $ne: "PAID" } },
        { $set: { paymentStatus: "PAID", amountPaidPaise: payment.amountPaise, paymentId: payment._id.toString() } },
      );
    }
    return { ok: true, bookingId: fresh.bookingId, bookingStatus: fresh.status, transitioned: false };
  }

  const status = fresh?.status ?? booking.status;
  await flagForTriage(
    payment._id,
    `Payment captured after booking was already in status "${status}" (${input.source}). Auto-refunding late capture.`,
  );
  if (isRazorpayConfigured() && input.providerPaymentId && payment.amountPaise > 0) {
    try {
      const outcome = await executeGatewayRefund({
        gatewayPaymentId: input.providerPaymentId,
        amountPaise: payment.amountPaise,
        notes: {
          bookingId: booking.bookingId,
          reason: `Automatic refund for late capture on inactive booking (${status})`,
        },
      });
      if (outcome.kind === "SETTLED") {
        await recordGatewayRefund(payment._id, booking.bookingId, outcome.refund, { notify: true });
      }
    } catch (err: any) {
      console.warn(`[payment-settlement] Auto-refund for late capture on ${booking.bookingId} failed:`, err?.message);
    }
  }
  return {
    ok: false,
    httpStatus: 409,
    code: "PAYMENT_CAPTURED_FOR_INACTIVE_BOOKING",
    error:
      "Your payment was received, but this booking is no longer active. It has been refunded or flagged for a full refund; no further action is needed.",
    bookingId: booking.bookingId,
    bookingStatus: status,
  };
}
