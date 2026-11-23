/**
 * CDE-009 · Gateway refund execution with provider-state verification.
 *
 * A refund is irreversible money movement. Rules enforced here (refund POLICY, i.e. who may get how much,
 * stays with the calling routes and is unchanged):
 *   - Before creating a refund, ask Razorpay which refunds already exist for the payment; an existing one
 *     is adopted, never duplicated.
 *   - A definite rejection (4xx other than 408/429) means nothing happened: FAILED, safe to retry.
 *   - Anything else (network error, timeout, 5xx, unreadable 2xx) is IN DOUBT: the claim stays REQUESTED,
 *     which blocks customer retries, until the reconciler reads provider state and settles it.
 *   - The reconciler also completes PROCESSING refunds whose refund.processed webhook never arrived.
 */
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { Invoice } from "../models/Invoice.js";
import {
  RazorpayRequestError,
  createRazorpayRefund,
  fetchRazorpayRefunds,
  isRazorpayConfigured,
  type RazorpayRefund,
} from "../lib/razorpay.js";
import { dispatchLifecycleNotification } from "../lib/notification-service.js";
import { generateCreditNoteForRefund } from "./credit-note.js";

/** Long enough for gateway calls (20 s timeout) to finish and for a lagging refund listing to catch up. */
const IN_DOUBT_GRACE_MS = 10 * 60 * 1000;
const PROCESSING_POLL_MS = 10 * 60 * 1000;
const BATCH = 50;

export type GatewayRefundOutcome =
  | { kind: "SETTLED"; refund: RazorpayRefund; adopted: boolean; alreadyRefundedPaise?: number; topUpPaise?: number }
  | { kind: "REJECTED"; message: string }
  | { kind: "IN_DOUBT"; message: string }
  /** A partial refund already exists; topping it up is a deliberate admin decision, never automatic. */
  | { kind: "PARTIAL_EXISTS"; refundedPaise: number; message: string };

function liveRefunds(list: RazorpayRefund[]): RazorpayRefund[] {
  return list.filter((r) => String(r.status || "").toLowerCase() !== "failed");
}

/** A full refund already at the provider, as one representative record (processed only if all are). */
function coveringRefund(list: RazorpayRefund[], amountPaise: number): RazorpayRefund | null {
  const live = liveRefunds(list);
  const total = live.reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
  if (live.length === 0 || total < amountPaise) return null;
  const allProcessed = live.every((r) => String(r.status).toLowerCase() === "processed");
  const latest = live[live.length - 1]!;
  return { ...latest, amount: total, status: allProcessed ? "processed" : "pending" };
}

/**
 * Executes (or adopts) a FULL refund of a captured payment at the gateway. Never throws for gateway
 * outcomes. The caller must already hold its refund claim on the Payment.
 */
function refundedTotal(list: RazorpayRefund[]): number {
  return liveRefunds(list).reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
}

export async function executeGatewayRefund(input: {
  gatewayPaymentId: string;
  amountPaise: number;
  notes?: Record<string, string>;
  /** Admin-only, explicit: refund just the remainder when a partial refund already exists. */
  allowPartialTopUp?: boolean;
}): Promise<GatewayRefundOutcome> {
  let existing: RazorpayRefund[];
  try {
    existing = await fetchRazorpayRefunds(input.gatewayPaymentId);
  } catch (err) {
    // Nothing was attempted; without provider state we refuse to create (retry is safe).
    return { kind: "REJECTED", message: `Could not verify existing refunds: ${(err as Error)?.message}` };
  }
  const covering = coveringRefund(existing, input.amountPaise);
  if (covering) return { kind: "SETTLED", refund: covering, adopted: true };
  const already = refundedTotal(existing);
  if (already > 0 && !input.allowPartialTopUp) {
    // A partial refund exists (e.g. issued from the gateway dashboard): never top it up automatically.
    return { kind: "PARTIAL_EXISTS", refundedPaise: already, message: `A partial refund of ${already} paise already exists at the gateway.` };
  }
  const amountToRefund = input.amountPaise - already;

  try {
    const refund = await createRazorpayRefund({
      paymentId: input.gatewayPaymentId,
      amountPaise: amountToRefund,
      ...(input.notes ? { notes: input.notes } : {}),
    });
    if (already > 0) {
      const combined = coveringRefund([...existing, refund], input.amountPaise);
      if (combined) return { kind: "SETTLED", refund: combined, adopted: false, alreadyRefundedPaise: already, topUpPaise: amountToRefund };
    }
    return { kind: "SETTLED", refund, adopted: false };
  } catch (err) {
    if (err instanceof RazorpayRequestError && !err.ambiguous) {
      // A 4xx can also be Razorpay refusing an over-refund because an earlier, unrecorded refund exists
      // (its list was momentarily stale). Re-read provider truth before calling this a failure.
      try {
        const after = await fetchRazorpayRefunds(input.gatewayPaymentId);
        const found = coveringRefund(after, input.amountPaise);
        if (found) return { kind: "SETTLED", refund: found, adopted: true };
        if (liveRefunds(after).length > 0) return { kind: "PARTIAL_EXISTS", refundedPaise: refundedTotal(after), message: "A partial refund exists at the gateway." };
      } catch {
        return { kind: "IN_DOUBT", message: `${err.message} (and the provider could not be re-checked)` };
      }
      return { kind: "REJECTED", message: err.message };
    }
    return { kind: "IN_DOUBT", message: (err as Error)?.message ?? "gateway outcome unknown" };
  }
}

/** Persists a refund that exists at the provider. Idempotent; never regresses a COMPLETED refund. */
export async function recordGatewayRefund(paymentId: any, bookingId: string, refund: RazorpayRefund, opts: { notify?: boolean } = {}): Promise<"COMPLETED" | "PROCESSING"> {
  const processed = String(refund.status || "").toLowerCase() === "processed";
  if (processed) {
    const done = await Payment.updateOne(
      { _id: paymentId, refundStatus: { $ne: "COMPLETED" } },
      { $set: { status: "REFUNDED", refundStatus: "COMPLETED", refundId: refund.id, refundAmountPaise: refund.amount, refundedAt: new Date() } },
    );
    await Booking.updateOne({ bookingId }, { $set: { status: "REFUNDED", paymentStatus: "REFUNDED" } });
    await Invoice.updateOne(
      { bookingId },
      {
        $set: {
          status: "REFUNDED",
          "refundDetails.refundedAt": new Date(),
          "refundDetails.amountPaise": refund.amount,
        },
      },
    ).catch(() => {});

    // Statutory Section 34 CGST Act Credit Note generation upon refund completion
    await generateCreditNoteForRefund({
      bookingId,
      refundPaise: refund.amount,
      reason: "ORDER_CANCELLED",
      refundId: refund.id,
      gatewayRefundId: refund.id,
      notes: "Statutory credit note generated on refund completion",
    }).catch((err) => {
      console.error("[REFUND-EXECUTION] Statutory credit note generation failed:", err?.message);
    });
    if (opts.notify && done.modifiedCount === 1) {
      const booking: any = await Booking.findOne({ bookingId }).select("customerUid").lean();
      if (booking) {
        // Same deterministic id as the webhook's notice, so the customer is told exactly once.
        dispatchLifecycleNotification({ type: "REFUND_PROCESSED", recipientUid: booking.customerUid, bookingId, amount: refund.amount });
      }
    }
    return "COMPLETED";
  }
  await Payment.updateOne(
    { _id: paymentId, refundStatus: { $ne: "COMPLETED" } },
    { $set: { refundStatus: "PROCESSING", refundId: refund.id, refundAmountPaise: refund.amount } },
  );
  await Booking.updateOne({ bookingId, status: { $ne: "REFUNDED" } }, { $set: { status: "REFUND_PENDING" } });
  return "PROCESSING";
}

/**
 * Settles refunds from provider truth:
 *   - REQUESTED (in doubt) for longer than the grace period → adopt the provider's refund, or FAILED if
 *     the provider has none (the customer may then retry);
 *   - PROCESSING not updated for a while → complete it if the provider has processed it.
 */
export async function reconcileInDoubtRefunds(now = new Date()): Promise<{ settled: number; failed: number }> {
  if (!isRazorpayConfigured()) return { settled: 0, failed: 0 };
  const candidates: any[] = await Payment.find({
    status: "CAPTURED",
    $or: [
      { refundStatus: "REQUESTED", updatedAt: { $lt: new Date(now.getTime() - IN_DOUBT_GRACE_MS) } },
      { refundStatus: "PROCESSING", updatedAt: { $lt: new Date(now.getTime() - PROCESSING_POLL_MS) } },
    ],
  })
    .sort({ updatedAt: 1 })
    .limit(BATCH)
    .lean();

  let settled = 0;
  let failed = 0;
  for (const p of candidates) {
    const pid = p.providerPaymentId || p.gatewayPaymentId;
    if (!pid) continue;
    let list: RazorpayRefund[];
    try {
      list = await fetchRazorpayRefunds(pid);
    } catch {
      continue; // provider unreachable: try again next cycle
    }
    const covering = coveringRefund(list, p.amountPaise);
    if (covering) {
      await recordGatewayRefund(p._id, p.bookingId, covering, { notify: true });
      settled += 1;
      continue;
    }
    // No refund exists at the provider: a REQUESTED claim (in doubt) or a PROCESSING claim that never got a
    // refund id (legacy admin claim, crash before the gateway call) did not move money. Mark it FAILED so it
    // can be retried, and tell both the customer and the admin queue (never a silent dead end).
    const neverSent = p.refundStatus === "REQUESTED" || (p.refundStatus === "PROCESSING" && !p.refundId);
    if (neverSent && liveRefunds(list).length === 0) {
      const r = await Payment.updateOne(
        { _id: p._id, refundStatus: p.refundStatus, ...(p.refundStatus === "PROCESSING" ? { refundId: null } : {}) },
        {
          $set: {
            refundStatus: "FAILED",
            isOrphanReconciled: true,
            reconciledAt: now,
            reconciliationNotes: `Refund for booking ${p.bookingId} was not created at the gateway. Customer told to retry; requires admin triage if it fails again.`,
          },
        },
      );
      if (r.modifiedCount === 1) {
        failed += 1;
        await restoreBookingAfterFailedRefund(p);
        await dispatchLifecycleNotification({
          type: "SYSTEM",
          recipientUid: p.customerUid,
          bookingId: p.bookingId,
          idSuffix: `refund-not-created-${new Date(p.updatedAt).getTime()}`,
          customTitle: "Your refund didn't go through",
          customBody: "The bank didn't confirm your refund, so no money has been returned yet. Please request it again from your booking, or contact support.",
          data: { kind: "REFUND_NOT_CREATED" },
        });
      }
      continue;
    }
    if (liveRefunds(list).length > 0 && !covering) {
      // Partial refund at the provider: never leave the claim frozen. FAILED (admin may top up explicitly).
      const r = await Payment.updateOne(
        { _id: p._id, refundStatus: p.refundStatus },
        {
          $set: {
            refundStatus: "FAILED",
            refundAmountPaise: refundedTotal(list),
            isOrphanReconciled: true,
            reconciledAt: now,
            reconciliationNotes: `Partial refund of ${refundedTotal(list)} of ${p.amountPaise} paise found at the gateway for booking ${p.bookingId}; an admin may top it up. Requires admin triage.`,
          },
        },
      );
      if (r.modifiedCount === 1) await restoreBookingAfterFailedRefund(p);
      continue;
    }
    // Still pending at the provider: touch so the poll interval applies.
    await Payment.updateOne({ _id: p._id, refundStatus: p.refundStatus }, { $set: { refundStatus: p.refundStatus } });
  }
  return { settled, failed };
}

/** A refund that did not happen gives the booking back the status it had before the refund claim. */
export async function restoreBookingAfterFailedRefund(p: { bookingId: string; refundPriorBookingStatus?: string | null }): Promise<void> {
  const prior = p.refundPriorBookingStatus;
  if (!prior || prior === "REFUND_PENDING") return;
  await Booking.updateOne({ bookingId: p.bookingId, status: "REFUND_PENDING" }, { $set: { status: prior } });
}

let timer: NodeJS.Timeout | null = null;
let running = false;

export function startRefundReconciler(intervalMs = 60_000): void {
  if (timer) return;
  const tick = () => {
    if (running) return;
    running = true;
    reconcileInDoubtRefunds()
      .catch((err) => console.warn("[refund-execution] reconcile failed:", (err as Error)?.message))
      .finally(() => {
        running = false;
      });
  };
  tick();
  timer = setInterval(tick, intervalMs);
  timer.unref?.();
}

export function stopRefundReconciler(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
