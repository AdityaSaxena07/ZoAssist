import { randomBytes } from "crypto";
import { LifecycleRecoveryTask, type RecoveryTaskType, type ILifecycleRecoveryTask } from "../models/LifecycleRecoveryTask.js";
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { SocietyPass } from "../models/SocietyPass.js";
import { Assignment } from "../models/Assignment.js";
import { AvailabilitySlot } from "../models/Catalogue.js";
import { WorkerSlotReservation } from "../models/WorkerSlot.js";
import { releaseSlotReservation, confirmSlotReservation } from "./worker-slots.js";
import { restorePassVisitOnce, releaseAvailabilitySlotCapacity } from "./pass-restoration.js";
import { expireSocietyPass } from "./society-pass.js";
import { revertCouponRedemption } from "./coupon-engine.js";
import { autoAssignPartner } from "./partner-assignment.js";
import { settleCapturedPayment } from "./payment-settlement.js";

const LEASE_DURATION_MS = 60_000; // 60s lease for in-flight processor crash recovery

/**
 * Redacts sensitive PII, passwords, visitor codes, OTPs, and secrets from error logs.
 */
export function redactSensitiveData(text: string): string {
  if (!text) return "";
  return text
    .replace(/(?:bearer\s+)[a-zA-Z0-9._-]+/gi, "Bearer [REDACTED]")
    .replace(/(?:pin|otp|passcode|code)[\s:=]+([0-9]{4,6})/gi, "[REDACTED_OTP]")
    .replace(/(?:password|secret|key)(?:\s+(?:password|secret|key))*[\s:=]+([^\s,;]+)/gi, "[REDACTED_SECRET]")
    .replace(/(?:\+91|91)?[6-9]\d{9}/g, "[REDACTED_PHONE]");
}

/**
 * Idempotently enqueues a lifecycle recovery task in the durable outbox journal.
 */
export async function enqueueRecoveryTask(params: {
  taskType: RecoveryTaskType;
  entityId: string;
  payload?: Record<string, any>;
  maxAttempts?: number;
}): Promise<ILifecycleRecoveryTask> {
  const { taskType, entityId, payload = {}, maxAttempts = 5 } = params;
  const taskId = `REC-${taskType}-${entityId}`;

  // Atomic upsert: If an active/completed task already exists for this entity & type, reuse it
  const task = await LifecycleRecoveryTask.findOneAndUpdate(
    { taskId },
    {
      $setOnInsert: {
        taskId,
        taskType,
        entityId,
        payload,
        status: "PENDING",
        attempts: 0,
        maxAttempts,
        nextRunAt: new Date(),
        lockedAt: null,
        lockedBy: null,
        lastError: null,
      },
    },
    { upsert: true, returnDocument: "after" },
  );

  return task!;
}

/**
 * Reconciles lingering WorkerSlotReservations linked to cancelled/refunded bookings.
 */
export async function reconcileOrphanedSlotReservations(): Promise<number> {
  const activeReservations = await WorkerSlotReservation.find({
    status: { $in: ["HELD", "CONFIRMED"] },
  }).lean();

  if (activeReservations.length === 0) return 0;

  const bookingIds = [
    ...new Set(activeReservations.map((r) => r.bookingId).filter((id): id is string => Boolean(id))),
  ];
  const deadBookings = await Booking.find({
    bookingId: { $in: bookingIds },
    status: { $in: ["CANCELLED", "REFUNDED", "ASSIGNMENT_FAILED"] },
  })
    .select("bookingId status availabilitySlotId")
    .lean();

  if (deadBookings.length === 0) return 0;

  const deadBookingMap = new Map(deadBookings.map((b) => [b.bookingId, b]));
  let releasedCount = 0;

  for (const reservation of activeReservations) {
    if (!reservation.bookingId) continue;
    const deadBooking = deadBookingMap.get(reservation.bookingId);
    if (deadBooking) {
      const released = await releaseSlotReservation(
        reservation.bookingId,
        `RECONCILED_${deadBooking.status}_BOOKING`,
      );
      if (released.success) {
        releasedCount++;
        // Also ensure catalog slot capacity is released if linked
        if (deadBooking.availabilitySlotId) {
          await releaseAvailabilitySlotCapacity(deadBooking.availabilitySlotId).catch(() => {});
        }
      }
    }
  }

  return releasedCount;
}

/**
 * Reconciles cancelled bookings that have an unrestored pass visit credit.
 */
export async function reconcileUnrestoredPassCredits(): Promise<number> {
  const unRestoredBookings = await Booking.find({
    status: { $in: ["CANCELLED", "REFUNDED"] },
    appliedUserPassId: { $ne: null },
    isPassRestored: { $ne: true },
  }).lean();

  let restoredCount = 0;
  for (const b of unRestoredBookings) {
    const restored = await restorePassVisitOnce(b.bookingId);
    if (restored) {
      restoredCount++;
    }
  }

  return restoredCount;
}

/**
 * Reconciles society visitor passes that remain active on cancelled/refunded bookings.
 */
export async function reconcileStaleSocietyPasses(): Promise<number> {
  const activePasses = await SocietyPass.find({
    status: { $in: ["PRE_APPROVED", "GATE_CLEARED"] },
  }).lean();

  if (activePasses.length === 0) return 0;

  const bookingIds = [...new Set(activePasses.map((p) => p.bookingId))];
  const deadBookings = await Booking.find({
    bookingId: { $in: bookingIds },
    status: { $in: ["CANCELLED", "REFUNDED"] },
  })
    .select("bookingId")
    .lean();

  if (deadBookings.length === 0) return 0;

  const deadSet = new Set(deadBookings.map((b) => b.bookingId));
  let expiredCount = 0;

  for (const pass of activePasses) {
    if (deadSet.has(pass.bookingId)) {
      await expireSocietyPass(pass.bookingId);
      expiredCount++;
    }
  }

  return expiredCount;
}

/**
 * Reconciles confirmed bookings whose WorkerSlotReservation is erroneously stuck in HELD status.
 */
export async function reconcileConfirmedBookingSlotHolds(): Promise<number> {
  const confirmedBookings = await Booking.find({
    status: { $in: ["CONFIRMED", "PARTNER_ASSIGNED"] },
  })
    .select("bookingId")
    .lean();

  if (confirmedBookings.length === 0) return 0;

  const bookingIds = confirmedBookings.map((b) => b.bookingId);
  const heldReservations = await WorkerSlotReservation.find({
    bookingId: { $in: bookingIds },
    status: "HELD",
  }).lean();

  let confirmedCount = 0;
  for (const res of heldReservations) {
    if (!res.bookingId) continue;
    const result = await confirmSlotReservation(res.bookingId);
    if (result.success) {
      confirmedCount++;
    }
  }

  return confirmedCount;
}

/**
 * Re-engages dispatch for confirmed bookings left without active specialist offers.
 */
export async function reconcileUnassignedConfirmedBookings(): Promise<number> {
  const unassignedBookings = await Booking.find({
    status: "CONFIRMED",
    assignedPartner: null,
  }).lean();

  if (unassignedBookings.length === 0) return 0;

  let reengagedCount = 0;
  const now = new Date();
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

  for (const booking of unassignedBookings) {
    // Only dispatch if scheduled date is today or future
    if (booking.scheduledDate && booking.scheduledDate < todayStr) {
      continue;
    }

    // Check if an offer is already actively in-flight
    const activeOffer = await Assignment.findOne({
      bookingId: booking.bookingId,
      status: "OFFERED",
      assignmentExpiresAt: { $gt: now },
    }).lean();

    if (!activeOffer) {
      // Re-trigger auto-assign in background
      autoAssignPartner(booking.bookingId).catch(() => {});
      reengagedCount++;
    }
  }

  return reengagedCount;
}

/**
 * Processes pending lifecycle recovery tasks from the durable outbox journal using atomic leases.
 */
export async function processRecoveryTasks(batchSize = 25): Promise<{
  processed: number;
  completed: number;
  failed: number;
  deadLettered: number;
}> {
  const now = new Date();
  const leaseCutoff = new Date(now.getTime() - LEASE_DURATION_MS);
  const workerId = `WRK-${randomBytes(4).toString("hex")}`;

  // Find tasks that are PENDING and due, OR PROCESSING with expired lease
  const candidateTasks = await LifecycleRecoveryTask.find({
    status: { $in: ["PENDING", "PROCESSING"] },
    nextRunAt: { $lte: now },
    $or: [{ lockedAt: null }, { lockedAt: { $lt: leaseCutoff } }],
  })
    .limit(batchSize)
    .lean();

  let processed = 0;
  let completed = 0;
  let failed = 0;
  let deadLettered = 0;

  for (const cand of candidateTasks) {
    // Atomic CAS lease claim
    const claimedTask = await LifecycleRecoveryTask.findOneAndUpdate(
      {
        _id: cand._id,
        $or: [{ lockedAt: null }, { lockedAt: { $lt: leaseCutoff } }],
      },
      {
        $set: {
          status: "PROCESSING",
          lockedAt: now,
          lockedBy: workerId,
        },
      },
      { returnDocument: "after" },
    );

    if (!claimedTask) continue; // Lost lease race to another worker

    processed++;

    try {
      // Execute the task based on taskType
      await executeRecoveryHandler(claimedTask);

      // Successfully processed
      claimedTask.status = "COMPLETED";
      claimedTask.completedAt = new Date();
      claimedTask.lockedAt = null;
      claimedTask.lockedBy = null;
      claimedTask.lastError = null;
      await claimedTask.save();
      completed++;
    } catch (err: any) {
      failed++;
      const currentAttempts = claimedTask.attempts + 1;
      claimedTask.attempts = currentAttempts;
      claimedTask.lockedAt = null;
      claimedTask.lockedBy = null;
      claimedTask.lastError = redactSensitiveData(err?.message || "Unknown execution failure");

      if (currentAttempts >= claimedTask.maxAttempts) {
        claimedTask.status = "DEAD_LETTER";
        deadLettered++;
      } else {
        // Exponential backoff with jitter: 2s, 4s, 8s, 16s... capped at 5 mins
        const baseDelay = Math.min(300_000, 1000 * Math.pow(2, currentAttempts));
        const jitter = 0.8 + 0.4 * Math.random();
        const nextDelay = Math.floor(baseDelay * jitter);
        claimedTask.status = "PENDING";
        claimedTask.nextRunAt = new Date(Date.now() + nextDelay);
      }

      await claimedTask.save();
    }
  }

  return { processed, completed, failed, deadLettered };
}

/**
 * Internal handler routing for individual recovery task execution.
 */
async function executeRecoveryHandler(task: ILifecycleRecoveryTask): Promise<void> {
  const { taskType, entityId, payload } = task;

  if (payload?.simulateFailure) {
    throw new Error(String(payload.simulateFailure));
  }

  switch (taskType) {
    case "SLOT_RELEASE": {
      await releaseSlotReservation(entityId, "DURABLE_RECOVERY_OUTBOX");
      if (payload?.availabilitySlotId) {
        await releaseAvailabilitySlotCapacity(payload.availabilitySlotId);
      }
      break;
    }
    case "PASS_RESTORATION": {
      await restorePassVisitOnce(entityId);
      break;
    }
    case "SOCIETY_PASS_SYNC": {
      await expireSocietyPass(entityId);
      break;
    }
    case "COUPON_REVERT": {
      await revertCouponRedemption(entityId);
      break;
    }
    case "DISPATCH_REENGAGE": {
      await autoAssignPartner(entityId);
      break;
    }
    case "SETTLEMENT_REPAIR": {
      if (payload?.providerOrderId && payload?.providerPaymentId) {
        await settleCapturedPayment({
          providerOrderId: payload.providerOrderId,
          providerPaymentId: payload.providerPaymentId,
          source: "reconcile",
        });
      }
      break;
    }
    default:
      throw new Error(`Unsupported recovery task type: ${taskType}`);
  }
}

/**
 * Unified periodic reconciliation master cycle.
 * Detects orphaned resources, repairs lifecycle invariants, and processes outbox tasks.
 */
export async function reconcileMarketplaceLifecycle(): Promise<{
  reconciledSlots: number;
  restoredPasses: number;
  expiredPasses: number;
  repairedHolds: number;
  reengagedDispatch: number;
  taskProcessing: {
    processed: number;
    completed: number;
    failed: number;
    deadLettered: number;
  };
}> {
  const [
    reconciledSlots,
    restoredPasses,
    expiredPasses,
    repairedHolds,
    reengagedDispatch,
    taskProcessing,
  ] = await Promise.all([
    reconcileOrphanedSlotReservations().catch(() => 0),
    reconcileUnrestoredPassCredits().catch(() => 0),
    reconcileStaleSocietyPasses().catch(() => 0),
    reconcileConfirmedBookingSlotHolds().catch(() => 0),
    reconcileUnassignedConfirmedBookings().catch(() => 0),
    processRecoveryTasks().catch(() => ({ processed: 0, completed: 0, failed: 0, deadLettered: 0 })),
  ]);

  return {
    reconciledSlots,
    restoredPasses,
    expiredPasses,
    repairedHolds,
    reengagedDispatch,
    taskProcessing,
  };
}
