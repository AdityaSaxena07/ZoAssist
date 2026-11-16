import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { connectMongo } from "../lib/mongodb.js";
import { getParam } from "../lib/params.js";
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import {
  createRazorpayOrder,
  verifyRazorpayWebhook,
  verifyRazorpayPaymentSignature,
  getRazorpayKeyId,
  RAZORPAY_WEBHOOK_EVENT,
  razorpayConfigured,
} from "../lib/razorpay.js";
import { requireAuth, type AuthRequest } from "../middleware/auth.js";
import { autoAssignPartner } from "../services/partner-assignment.js";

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
  const testMode = process.env["ZOASSIST_TEST_MODE"] === "true";
  await connectMongo();

  const booking = await Booking.findOne({
    bookingId,
    customerUid: req.user!.uid,
  });

  if (!booking) {
    res.status(404).json({ error: "Booking not found." });
    return;
  }

  if (booking.status === "CONFIRMED") {
    res.json({ data: { bookingId: booking.bookingId, status: booking.status } });
    return;
  }

  // Strict verification: require all Razorpay parameters if gateway is active
  if (razorpayConfigured) {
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

  // Update payment record if exists or upsert
  if (razorpayOrderId) {
    await Payment.findOneAndUpdate(
      { providerOrderId: razorpayOrderId },
      {
        status: "CAPTURED",
        providerPaymentId: razorpayPaymentId || "pay_verified",
      },
    );
  }

  // Confirm booking
  booking.status = "CONFIRMED";
  await booking.save();
  await autoAssignPartner(booking.bookingId).catch(() => {});

  res.json({ data: { bookingId: booking.bookingId, status: booking.status } });
});

// POST /v1/payments/orders — create Razorpay order for a pending booking
router.post("/orders", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  const schema = z.object({ bookingId: z.string().min(1) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "bookingId is required." });
    return;
  }

  const testMode = process.env["ZOASSIST_TEST_MODE"] === "true";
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
  if (existingCapturedPayment) {
    res.status(409).json({ error: "Booking has already been paid." });
    return;
  }

  const nonPayableStatuses = ["COMPLETED", "CANCELLED", "REFUNDED"];
  const payable = !nonPayableStatuses.includes(booking.status);
  if (!payable) {
    res.status(409).json({
      error: `Cannot initiate payment for a booking with status "${booking.status}".`,
    });
    return;
  }

  // Test mode — skip Razorpay
  if (testMode) {
    booking.status = "CONFIRMED";
    await booking.save();
    await autoAssignPartner(booking.bookingId).catch(() => {});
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

  if (!razorpayConfigured) {
    res.status(503).json({ error: "Payment service is not configured." });
    return;
  }

  // Idempotent — reuse existing order if already created
  const existingPayment = await Payment.findOne({ bookingId: booking.bookingId });
  if (existingPayment?.providerOrderId && existingPayment.status === "ORDER_CREATED") {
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
    { upsert: true, new: true },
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
  const signature = req.headers["x-razorpay-signature"] as string | undefined ?? null;

  // Raw body must be preserved — see app.ts for rawBodySaver middleware
  const rawBody: string =
    (req as Request & { rawBody?: string }).rawBody ?? JSON.stringify(req.body);

  if (!verifyRazorpayWebhook(rawBody, signature)) {
    res.status(400).json({ error: "Webhook signature verification failed." });
    return;
  }

  const event = req.body as {
    event: string;
    payload?: { payment?: { entity?: { id?: string; order_id?: string; amount?: number } } };
  };

  const eventType = event.event;
  const entity = event.payload?.payment?.entity;
  const orderId = entity?.order_id;
  const paymentId = entity?.id;

  if (!orderId) {
    res.json({ received: true });
    return;
  }

  await connectMongo();

  const payment = await Payment.findOne({ providerOrderId: orderId });
  if (!payment) {
    res.json({ received: true });
    return;
  }

  // Idempotency — skip already-processed events
  const eventId = `${eventType}:${paymentId ?? orderId}`;
  if (payment.eventIds.includes(eventId)) {
    res.json({ received: true, duplicate: true });
    return;
  }

  if (eventType === RAZORPAY_WEBHOOK_EVENT.PAYMENT_CAPTURED) {
    payment.status = "CAPTURED";
    payment.providerPaymentId = paymentId ?? null;
    payment.eventIds.push(eventId);
    await payment.save();

    // Confirm the booking — only webhook can do this
    await Booking.findOneAndUpdate(
      { bookingId: payment.bookingId, status: { $in: ["PENDING_PAYMENT", "PARTNER_ASSIGNED"] } },
      { status: "CONFIRMED" },
    );
    await autoAssignPartner(payment.bookingId).catch(() => {});
  } else if (eventType === RAZORPAY_WEBHOOK_EVENT.PAYMENT_FAILED) {
    payment.status = "FAILED";
    payment.eventIds.push(eventId);
    await payment.save();
  }

  res.json({ received: true });
});

// GET /v1/payments/:bookingId — payment status for a booking
router.get("/:bookingId", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const payment = await Payment.findOne({ bookingId: getParam(req, "bookingId") }).lean();
  if (!payment) {
    res.status(404).json({ error: "Payment record not found." });
    return;
  }

  // Verify ownership via booking
  const booking = await Booking.findOne({
    bookingId: getParam(req, "bookingId"),
    customerUid: req.user!.uid,
  }).lean();
  if (!booking) {
    res.status(403).json({ error: "Access denied." });
    return;
  }

  res.json({
    data: {
      bookingId: payment.bookingId,
      status: payment.status,
      amountPaise: payment.amountPaise,
      currency: payment.currency,
    },
  });
});

export default router;
