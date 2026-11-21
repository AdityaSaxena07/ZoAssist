import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { connectMongo } from "../lib/mongodb.js";
import { getParam } from "../lib/params.js";
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { WebhookEvent } from "../models/WebhookEvent.js";
import {
  createRazorpayOrder,
  fetchRazorpayOrder,
  fetchRazorpayOrderPayments,
  createRazorpayRefund,
  verifyRazorpayWebhook,
  verifyRazorpayPaymentSignature,
  getRazorpayKeyId,
  RAZORPAY_WEBHOOK_EVENT,
  razorpayConfigured,
  isRazorpayConfigured,
} from "../lib/razorpay.js";
import { requireAuth, requireRole, type AuthRequest } from "../middleware/auth.js";
import { autoAssignPartner } from "../services/partner-assignment.js";
import { confirmSlotReservation } from "../services/worker-slots.js";
import { isProduction, isTestModeEnabled } from "../lib/env-validator.js";
import { dispatchLifecycleNotification } from "../lib/notification-service.js";

const router = Router();

// POST /v1/payments/verify — verify Razorpay payment client response and confirm booking
router.post("/verify", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  const schema = z.object({
    bookingId: z.string().min(1),
    razorpayOrderId: z.string().optional(),
    razorpayPaymentId: z.string().optional(),
    razorpaySignature: z.string().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid payment verification payload." });
    return;
  }

  const { bookingId, razorpayOrderId, razorpayPaymentId, razorpaySignature } = parsed.data;
  const testMode = isTestModeEnabled();
  await connectMongo();

  const query: any = { bookingId };
  if (req.user!.role !== "ADMIN") {
    query.customerUid = req.user!.uid;
  }
  const booking = await Booking.findOne(query);

  if (!booking) {
    res.status(404).json({ error: "Booking not found." });
    return;
  }

  // Idempotency: If booking is already confirmed, verify order binding if provided, then return idempotent success
  if (
    booking.status === "CONFIRMED" ||
    ["PARTNER_ASSIGNED", "PARTNER_EN_ROUTE", "PARTNER_ARRIVED", "IN_PROGRESS", "COMPLETED"].includes(
      booking.status,
    )
  ) {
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
    res.json({ data: { bookingId: booking.bookingId, status: booking.status } });
    return;
  }

  // Strict verification: require all Razorpay parameters if gateway is active
  if (isRazorpayConfigured()) {
    if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
      res.status(400).json({ error: "Missing required Razorpay payment verification details." });
      return;
    }
    const isValid = verifyRazorpayPaymentSignature(razorpayOrderId, razorpayPaymentId, razorpaySignature);
    if (!isValid) {
      res.status(400).json({ error: "Invalid payment signature." });
      return;
    }
  } else if (!testMode) {
    res.status(503).json({ error: "Payment gateway is not configured." });
    return;
  }

  // Verify payment order binding & prevent cross-booking replay (PAY-01)
  let payment: any = null;
  if (razorpayOrderId) {
    payment = await Payment.findOne({ providerOrderId: razorpayOrderId });
    if (!payment) {
      res.status(400).json({
        error: "Payment order record not found.",
        code: "PAYMENT_ORDER_NOT_FOUND",
      });
      return;
    }

    // CRITICAL: Order must belong strictly to this booking
    if (payment.bookingId !== booking.bookingId) {
      res.status(400).json({
        error: "Payment order is not associated with this booking.",
        code: "PAYMENT_BOOKING_MISMATCH",
      });
      return;
    }

    // Verify customer ownership (unless admin)
    if (payment.customerUid !== req.user!.uid && req.user!.role !== "ADMIN") {
      res.status(403).json({
        error: "Payment order belongs to a different customer.",
        code: "PAYMENT_CUSTOMER_MISMATCH",
      });
      return;
    }

    // Verify payment amount matches booking totalPaise
    if (payment.amountPaise !== booking.totalPaise) {
      res.status(400).json({
        error: `Payment amount (${payment.amountPaise} paise) does not match booking total (${booking.totalPaise} paise).`,
        code: "PAYMENT_AMOUNT_MISMATCH",
      });
      return;
    }

    // Terminal state protection: refuse to capture a payment that is FAILED or REFUNDED
    if (payment.status === "FAILED" || payment.status === "REFUNDED") {
      res.status(400).json({
        error: `Payment is already in terminal state "${payment.status}" and cannot be captured.`,
        code: "PAYMENT_TERMINAL_STATE",
      });
      return;
    }

    // Webhook-first race condition handling:
    // If payment was already CAPTURED for this same booking (e.g. by webhook milliseconds ago)
    if (payment.status === "CAPTURED") {
      const updated = await Booking.findOneAndUpdate(
        { bookingId: booking.bookingId, status: "PENDING_PAYMENT" },
        {
          $set: {
            status: "CONFIRMED",
            paymentStatus: "PAID",
            amountPaidPaise: booking.totalPaise,
            paymentId: payment._id.toString(),
          },
        },
        { returnDocument: "after" },
      );
      if (updated) {
        dispatchLifecycleNotification({
          type: "BOOKING_CONFIRMED",
          recipientUid: updated.customerUid,
          bookingId: updated.bookingId,
          serviceName: updated.items?.[0]?.serviceName,
        });
      }
      const freshBooking = updated || (await Booking.findOne({ bookingId: booking.bookingId }));
      if (
        freshBooking &&
        ["CONFIRMED", "PARTNER_ASSIGNED", "PARTNER_EN_ROUTE", "PARTNER_ARRIVED", "IN_PROGRESS", "COMPLETED"].includes(
          freshBooking.status,
        )
      ) {
        res.json({ data: { bookingId: freshBooking.bookingId, status: freshBooking.status } });
        return;
      }
      res.status(409).json({
        error: `Cannot confirm booking with status "${freshBooking?.status || booking.status}".`,
      });
      return;
    }

    // Capture payment record
    payment.status = "CAPTURED";
    payment.providerPaymentId = razorpayPaymentId || "pay_verified";
    payment.gatewayPaymentId = razorpayPaymentId || payment.gatewayPaymentId || null;
    await payment.save();
  }

  // Atomic state transition for Booking: conditionally transition only from PENDING_PAYMENT
  const updatedBooking = await Booking.findOneAndUpdate(
    {
      bookingId: booking.bookingId,
      status: "PENDING_PAYMENT",
    },
    {
      $set: {
        status: "CONFIRMED",
        paymentStatus: testMode && !razorpayOrderId ? "WAIVED" : "PAID",
        amountPaidPaise: testMode && !razorpayOrderId ? 0 : booking.totalPaise,
        paymentId: payment ? payment._id.toString() : null,
        ...(testMode && !razorpayOrderId ? { isTestBooking: true, waivedAmountPaise: booking.totalPaise } : {}),
      },
    },
    { returnDocument: "after" },
  );

  if (!updatedBooking) {
    // Check if booking was already transitioned by a concurrent process (e.g. webhook)
    const freshBooking = await Booking.findOne({ bookingId: booking.bookingId });
    if (
      freshBooking &&
      ["CONFIRMED", "PARTNER_ASSIGNED", "PARTNER_EN_ROUTE", "PARTNER_ARRIVED", "IN_PROGRESS", "COMPLETED"].includes(
        freshBooking.status,
      )
    ) {
      res.json({ data: { bookingId: freshBooking.bookingId, status: freshBooking.status } });
      return;
    }
    res.status(409).json({
      error: `Cannot confirm booking with status "${freshBooking?.status || booking.status}".`,
    });
    return;
  }

  await confirmSlotReservation(booking.bookingId).catch(() => {});
  await autoAssignPartner(booking.bookingId).catch(() => {});
  dispatchLifecycleNotification({
    type: "BOOKING_CONFIRMED",
    recipientUid: updatedBooking.customerUid,
    bookingId: updatedBooking.bookingId,
    serviceName: updatedBooking.items?.[0]?.serviceName,
  });
  res.json({ data: { bookingId: updatedBooking.bookingId, status: updatedBooking.status } });
});

// POST /v1/payments/orders — create Razorpay order for a pending booking
router.post("/orders", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  const schema = z.object({ bookingId: z.string().min(1) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "bookingId is required." });
    return;
  }

  const testMode = isTestModeEnabled();
  await connectMongo();

  const booking = await Booking.findOne({
    bookingId: parsed.data.bookingId,
    customerUid: req.user!.uid,
  });

  if (!booking) {
    res.status(404).json({ error: "Booking not found." });
    return;
  }

  // Check if booking has already been paid
  const existingCapturedPayment = await Payment.findOne({
    bookingId: booking.bookingId,
    status: "CAPTURED",
  });
  if (existingCapturedPayment || booking.paymentStatus === "PAID" || booking.status === "CONFIRMED") {
    res.status(409).json({ error: "Booking has already been paid." });
    return;
  }

  if (booking.status !== "PENDING_PAYMENT") {
    res.status(409).json({
      error: `Cannot initiate payment for a booking with status "${booking.status}".`,
    });
    return;
  }

  // Test mode — skip Razorpay
  if (testMode) {
    booking.status = "CONFIRMED";
    booking.paymentStatus = "WAIVED";
    booking.isTestBooking = true;
    booking.waivedAmountPaise = booking.totalPaise;
    await booking.save();
    await confirmSlotReservation(booking.bookingId).catch(() => {});
  await autoAssignPartner(booking.bookingId).catch(() => {});
    dispatchLifecycleNotification({
      type: "BOOKING_CONFIRMED",
      recipientUid: booking.customerUid,
      bookingId: booking.bookingId,
      serviceName: booking.items?.[0]?.serviceName,
    });
    res.json({
      data: {
        orderId: "test_order",
        amountPaise: 0,
        currency: "INR",
        testMode: true,
        bookingId: booking.bookingId,
      },
    });
    return;
  }

  if (!isRazorpayConfigured()) {
    res.status(503).json({ error: "Payment service is not configured." });
    return;
  }

  // Idempotent — reuse existing order if already created and amount matches
  const existingPayment = await Payment.findOne({ bookingId: booking.bookingId });
  if (
    existingPayment?.providerOrderId &&
    existingPayment.status === "ORDER_CREATED" &&
    existingPayment.amountPaise === booking.totalPaise
  ) {
    res.json({
      data: {
        orderId: existingPayment.providerOrderId,
        amountPaise: existingPayment.amountPaise,
        currency: "INR",
        keyId: getRazorpayKeyId(),
      },
    });
    return;
  }

  const order = await createRazorpayOrder({
    amountPaise: booking.totalPaise,
    receipt: booking.bookingId,
  });

  await Payment.findOneAndUpdate(
    { bookingId: booking.bookingId },
    {
      bookingId: booking.bookingId,
      customerUid: req.user!.uid,
      providerOrderId: order.id,
      amountPaise: booking.totalPaise,
      currency: "INR",
      status: "ORDER_CREATED",
    },
    { upsert: true, returnDocument: "after" },
  );

  res.json({
    data: {
      orderId: order.id,
      amountPaise: order.amount,
      currency: order.currency,
      keyId: getRazorpayKeyId(),
    },
  });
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
    event: string;
    payload?: {
      payment?: { entity?: { id?: string; order_id?: string; amount?: number; receipt?: string; method?: string } };
      order?: { entity?: { id?: string; receipt?: string; amount?: number } };
      refund?: { entity?: { id?: string; payment_id?: string; amount?: number; notes?: Record<string, string> } };
    };
  };

  const eventType = event.event;
  const paymentEntity = event.payload?.payment?.entity;
  const orderEntity = event.payload?.order?.entity;
  const refundEntity = event.payload?.refund?.entity;

  const orderId = paymentEntity?.order_id || orderEntity?.id;
  const paymentId = paymentEntity?.id || refundEntity?.payment_id;
  const receipt = paymentEntity?.receipt || orderEntity?.receipt;

  await connectMongo();

  // Deduplicate webhook delivery via durable WebhookEvent collection (PAY-03)
  const rawEventId =
    (req.headers["x-razorpay-event-id"] as string | undefined) ||
    (event as any).id ||
    `${eventType}:${paymentId || orderId || Date.now()}`;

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
    if (err?.code === 11000 || err?.name === "MongoServerError") {
      res.json({ received: true, duplicate: true });
      return;
    }
    throw err;
  }

  // ─── 1. PAYMENT CAPTURED / ORDER PAID ─────────────────────────────────────
  if (
    eventType === RAZORPAY_WEBHOOK_EVENT.PAYMENT_CAPTURED ||
    eventType === RAZORPAY_WEBHOOK_EVENT.ORDER_PAID
  ) {
    if (!orderId) {
      res.json({ received: true });
      return;
    }

    let payment = await Payment.findOne({ providerOrderId: orderId });

    // Orphan-order recovery: if local Payment persistence failed during order creation,
    // match booking via Razorpay's immutable receipt metadata
    if (!payment && receipt) {
      const booking = await Booking.findOne({ bookingId: receipt });
      if (booking) {
        payment = await Payment.create({
          bookingId: booking.bookingId,
          customerUid: booking.customerUid,
          providerOrderId: orderId,
          providerPaymentId: paymentId || null,
          gatewayPaymentId: paymentId || null,
          method: paymentEntity?.method || null,
          amountPaise: paymentEntity?.amount || booking.totalPaise,
          currency: "INR",
          status: "CAPTURED",
          isOrphanReconciled: true,
          reconciledAt: new Date(),
          reconciliationNotes: "Recovered via webhook receipt correlation",
          eventIds: [rawEventId],
        });
      }
    }

    if (!payment) {
      res.json({ received: true, note: "No matching payment or receipt found" });
      return;
    }

    payment.status = "CAPTURED";
    payment.providerPaymentId = paymentId ?? payment.providerPaymentId ?? null;
    payment.gatewayPaymentId = paymentId ?? payment.gatewayPaymentId ?? null;
    payment.method = paymentEntity?.method ?? payment.method ?? null;
    if (!payment.eventIds.includes(rawEventId)) {
      payment.eventIds.push(rawEventId);
    }
    await payment.save();

    // Confirm booking and auto-assign partner only if booking is in pending or confirmable status
    const targetBooking = await Booking.findOne({ bookingId: payment.bookingId });
    if (targetBooking) {
      if (["CANCELLED", "REFUNDED"].includes(targetBooking.status)) {
        payment.isOrphanReconciled = true;
        payment.reconciliationNotes = `Payment captured after booking was already in terminal status "${targetBooking.status}". Requires admin triage.`;
        await payment.save();
      } else {
        await Booking.findOneAndUpdate(
          { bookingId: payment.bookingId, status: "PENDING_PAYMENT" },
          {
            $set: {
              status: "CONFIRMED",
              paymentStatus: "PAID",
              amountPaidPaise: payment.amountPaise,
              paymentId: payment._id.toString(),
            },
          },
        );
        await Booking.findOneAndUpdate(
          {
            bookingId: payment.bookingId,
            status: { $in: ["CONFIRMED", "PARTNER_ASSIGNED"] },
            paymentStatus: { $ne: "PAID" },
          },
          {
            $set: {
              paymentStatus: "PAID",
              amountPaidPaise: payment.amountPaise,
              paymentId: payment._id.toString(),
            },
          },
        );
        await confirmSlotReservation(payment.bookingId).catch(() => {});
        await autoAssignPartner(payment.bookingId).catch(() => {});
        dispatchLifecycleNotification({
          type: "BOOKING_CONFIRMED",
          recipientUid: targetBooking.customerUid,
          bookingId: targetBooking.bookingId,
          serviceName: targetBooking.items?.[0]?.serviceName,
        });
      }
    }

    res.json({ received: true, status: "CAPTURED", bookingId: payment.bookingId });
    return;
  }

  // ─── 2. PAYMENT FAILED ────────────────────────────────────────────────────
  if (eventType === RAZORPAY_WEBHOOK_EVENT.PAYMENT_FAILED) {
    if (!orderId) {
      res.json({ received: true });
      return;
    }
    const payment = await Payment.findOne({ providerOrderId: orderId });
    if (payment) {
      payment.status = "FAILED";
      if (!payment.eventIds.includes(rawEventId)) {
        payment.eventIds.push(rawEventId);
      }
      await payment.save();
    }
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
    const payment = orConditions.length > 0 ? await Payment.findOne({ $or: orConditions }) : null;

    if (payment) {
      payment.refundStatus = "PROCESSING";
      payment.refundId = rId || payment.refundId || null;
      payment.refundAmountPaise = rAmount || payment.amountPaise;
      if (!payment.eventIds.includes(rawEventId)) {
        payment.eventIds.push(rawEventId);
      }
      await payment.save();
      // Notice: payment.status remains untouched and booking.status remains untouched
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
});

// POST /v1/payments/reconcile/:bookingId — query live gateway to recover stuck payment
router.post("/reconcile/:bookingId", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const idParam = getParam(req, "bookingId");
    const booking = await Booking.findOne({ bookingId: idParam });

    if (!booking) {
      res.status(404).json({ error: "Booking not found." });
      return;
    }

    // Ownership check
    if (booking.customerUid !== req.user!.uid && req.user!.role !== "ADMIN") {
      res.status(403).json({ error: "Access denied." });
      return;
    }

    // If already confirmed or active, return current state
    if (
      booking.status === "CONFIRMED" ||
      ["PARTNER_ASSIGNED", "PARTNER_EN_ROUTE", "PARTNER_ARRIVED", "IN_PROGRESS", "COMPLETED"].includes(
        booking.status,
      )
    ) {
      res.json({
        reconciled: true,
        status: booking.status,
        bookingId: booking.bookingId,
        message: "Booking is already confirmed.",
      });
      return;
    }

    // Terminal statuses can NEVER be reconciled
    if (["CANCELLED", "REFUNDED"].includes(booking.status)) {
      res.status(409).json({
        error: `Cannot reconcile payment for a booking with status "${booking.status}".`,
      });
      return;
    }

    if (booking.status !== "PENDING_PAYMENT") {
      res.status(409).json({
        error: `Cannot reconcile payment for a booking with status "${booking.status}".`,
      });
      return;
    }

    const testMode = isTestModeEnabled();
    let payment = await Payment.findOne({ bookingId: booking.bookingId });

    if (testMode) {
      const updatedBooking = await Booking.findOneAndUpdate(
        { bookingId: booking.bookingId, status: "PENDING_PAYMENT" },
        {
          $set: {
            status: "CONFIRMED",
            paymentStatus: "WAIVED",
            isTestBooking: true,
            waivedAmountPaise: booking.totalPaise,
          },
        },
        { returnDocument: "after" },
      );

      if (updatedBooking) {
        if (payment) {
          payment.status = "CAPTURED";
          payment.reconciledAt = new Date();
          await payment.save();
        }
        await confirmSlotReservation(booking.bookingId).catch(() => {});
  await autoAssignPartner(booking.bookingId).catch(() => {});
        dispatchLifecycleNotification({
          type: "BOOKING_CONFIRMED",
          recipientUid: updatedBooking.customerUid,
          bookingId: updatedBooking.bookingId,
          serviceName: updatedBooking.items?.[0]?.serviceName,
        });
        res.json({
          reconciled: true,
          status: "CONFIRMED",
          bookingId: booking.bookingId,
          message: "Reconciled successfully in test mode.",
        });
        return;
      }
      res.status(409).json({
        error: `Cannot reconcile payment for a booking with status "${booking.status}".`,
      });
      return;
    }

    if (!isRazorpayConfigured() || !payment?.providerOrderId) {
      res.status(422).json({
        reconciled: false,
        status: booking.status,
        error: "No gateway order available to reconcile.",
      });
      return;
    }

    // Query live Razorpay API for captured payments under this order
    const paymentsList = await fetchRazorpayOrderPayments(payment.providerOrderId);
    const capturedItem = (paymentsList.items || []).find((p: any) => p.status === "captured");

    if (capturedItem) {
      // Invariant: captured amount must match booking totalPaise
      if (capturedItem.amount !== booking.totalPaise) {
        res.status(400).json({
          error: `Payment amount (${capturedItem.amount} paise) does not match booking total (${booking.totalPaise} paise).`,
          code: "PAYMENT_AMOUNT_MISMATCH",
        });
        return;
      }

      payment.status = "CAPTURED";
      payment.providerPaymentId = capturedItem.id;
      payment.reconciledAt = new Date();
      payment.reconciliationNotes = "Reconciled via active gateway poll";
      await payment.save();

      const updatedBooking = await Booking.findOneAndUpdate(
        { bookingId: booking.bookingId, status: "PENDING_PAYMENT" },
        {
          $set: {
            status: "CONFIRMED",
            paymentStatus: "PAID",
            amountPaidPaise: booking.totalPaise,
          },
        },
        { returnDocument: "after" },
      );

      if (!updatedBooking) {
        const fresh = await Booking.findOne({ bookingId: booking.bookingId });
        if (
          fresh &&
          ["CONFIRMED", "PARTNER_ASSIGNED", "PARTNER_EN_ROUTE", "PARTNER_ARRIVED", "IN_PROGRESS", "COMPLETED"].includes(
            fresh.status,
          )
        ) {
          res.json({
            reconciled: true,
            status: fresh.status,
            bookingId: fresh.bookingId,
            providerPaymentId: capturedItem.id,
            message: "Payment successfully reconciled.",
          });
          return;
        }
        res.status(409).json({
          error: `Cannot confirm booking with status "${fresh?.status || booking.status}".`,
        });
        return;
      }

      await confirmSlotReservation(booking.bookingId).catch(() => {});
  await autoAssignPartner(booking.bookingId).catch(() => {});
      dispatchLifecycleNotification({
        type: "BOOKING_CONFIRMED",
        recipientUid: updatedBooking.customerUid,
        bookingId: updatedBooking.bookingId,
        serviceName: updatedBooking.items?.[0]?.serviceName,
      });

      res.json({
        reconciled: true,
        status: "CONFIRMED",
        bookingId: booking.bookingId,
        providerPaymentId: capturedItem.id,
        message: "Payment successfully reconciled and booking confirmed.",
      });
      return;
    }

    res.json({
      reconciled: false,
      status: booking.status,
      message: "No captured payment found on gateway for this order.",
    });
  } catch (err: any) {
    console.error("[PAYMENTS-RECONCILE] Reconciliation failed:", err?.message);
    res.status(500).json({ error: "Reconciliation failed." });
  }
});

// POST /v1/payments/:bookingId/refund — issue refund for a paid/cancelled booking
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

    // Customer can only request refund if booking was CANCELLED or ASSIGNMENT_FAILED
    const customerRefundableStatuses = ["CANCELLED", "ASSIGNMENT_FAILED"];
    if (!isAdmin && !customerRefundableStatuses.includes(booking.status)) {
      res.status(409).json({
        error: `Refund can only be issued for cancelled bookings. Current status: "${booking.status}".`,
      });
      return;
    }

    const payment = await Payment.findOne({
      bookingId: booking.bookingId,
      status: "CAPTURED",
    });

    if (!payment) {
      res.status(409).json({ error: "No captured payment found to refund." });
      return;
    }

    const testMode = isTestModeEnabled();
    let refundId = `mock_rfnd_${Date.now()}`;
    let refundAmount = payment.amountPaise;

    if (isRazorpayConfigured() && !testMode && payment.providerPaymentId) {
      const rfnd = await createRazorpayRefund({
        paymentId: payment.providerPaymentId,
        amountPaise: payment.amountPaise,
        notes: { bookingId: booking.bookingId },
      });
      refundId = rfnd.id;
      refundAmount = rfnd.amount;
    }

    payment.status = "REFUNDED";
    payment.refundId = refundId;
    payment.refundAmountPaise = refundAmount;
    payment.refundedAt = new Date();
    await payment.save();

    booking.status = "REFUNDED";
    await booking.save();

    res.json({
      success: true,
      bookingId: booking.bookingId,
      refundId,
      refundAmountPaise: refundAmount,
      message: "Refund processed successfully.",
    });
  } catch (err: any) {
    res.status(500).json({ error: "Refund failed.", details: err?.message });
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

// GET /v1/payments/:bookingId — payment status for a booking
router.get("/:bookingId", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const bookingId = getParam(req, "bookingId");
  const payment = await Payment.findOne({ bookingId }).lean();
  if (!payment) {
    const booking = await Booking.findOne({
      bookingId,
      customerUid: req.user!.uid,
    }).lean();
    if (booking && (booking.totalPaise === 0 || booking.status === "CONFIRMED" || booking.status === "PARTNER_ASSIGNED")) {
      res.json({
        data: {
          bookingId: booking.bookingId,
          status: "CAPTURED",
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
    res.status(404).json({ error: "Payment record not found." });
    return;
  }

  // Verify ownership via booking
  const booking = await Booking.findOne({
    bookingId: getParam(req, "bookingId"),
    customerUid: req.user!.uid,
  }).lean();
  if (!booking && req.user!.role !== "ADMIN") {
    res.status(403).json({ error: "Access denied." });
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
