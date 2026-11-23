import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { Invoice } from "../models/Invoice.js";
import { executeGatewayRefund, recordGatewayRefund, type GatewayRefundOutcome } from "./refund-execution.js";
import { generateCreditNoteForRefund } from "./credit-note.js";
import { isRazorpayConfigured } from "../lib/razorpay.js";

export type CancellationTier = "TIER_1" | "TIER_2" | "TIER_3" | "TIER_4" | "WAIVED";

export interface CancellationRefundBreakdown {
  tier: CancellationTier;
  tierDescription: string;
  cancellable: boolean;
  paidPaise: number;
  cancellationFeePaise: number;
  refundAmountPaise: number;
  feeBreakdown: {
    platformFeeRetainedPaise: number;
    partnerTravelCompensationPaise: number;
  };
  isPassCovered: boolean;
  passVisitsToRestore: number;
  minutesUntilSlot?: number;
  isInstant: boolean;
}

export interface ProcessCancellationRefundParams {
  bookingId: string;
  cancelledBy?: string;
  reason?: string;
  waiveFee?: boolean;
  now?: Date;
}

export interface ProcessCancellationRefundResult {
  breakdown: CancellationRefundBreakdown;
  refundOutcome: "COMPLETED" | "PROCESSING" | "FAILED" | "NOT_APPLICABLE";
  refundAmountPaise: number;
  cancellationFeePaise: number;
  refundId: string | null;
  creditNoteNumber: string | null;
}

/**
 * Evaluates the authoritative cancellation tier and refund calculation according to
 * Master Specification Part 18.7 (Cancellation Windows and Refund Policy):
 *
 * 1. Tier 1 (>2 hours before scheduled slot / 5m grace for instant): 100% full refund, 0 fee.
 * 2. Tier 2 (<2 hours before slot / >5m for instant): 90% refund, 10% platform reservation fee.
 * 3. Tier 3 (Specialist EN_ROUTE or ARRIVED): ₹150 (15,000 paise) travel compensation fee deducted, balance refunded.
 * 4. Tier 4 (IN_PROGRESS): Non-cancellable and non-refundable except via formal dispute.
 * 5. Pass-Covered: 1 visit restored to pass balance with zero cash fee.
 * 6. Unstaffed (ASSIGNMENT_FAILED): 100% full refund with zero penalty to customer.
 */
export function calculateCancellationTier(
  booking: {
    status: string;
    paymentStatus?: string | null;
    totalPaise: number;
    amountPaidPaise?: number | null;
    isInstant?: boolean | null;
    bookingType?: string | null;
    scheduledDate: string;
    scheduledWindowStart: string;
    createdAt?: Date | string | null;
    appliedUserPassId?: string | null;
  },
  now: Date = new Date()
): CancellationRefundBreakdown {
  const isPassCovered = Boolean(
    booking.paymentStatus === "PASS_COVERED" || booking.appliedUserPassId
  );
  const paidPaise = isPassCovered
    ? 0
    : (booking.amountPaidPaise && booking.amountPaidPaise > 0
        ? booking.amountPaidPaise
        : (booking.paymentStatus === "PAID" ? booking.totalPaise : 0));

  const isInstant = Boolean(
    booking.isInstant || booking.bookingType === "INSTANT"
  );

  // 1. Terminal / Protected States: Check if service is already in progress or ended
  if (booking.status === "IN_PROGRESS") {
    return {
      tier: "TIER_4",
      tierDescription: "Service in progress: non-cancellable except through formal operational dispute escalation.",
      cancellable: false,
      paidPaise,
      cancellationFeePaise: paidPaise,
      refundAmountPaise: 0,
      feeBreakdown: {
        platformFeeRetainedPaise: paidPaise,
        partnerTravelCompensationPaise: 0,
      },
      isPassCovered,
      passVisitsToRestore: 0,
      isInstant,
    };
  }

  if (["COMPLETED", "CANCELLED", "REFUNDED"].includes(booking.status)) {
    return {
      tier: "TIER_4",
      tierDescription: `Booking is already in terminal status "${booking.status}" and cannot be cancelled.`,
      cancellable: false,
      paidPaise,
      cancellationFeePaise: 0,
      refundAmountPaise: 0,
      feeBreakdown: {
        platformFeeRetainedPaise: 0,
        partnerTravelCompensationPaise: 0,
      },
      isPassCovered,
      passVisitsToRestore: 0,
      isInstant,
    };
  }

  // 2. Unstaffed platform exception (ASSIGNMENT_FAILED): 100% full refund with zero penalty
  if (booking.status === "ASSIGNMENT_FAILED") {
    return {
      tier: "TIER_1",
      tierDescription: "Specialist unavailable (unstaffed booking): 100% full refund with zero cancellation fee.",
      cancellable: true,
      paidPaise,
      cancellationFeePaise: 0,
      refundAmountPaise: paidPaise,
      feeBreakdown: {
        platformFeeRetainedPaise: 0,
        partnerTravelCompensationPaise: 0,
      },
      isPassCovered,
      passVisitsToRestore: isPassCovered ? 1 : 0,
      isInstant,
    };
  }

  // 3. Pass-covered bookings: Restores 1 visit with zero fee regardless of cash tier
  if (isPassCovered) {
    return {
      tier: "TIER_1",
      tierDescription: "Visit pass booking: 1 visit restored to your active pass balance with zero cancellation fee.",
      cancellable: true,
      paidPaise: 0,
      cancellationFeePaise: 0,
      refundAmountPaise: 0,
      feeBreakdown: {
        platformFeeRetainedPaise: 0,
        partnerTravelCompensationPaise: 0,
      },
      isPassCovered: true,
      passVisitsToRestore: 1,
      isInstant,
    };
  }

  // 4. Unpaid bookings (PENDING_PAYMENT / UNPAID)
  if (paidPaise === 0) {
    return {
      tier: "TIER_1",
      tierDescription: "Unpaid booking cancelled with zero fee.",
      cancellable: true,
      paidPaise: 0,
      cancellationFeePaise: 0,
      refundAmountPaise: 0,
      feeBreakdown: {
        platformFeeRetainedPaise: 0,
        partnerTravelCompensationPaise: 0,
      },
      isPassCovered: false,
      passVisitsToRestore: 0,
      isInstant,
    };
  }

  // 5. Tier 3: Specialist is EN_ROUTE or ARRIVED (Partner travel compensation fee of ₹150 / 15,000 paise)
  if (booking.status === "PARTNER_EN_ROUTE" || booking.status === "PARTNER_ARRIVED") {
    const travelCompensation = 15000; // ₹150 in paise
    const cancellationFeePaise = Math.min(paidPaise, travelCompensation);
    const refundAmountPaise = Math.max(0, paidPaise - cancellationFeePaise);

    return {
      tier: "TIER_3",
      tierDescription: "Specialist is en route or arrived: ₹150 partner travel compensation fee deducted; balance refunded.",
      cancellable: true,
      paidPaise,
      cancellationFeePaise,
      refundAmountPaise,
      feeBreakdown: {
        platformFeeRetainedPaise: 0,
        partnerTravelCompensationPaise: cancellationFeePaise,
      },
      isPassCovered: false,
      passVisitsToRestore: 0,
      isInstant,
    };
  }

  // 6. Instant Bookings (pre-departure timing)
  if (isInstant) {
    const createdMs = booking.createdAt ? new Date(booking.createdAt).getTime() : now.getTime();
    const elapsedMinutes = Math.max(0, (now.getTime() - createdMs) / (60 * 1000));

    // 5-minute grace period for instant bookings
    if (elapsedMinutes <= 5) {
      return {
        tier: "TIER_1",
        tierDescription: "Instant booking 5-minute grace period: 100% full refund with zero cancellation fee.",
        cancellable: true,
        paidPaise,
        cancellationFeePaise: 0,
        refundAmountPaise: paidPaise,
        feeBreakdown: {
          platformFeeRetainedPaise: 0,
          partnerTravelCompensationPaise: 0,
        },
        isPassCovered: false,
        passVisitsToRestore: 0,
        isInstant: true,
      };
    } else {
      // After 5 minutes, 10% platform reservation fee retained
      const cancellationFeePaise = Math.round(paidPaise * 0.10);
      const refundAmountPaise = Math.max(0, paidPaise - cancellationFeePaise);

      return {
        tier: "TIER_2",
        tierDescription: "Instant booking cancelled after 5 minutes: 90% refund (10% platform reservation fee retained).",
        cancellable: true,
        paidPaise,
        cancellationFeePaise,
        refundAmountPaise,
        feeBreakdown: {
          platformFeeRetainedPaise: cancellationFeePaise,
          partnerTravelCompensationPaise: 0,
        },
        isPassCovered: false,
        passVisitsToRestore: 0,
        isInstant: true,
      };
    }
  }

  // 7. Scheduled Bookings: Calculate Indian Standard Time slot start
  // scheduledDate: "YYYY-MM-DD", scheduledWindowStart: "HH:MM"
  const windowStart = booking.scheduledWindowStart || "00:00";
  const slotStartUtcMs = Date.parse(`${booking.scheduledDate}T${windowStart}:00.000+05:30`);
  const msUntilSlot = Number.isFinite(slotStartUtcMs) ? (slotStartUtcMs - now.getTime()) : -1;
  const hoursUntilSlot = msUntilSlot / (60 * 60 * 1000);
  const minutesUntilSlot = Math.round(msUntilSlot / (60 * 1000));

  if (hoursUntilSlot >= 2.0) {
    // Tier 1: More than 2 hours before scheduled slot: 100% full refund
    return {
      tier: "TIER_1",
      tierDescription: "More than 2 hours before scheduled slot: 100% full refund with zero cancellation fee.",
      cancellable: true,
      paidPaise,
      cancellationFeePaise: 0,
      refundAmountPaise: paidPaise,
      feeBreakdown: {
        platformFeeRetainedPaise: 0,
        partnerTravelCompensationPaise: 0,
      },
      isPassCovered: false,
      passVisitsToRestore: 0,
      minutesUntilSlot,
      isInstant: false,
    };
  } else {
    // Tier 2: Within 2 hours of scheduled slot: 90% refund, 10% platform convenience & reservation fee retained
    const cancellationFeePaise = Math.round(paidPaise * 0.10);
    const refundAmountPaise = Math.max(0, paidPaise - cancellationFeePaise);

    return {
      tier: "TIER_2",
      tierDescription: "Within 2 hours of scheduled slot: 90% refund (10% platform reservation fee retained).",
      cancellable: true,
      paidPaise,
      cancellationFeePaise,
      refundAmountPaise,
      feeBreakdown: {
        platformFeeRetainedPaise: cancellationFeePaise,
        partnerTravelCompensationPaise: 0,
      },
      isPassCovered: false,
      passVisitsToRestore: 0,
      minutesUntilSlot,
      isInstant: false,
    };
  }
}

/**
 * Atomically processes a cancellation refund, updates Payment and Booking models,
 * invokes gateway refunds when configured or simulates in test mode, and automatically
 * issues an official statutory GST Credit Note under Section 34 of the CGST Act 2017.
 */
export async function processCancellationRefund(
  booking: any,
  options: ProcessCancellationRefundParams
): Promise<ProcessCancellationRefundResult> {
  const now = options.now || new Date();
  const rawBreakdown = calculateCancellationTier(booking, now);

  const breakdown: CancellationRefundBreakdown = options.waiveFee
    ? {
        ...rawBreakdown,
        tier: "WAIVED",
        tierDescription: "Cancellation fee waived by admin: 100% full refund.",
        cancellationFeePaise: 0,
        refundAmountPaise: rawBreakdown.paidPaise,
        feeBreakdown: { platformFeeRetainedPaise: 0, partnerTravelCompensationPaise: 0 },
      }
    : rawBreakdown;

  if (breakdown.refundAmountPaise <= 0) {
    return {
      breakdown,
      refundOutcome: "NOT_APPLICABLE",
      refundAmountPaise: 0,
      cancellationFeePaise: breakdown.cancellationFeePaise,
      refundId: null,
      creditNoteNumber: null,
    };
  }

  const payment = await Payment.findOne({ bookingId: booking.bookingId, status: "CAPTURED" });
  if (!payment) {
    return {
      breakdown,
      refundOutcome: "NOT_APPLICABLE",
      refundAmountPaise: 0,
      cancellationFeePaise: breakdown.cancellationFeePaise,
      refundId: null,
      creditNoteNumber: null,
    };
  }

  const gatewayPaymentId = payment.providerPaymentId || payment.gatewayPaymentId;

  // 1. Live gateway processing if configured
  if (isRazorpayConfigured() && gatewayPaymentId) {
    const claimed = await Payment.findOneAndUpdate(
      { _id: payment._id, status: "CAPTURED", refundStatus: { $in: ["NONE", "FAILED"] } },
      { $set: { refundStatus: "REQUESTED", refundPriorBookingStatus: booking.status } },
      { returnDocument: "after" }
    );

    if (claimed) {
      const outcome: GatewayRefundOutcome = await executeGatewayRefund({
        gatewayPaymentId,
        amountPaise: breakdown.refundAmountPaise,
        notes: {
          bookingId: booking.bookingId,
          cancellationTier: breakdown.tier,
          cancellationFeePaise: String(breakdown.cancellationFeePaise),
          reason: options.reason || "Customer cancellation",
        },
      });

      if (outcome.kind === "SETTLED") {
        await recordGatewayRefund(payment._id, booking.bookingId, outcome.refund);
        const creditNote = await generateCreditNoteForRefund({
          bookingId: booking.bookingId,
          refundPaise: breakdown.refundAmountPaise,
          reason: breakdown.refundAmountPaise < payment.amountPaise ? "PARTIAL_REFUND" : "ORDER_CANCELLED",
          refundId: outcome.refund.id,
          gatewayRefundId: outcome.refund.id,
          notes: `Customer cancellation refund under ${breakdown.tier} (Fee: ₹${(breakdown.cancellationFeePaise / 100).toFixed(2)})`,
        }).catch((err) => {
          console.error("[CANCELLATION-REFUND] Credit note generation failed:", err?.message);
          return null;
        });

        return {
          breakdown,
          refundOutcome: "COMPLETED",
          refundAmountPaise: breakdown.refundAmountPaise,
          cancellationFeePaise: breakdown.cancellationFeePaise,
          refundId: outcome.refund.id,
          creditNoteNumber: creditNote?.creditNoteNumber ?? null,
        };
      } else if (outcome.kind === "IN_DOUBT") {
        return {
          breakdown,
          refundOutcome: "PROCESSING",
          refundAmountPaise: breakdown.refundAmountPaise,
          cancellationFeePaise: breakdown.cancellationFeePaise,
          refundId: null,
          creditNoteNumber: null,
        };
      } else {
        // REJECTED
        await Payment.updateOne({ _id: payment._id, refundStatus: "REQUESTED" }, { $set: { refundStatus: "FAILED" } });
        return {
          breakdown,
          refundOutcome: "FAILED",
          refundAmountPaise: 0,
          cancellationFeePaise: breakdown.cancellationFeePaise,
          refundId: null,
          creditNoteNumber: null,
        };
      }
    }
  }

  // 2. Dev / test mode simulation if gateway is not configured
  const refundId = `rfnd_sim_${Date.now()}`;
  await Payment.updateOne(
    { _id: payment._id },
    {
      $set: {
        status: "REFUNDED",
        refundStatus: "COMPLETED",
        refundId,
        refundAmountPaise: breakdown.refundAmountPaise,
        refundedAt: now,
      },
    }
  );

  await Invoice.updateOne(
    { bookingId: booking.bookingId },
    {
      $set: {
        status: "REFUNDED",
        "refundDetails.refundedAt": now,
        "refundDetails.amountPaise": breakdown.refundAmountPaise,
      },
    }
  ).catch(() => {});

  const creditNote = await generateCreditNoteForRefund({
    bookingId: booking.bookingId,
    refundPaise: breakdown.refundAmountPaise,
    reason: breakdown.refundAmountPaise < payment.amountPaise ? "PARTIAL_REFUND" : "ORDER_CANCELLED",
    refundId,
    gatewayRefundId: refundId,
    notes: `Customer cancellation refund under ${breakdown.tier} (Simulated test mode)`,
  }).catch((err) => {
    console.error("[CANCELLATION-REFUND] Test mode credit note generation failed:", err?.message);
    return null;
  });

  return {
    breakdown,
    refundOutcome: "COMPLETED",
    refundAmountPaise: breakdown.refundAmountPaise,
    cancellationFeePaise: breakdown.cancellationFeePaise,
    refundId,
    creditNoteNumber: creditNote?.creditNoteNumber ?? null,
  };
}
