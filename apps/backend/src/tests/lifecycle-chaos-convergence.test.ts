import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import request from "supertest";
import { fork } from "child_process";
import { createHmac } from "crypto";
import path from "path";
import { fileURLToPath } from "url";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { connectMongo } from "../lib/mongodb.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { SocietyPass } from "../models/SocietyPass.js";
import { Assignment } from "../models/Assignment.js";
import { PartnerProfile } from "../models/Other.js";
import { UserPass } from "../models/VisitPack.js";
import { AvailabilitySlot } from "../models/Catalogue.js";
import { WorkerSlotReservation } from "../models/WorkerSlot.js";
import { LifecycleRecoveryTask } from "../models/LifecycleRecoveryTask.js";
import {
  enqueueRecoveryTask,
  processRecoveryTasks,
  reconcileMarketplaceLifecycle,
  reconcileOrphanedSlotReservations,
} from "../services/lifecycle-reconciliation.js";
import {
  sweepExpiredPendingBookings,
  autoAssignPartner,
} from "../services/partner-assignment.js";
import {
  claimSlotReservation,
  releaseSlotReservation,
} from "../services/worker-slots.js";
import {
  assertTestDatabase,
  assertBookingLifecycleInvariant,
  assertSlotCapacityInvariant,
  assertWorkerAssignmentInvariant,
  assertPassRedemptionInvariant,
  assertRecoveryQueueInvariant,
  assertRefundInvariant,
} from "./helpers/chaos-harness.js";
import * as razorpayLib from "../lib/razorpay.js";

const TEST_ADMIN_KEY = "zoassist-test-admin-secret-key-32-chars-long!";
process.env["ADMIN_API_KEY"] = TEST_ADMIN_KEY;
const TEST_WEBHOOK_SECRET = "test_webhook_secret_chaos_32chars!";
process.env["RAZORPAY_WEBHOOK_SECRET"] = TEST_WEBHOOK_SECRET;

const app = createApp();

const CUST_UID = "usr-chaos-test-cust";
const PTR_UID_1 = "ptr-chaos-worker-1";
const PTR_UID_2 = "ptr-chaos-worker-2";

function customerAuthHeader(uid = CUST_UID) {
  const token = signSessionToken({ uid, role: "CUSTOMER", phone: "+919811100099" } as any);
  return `Bearer ${token}`;
}

function partnerAuthHeader(uid: string, phone = "+919876500091") {
  const token = signSessionToken({ uid, role: "PARTNER", phone } as any);
  return `Bearer ${token}`;
}

function signWebhook(rawBody: string, secret = TEST_WEBHOOK_SECRET): string {
  return createHmac("sha256", secret).update(rawBody).digest("hex");
}

const adminHeaders = {
  "x-admin-key": TEST_ADMIN_KEY,
  "x-admin-role": "SUPER_ADMIN",
  "x-admin-uid": "adm-chaos-lead",
  "x-admin-email": "chaos-lead@zoassist.com",
};

function buildBookingPayload(bookingId: string, overrides: Record<string, any> = {}) {
  return {
    bookingId,
    customerUid: CUST_UID,
    serviceAreaId: "greater-noida",
    availabilitySlotId: "slot-chaos-test",
    scheduledDate: "2030-11-29",
    scheduledWindowStart: "10:00",
    scheduledWindowEnd: "12:00",
    items: [
      {
        serviceId: "cleaning",
        serviceName: "Deep Home Cleaning",
        taskOptionId: "opt-chaos-1",
        taskOptionName: "Standard",
        qty: 1,
        unitPaise: 49900,
        totalPaise: 49900,
      },
    ],
    address: {
      label: "Home",
      flatOrHouse: "Tower 5 Flat 801",
      societyOrBuilding: "Purvanchal Royal City",
      locality: "Chi V",
      city: "Greater Noida",
      state: "UP",
      pinCode: "201310",
      latitude: 28.455,
      longitude: 77.525,
      contactName: "Chaos Validation Customer",
      contactPhone: "+919811100099",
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

describe("STAGE 51: Adversarial Crash Injection, Concurrency & Recovery Convergence (TSK-LIFECYCLE-CHAOS-001)", () => {
  beforeAll(async () => {
    await connectMongo();
    assertTestDatabase();

    // Seed test partners for dispatch and worker tests
    await PartnerProfile.findOneAndUpdate(
      { uid: PTR_UID_1 },
      {
        $set: {
          uid: PTR_UID_1,
          fullName: "Chaos Specialist Alpha",
          phone: "+919876500091",
          verificationStatus: "APPROVED",
          dutyState: "AVAILABLE",
          isOnline: true,
          primaryService: "cleaning",
          skills: ["cleaning", "deep-cleaning"],
        },
      },
      { upsert: true },
    );

    await PartnerProfile.findOneAndUpdate(
      { uid: PTR_UID_2 },
      {
        $set: {
          uid: PTR_UID_2,
          fullName: "Chaos Specialist Beta",
          phone: "+919876500092",
          verificationStatus: "APPROVED",
          dutyState: "AVAILABLE",
          isOnline: true,
          primaryService: "cleaning",
          skills: ["cleaning", "deep-cleaning"],
        },
      },
      { upsert: true },
    );
  });

  afterAll(async () => {
    vi.restoreAllMocks();
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // SECTION 5: TRUE PROCESS-LEVEL CRASH TESTING (SIGKILL / LEASE RECLAIM)
  // ─────────────────────────────────────────────────────────────────────────────
  describe("Section 5: Operating System Process Crash & Lease Reclamation", () => {
    it("5.1 Real Child Process SIGKILL termination abandons lease, second worker cleanly reclaims and recovers from persisted MongoDB state", async () => {
      assertTestDatabase();
      const bookingId = `ZA-CHAOS-SIGKILL-${Date.now().toString(36).toUpperCase()}`;
      const taskId = `REC-PROCESS-KILL-${bookingId}`;

      // 1. Create a task in PENDING status
      await LifecycleRecoveryTask.create({
        taskId,
        taskType: "PASS_RESTORATION",
        entityId: bookingId,
        status: "PENDING",
        attempts: 0,
        maxAttempts: 5,
        nextRunAt: new Date(Date.now() - 3600_000),
      });

      // 2. Fork a real independent Node child process to claim the task lease
      const currentDir = path.dirname(fileURLToPath(import.meta.url));
      const childScript = path.resolve(currentDir, "helpers/crash-worker-child.ts");

      const child = fork(childScript, [taskId], {
        execArgv: ["--import", "tsx"],
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          MONGODB_DB_NAME: mongoose.connection.name,
        },
        stdio: ["pipe", "pipe", "pipe", "ipc"],
      });

      child.stdout?.on("data", (d) => console.log("[CRASH-CHILD STDOUT]", d.toString()));
      child.stderr?.on("data", (d) => console.error("[CRASH-CHILD STDERR]", d.toString()));

      // Wait for child process to claim lease and signal us via IPC
      const leaseAcquired = await new Promise<boolean>((resolve, reject) => {
        const timer = setTimeout(() => {
          child.kill();
          reject(new Error("Timeout waiting for child process to acquire lease"));
        }, 15000);

        child.on("message", (msg: any) => {
          if (msg?.event === "LEASE_ACQUIRED" && msg?.taskId === taskId) {
            clearTimeout(timer);
            resolve(true);
          }
        });

        child.on("error", (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });

      expect(leaseAcquired).toBe(true);

      // Verify that the task in DB is indeed in PROCESSING with the child process workerId
      const taskInDb = await LifecycleRecoveryTask.findOne({ taskId }).lean();
      expect(taskInDb?.status).toBe("PROCESSING");
      expect(taskInDb?.lockedBy).toContain("WRK-CHILD");

      // 3. ABRUPT CRASH: Kill the child process with SIGKILL (kill -9) mid-operation
      const childDied = new Promise<void>((resolve) => {
        child.on("exit", (code, signal) => {
          expect(signal).toBe("SIGKILL");
          resolve();
        });
      });

      child.kill("SIGKILL");
      await childDied;

      // 4. Verify post-crash state: task remains in PROCESSING with abandoned lease in MongoDB
      const postKillTask = await LifecycleRecoveryTask.findOne({ taskId }).lean();
      expect(postKillTask?.status).toBe("PROCESSING");

      // 5. Advance lease expiration (simulate 65 seconds elapsed since child crashed)
      await LifecycleRecoveryTask.updateOne(
        { taskId },
        { $set: { lockedAt: new Date(Date.now() - 65_000) } },
      );

      // 6. Second worker starts and reclaims the task
      const processRes = await processRecoveryTasks(100);
      expect(processRes.processed).toBeGreaterThanOrEqual(1);
      expect(processRes.completed).toBeGreaterThanOrEqual(1);

      // 7. Verify convergence to COMPLETED with no active duplicates
      const recoveredTask = await LifecycleRecoveryTask.findOne({ taskId }).lean();
      expect(recoveredTask?.status).toBe("COMPLETED");
      expect(recoveredTask?.lockedAt).toBeNull();
      expect(recoveredTask?.lockedBy).toBeNull();

      await assertRecoveryQueueInvariant(bookingId);
    }, 25_000);
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // SECTION 4A: BOOKING CREATION & PAYMENT CHAOS
  // ─────────────────────────────────────────────────────────────────────────────
  describe("Section 4A: Booking Creation & Payment Lifecycle Chaos", () => {
    it("4A.1 Checkout Payment Sentry detects CAPTURED gateway payment after customer disconnect and auto-settles booking", async () => {
      const bookingId = `ZA-CHAOS-PAY-CAP-${Date.now().toString(36).toUpperCase()}`;
      const orderId = `order_${bookingId}`;
      const payId = `pay_${bookingId}`;
      const expiredCreatedAt = new Date(Date.now() - 15 * 60 * 1000); // 15 mins ago

      await Booking.create(
        buildBookingPayload(bookingId, {
          status: "PENDING_PAYMENT",
          paymentStatus: "PENDING",
          createdAt: expiredCreatedAt,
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

      // Mock gateway poll confirming that customer actually completed payment
      const rzpConfigSpy = vi.spyOn(razorpayLib, "isRazorpayConfigured").mockReturnValue(true);
      const rzpPaymentsSpy = vi.spyOn(razorpayLib, "fetchRazorpayOrderPayments").mockResolvedValue({
        items: [
          {
            id: payId,
            order_id: orderId,
            status: "captured",
            amount: 49900,
            currency: "INR",
            method: "netbanking",
          },
        ],
      });

      try {
        const swept = await sweepExpiredPendingBookings(10 * 60 * 1000);

        // Verification: Sentry auto-settled and confirmed the booking instead of cancelling
        const booking = await Booking.findOne({ bookingId }).lean();
        expect(["CONFIRMED", "PARTNER_ASSIGNED"]).toContain(booking?.status);
        expect(booking?.paymentStatus).toBe("PAID");

        const payment = await Payment.findOne({ bookingId }).lean();
        expect(payment?.status).toBe("CAPTURED");
        expect(payment?.providerPaymentId).toBe(payId);

        await assertBookingLifecycleInvariant(bookingId);
      } finally {
        rzpConfigSpy.mockRestore();
        rzpPaymentsSpy.mockRestore();
      }
    });

    it("4A.2 Checkout Payment Sentry strictly rejects AUTHORIZED hold from auto-settlement, cancelling booking to prevent uncollected revenue loss", async () => {
      const bookingId = `ZA-CHAOS-PAY-AUTH-${Date.now().toString(36).toUpperCase()}`;
      const expiredCreatedAt = new Date(Date.now() - 15 * 60 * 1000);

      await Booking.create(
        buildBookingPayload(bookingId, {
          status: "PENDING_PAYMENT",
          paymentStatus: "PENDING",
          createdAt: expiredCreatedAt,
        }),
      );

      await Payment.create({
        bookingId,
        customerUid: CUST_UID,
        amountPaise: 49900,
        currency: "INR",
        status: "AUTHORIZED", // Hold only — money NOT captured!
        provider: "razorpay",
        providerOrderId: `order_auth_${bookingId}`,
        providerPaymentId: `pay_auth_${bookingId}`,
      });

      const swept = await sweepExpiredPendingBookings(10 * 60 * 1000);
      expect(swept).toBeGreaterThanOrEqual(1);

      // Financial invariant: Uncaptured AUTHORIZED hold must NEVER be confirmed as paid
      const booking = await Booking.findOne({ bookingId }).lean();
      expect(booking?.status).toBe("CANCELLED");
      expect(booking?.paymentStatus).toBe("FAILED");

      await assertBookingLifecycleInvariant(bookingId);
    });

    it("4A.3 Gateway network failure during expiration sweep halts cancellation to protect in-flight transactions", async () => {
      const bookingId = `ZA-CHAOS-GATEWAY-TIMEOUT-${Date.now().toString(36).toUpperCase()}`;
      const expiredCreatedAt = new Date(Date.now() - 15 * 60 * 1000);

      await Booking.create(
        buildBookingPayload(bookingId, {
          status: "PENDING_PAYMENT",
          paymentStatus: "PENDING",
          createdAt: expiredCreatedAt,
        }),
      );

      await Payment.create({
        bookingId,
        customerUid: CUST_UID,
        amountPaise: 49900,
        currency: "INR",
        status: "ORDER_CREATED",
        provider: "razorpay",
        providerOrderId: `order_net_fail_${bookingId}`,
      });

      const rzpConfigSpy = vi.spyOn(razorpayLib, "isRazorpayConfigured").mockReturnValue(true);
      const rzpPaymentsSpy = vi.spyOn(razorpayLib, "fetchRazorpayOrderPayments").mockRejectedValue(
        new Error("ETIMEDOUT: Connection to payment gateway timed out"),
      );

      try {
        await sweepExpiredPendingBookings(10 * 60 * 1000);

        // Financial invariant: Status must NOT transition to CANCELLED during gateway outage
        const booking = await Booking.findOne({ bookingId }).lean();
        expect(booking?.status).toBe("PENDING_PAYMENT");
      } finally {
        rzpConfigSpy.mockRestore();
        rzpPaymentsSpy.mockRestore();
      }
    });
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // SECTION 4B: CUSTOMER CANCELLATION BOUNDARY-BY-BOUNDARY CRASH INJECTION
  // ─────────────────────────────────────────────────────────────────────────────
  describe("Section 4B: Customer Cancellation Step-by-Step Crash Injection", () => {
    it("4B.1 Crash immediately after status transition to CANCELLED: durable outbox recovers slot release and pass sync", async () => {
      const bookingId = `ZA-CHAOS-CANCEL-CRASH-${Date.now().toString(36).toUpperCase()}`;

      await Booking.create(
        buildBookingPayload(bookingId, {
          status: "CONFIRMED",
        }),
      );

      await WorkerSlotReservation.create({
        reservationId: `RES-${bookingId}`,
        bookingId,
        partnerUid: PTR_UID_1,
        serviceAreaId: "greater-noida",
        date: "2030-11-29",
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
        residentName: "Chaos Validation",
        flatNumber: "Flat 801",
        gatePassCode: "PASS7711",
        status: "PRE_APPROVED",
        validFrom: new Date(),
        validUntil: new Date(Date.now() + 86400000),
      });

      // SIMULATE CRASH:
      // Step 1: Atomic status transition occurs
      await Booking.updateOne({ bookingId }, { $set: { status: "CANCELLED" } });

      // Step 2: Durable outbox task is enqueued (as done in routes/bookings.ts)
      await enqueueRecoveryTask({
        taskType: "SLOT_RELEASE",
        entityId: bookingId,
      });
      await enqueueRecoveryTask({
        taskType: "SOCIETY_PASS_SYNC",
        entityId: bookingId,
      });

      // Step 3: PROCESS TERMINATES ABRUPTLY HERE BEFORE FAST-PATH RUNS
      // Slot reservation is still CONFIRMED, society pass is still PRE_APPROVED
      const midReservation = await WorkerSlotReservation.findOne({ bookingId }).lean();
      expect(midReservation?.status).toBe("CONFIRMED");
      const midPass = await SocietyPass.findOne({ bookingId }).lean();
      expect(midPass?.status).toBe("PRE_APPROVED");

      // RECOVERY: Background reconciliation master cycle kicks in
      const reconResult = await reconcileMarketplaceLifecycle();
      expect(reconResult.taskProcessing.processed).toBeGreaterThanOrEqual(1);

      // Verify convergence: Slot released, society pass expired
      const finalReservation = await WorkerSlotReservation.findOne({ bookingId }).lean();
      expect(finalReservation?.status).toBe("RELEASED");

      const finalPass = await SocietyPass.findOne({ bookingId }).lean();
      expect(finalPass?.status).toBe("EXPIRED");

      await assertBookingLifecycleInvariant(bookingId);
    });

    it("4B.2 Ten concurrent cancellation requests for the same booking: exactly 1 CAS succeeds, no double compensation", async () => {
      const bookingId = `ZA-CHAOS-RACE-CANCEL-${Date.now().toString(36).toUpperCase()}`;

      await Booking.create(
        buildBookingPayload(bookingId, {
          status: "CONFIRMED",
        }),
      );

      await WorkerSlotReservation.create({
        reservationId: `RES-${bookingId}`,
        bookingId,
        partnerUid: PTR_UID_1,
        serviceAreaId: "greater-noida",
        date: "2030-11-29",
        windowStart: "10:00",
        windowEnd: "12:00",
        startMinutes: 600,
        endMinutes: 720,
        bufferStartMinutes: 570,
        bufferEndMinutes: 750,
        status: "CONFIRMED",
        confirmedAt: new Date(),
      });

      // Launch 10 simultaneous cancellation requests via API
      const cancelPromises = Array.from({ length: 10 }).map(() =>
        request(app)
          .post(`/v1/bookings/${bookingId}/cancel`)
          .set("Authorization", customerAuthHeader(CUST_UID))
          .send({ reason: "Concurrent stress test" }),
      );

      const responses = await Promise.all(cancelPromises);

      // Concurrency invariant: Exactly one 200 OK, remaining 9 receive 409 Conflict
      const successCount = responses.filter((r) => r.status === 200).length;
      const conflictCount = responses.filter((r) => r.status === 409).length;

      expect(successCount).toBe(1);
      expect(conflictCount).toBe(9);

      // Invariant: Slot reservation released strictly once
      const reservation = await WorkerSlotReservation.findOne({ bookingId }).lean();
      expect(reservation?.status).toBe("RELEASED");

      await assertBookingLifecycleInvariant(bookingId);
    });
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // SECTION 4C: ADMIN CANCELLATION & REFUND CONCURRENCY CHAOS
  // ─────────────────────────────────────────────────────────────────────────────
  describe("Section 4C: Admin Cancellation & Refund Concurrency Chaos", () => {
    it("4C.1 Five concurrent admin refund requests: exactly 1 acquires PROCESSING claim, 4 rejected with 409", async () => {
      const bookingId = `ZA-CHAOS-ADM-REFUND-${Date.now().toString(36).toUpperCase()}`;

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
        refundStatus: "NONE",
        provider: "razorpay",
        providerOrderId: `order_adm_race_${bookingId}`,
        providerPaymentId: `pay_adm_race_${bookingId}`,
      });

      // Launch 5 concurrent refund requests
      const refundPromises = Array.from({ length: 5 }).map(() =>
        request(app)
          .post(`/v1/admin/payments/${bookingId}/refund`)
          .set(adminHeaders)
          .send({ reason: "Concurrent admin refund stress test" }),
      );

      const responses = await Promise.all(refundPromises);

      const successCount = responses.filter((r) => r.status === 200).length;
      const conflictCount = responses.filter((r) => r.status === 409).length;

      expect(successCount).toBe(1);
      expect(conflictCount).toBe(4);

      await assertRefundInvariant(bookingId, "REFUNDED");
    });
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // SECTION 4D: RESCHEDULE FAILURE & ROLLBACK CHAOS
  // ─────────────────────────────────────────────────────────────────────────────
  describe("Section 4D: Reschedule Failure with Slot Rollback", () => {
    it("4D.1 Reschedule conflict rolls back new slot reservation, restores state cleanly", async () => {
      const bookingId = `ZA-CHAOS-RESCHEDULE-${Date.now().toString(36).toUpperCase()}`;

      // Create a catalog slot with capacity 5, bookedCount 0
      const newSlot: any = await AvailabilitySlot.create({
        serviceAreaId: "greater-noida",
        date: "2030-12-01",
        windowStart: "14:00",
        windowEnd: "16:00",
        capacity: 5,
        bookedCount: 0,
        isActive: true,
      });

      // Existing booking starts in CONFIRMED
      await Booking.create(
        buildBookingPayload(bookingId, {
          status: "CONFIRMED",
          scheduledDate: "2030-11-29",
          scheduledWindowStart: "10:00",
          scheduledWindowEnd: "12:00",
        }),
      );

      // Concurrent event: Specialist arrives at customer doorstep right before reschedule executes
      await Booking.updateOne({ bookingId }, { $set: { status: "PARTNER_ARRIVED" } });

      // Customer attempts to reschedule via API
      const res = await request(app)
        .post(`/v1/bookings/${bookingId}/reschedule`)
        .set("Authorization", customerAuthHeader(CUST_UID))
        .send({
          newDate: "2030-12-01",
          newWindowStart: "14:00",
          newWindowEnd: "16:00",
          newSlotId: newSlot._id.toString(),
          reason: "Customer requested afternoon window",
        });

      // Rejection: 409 Conflict
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("PARTNER_ALREADY_ARRIVED");

      // Rollback invariant: The new slot's bookedCount is rolled back and must be 0
      const slotAfter = await AvailabilitySlot.findById(newSlot._id).lean();
      expect(slotAfter?.bookedCount).toBe(0);
    });
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // SECTION 4E: WORKER ASSIGNMENT & DISPATCH CONCURRENCY CHAOS
  // ─────────────────────────────────────────────────────────────────────────────
  describe("Section 4E: Worker Assignment & Dispatch Concurrency Chaos", () => {
    it("4E.1 Two workers racing to accept the exact same booking offer: atomic CAS ensures exactly 1 winner, loser rejected", async () => {
      const bookingId = `ZA-CHAOS-OFFER-RACE-${Date.now().toString(36).toUpperCase()}`;

      await Assignment.deleteMany({
        partnerUid: { $in: [PTR_UID_1, PTR_UID_2] },
      });

      await PartnerProfile.updateMany(
        { uid: { $in: [PTR_UID_1, PTR_UID_2] } },
        {
          $set: {
            dutyState: "AVAILABLE",
            activeAssignment: null,
            isOnline: true,
            verificationStatus: "APPROVED",
          },
        },
      );

      await Booking.create(
        buildBookingPayload(bookingId, {
          status: "CONFIRMED",
          assignedPartner: null,
        }),
      );

      const expDate = new Date(Date.now() + 45_000);
      await Assignment.create({
        assignmentId: `asg_race_1_${bookingId}`,
        bookingId,
        partnerUid: PTR_UID_1,
        status: "OFFERED",
        assignmentExpiresAt: expDate,
      });
      await Assignment.create({
        assignmentId: `asg_race_2_${bookingId}`,
        bookingId,
        partnerUid: PTR_UID_2,
        status: "OFFERED",
        assignmentExpiresAt: expDate,
      });

      // Worker 1 and Worker 2 both submit acceptance at the exact same millisecond via API
      const [res1, res2] = await Promise.all([
        request(app)
          .post(`/v1/partner/jobs/${bookingId}/accept`)
          .set("Authorization", partnerAuthHeader(PTR_UID_1))
          .send(),
        request(app)
          .post(`/v1/partner/jobs/${bookingId}/accept`)
          .set("Authorization", partnerAuthHeader(PTR_UID_2))
          .send(),
      ]);

      const responses = [res1, res2];
      const winners = responses.filter((r) => r.status === 200);
      const losers = responses.filter((r) => r.status === 409);

      expect(winners.length).toBe(1);
      expect(losers.length).toBe(1);
      expect(losers[0]!.body.code).toMatch(/OFFER_TAKEN|ALREADY_ACCEPTED|ALREADY_ASSIGNED/);

      // Verify DB invariant: exactly one ACCEPTED assignment exists for the booking
      const acceptedCount = await Assignment.countDocuments({
        bookingId,
        status: { $in: ["ACCEPTED", "ASSIGNED"] },
      });
      expect(acceptedCount).toBe(1);

      await assertWorkerAssignmentInvariant(bookingId);
    });

    it("4E.2 Acceptance of an expired offer is rejected with OFFER_EXPIRED", async () => {
      const bookingId = `ZA-CHAOS-OFFER-EXPIRED-${Date.now().toString(36).toUpperCase()}`;

      await Assignment.deleteMany({
        partnerUid: { $in: [PTR_UID_1, PTR_UID_2] },
      });

      await PartnerProfile.updateMany(
        { uid: { $in: [PTR_UID_1, PTR_UID_2] } },
        {
          $set: {
            dutyState: "AVAILABLE",
            activeAssignment: null,
            isOnline: true,
            verificationStatus: "APPROVED",
          },
        },
      );

      await Booking.create(
        buildBookingPayload(bookingId, {
          status: "CONFIRMED",
          assignedPartner: null,
        }),
      );

      await Assignment.create({
        assignmentId: `asg_exp_${bookingId}`,
        bookingId,
        partnerUid: PTR_UID_1,
        status: "OFFERED",
        assignmentExpiresAt: new Date(Date.now() - 5000), // Expired 5s ago
      });

      const res = await request(app)
        .post(`/v1/partner/jobs/${bookingId}/accept`)
        .set("Authorization", partnerAuthHeader(PTR_UID_1))
        .send();

      expect([409, 410]).toContain(res.status);
      expect(res.body.code).toBe("OFFER_EXPIRED");
    });
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // SECTION 4F & 4G: CAPACITY & PASS REDEMPTION HIGH CONCURRENCY CHAOS
  // ─────────────────────────────────────────────────────────────────────────────
  describe("Section 4F & 4G: High Concurrency Slot Capacity & Pass Redemption Chaos", () => {
    it("4F.1 Ten concurrent requests claiming 1 remaining slot capacity: exactly 1 succeeds, 9 fail", async () => {
      const slot: any = await AvailabilitySlot.create({
        serviceAreaId: "greater-noida",
        date: "2030-12-05",
        windowStart: "08:00",
        windowEnd: "10:00",
        capacity: 5,
        bookedCount: 4, // EXACTLY 1 REMAINING
        isActive: true,
      });

      // 10 concurrent requests attempting to claim the single remaining capacity
      const claimPromises = Array.from({ length: 10 }).map(() =>
        AvailabilitySlot.findOneAndUpdate(
          {
            _id: slot._id,
            isActive: true,
            $expr: { $lt: ["$bookedCount", "$capacity"] },
          },
          { $inc: { bookedCount: 1 } },
          { returnDocument: "after" },
        ),
      );

      const results = await Promise.all(claimPromises);
      const successfulClaims = results.filter((r) => r !== null);

      expect(successfulClaims.length).toBe(1);

      // Invariant: bookedCount is capped at capacity (5), never exceeds
      const finalSlot = await AvailabilitySlot.findById(slot._id).lean();
      expect(finalSlot?.bookedCount).toBe(5);

      await assertSlotCapacityInvariant(slot._id.toString());
    });

    it("4G.1 Ten concurrent requests redeeming a single remaining pass visit (remainingVisits = 1): exactly 1 succeeds, 9 fail", async () => {
      const userPassId = `pass_single_visit_${Date.now().toString(36)}`;

      await UserPass.create({
        userPassId,
        customerUid: CUST_UID,
        packId: "pack_single_visit",
        packName: "Single Visit Pack",
        serviceId: "cleaning",
        totalVisits: 5,
        remainingVisits: 1, // EXACTLY 1 VISIT LEFT
        pricePaidPaise: 49900,
        status: "ACTIVE",
        validUntil: new Date(Date.now() + 30 * 86400000),
        history: [],
      });

      // 10 concurrent requests to decrement and redeem the pass visit
      const redemptionPromises = Array.from({ length: 10 }).map((_, i) => {
        const testBookingId = `ZA-PASS-CONTEND-${i}-${Date.now().toString(36)}`;
        return UserPass.findOneAndUpdate(
          {
            userPassId,
            status: "ACTIVE",
            remainingVisits: { $gt: 0 },
          },
          {
            $inc: { remainingVisits: -1 },
            $push: { history: { bookingId: testBookingId, redeemedAt: new Date() } },
          },
          { returnDocument: "after" },
        );
      });

      const results = await Promise.all(redemptionPromises);

      // Concurrency invariant: Exactly 1 update succeeded, 9 returned null
      const successfulRedemptions = results.filter((r) => r !== null);
      expect(successfulRedemptions.length).toBe(1);

      // Invariant: remainingVisits is exactly 0, never negative
      const finalPass = await UserPass.findOne({ userPassId }).lean();
      expect(finalPass?.remainingVisits).toBe(0);

      await assertPassRedemptionInvariant(userPassId);
    });
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // SECTION 4H: DUPLICATE WEBHOOK IDEMPOTENCY
  // ─────────────────────────────────────────────────────────────────────────────
  describe("Section 4H: Duplicate Webhook Idempotency", () => {
    it("4H.1 Duplicate refund webhook delivery is safely deduplicated without state corruption", async () => {
      const eventId = `evt_chaos_refund_${Date.now().toString(36)}`;
      const paymentId = `pay_chaos_wh_${Date.now().toString(36)}`;
      const refundId = `rfnd_chaos_wh_${Date.now().toString(36)}`;

      const webhookBody = JSON.stringify({
        id: eventId,
        event: "refund.processed",
        payload: {
          refund: {
            entity: {
              id: refundId,
              payment_id: paymentId,
              amount: 49900,
            },
          },
        },
      });

      const signature = signWebhook(webhookBody);

      // First webhook delivery
      const res1 = await request(app)
        .post("/v1/payments/webhook")
        .set("Content-Type", "application/json")
        .set("x-razorpay-signature", signature)
        .set("x-razorpay-event-id", eventId)
        .send(webhookBody);

      expect(res1.status).toBe(200);
      expect(res1.body.received).toBe(true);
      expect(res1.body.duplicate).toBeUndefined();

      // Second identical webhook delivery (replay/retry from gateway)
      const res2 = await request(app)
        .post("/v1/payments/webhook")
        .set("Content-Type", "application/json")
        .set("x-razorpay-signature", signature)
        .set("x-razorpay-event-id", eventId)
        .send(webhookBody);

      expect(res2.status).toBe(200);
      expect(res2.body.received).toBe(true);
      expect(res2.body.duplicate).toBe(true);
    });
  });
});
