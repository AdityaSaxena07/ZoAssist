/**
 * CDE-007 · Paid-booking recovery endpoints.
 *
 *   GET  /v1/fulfilment-recovery/admin/cases?active=true|false&status=   (admin) recovery queue
 *   GET  /v1/fulfilment-recovery/:bookingId                              (owner or admin) case, live options, actions
 *   POST /v1/fulfilment-recovery/:bookingId/reschedule {date, windowStart} (owner) gated reschedule
 *
 * Refunds deliberately go through the EXISTING POST /v1/payments/:bookingId/refund (unchanged policy and
 * gateway verification); retry goes through the existing POST /v1/bookings/:bookingId/retry-dispatch.
 */
import { Router, type Response } from "express";
import { z } from "zod";
import { connectMongo } from "../lib/mongodb.js";
import { getParam } from "../lib/params.js";
import { requireAuth, requireRole, type AuthRequest } from "../middleware/auth.js";
import { Booking } from "../models/Booking.js";
import {
  getRecoveryView,
  listFulfilmentExceptions,
  rescheduleFromException,
} from "../services/fulfilment-recovery.js";

const router = Router();

const rescheduleSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  windowStart: z.string().regex(/^\d{2}:\d{2}$/),
});

router.get("/admin/cases", requireAuth, requireRole("ADMIN"), async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const active = req.query["active"] === "true" ? true : req.query["active"] === "false" ? false : undefined;
  const status = typeof req.query["status"] === "string" ? req.query["status"] : undefined;
  const cases = await listFulfilmentExceptions({ ...(active !== undefined ? { active } : {}), ...(status ? { status } : {}) });
  res.json({ data: cases });
});

router.get("/:bookingId", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  await connectMongo();
  const bookingId = getParam(req, "bookingId");
  const booking: any = await Booking.findOne({ bookingId }).select("customerUid").lean();
  const isAdmin = req.user!.role === "ADMIN";
  if (!booking || (!isAdmin && booking.customerUid !== req.user!.uid)) {
    res.status(404).json({ error: "Booking not found." });
    return;
  }
  const view = await getRecoveryView(bookingId);
  if (!view) {
    res.status(404).json({ error: "This booking has no recovery case.", code: "NO_RECOVERY_CASE" });
    return;
  }
  res.json({ data: view });
});

const FAILURE_STATUS: Record<string, { http: number; message: string }> = {
  NO_ACTIVE_CASE: { http: 404, message: "This booking has no open recovery case." },
  BOOKING_NOT_RECOVERABLE: { http: 409, message: "This booking can no longer be rescheduled from here." },
  RESCHEDULE_IN_PROGRESS: { http: 409, message: "A reschedule for this booking is already in progress." },
  OPTION_UNAVAILABLE: { http: 409, message: "That time is no longer available. Please pick another." },
  BOOKING_CHANGED: { http: 409, message: "Your booking changed while we were rescheduling it. Please check its status." },
  REFUND_IN_PROGRESS: { http: 409, message: "A refund for this booking is in progress, so it can't be rescheduled." },
  LEASE_LOST: { http: 409, message: "That took too long and was cancelled safely. Please try again." },
};

router.post("/:bookingId/reschedule", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = rescheduleSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid reschedule request.", details: parsed.error.flatten().fieldErrors });
    return;
  }
  await connectMongo();
  const result = await rescheduleFromException({
    bookingId: getParam(req, "bookingId"),
    customerUid: req.user!.uid,
    date: parsed.data.date,
    windowStart: parsed.data.windowStart,
  });
  if (!result.ok) {
    const f = FAILURE_STATUS[result.code]!;
    res.status(f.http).json({ error: f.message, code: result.code, ...(result.options ? { options: result.options } : {}) });
    return;
  }
  const b = result.booking;
  res.json({
    success: true,
    data: {
      bookingId: b.bookingId,
      status: b.status,
      scheduledDate: b.scheduledDate,
      scheduledWindowStart: b.scheduledWindowStart,
      scheduledWindowEnd: b.scheduledWindowEnd,
    },
  });
});

export default router;
