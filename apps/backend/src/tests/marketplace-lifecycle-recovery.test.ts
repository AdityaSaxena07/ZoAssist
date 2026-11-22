import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import { createApp } from "../app.js";
import { connectMongo } from "../lib/mongodb.js";
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { SocietyPass } from "../models/SocietyPass.js";
import { Assignment } from "../models/Assignment.js";
import { PartnerProfile } from "../models/Other.js";
import { UserPass } from "../models/VisitPack.js";
import { WorkerSlotReservation } from "../models/WorkerSlot.js";
import { LifecycleRecoveryTask } from "../models/LifecycleRecoveryTask.js";
import {
  enqueueRecoveryTask,
  processRecoveryTasks,
  reconcileOrphanedSlotReservations,
  reconcileUnrestoredPassCredits,
  reconcileStaleSocietyPasses,
  reconcileConfirmedBookingSlotHolds,
  reconcileUnassignedConfirmedBookings,
  reconcileMarketplaceLifecycle,
  redactSensitiveData,
} from "../services/lifecycle-reconciliation.js";
import { sweepExpiredPendingBookings } from "../services/partner-assignment.js";

const TEST_ADMIN_KEY = "zoassist-test-admin-secret-key-32-chars-long!";
process.env["ADMIN_API_KEY"] = TEST_ADMIN_KEY;

const app = createApp();

const CUST_UID = "usr-mkt-recovery-test";
const PTR_UID = "ptr-mkt-recovery-test";
const PTR_PHONE = "+919876500051";

const adminHeaders = {
  "x-admin-key": TEST_ADMIN_KEY,
  "x-admin-role": "SUPER_ADMIN",
  "x-admin-uid": "adm-super-recovery",
  "x-admin-email": "super@zoassist.com",
};

function buildBookingPayload(bookingId: string, overrides: Record<string, any> = {}) {
  return {
    bookingId,
    customerUid: CUST_UID,
    serviceAreaId: "greater-noida",
    availabilitySlotId: "slot-recovery-test",
    scheduledDate: "2026-11-29",
    scheduledWindowStart: "10:00",
    scheduledWindowEnd: "12:00",
    items: [
      {
        serviceId: "cleaning",
        serviceName: "Home Cleaning",
        taskOptionId: "opt-1",
        taskOptionName: "Standard",
        qty: 1,
        unitPaise: 49900,
        totalPaise: 49900,
      },
    ],
    address: {
      label: "Home",
      flatOrHouse: "Tower 2 Flat 301",
      societyOrBuilding: "Purvanchal Royal City",
      locality: "Chi V",
      city: "Greater Noida",
      state: "UP",
      pinCode: "201310",
      latitude: 28.455,
      longitude: 77.525,
      contactName: "Recovery Tester",
      contactPhone: "+919811100051",
    },
    location: { type: "Point", coordinates: [77.525, 28.455] },
    subtotalPaise: 49900,
    discountPaise: 0,
    serviceFeePaise: 0,
    totalPaise: 49900,
    quoteId: `quote-${bookingId}`,
    status: "CONFIRMED",
    paymentStatus: "PAID",
    amountPaidPaise: 49900,
    ...overrides,
  } as any;
}

describe("TSK-LIFECYCLE-RECOVERY-001: Durable Lifecycle Recovery, Reconciliation & Orphan Detection", () => {
  beforeAll(async () => {
    await connectMongo();
    await PartnerProfile.findOneAndUpdate(
      { uid: PTR_UID },
      {
        $set: {
          uid: PTR_UID,
          fullName: "Anil Sharma Specialist",
          phone: PTR_PHONE,
          verificationStatus: "VERIFIED",
          dutyState: "AVAILABLE",
          serviceAreaId: "greater-noida",
          skills: ["cleaning"],
        },
      },
      { upsert: true },
    );
  });

  afterAll(async () => {
    await Booking.deleteMany({ customerUid: CUST_UID });
    await Payment.deleteMany({ customerUid: CUST_UID });
    await SocietyPass.deleteMany({ customerUid: CUST_UID });
    await Assignment.deleteMany({ partnerUid: PTR_UID });
    await PartnerProfile.deleteMany({ uid: PTR_UID });
    await UserPass.deleteMany({ userUid: CUST_UID });
    await WorkerSlotReservation.deleteMany({ bookingId: { $regex: /^ZA-REC-/ } });
    await LifecycleRecoveryTask.deleteMany({ entityId: { $regex: /^ZA-REC-/ } });
  });

  it("1. Reconciles orphaned slot reservations left held or confirmed on cancelled bookings", async () => {
    const bookingId = `ZA-REC-SLOT-${Date.now().toString(36).toUpperCase()}`;

    // Booking crashed after marking CANCELLED before releasing worker slot reservation
    await Booking.create(
      buildBookingPayload(bookingId, {
        status: "CANCELLED",
      }),
    );

    await WorkerSlotReservation.create({
      reservationId: `RES-${bookingId}`,
      bookingId,
      partnerUid: PTR_UID,
      serviceAreaId: "greater-noida",
      date: "2026-11-29",
      windowStart: "10:00",
      windowEnd: "12:00",
      startMinutes: 600,
      endMinutes: 720,
      bufferStartMinutes: 585,
      bufferEndMinutes: 735,
      status: "CONFIRMED",
      confirmedAt: new Date(),
    });

    const releasedCount = await reconcileOrphanedSlotReservations();
    expect(releasedCount).toBeGreaterThanOrEqual(1);

    const reservation = await WorkerSlotReservation.findOne({ bookingId }).lean();
    expect(reservation?.status).toBe("RELEASED");
    expect(reservation?.releaseReason).toBe("RECONCILED_CANCELLED_BOOKING");
  });

  it("2. Reconciles unrestored visit pass credits on cancelled or refunded bookings", async () => {
    const bookingId = `ZA-REC-PASS-${Date.now().toString(36).toUpperCase()}`;
    const passId = `PASS-${bookingId}`;

    const pass = await UserPass.create({
      userPassId: passId,
      customerUid: CUST_UID,
      packId: "pack-cleaning-3",
      packName: "3 Deep Cleaning Pack",
      serviceId: "cleaning",
      totalVisits: 3,
      remainingVisits: 1,
      pricePaidPaise: 99900,
      validUntil: new Date(Date.now() + 30 * 86400000),
      status: "ACTIVE",
      history: [{ bookingId, redeemedAt: new Date(), visitsDeducted: 1 }],
    });

    await Booking.create(
      buildBookingPayload(bookingId, {
        status: "CANCELLED",
        appliedUserPassId: pass.userPassId,
        isPassRestored: false,
      }),
    );

    const restoredCount = await reconcileUnrestoredPassCredits();
    expect(restoredCount).toBeGreaterThanOrEqual(1);

    const updatedPass = await UserPass.findById(pass._id).lean();
    expect(updatedPass?.remainingVisits).toBe(2);

    const updatedBooking = await Booking.findOne({ bookingId }).lean();
    expect(updatedBooking?.isPassRestored).toBe(true);
  });

  it("3. Reconciles stale society gate passes remaining active on cancelled bookings", async () => {
    const bookingId = `ZA-REC-SOC-${Date.now().toString(36).toUpperCase()}`;

    await Booking.create(
      buildBookingPayload(bookingId, {
        status: "CANCELLED",
      }),
    );

    await SocietyPass.create({
      passId: `SOC-${bookingId}`,
      bookingId,
      customerUid: CUST_UID,
      societyId: "soc-purvanchal-royal-city",
      societyName: "Purvanchal Royal City",
      residentName: "Recovery Tester",
      flatNumber: "Flat 301",
      gatePassCode: "PASS1234",
      status: "PRE_APPROVED",
      validFrom: new Date(),
      validUntil: new Date(Date.now() + 86400000),
    });

    const expiredCount = await reconcileStaleSocietyPasses();
    expect(expiredCount).toBeGreaterThanOrEqual(1);

    const pass = await SocietyPass.findOne({ bookingId }).lean();
    expect(pass?.status).toBe("EXPIRED");
  });

  it("4. Abandoned checkout sweeper payment sentry auto-settles booking with CAPTURED payment", async () => {
    const bookingId = `ZA-REC-PAY-SENTRY-${Date.now().toString(36).toUpperCase()}`;
    const providerOrderId = `order_${bookingId.replace(/[^a-zA-Z0-9]/g, "")}`;
    const providerPaymentId = `pay_${bookingId.replace(/[^a-zA-Z0-9]/g, "")}`;

    // Booking has been pending payment for 15 minutes (past 10m cutoff)
    const fifteenMinsAgo = new Date(Date.now() - 15 * 60 * 1000);
    await Booking.create(
      buildBookingPayload(bookingId, {
        status: "PENDING_PAYMENT",
        paymentStatus: "PENDING",
        createdAt: fifteenMinsAgo,
        updatedAt: fifteenMinsAgo,
      }),
    );

    // Payment gateway succeeded and logged CAPTURED, but webhook was dropped
    await Payment.create({
      bookingId,
      customerUid: CUST_UID,
      amountPaise: 49900,
      currency: "INR",
      provider: "razorpay",
      providerOrderId,
      providerPaymentId,
      status: "CAPTURED",
      method: "UPI",
    });

    // Run abandoned checkout sweeper
    const sweptCount = await sweepExpiredPendingBookings();

    const bookingAfterSweep = await Booking.findOne({ bookingId }).lean();
    // Payment Sentry must have saved this booking from cancellation and auto-settled it!
    expect(bookingAfterSweep?.status).not.toBe("CANCELLED");
    expect(["CONFIRMED", "PARTNER_ASSIGNED"]).toContain(bookingAfterSweep?.status);
    expect(bookingAfterSweep?.paymentStatus).toBe("PAID");
  });

  it("5. Reconciles confirmed bookings whose worker slot reservation is erroneously stuck in HELD", async () => {
    const bookingId = `ZA-REC-HOLD-CONFIRM-${Date.now().toString(36).toUpperCase()}`;

    await Booking.create(
      buildBookingPayload(bookingId, {
        status: "CONFIRMED",
      }),
    );

    await WorkerSlotReservation.create({
      reservationId: `RES-${bookingId}`,
      bookingId,
      partnerUid: PTR_UID,
      serviceAreaId: "greater-noida",
      date: "2026-11-29",
      windowStart: "10:00",
      windowEnd: "12:00",
      startMinutes: 600,
      endMinutes: 720,
      bufferStartMinutes: 585,
      bufferEndMinutes: 735,
      status: "HELD",
      heldUntil: new Date(Date.now() + 10 * 60 * 1000),
    });

    const repairedCount = await reconcileConfirmedBookingSlotHolds();
    expect(repairedCount).toBeGreaterThanOrEqual(1);

    const res = await WorkerSlotReservation.findOne({ bookingId }).lean();
    expect(res?.status).toBe("CONFIRMED");
    expect(res?.heldUntil).toBeNull();
  });

  it("6. Re-engages dispatch for confirmed bookings left without active partner offers", async () => {
    const now = new Date();
    const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const bookingId = `ZA-REC-DISPATCH-REENGAGE-${Date.now().toString(36).toUpperCase()}`;

    await Booking.create(
      buildBookingPayload(bookingId, {
        status: "CONFIRMED",
        assignedPartner: null,
        scheduledDate: todayStr,
      }),
    );

    const reengagedCount = await reconcileUnassignedConfirmedBookings();
    expect(reengagedCount).toBeGreaterThanOrEqual(1);
  });

  it("7. Outbox task processing: two concurrent workers racing to claim same task acquire lease atomically without duplication", async () => {
    const bookingId = `ZA-REC-OUTBOX-CONC-${Date.now().toString(36).toUpperCase()}`;

    await Booking.create(
      buildBookingPayload(bookingId, {
        status: "CANCELLED",
      }),
    );

    await WorkerSlotReservation.create({
      reservationId: `RES-${bookingId}`,
      bookingId,
      partnerUid: PTR_UID,
      serviceAreaId: "greater-noida",
      date: "2026-11-29",
      windowStart: "10:00",
      windowEnd: "12:00",
      startMinutes: 600,
      endMinutes: 720,
      bufferStartMinutes: 585,
      bufferEndMinutes: 735,
      status: "CONFIRMED",
      confirmedAt: new Date(),
    });

    await LifecycleRecoveryTask.deleteMany({});

    const task = await enqueueRecoveryTask({
      taskType: "SLOT_RELEASE",
      entityId: bookingId,
    });

    expect(task.status).toBe("PENDING");

    // Race two processor instances simultaneously
    const [res1, res2] = await Promise.all([
      processRecoveryTasks(10),
      processRecoveryTasks(10),
    ]);

    // Exactly one worker processed and completed the task
    const totalProcessed = res1.processed + res2.processed;
    const totalCompleted = res1.completed + res2.completed;
    expect(totalCompleted).toBe(1);

    const updatedTask = await LifecycleRecoveryTask.findOne({ taskId: task.taskId }).lean();
    expect(updatedTask?.status).toBe("COMPLETED");
    expect(updatedTask?.lockedAt).toBeNull();
    expect(updatedTask?.lockedBy).toBeNull();
  });

  it("8. Expired lease recovery: task stuck in PROCESSING past lease timeout is reclaimed and processed", async () => {
    const bookingId = `ZA-REC-LEASE-EXPIRE-${Date.now().toString(36).toUpperCase()}`;

    await Booking.create(
      buildBookingPayload(bookingId, {
        status: "CANCELLED",
      }),
    );

    await SocietyPass.create({
      passId: `SOC-${bookingId}`,
      bookingId,
      customerUid: CUST_UID,
      societyId: "soc-purvanchal-royal-city",
      societyName: "Purvanchal Royal City",
      residentName: "Recovery Tester",
      flatNumber: "Flat 301",
      gatePassCode: "PASS1234",
      status: "PRE_APPROVED",
      validFrom: new Date(),
      validUntil: new Date(Date.now() + 86400000),
    });

    const twoMinutesAgo = new Date(Date.now() - 2 * 60 * 1000);
    const taskId = `REC-SOCIETY_PASS_SYNC-${bookingId}`;

    await LifecycleRecoveryTask.create({
      taskId,
      taskType: "SOCIETY_PASS_SYNC",
      entityId: bookingId,
      status: "PROCESSING",
      attempts: 1,
      maxAttempts: 5,
      nextRunAt: twoMinutesAgo,
      lockedAt: twoMinutesAgo, // Lease expired (> 60s)
      lockedBy: "CRASHED_WORKER_99",
    });

    const res = await processRecoveryTasks(10);
    expect(res.completed).toBeGreaterThanOrEqual(1);

    const task = await LifecycleRecoveryTask.findOne({ taskId }).lean();
    expect(task?.status).toBe("COMPLETED");

    const pass = await SocietyPass.findOne({ bookingId }).lean();
    expect(pass?.status).toBe("EXPIRED");
  });

  it("9. Max attempts exhaustion moves task to DEAD_LETTER and redacts sensitive data from error logs", async () => {
    const bookingId = `ZA-REC-DEADLETTER-${Date.now().toString(36).toUpperCase()}`;
    const taskId = `REC-SIM-ERROR-${bookingId}`;

    // Test data redaction utility directly
    const rawError =
      "Auth failure: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.xyz for +919876543210 with OTP 4829 and secret password: my-secret-password-123";
    const redacted = redactSensitiveData(rawError);
    expect(redacted).not.toContain("Bearer eyJhbGci");
    expect(redacted).toContain("Bearer [REDACTED]");
    expect(redacted).not.toContain("+919876543210");
    expect(redacted).toContain("[REDACTED_PHONE]");
    expect(redacted).not.toContain("my-secret-password-123");
    expect(redacted).toContain("[REDACTED_SECRET]");

    // Enqueue a task with simulateFailure containing sensitive data and attempts = 4, maxAttempts = 5
    await LifecycleRecoveryTask.create({
      taskId,
      taskType: "SLOT_RELEASE",
      entityId: bookingId,
      payload: {
        simulateFailure:
          "Payment gateway secret: super-secret-key-999 with customer phone +919812345678 and token Bearer xyz.123.abc",
      },
      status: "PENDING",
      attempts: 4,
      maxAttempts: 5,
      nextRunAt: new Date(Date.now() - 1000),
    });

    const res = await processRecoveryTasks(10);
    expect(res.deadLettered).toBeGreaterThanOrEqual(1);

    const task = await LifecycleRecoveryTask.findOne({ taskId }).lean();
    expect(task?.status).toBe("DEAD_LETTER");
    expect(task?.attempts).toBe(5);
    expect(task?.lastError).toContain("[REDACTED_SECRET]");
    expect(task?.lastError).not.toContain("super-secret-key-999");
    expect(task?.lastError).toContain("[REDACTED_PHONE]");
    expect(task?.lastError).not.toContain("+919812345678");
  });

  it("10. Admin recovery endpoints provide real-time inspection, manual trigger, and task retry", async () => {
    // 1. GET /v1/admin/recovery/tasks
    const listRes = await request(app)
      .get("/v1/admin/recovery/tasks")
      .set(adminHeaders);

    expect(listRes.status).toBe(200);
    expect(listRes.body.success).toBe(true);
    expect(Array.isArray(listRes.body.data.tasks)).toBe(true);

    // 2. GET /v1/admin/recovery/summary
    const summaryRes = await request(app)
      .get("/v1/admin/recovery/summary")
      .set(adminHeaders);

    expect(summaryRes.status).toBe(200);
    expect(summaryRes.body.success).toBe(true);
    expect(summaryRes.body.data).toHaveProperty("pending");
    expect(summaryRes.body.data).toHaveProperty("completed");
    expect(summaryRes.body.data).toHaveProperty("deadLetter");

    // 3. POST /v1/admin/recovery/reconcile-now
    const reconcileRes = await request(app)
      .post("/v1/admin/recovery/reconcile-now")
      .set(adminHeaders);

    expect(reconcileRes.status).toBe(200);
    expect(reconcileRes.body.success).toBe(true);
    expect(reconcileRes.body.data).toHaveProperty("reconciledSlots");
    expect(reconcileRes.body.data).toHaveProperty("taskProcessing");

    // 4. POST /v1/admin/recovery/tasks/:taskId/retry
    const deadLetterTask = await LifecycleRecoveryTask.findOne({ status: "DEAD_LETTER" }).lean();
    if (deadLetterTask) {
      const retryRes = await request(app)
        .post(`/v1/admin/recovery/tasks/${deadLetterTask.taskId}/retry`)
        .set(adminHeaders);

      expect(retryRes.status).toBe(200);
      expect(retryRes.body.success).toBe(true);
      expect(retryRes.body.data.status).toBe("PENDING");
      expect(retryRes.body.data.attempts).toBe(0);
    }
  });
});
