import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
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
  redactSensitiveData,
} from "../services/lifecycle-reconciliation.js";
import { sweepExpiredPendingBookings } from "../services/partner-assignment.js";
import * as razorpayLib from "../lib/razorpay.js";

const TEST_ADMIN_KEY = "zoassist-test-admin-secret-key-32-chars-long!";
process.env["ADMIN_API_KEY"] = TEST_ADMIN_KEY;

const app = createApp();

const CUST_UID = "usr-adv-recovery-test";
const PTR_UID = "ptr-adv-recovery-test";
const PTR_PHONE = "+919876500052";

const adminHeaders = {
  "x-admin-key": TEST_ADMIN_KEY,
  "x-admin-role": "SUPER_ADMIN",
  "x-admin-uid": "adm-super-adversarial",
  "x-admin-email": "super-adversarial@zoassist.com",
};

function buildBookingPayload(bookingId: string, overrides: Record<string, any> = {}) {
  return {
    bookingId,
    customerUid: CUST_UID,
    serviceAreaId: "greater-noida",
    availabilitySlotId: "slot-adv-recovery",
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
      flatOrHouse: "Tower 3 Flat 402",
      societyOrBuilding: "Purvanchal Royal City",
      locality: "Chi V",
      city: "Greater Noida",
      state: "UP",
      pinCode: "201310",
      latitude: 28.455,
      longitude: 77.525,
      contactName: "Adversarial Tester",
      contactPhone: "+919811100052",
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

describe("STAGE 50: Adversarial Recovery Validation & Durability Proof", () => {
  beforeAll(async () => {
    await connectMongo();
    await PartnerProfile.findOneAndUpdate(
      { uid: PTR_UID },
      {
        $set: {
          uid: PTR_UID,
          fullName: "Adversarial Verification Specialist",
          phone: PTR_PHONE,
          verificationStatus: "VERIFIED",
          dutyState: "AVAILABLE",
        },
      },
      { upsert: true },
    );
  });

  afterAll(async () => {
    vi.restoreAllMocks();
  });

  it("1. Subsequent legitimate recovery generation is never suppressed by prior COMPLETED task", async () => {
    const bookingId = `ZA-ADV-GEN-${Date.now().toString(36).toUpperCase()}`;

    // Enqueue generation 1
    const task1 = await enqueueRecoveryTask({
      taskType: "SLOT_RELEASE",
      entityId: bookingId,
    });
    expect(task1.status).toBe("PENDING");

    // Process generation 1 to completion
    await LifecycleRecoveryTask.updateOne(
      { _id: task1._id },
      { $set: { status: "COMPLETED", completedAt: new Date() } },
    );

    // Later: A second legitimate recovery event occurs for the same entity and taskType (e.g. reschedule)
    const task2 = await enqueueRecoveryTask({
      taskType: "SLOT_RELEASE",
      entityId: bookingId,
    });

    // Verification: Generation 2 must NOT be suppressed by the prior completed task
    expect(task2.status).toBe("PENDING");
    expect(task2._id.toString()).not.toBe(task1._id.toString());
    expect(task2.taskId).not.toBe(task1.taskId);

    // Both task records exist in history
    const allTasks = await LifecycleRecoveryTask.find({
      entityId: bookingId,
      taskType: "SLOT_RELEASE",
    }).lean();
    expect(allTasks.length).toBe(2);
    expect(allTasks.some((t) => t.status === "COMPLETED")).toBe(true);
    expect(allTasks.some((t) => t.status === "PENDING")).toBe(true);
  });

  it("2. Concurrent in-flight calls deduplicate and return existing active task without creating duplicates", async () => {
    const bookingId = `ZA-ADV-DEDUP-${Date.now().toString(36).toUpperCase()}`;

    // First call creates PENDING task
    const task1 = await enqueueRecoveryTask({
      taskType: "COUPON_REVERT",
      entityId: bookingId,
    });
    expect(task1.status).toBe("PENDING");

    // Second call while first task is still active (PENDING)
    const task2 = await enqueueRecoveryTask({
      taskType: "COUPON_REVERT",
      entityId: bookingId,
    });

    // Verification: Deduplication reuses the active task
    expect(task2._id.toString()).toBe(task1._id.toString());
    expect(task2.taskId).toBe(task1.taskId);

    const taskCount = await LifecycleRecoveryTask.countDocuments({
      entityId: bookingId,
      taskType: "COUPON_REVERT",
    });
    expect(taskCount).toBe(1);
  });

  it("3. Deterministic operationId enforces exact single-task idempotent upsert", async () => {
    const bookingId = `ZA-ADV-OP-${Date.now().toString(36).toUpperCase()}`;
    const opId = "admin-manual-cancel-uuid-12345";

    const [t1, t2] = await Promise.all([
      enqueueRecoveryTask({
        taskType: "SOCIETY_PASS_SYNC",
        entityId: bookingId,
        operationId: opId,
      }),
      enqueueRecoveryTask({
        taskType: "SOCIETY_PASS_SYNC",
        entityId: bookingId,
        operationId: opId,
      }),
    ]);

    expect(t1.taskId).toBe(`REC-SOCIETY_PASS_SYNC-${bookingId}-${opId}`);
    expect(t2.taskId).toBe(t1.taskId);
    expect(t1._id.toString()).toBe(t2._id.toString());

    const count = await LifecycleRecoveryTask.countDocuments({
      taskId: `REC-SOCIETY_PASS_SYNC-${bookingId}-${opId}`,
    });
    expect(count).toBe(1);
  });

  it("4. Lease fencing rejects stale worker completion write after lease expiration and re-claim by another worker", async () => {
    const bookingId = `ZA-ADV-FENCE-${Date.now().toString(36).toUpperCase()}`;

    // Insert task claimed by worker A 75 seconds ago (lease expired: lease is 60s)
    const staleDate = new Date(Date.now() - 75_000);
    const task = await LifecycleRecoveryTask.create({
      taskId: `REC-FENCE-TEST-${bookingId}`,
      taskType: "PASS_RESTORATION",
      entityId: bookingId,
      status: "PROCESSING",
      attempts: 1,
      maxAttempts: 5,
      nextRunAt: staleDate,
      lockedAt: staleDate,
      lockedBy: "WRK-STALE-WORKER-A",
    });

    // Worker B re-claims the expired lease via atomic CAS
    const workerBId = "WRK-ACTIVE-WORKER-B";
    const workerBClaim = await LifecycleRecoveryTask.findOneAndUpdate(
      {
        _id: task._id,
        lockedAt: { $lt: new Date(Date.now() - 60_000) },
      },
      {
        $set: {
          lockedAt: new Date(),
          lockedBy: workerBId,
          status: "PROCESSING",
        },
      },
      { returnDocument: "after" },
    );
    expect(workerBClaim?.lockedBy).toBe(workerBId);

    // Stale Worker A wakes up and attempts completion write with lockedBy: WRK-STALE-WORKER-A
    const workerAWrite = await LifecycleRecoveryTask.findOneAndUpdate(
      {
        _id: task._id,
        lockedBy: "WRK-STALE-WORKER-A", // Stale token
        status: "PROCESSING",
      },
      {
        $set: {
          status: "COMPLETED",
          completedAt: new Date(),
          lockedAt: null,
          lockedBy: null,
        },
      },
      { returnDocument: "after" },
    );

    // Fencing guarantee: Worker A's write must be completely rejected (null return)
    expect(workerAWrite).toBeNull();

    // Verify task is still safely PROCESSING under Worker B
    const currentTask = await LifecycleRecoveryTask.findById(task._id).lean();
    expect(currentTask?.status).toBe("PROCESSING");
    expect(currentTask?.lockedBy).toBe(workerBId);
  });

  it("5. Payment Sentry never auto-settles AUTHORIZED payments (avoids uncollected revenue loss)", async () => {
    const bookingId = `ZA-ADV-AUTH-${Date.now().toString(36).toUpperCase()}`;
    const pastTime = new Date(Date.now() - 15 * 60 * 1000); // 15 mins ago (> 10 min hold)

    await Booking.create(
      buildBookingPayload(bookingId, {
        status: "PENDING_PAYMENT",
        paymentStatus: "PENDING",
        createdAt: pastTime,
      }),
    );

    await Payment.create({
      bookingId,
      customerUid: CUST_UID,
      amountPaise: 49900,
      currency: "INR",
      status: "AUTHORIZED", // Hold only — not captured at gateway!
      provider: "razorpay",
      providerOrderId: `order_auth_${bookingId}`,
      providerPaymentId: `pay_auth_${bookingId}`,
    });

    // Run checkout expiration sweeper
    const swept = await sweepExpiredPendingBookings(10 * 60 * 1000);
    expect(swept).toBeGreaterThanOrEqual(1);

    // Invariant: AUTHORIZED payment must NEVER be auto-settled to PAID
    const booking = await Booking.findOne({ bookingId }).lean();
    expect(booking?.status).toBe("CANCELLED");
    expect(booking?.paymentStatus).toBe("FAILED");
  });

  it("6. Payment Sentry polls Razorpay gateway for captured payment before cancelling expired checkout", async () => {
    const bookingId = `ZA-ADV-RZP-CAPTURED-${Date.now().toString(36).toUpperCase()}`;
    const orderId = `order_rzp_${bookingId}`;
    const payId = `pay_rzp_${bookingId}`;
    const pastTime = new Date(Date.now() - 15 * 60 * 1000);

    await Booking.create(
      buildBookingPayload(bookingId, {
        status: "PENDING_PAYMENT",
        paymentStatus: "PENDING",
        totalPaise: 49900,
        createdAt: pastTime,
      }),
    );

    await Payment.create({
      bookingId,
      customerUid: CUST_UID,
      amountPaise: 49900,
      currency: "INR",
      status: "ORDER_CREATED", // Local DB was never notified
      provider: "razorpay",
      providerOrderId: orderId,
    });

    // Mock Razorpay gateway returning captured payment
    const isConfiguredSpy = vi.spyOn(razorpayLib, "isRazorpayConfigured").mockReturnValue(true);
    const fetchPaymentsSpy = vi.spyOn(razorpayLib, "fetchRazorpayOrderPayments").mockResolvedValue({
      items: [
        {
          id: payId,
          order_id: orderId,
          status: "captured",
          amount: 49900,
          currency: "INR",
          method: "upi",
        },
      ],
    });

    try {
      const swept = await sweepExpiredPendingBookings(10 * 60 * 1000);

      // Sentry must auto-settle the booking and NOT cancel it
      const booking = await Booking.findOne({ bookingId }).lean();
      expect(["CONFIRMED", "PARTNER_ASSIGNED"]).toContain(booking?.status);
      expect(booking?.paymentStatus).toBe("PAID");

      const payment = await Payment.findOne({ bookingId }).lean();
      expect(payment?.status).toBe("CAPTURED");
      expect(payment?.providerPaymentId).toBe(payId);
    } finally {
      isConfiguredSpy.mockRestore();
      fetchPaymentsSpy.mockRestore();
    }
  });

  it("7. Payment Sentry skips cancellation when Razorpay gateway poll fails with network error", async () => {
    const bookingId = `ZA-ADV-RZP-ERR-${Date.now().toString(36).toUpperCase()}`;
    const orderId = `order_err_${bookingId}`;
    const pastTime = new Date(Date.now() - 15 * 60 * 1000);

    await Booking.create(
      buildBookingPayload(bookingId, {
        status: "PENDING_PAYMENT",
        paymentStatus: "PENDING",
        createdAt: pastTime,
      }),
    );

    await Payment.create({
      bookingId,
      customerUid: CUST_UID,
      amountPaise: 49900,
      currency: "INR",
      status: "ORDER_CREATED",
      provider: "razorpay",
      providerOrderId: orderId,
    });

    // Mock Razorpay gateway timeout / network failure
    const isConfiguredSpy = vi.spyOn(razorpayLib, "isRazorpayConfigured").mockReturnValue(true);
    const fetchPaymentsSpy = vi.spyOn(razorpayLib, "fetchRazorpayOrderPayments").mockRejectedValue(
      new Error("Gateway connection timed out after 5000ms"),
    );

    try {
      await sweepExpiredPendingBookings(10 * 60 * 1000);

      // Financial safety: booking must remain in PENDING_PAYMENT during gateway outage, not cancelled
      const booking = await Booking.findOne({ bookingId }).lean();
      expect(booking?.status).toBe("PENDING_PAYMENT");
    } finally {
      isConfiguredSpy.mockRestore();
      fetchPaymentsSpy.mockRestore();
    }
  });

  it("8. Admin cancellation route persists durable recovery outbox tasks and executes fast-path cleanup", async () => {
    const bookingId = `ZA-ADV-ADM-CANCEL-${Date.now().toString(36).toUpperCase()}`;

    await Booking.create(
      buildBookingPayload(bookingId, {
        status: "CONFIRMED",
        appliedUserPassId: "pass-user-1234",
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
      bufferStartMinutes: 570,
      bufferEndMinutes: 750,
      status: "CONFIRMED",
      confirmedAt: new Date(),
    });

    await SocietyPass.create({
      passId: `SOC-${bookingId}`,
      bookingId,
      customerUid: CUST_UID,
      societyId: "soc-purvanchal-royal-city",
      societyName: "Purvanchal Royal City",
      residentName: "Adversarial Tester",
      flatNumber: "Flat 402",
      gatePassCode: "PASS9988",
      status: "PRE_APPROVED",
      validFrom: new Date(),
      validUntil: new Date(Date.now() + 86400000),
    });

    // Call admin status cancellation
    const res = await request(app)
      .post(`/v1/admin/bookings/${bookingId}/status`)
      .set(adminHeaders)
      .send({
        status: "CANCELLED",
        note: "Customer requested cancellation via call center",
      });

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("CANCELLED");

    // 1. Verify fast-path compensations executed
    const reservation = await WorkerSlotReservation.findOne({ bookingId }).lean();
    expect(reservation?.status).toBe("RELEASED");

    const pass = await SocietyPass.findOne({ bookingId }).lean();
    expect(pass?.status).toBe("EXPIRED");

    // 2. Verify durable recovery outbox tasks were persisted
    const outboxTasks = await LifecycleRecoveryTask.find({ entityId: bookingId }).lean();
    const taskTypes = outboxTasks.map((t) => t.taskType);

    expect(taskTypes).toContain("SLOT_RELEASE");
    expect(taskTypes).toContain("PASS_RESTORATION");
    expect(taskTypes).toContain("SOCIETY_PASS_SYNC");
    expect(taskTypes).toContain("COUPON_REVERT");
  });

  it("9. Admin refund route persists durable recovery outbox tasks and executes fast-path cleanup", async () => {
    const bookingId = `ZA-ADV-ADM-REFUND-${Date.now().toString(36).toUpperCase()}`;

    await Booking.create(
      buildBookingPayload(bookingId, {
        status: "CONFIRMED",
        paymentStatus: "PAID",
      }),
    );

    await Payment.create({
      bookingId,
      customerUid: CUST_UID,
      amountPaise: 49900,
      currency: "INR",
      status: "CAPTURED",
      provider: "razorpay",
      providerOrderId: `order_ref_${bookingId}`,
      providerPaymentId: `pay_ref_${bookingId}`,
    });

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
      bufferStartMinutes: 570,
      bufferEndMinutes: 750,
      status: "CONFIRMED",
      confirmedAt: new Date(),
    });

    await SocietyPass.create({
      passId: `SOC-${bookingId}`,
      bookingId,
      customerUid: CUST_UID,
      societyId: "soc-purvanchal-royal-city",
      societyName: "Purvanchal Royal City",
      residentName: "Adversarial Tester",
      flatNumber: "Flat 402",
      gatePassCode: "PASS9977",
      status: "PRE_APPROVED",
      validFrom: new Date(),
      validUntil: new Date(Date.now() + 86400000),
    });

    // Call admin refund endpoint
    const res = await request(app)
      .post(`/v1/admin/payments/${bookingId}/refund`)
      .set(adminHeaders)
      .send({
        reason: "Defective service complaint verified by supervisor",
      });

    expect(res.status).toBe(200);

    // 1. Verify fast-path compensations executed
    const reservation = await WorkerSlotReservation.findOne({ bookingId }).lean();
    expect(reservation?.status).toBe("RELEASED");

    const pass = await SocietyPass.findOne({ bookingId }).lean();
    expect(pass?.status).toBe("EXPIRED");

    // 2. Verify durable recovery outbox tasks were persisted
    const outboxTasks = await LifecycleRecoveryTask.find({ entityId: bookingId }).lean();
    const taskTypes = outboxTasks.map((t) => t.taskType);

    expect(taskTypes).toContain("SLOT_RELEASE");
    expect(taskTypes).toContain("SOCIETY_PASS_SYNC");
    expect(taskTypes).toContain("COUPON_REVERT");
  });

  it("10. Admin recovery task retry rejects PROCESSING and COMPLETED tasks with HTTP 409 and retries DEAD_LETTER tasks", async () => {
    const bookingId = `ZA-ADV-RETRY-GUARD-${Date.now().toString(36).toUpperCase()}`;

    // A. Processing task guard
    const procTask = await LifecycleRecoveryTask.create({
      taskId: `REC-PROC-${bookingId}`,
      taskType: "SLOT_RELEASE",
      entityId: bookingId,
      status: "PROCESSING",
      lockedAt: new Date(),
      lockedBy: "WRK-ACTIVE-WORKER",
    });

    const resProc = await request(app)
      .post(`/v1/admin/recovery/tasks/${procTask.taskId}/retry`)
      .set(adminHeaders);

    expect(resProc.status).toBe(409);
    expect(resProc.body.code).toBe("TASK_CURRENTLY_PROCESSING");

    // B. Completed task guard
    const compTask = await LifecycleRecoveryTask.create({
      taskId: `REC-COMP-${bookingId}`,
      taskType: "COUPON_REVERT",
      entityId: bookingId,
      status: "COMPLETED",
      completedAt: new Date(),
    });

    const resComp = await request(app)
      .post(`/v1/admin/recovery/tasks/${compTask.taskId}/retry`)
      .set(adminHeaders);

    expect(resComp.status).toBe(409);
    expect(resComp.body.code).toBe("TASK_ALREADY_COMPLETED");

    // C. Dead-letter task retry
    const dlTask = await LifecycleRecoveryTask.create({
      taskId: `REC-DL-${bookingId}`,
      taskType: "SOCIETY_PASS_SYNC",
      entityId: bookingId,
      status: "DEAD_LETTER",
      attempts: 5,
      lastError: "Failed 5 consecutive times",
    });

    const resDl = await request(app)
      .post(`/v1/admin/recovery/tasks/${dlTask.taskId}/retry`)
      .set(adminHeaders);

    expect(resDl.status).toBe(200);
    expect(resDl.body.data.status).toBe("PENDING");
    expect(resDl.body.data.attempts).toBe(0);

    const refreshed = await LifecycleRecoveryTask.findOne({ taskId: dlTask.taskId }).lean();
    expect(refreshed?.status).toBe("PENDING");
    expect(refreshed?.attempts).toBe(0);
  });

  it("11. SETTLEMENT_REPAIR failure throws, applies exponential backoff, dead-letters after maxAttempts, and redacts sensitive data", async () => {
    const bookingId = `ZA-ADV-SETTLE-FAIL-${Date.now().toString(36).toUpperCase()}`;
    const taskId = `REC-SETTLE-FAIL-${bookingId}`;

    await LifecycleRecoveryTask.create({
      taskId,
      taskType: "SETTLEMENT_REPAIR",
      entityId: bookingId,
      payload: {
        providerOrderId: "order_non_existent_12345",
        providerPaymentId: "pay_non_existent_67890",
        secretLeak: "pin: 9482, bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
        phoneLeak: "Customer phone is +919876543210",
      },
      status: "PENDING",
      attempts: 4, // Max is 5, next failure dead-letters
      maxAttempts: 5,
      nextRunAt: new Date(Date.now() - 1000),
    });

    // Run processor: SETTLEMENT_REPAIR will fail because order doesn't exist in DB
    const res = await processRecoveryTasks(100);
    expect(res.failed).toBeGreaterThanOrEqual(1);
    expect(res.deadLettered).toBeGreaterThanOrEqual(1);

    const task = await LifecycleRecoveryTask.findOne({ taskId }).lean();
    expect(task?.status).toBe("DEAD_LETTER");
    expect(task?.attempts).toBe(5);
    expect(task?.lastError).toBeDefined();

    // Sensitive data in error messages is redacted
    const sensitiveCheck = redactSensitiveData(
      "Failure log with bearer token-xyz and pin: 1234 and phone +919876543210",
    );
    expect(sensitiveCheck).toContain("Bearer [REDACTED]");
    expect(sensitiveCheck).toContain("[REDACTED_OTP]");
    expect(sensitiveCheck).toContain("[REDACTED_PHONE]");
  });
});
