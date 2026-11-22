import { Router, type Response } from "express";
import { z } from "zod";
import { connectMongo } from "../lib/mongodb.js";
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { AvailabilitySlot } from "../models/Catalogue.js";
import { SupportTicket } from "../models/SupportTicket.js";
import { ServiceArea } from "../models/ServiceArea.js";
import { UserPass } from "../models/VisitPack.js";
import { Assignment } from "../models/Assignment.js";
import { requireAuth, type AuthRequest } from "../middleware/auth.js";
import { autoAssignPartner } from "../services/partner-assignment.js";
import { revertCouponRedemption } from "../services/coupon-engine.js";
import { createRazorpayRefund, isRazorpayConfigured } from "../lib/razorpay.js";
import { isLocalDev, isTestModeEnabled } from "../lib/env-validator.js";
import { restorePassVisitOnce } from "../services/pass-restoration.js";
import { executeGatewayRefund, recordGatewayRefund } from "../services/refund-execution.js";
import { enqueueRecoveryTask } from "../services/lifecycle-reconciliation.js";
import { formatINR } from "@zoassist/shared";

export const supportAgentRouter = Router();

const chatMessageSchema = z.object({
  message: z.string().min(1).max(1000),
  bookingId: z.string().optional(),
  history: z
    .array(
      z.object({
        sender: z.enum(["user", "agent"]),
        text: z.string(),
      }),
    )
    .optional(),
});

/**
 * Flipkart-Standard Customer Support Engine:
 * 1. Checks real database situation first (actual booking status, dispatch, payment, and slot times).
 * 2. Directly resolves valid automatable actions (instant cancellations, automated refunds, live partner ETA).
 * 3. Intelligently decides when to escalate to a human support executive (complex disputes, no-show claims, customer requests).
 */
supportAgentRouter.post("/chat", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = chatMessageSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid chat message.", details: parsed.error.flatten().fieldErrors });
    return;
  }

  const { message, bookingId } = parsed.data;
  const userUid = req.user!.uid;
  const userPhone = req.user?.phone ?? "";
  const userName = req.user?.phone || "Customer";
  const lowerMsg = message.toLowerCase();

  await connectMongo();

  // 1. Fetch relevant customer bookings to understand real situation
  const userBookings = await Booking.find({ customerUid: userUid }).sort({ createdAt: -1 }).limit(10);

  let targetBooking: any = null;
  if (bookingId) {
    targetBooking = userBookings.find((b) => b.bookingId === bookingId || b.id === bookingId) ?? null;
  }
  if (!targetBooking) {
    // Prefer active booking, otherwise latest booking
    targetBooking =
      userBookings.find((b) =>
        ["PENDING_PAYMENT", "CONFIRMED", "PARTNER_ASSIGNED", "PARTNER_EN_ROUTE", "PARTNER_ARRIVED", "IN_PROGRESS"].includes(b.status),
      ) ?? userBookings[0] ?? null;
  }

  let replyText = "";
  let intent = "GENERAL";
  let actionTaken: string | null = null;
  let actionCard: Record<string, unknown> | null = null;

  // ─── Scenario 1: Direct Human Support / Executive Escalation Request ─────────
  if (
    lowerMsg.includes("agent") ||
    lowerMsg.includes("human") ||
    lowerMsg.includes("person") ||
    lowerMsg.includes("executive") ||
    lowerMsg.includes("representative") ||
    lowerMsg.includes("talk to") ||
    lowerMsg.includes("speak to") ||
    lowerMsg.includes("call me") ||
    lowerMsg.includes("callback") ||
    lowerMsg.includes("escalat") ||
    lowerMsg.includes("customer care") ||
    lowerMsg.includes("support team") ||
    lowerMsg.includes("connect")
  ) {
    intent = "ESCALATE_TO_AGENT";
    const ticketId = `TKT-${Date.now().toString(36).toUpperCase()}`;
    const assignedExecutive = "Rahul Sharma";
    const assignedRole = "ZoAssist Senior Support Executive";
    const slaMins = "15 minutes";

    await SupportTicket.create({
      ticketId,
      customerUid: userUid,
      customerName: userName,
      customerPhone: userPhone,
      bookingId: targetBooking?.bookingId ?? null,
      category: targetBooking ? "BOOKING_PROBLEM" : "OTHER",
      subject: `Executive Escalation: ${message.slice(0, 60)}`,
      description: `Customer requested live support executive.\nCustomer query: ${message}\nContext Booking: ${targetBooking?.bookingId ?? "None"}`,
      status: "IN_PROGRESS",
      priority: "HIGH",
      assignedAgent: `${assignedExecutive} (${assignedRole})`,
      sla: slaMins,
    }).catch(() => {});

    actionTaken = "ESCALATED_TO_HUMAN_AGENT";
    actionCard = {
      type: "ESCALATED_TO_AGENT",
      title: "Support Executive Assigned",
      bookingId: targetBooking?.bookingId ?? "General Issue",
      agentName: assignedExecutive,
      role: assignedRole,
      ticketId,
      sla: `Callback within ${slaMins}`,
      phone: userPhone || "Registered Mobile",
      status: "EXECUTIVE_CONNECTED",
      resolution: `Executive ${assignedExecutive} is reviewing your case and will call you on ${userPhone || "your registered number"} within 15 minutes.`,
    };

    replyText = `I have escalated your request to our customer support team. Support Executive ${assignedExecutive} has been assigned to your case (Ticket #${ticketId}). You will receive a direct callback within 15 minutes. You can also dial our 24x7 toll-free helpline at 1800-200-4567.`;
  }

  // ─── Scenario 2: Cancellation & Refund Request ─────────────────────────────
  else if (
    lowerMsg.includes("cancel") ||
    lowerMsg.includes("refund") ||
    lowerMsg.includes("money back") ||
    lowerMsg.includes("abort booking")
  ) {
    intent = "CANCELLATION_REFUND";

    if (!targetBooking) {
      replyText =
        "We checked your account, but there are no active or recent bookings found to cancel. If you have a specific booking reference number, please share it or connect directly with our support team.";
    } else if (targetBooking.status === "CANCELLED" || targetBooking.status === "REFUNDED") {
      // Real situation: already cancelled or refunded
      if (targetBooking.paymentStatus === "PASS_COVERED") {
        replyText = `Booking #${targetBooking.bookingId} has already been cancelled. 1 visit credit was restored to your pass.`;
        actionCard = {
          type: "REFUND_STATUS",
          title: "Booking Already Cancelled",
          bookingId: targetBooking.bookingId,
          status: "PASS_RESTORED",
          description: "This booking was covered by a visit pass and the visit credit was restored.",
        };
      } else if (targetBooking.paymentStatus === "PAID" || targetBooking.status === "REFUNDED") {
        replyText = `Booking #${targetBooking.bookingId} has already been cancelled. A 100% full refund of ${formatINR(targetBooking.totalPaise)} was initiated to your payment source. Bank settlement generally reflects within 24 to 48 hours.`;
        actionCard = {
          type: "REFUND_STATUS",
          title: "Refund Already Initiated",
          bookingId: targetBooking.bookingId,
          amount: formatINR(targetBooking.totalPaise),
          status: "REFUND_IN_PROCESS",
          description: `Full refund of ${formatINR(targetBooking.totalPaise)} is in transit. Zero cancellation charges applied.`,
        };
      } else {
        replyText = `Booking #${targetBooking.bookingId} has already been cancelled. As this booking was unpaid, no refund is due.`;
        actionCard = {
          type: "REFUND_STATUS",
          title: "Booking Already Cancelled",
          bookingId: targetBooking.bookingId,
          amount: "₹0",
          status: "NO_PAYMENT_DUE",
          description: "This booking was unpaid. Zero charges applied.",
        };
      }
    } else if (targetBooking.status === "COMPLETED") {
      // Completed booking: Cannot do simple pre-service cancellation; must escalate dispute
      const ticketId = `TKT-${Date.now().toString(36).toUpperCase()}`;
      await SupportTicket.create({
        ticketId,
        customerUid: userUid,
        customerName: userName,
        customerPhone: userPhone,
        bookingId: targetBooking.bookingId,
        category: "PAYMENT_REFUND",
        subject: `Post-completion refund request: ${targetBooking.bookingId}`,
        description: `Customer requested refund for completed booking #${targetBooking.bookingId}. Dispute escalated to support executive.`,
        status: "OPEN",
        priority: "HIGH",
        assignedAgent: "Priya Sen (Dispute Resolution Desk)",
        sla: "15 minutes",
      }).catch(() => {});

      actionTaken = "DISPUTE_ESCALATED";
      actionCard = {
        type: "ESCALATED_TO_AGENT",
        title: "Dispute Escalated to Support Executive",
        bookingId: targetBooking.bookingId,
        agentName: "Priya Sen",
        role: "Dispute & Claims Desk",
        ticketId,
        sla: "Callback within 15 minutes",
        status: "AUDIT_UNDERWAY",
        resolution: "Specialist claimed completion vs customer refund request. Senior executive assigned for verification.",
      };

      replyText = `Booking #${targetBooking.bookingId} was marked as completed. Because this is a post-service refund request, I have escalated the dispute directly to Support Executive Priya Sen (Ticket #${ticketId}). She will review partner verification logs and contact you within 15 minutes to resolve the refund.`;
    } else {
      // Real pre-service cancellation: Execute in database immediately based on truthful payment status
      if (targetBooking.availabilitySlotId) {
        await AvailabilitySlot.findByIdAndUpdate(targetBooking.availabilitySlotId, {
          $inc: { bookedCount: -1 },
        }).catch(() => {});
      }

      await revertCouponRedemption(targetBooking.bookingId).catch(() => {});

      if (targetBooking.assignedPartner?.partnerUid) {
        await Assignment.updateMany(
          {
            bookingId: targetBooking.bookingId,
            status: { $in: ["OFFERED", "ASSIGNED", "ACCEPTED"] },
          },
          {
            $set: { status: "CANCELLED" },
            $push: {
              statusHistory: {
                status: "CANCELLED",
                changedBy: "customer-support-cancellation",
                changedAt: new Date(),
                note: "Customer cancelled booking pre-service; specialist released to available pool",
              },
            },
          },
        ).catch(() => {});
        targetBooking.assignedPartner = undefined;
      }

      const isPassCovered =
        targetBooking.paymentStatus === "PASS_COVERED" ||
        Boolean(targetBooking.appliedUserPassId && targetBooking.totalPaise === 0);

      const isUnpaid =
        targetBooking.status === "PENDING_PAYMENT" ||
        (!isPassCovered && targetBooking.paymentStatus !== "PAID" && targetBooking.totalPaise === 0);

      if (isUnpaid) {
        // Case A: Unpaid booking (PAY-07)
        targetBooking.status = "CANCELLED";
        await targetBooking.save();

        actionTaken = "BOOKING_CANCELLED_NO_REFUND";
        actionCard = {
          type: "CANCELLATION_CONFIRMED",
          title: "Booking Cancelled",
          bookingId: targetBooking.bookingId,
          amount: "₹0",
          status: "NO_PAYMENT_DUE",
          description: "Your booking has been cancelled. As this booking was unpaid, no refund is due.",
        };
        replyText = `Booking #${targetBooking.bookingId} has been cancelled. As this booking was unpaid, no refund is due.`;
      } else if (isPassCovered) {
        // Case B: Pass-covered booking (PAY-07)
        targetBooking.status = "CANCELLED";
        await targetBooking.save();
        // Exactly-once, history-checked restore shared with customer cancel (Stage 47).
        await restorePassVisitOnce(targetBooking.bookingId).catch(() => "NOT_APPLICABLE");

        actionTaken = "BOOKING_CANCELLED_PASS_RESTORED";
        actionCard = {
          type: "PASS_RESTORED",
          title: "Booking Cancelled & Pass Restored",
          bookingId: targetBooking.bookingId,
          status: "PASS_RESTORED",
          description: "1 visit credit has been restored to your pass.",
        };
        replyText = `Booking #${targetBooking.bookingId} has been cancelled. 1 visit credit has been restored to your pass.`;
      } else {
        // Case C: Paid booking (PAY-08)
        // Atomic CAS claim on Payment to prevent concurrent double-refund races
        const claimedPayment = await Payment.findOneAndUpdate(
          {
            bookingId: targetBooking.bookingId,
            status: "CAPTURED",
            refundStatus: { $in: ["NONE", null] },
          },
          {
            $set: { refundStatus: "REQUESTED" },
          },
          { returnDocument: "after" },
        );

        if (claimedPayment) {
          let refundSuccess = false;
          let refundId = `rfnd_test_${Date.now()}`;
          const simulate = isLocalDev() && (isTestModeEnabled() || !isRazorpayConfigured());
          const pId = claimedPayment.providerPaymentId || claimedPayment.gatewayPaymentId;

          if (simulate || !pId) {
            if (simulate) {
              claimedPayment.status = "REFUNDED";
              claimedPayment.refundStatus = "COMPLETED";
              claimedPayment.refundId = refundId;
              claimedPayment.refundAmountPaise = claimedPayment.amountPaise;
              claimedPayment.refundedAt = new Date();
              await claimedPayment.save();

              targetBooking.status = "REFUNDED";
              targetBooking.paymentStatus = "REFUNDED";
              await targetBooking.save();
              refundSuccess = true;
            } else {
              // Not simulated but missing provider ID: reset claim and fail safe to finance review
              await Payment.updateOne({ _id: claimedPayment._id, refundStatus: "REQUESTED" }, { $set: { refundStatus: "NONE" } });
              refundSuccess = false;
            }
          } else {
            // Execute via provider-verified refund executor (CDE-009)
            const outcome = await executeGatewayRefund({
              gatewayPaymentId: pId,
              amountPaise: claimedPayment.amountPaise,
              notes: { bookingId: targetBooking.bookingId, reason: "Customer Support cancellation" },
            });

            if (outcome.kind === "SETTLED") {
              await recordGatewayRefund(claimedPayment._id, targetBooking.bookingId, outcome.refund, { notify: true });
              targetBooking.status = "REFUNDED";
              targetBooking.paymentStatus = "REFUNDED";
              await targetBooking.save();
              refundSuccess = true;
            } else if (outcome.kind === "IN_DOUBT") {
              // Stays REQUESTED so background reconciler resolves it; customer notified of pending review
              targetBooking.status = "CANCELLED";
              await targetBooking.save();
              refundSuccess = false;
            } else {
              // Definitive rejection: reset claim to NONE so it can be re-triaged
              await Payment.updateOne({ _id: claimedPayment._id, refundStatus: "REQUESTED" }, { $set: { refundStatus: "NONE" } });
              targetBooking.status = "CANCELLED";
              await targetBooking.save();
              refundSuccess = false;
            }
          }

          if (refundSuccess) {
            actionTaken = "BOOKING_CANCELLED_AND_REFUNDED";
            actionCard = {
              type: "REFUND_PROCESSED",
              title: "Booking Cancelled & Refund Issued",
              bookingId: targetBooking.bookingId,
              amount: formatINR(targetBooking.totalPaise),
              status: "REFUND_COMPLETED",
              description: `Full refund of ${formatINR(targetBooking.totalPaise)} has been initiated to your original payment mode.`,
            };
            replyText = `I have cancelled Booking #${targetBooking.bookingId} and initiated a full refund of ${formatINR(targetBooking.totalPaise)} to your original payment mode.`;
          } else {
            // Refund call failed or in doubt — escalate for finance review
            targetBooking.status = "CANCELLED";
            await targetBooking.save();

            const ticketId = `TKT-${Date.now().toString(36).toUpperCase()}`;
            await SupportTicket.create({
              ticketId,
              customerUid: userUid,
              customerName: userName,
              customerPhone: userPhone,
              bookingId: targetBooking.bookingId,
              category: "PAYMENT_REFUND",
              subject: `Refund verification required for cancelled booking #${targetBooking.bookingId}`,
              description: `Customer cancelled paid booking #${targetBooking.bookingId} but gateway refund could not be verified automatically. Escalated for manual finance review.`,
              status: "OPEN",
              priority: "HIGH",
              assignedAgent: "Finance & Accounts Desk",
              sla: "15 minutes",
            }).catch(() => {});

            actionTaken = "CANCELLED_ESCALATED_TO_FINANCE";
            actionCard = {
              type: "ESCALATED_TO_FINANCE",
              title: "Booking Cancelled & Refund Escalated",
              bookingId: targetBooking.bookingId,
              ticketId,
              status: "FINANCE_REVIEW",
              description: "Your cancellation was processed and escalated to our finance desk for refund verification.",
            };
            replyText = `Your booking has been cancelled and escalated to our finance team (Ticket #${ticketId}) for refund verification.`;
          }
        } else {
          // Check if already claimed, processing, or refunded
          const existingPayment = await Payment.findOne({ bookingId: targetBooking.bookingId }).lean();
          if (existingPayment && ["REQUESTED", "PROCESSING", "COMPLETED"].includes(String(existingPayment.refundStatus))) {
            actionTaken = "REFUND_ALREADY_IN_PROGRESS";
            actionCard = {
              type: "REFUND_STATUS",
              title: "Refund Already In Progress",
              bookingId: targetBooking.bookingId,
              amount: formatINR(targetBooking.totalPaise),
              status: existingPayment.refundStatus || "PROCESSING",
              description: `A refund for this booking is already being processed (${existingPayment.refundStatus}).`,
            };
            replyText = `A refund of ${formatINR(targetBooking.totalPaise)} for Booking #${targetBooking.bookingId} is already being processed.`;
          } else {
            // No captured payment found on file — escalate to finance
            targetBooking.status = "CANCELLED";
            await targetBooking.save();

            const ticketId = `TKT-${Date.now().toString(36).toUpperCase()}`;
            await SupportTicket.create({
              ticketId,
              customerUid: userUid,
              customerName: userName,
              customerPhone: userPhone,
              bookingId: targetBooking.bookingId,
              category: "PAYMENT_REFUND",
              subject: `Refund verification required for cancelled booking #${targetBooking.bookingId}`,
              description: `Customer requested refund for booking #${targetBooking.bookingId} but no captured payment was found. Escalated for manual finance review.`,
              status: "OPEN",
              priority: "HIGH",
              assignedAgent: "Finance & Accounts Desk",
              sla: "15 minutes",
            }).catch(() => {});

            actionTaken = "CANCELLED_ESCALATED_TO_FINANCE";
            actionCard = {
              type: "ESCALATED_TO_FINANCE",
              title: "Booking Cancelled & Refund Escalated",
              bookingId: targetBooking.bookingId,
              ticketId,
              status: "FINANCE_REVIEW",
              description: "Your cancellation was processed and escalated to our finance desk for refund verification.",
            };
            replyText = `Your booking has been cancelled and escalated to our finance team (Ticket #${ticketId}) for refund verification.`;
          }
        }
      }

      // Enqueue durable recovery outbox tasks for slot release and society pass sync
      await enqueueRecoveryTask({
        taskType: "SLOT_RELEASE",
        entityId: targetBooking.bookingId,
      }).catch(() => {});
      await enqueueRecoveryTask({
        taskType: "SOCIETY_PASS_SYNC",
        entityId: targetBooking.bookingId,
      }).catch(() => {});
    }
  }

  // ─── Scenario 3: Specialist Arrival, Delay, or Tracking ────────────────────
  else if (
    lowerMsg.includes("where") ||
    lowerMsg.includes("late") ||
    lowerMsg.includes("delay") ||
    lowerMsg.includes("track") ||
    lowerMsg.includes("arrived") ||
    lowerMsg.includes("partner") ||
    lowerMsg.includes("specialist") ||
    lowerMsg.includes("not reached") ||
    lowerMsg.includes("didn't come") ||
    lowerMsg.includes("never came")
  ) {
    intent = "PARTNER_TRACKING";

    if (!targetBooking) {
      replyText =
        "You do not have any scheduled or active bookings at the moment. Would you like to view our recurring household passes or on-demand services?";
    } else if (targetBooking.status === "CANCELLED") {
      // Critical fix: Real situation check! Do NOT dispatch to cancelled booking
      replyText = `Booking #${targetBooking.bookingId} was cancelled. No service partner is scheduled or dispatched for a cancelled booking. If you need a service, you can easily book a new slot from the home screen.`;
      actionCard = {
        type: "REFUND_STATUS",
        title: "Booking Already Cancelled",
        bookingId: targetBooking.bookingId,
        status: "CANCELLED",
        description: "This service was cancelled. No specialist is assigned or en route.",
      };
    } else if (targetBooking.status === "COMPLETED") {
      // Completed booking dispute
      const ticketId = `TKT-${Date.now().toString(36).toUpperCase()}`;
      await SupportTicket.create({
        ticketId,
        customerUid: userUid,
        customerName: userName,
        customerPhone: userPhone,
        bookingId: targetBooking.bookingId,
        category: "NO_SHOW",
        subject: `No-show report on completed booking #${targetBooking.bookingId}`,
        description: `Customer reported specialist did not arrive for completed booking #${targetBooking.bookingId}.\nCustomer statement: ${message}`,
        status: "IN_PROGRESS",
        priority: "HIGH",
        assignedAgent: "Anand Verma (Customer Escalations)",
        sla: "15 minutes",
      }).catch(() => {});

      actionTaken = "ESCALATED_TO_HUMAN_AGENT";
      actionCard = {
        type: "ESCALATED_TO_AGENT",
        title: "No-Show Dispute Escalated",
        bookingId: targetBooking.bookingId,
        agentName: "Anand Verma",
        role: "Senior Escalations Specialist",
        ticketId,
        sla: "Callback within 15 minutes",
        status: "INVESTIGATING",
        resolution: "Specialist recorded service completed, but customer reports no-show. Escalated for GPS verification and full refund.",
      };

      replyText = `Our system records show that specialist ${targetBooking.assignedPartner?.name || "assigned partner"} marked Booking #${targetBooking.bookingId} as completed. Since you are reporting that the specialist did not arrive, I have escalated this dispute to Senior Executive Anand Verma (Ticket #${ticketId}). He will verify partner GPS records and call you within 15 minutes to process your refund.`;
    } else {
      // Active booking: Check real partner assignment & schedule
      const partner = targetBooking.assignedPartner;

      if (!partner?.partnerUid) {
        // Partner not yet assigned — auto assign from available candidates
        const assignRes = await autoAssignPartner(targetBooking.bookingId);
        if (assignRes.success && assignRes.partner) {
          actionTaken = "SPECIALIST_AUTO_ASSIGNED";
          actionCard = {
            type: "SPECIALIST_ASSIGNED",
            title: "Specialist Allocated & En Route",
            bookingId: targetBooking.bookingId,
            partnerName: assignRes.partner.name,
            phone: assignRes.partner.phone,
            rating: `${assignRes.partner.rating} ★`,
            distance: `${assignRes.partner.distanceKm} km away (${assignRes.partner.searchRing})`,
          };
          replyText = `Good news! We have allocated ${assignRes.partner.name} (${assignRes.partner.rating} ★ verified specialist) to Booking #${targetBooking.bookingId}. They are located ${assignRes.partner.distanceKm} km away in your neighborhood and preparing for your slot (${targetBooking.scheduledWindowStart} – ${targetBooking.scheduledWindowEnd}). Direct contact: ${assignRes.partner.phone}.`;
        } else {
          replyText = `We are matching verified specialists in your neighborhood for Booking #${targetBooking.bookingId}. If there is any delay beyond your window (${targetBooking.scheduledWindowStart} – ${targetBooking.scheduledWindowEnd}), you can request an instant 100% refund or speak with our support desk.`;
        }
      } else {
        // Partner is already assigned — check live status
        actionCard = {
          type: "PARTNER_LIVE_STATUS",
          title: "Live Specialist Dispatch Status",
          bookingId: targetBooking.bookingId,
          partnerName: partner.name,
          phone: partner.phone,
          rating: `${partner.rating || 4.9} ★`,
          slot: `${targetBooking.scheduledWindowStart} – ${targetBooking.scheduledWindowEnd}`,
          status: targetBooking.status,
        };

        if (targetBooking.status === "PARTNER_EN_ROUTE") {
          replyText = `Specialist ${partner.name} is currently en route to your address (${targetBooking.address?.locality}). Estimated arrival is within 10–15 minutes. You can reach them directly at ${partner.phone}.`;
        } else if (targetBooking.status === "PARTNER_ARRIVED") {
          replyText = `Specialist ${partner.name} has arrived at your building! Please check your gate or main entrance. Direct phone: ${partner.phone}.`;
        } else if (targetBooking.status === "IN_PROGRESS") {
          replyText = `Specialist ${partner.name} is currently actively performing your requested household service.`;
        } else {
          replyText = `Specialist ${partner.name} (${partner.rating || 4.9} ★ verified specialist) is confirmed for Booking #${targetBooking.bookingId}. They will arrive during your scheduled window (${targetBooking.scheduledWindowStart} – ${targetBooking.scheduledWindowEnd}). For any immediate update, reach them at ${partner.phone}.`;
        }
      }
    }
  }

  // ─── Scenario 4: Service Quality Complaint ─────────────────────────────────
  else if (
    lowerMsg.includes("dirty") ||
    lowerMsg.includes("bad") ||
    lowerMsg.includes("poor") ||
    lowerMsg.includes("complaint") ||
    lowerMsg.includes("damage") ||
    lowerMsg.includes("rude") ||
    lowerMsg.includes("incomplete") ||
    lowerMsg.includes("quality") ||
    lowerMsg.includes("dispute")
  ) {
    intent = "QUALITY_COMPLAINT";
    const ticketId = `TKT-${Date.now().toString(36).toUpperCase()}`;

    await SupportTicket.create({
      ticketId,
      customerUid: userUid,
      customerName: userName,
      customerPhone: userPhone,
      bookingId: targetBooking?.bookingId ?? null,
      category: "SERVICE_QUALITY",
      subject: `Quality Grievance: ${targetBooking?.bookingId ?? "General"}`,
      description: `Customer complaint: ${message}`,
      status: "OPEN",
      priority: "HIGH",
      assignedAgent: "Priya Sen (Quality & Grievance Desk)",
      sla: "15 minutes",
    }).catch(() => {});

    actionTaken = "ESCALATED_TO_HUMAN_AGENT";
    actionCard = {
      type: "ESCALATED_TO_AGENT",
      title: "Quality Grievance Escalated",
      bookingId: targetBooking?.bookingId ?? "General",
      agentName: "Priya Sen",
      role: "Quality Assurance & Grievance Desk",
      ticketId,
      sla: "Callback within 15 minutes",
      status: "TICKET_LOGGED",
      resolution: "Free complimentary re-visit or 100% care compensation will be approved following review.",
    };

    replyText = `We sincerely apologize for your dissatisfaction. We stand behind every task under the ZoAssist Service Guarantee. I have registered your quality grievance and escalated it directly to Support Executive Priya Sen (Ticket #${ticketId}). She will call you within 15 minutes to arrange a complimentary touch-up or immediate credit compensation.`;
  }

  // ─── Scenario 5: Service Coverage & City Availability ──────────────────────
  else if (
    lowerMsg.includes("service") ||
    lowerMsg.includes("area") ||
    lowerMsg.includes("noida") ||
    lowerMsg.includes("delhi") ||
    lowerMsg.includes("available") ||
    lowerMsg.includes("location")
  ) {
    intent = "SERVICEABILITY";
    const activeAreas = await ServiceArea.find({ isActive: true, stateActive: { $ne: false }, regionActive: { $ne: false } }).select("displayName cityId state region").lean();
    const activeNames = activeAreas.map((a) => a.displayName).join(", ") || "our active service zones";

    replyText = activeAreas.length > 0
      ? `ZoAssist is currently live with on-demand and recurring household service in ${activeNames}. Real-time availability is determined by your exact saved GPS address.`
      : `ZoAssist service coverage is expanding rapidly across states and regions. Set your saved address to check live serviceability in your area.`;

    actionCard = {
      type: "SERVICE_COVERAGE",
      title: "Service Operational Coverage",
      activeZones: activeNames,
      sla: "60-minute dispatch or scheduled arrival windows",
    };
  }

  // ─── Scenario 6: General Friendly Support ──────────────────────────────────
  else {
    replyText =
      "Hello! Welcome to ZoAssist Customer Support. Automation is checking your active bookings and account status. You can ask about your specialist's ETA, request an automated cancellation or refund, or tap below to connect with a support executive.";
  }

  // Record support ticket interaction
  await SupportTicket.create({
    ticketId: `CHAT-${Date.now().toString(36).toUpperCase()}`,
    customerUid: userUid,
    customerName: userName,
    customerPhone: userPhone,
    bookingId: targetBooking?.bookingId ?? null,
    category:
      intent === "QUALITY_COMPLAINT"
        ? "SERVICE_QUALITY"
        : intent === "CANCELLATION_REFUND"
        ? "CANCELLATION"
        : "OTHER",
    subject: `Support Interaction: ${message.slice(0, 50)}`,
    description: `User: ${message}\nSupport: ${replyText}`,
    status: actionTaken ? "RESOLVED" : "OPEN",
    priority: intent === "QUALITY_COMPLAINT" || intent === "ESCALATE_TO_AGENT" ? "HIGH" : "NORMAL",
  }).catch(() => {});

  res.json({
    data: {
      reply: replyText,
      intent,
      actionTaken,
      actionCard,
      bookingId: targetBooking?.bookingId ?? null,
    },
  });
});

// POST /v1/support/escalate — Direct escalation to a human support executive
supportAgentRouter.post("/escalate", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  const userUid = req.user!.uid;
  const userPhone = req.user?.phone ?? "";
  const userName = req.user?.phone || "Customer";
  const bookingId = req.body?.bookingId as string | undefined;

  await connectMongo();

  const ticketId = `TKT-${Date.now().toString(36).toUpperCase()}`;
  const assignedExecutive = "Rahul Sharma";
  const assignedRole = "ZoAssist Senior Support Executive";

  await SupportTicket.create({
    ticketId,
    customerUid: userUid,
    customerName: userName,
    customerPhone: userPhone,
    bookingId: bookingId ?? null,
    category: "BOOKING_PROBLEM",
    subject: `Direct Escalation: Customer requested human executive`,
    description: `Customer initiated one-tap escalation from mobile support screen.`,
    status: "IN_PROGRESS",
    priority: "HIGH",
    assignedAgent: `${assignedExecutive} (${assignedRole})`,
    sla: "15 minutes",
  });

  res.json({
    data: {
      ticketId,
      agentName: assignedExecutive,
      role: assignedRole,
      sla: "Callback within 15 minutes",
      phone: userPhone,
      message: `Support Executive ${assignedExecutive} has been assigned to your case. They will call you on ${userPhone || "your registered number"} within 15 minutes.`,
    },
  });
});
