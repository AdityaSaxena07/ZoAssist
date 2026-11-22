import { randomBytes } from "crypto";
import { LifecycleRecoveryTask, type RecoveryTaskType, type ILifecycleRecoveryTask } from "../models/LifecycleRecoveryTask.js";
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { SocietyPass } from "../models/SocietyPass.js";
import { Assignment } from "../models/Assignment.js";
import { AvailabilitySlot } from "../models/Catalogue.js";
import { WorkerSlotReservation } from "../models/WorkerSlot.js";
import { releaseSlotReservation, confirmSlotReservation, confirmOrReclaimSlotReservation } from "./worker-slots.js";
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
 * - If operationId is provided: deterministic taskId REC-${taskType}-${entityId}-${operationId} with atomic upsert.
 * - If operationId is omitted: checks for an active task (PENDING or PROCESSING) for { entityId, taskType }.
 *   If an active task exists, reuses it to prevent duplicate execution.
 *   If only terminal tasks exist (COMPLETED or DEAD_LETTER) or none exist, generates a new unique generation
 *   taskId so that subsequent legitimate lifecycle compensations are never suppressed.
 */
export async function enqueueRecoveryTask(params: {
  taskType: RecoveryTaskType;
  entityId: string;
  payload?: Record<string, any>;
  maxAttempts?: number;
  operationId?: string;
}): Promise<ILifecycleRecoveryTask> {
  const { taskType, entityId, payload = {}, maxAttempts = 5, operationId } = params;

  if (operationId) {
    const taskId = `REC-${taskType}-${entityId}-${operationId}`;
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

  // Check if an active (PENDING or PROCESSING) task already exists for this entity & type
  const existingActive = await LifecycleRecoveryTask.findOne({
    entityId,
    taskType,
    status: { $in: ["PENDING", "PROCESSING"] },
  });

  if (existingActive) {
    return existingActive;
  }

  // No active task: create a new generation task
  const generation = `${Date.now().toString(36)}-${randomBytes(2).toString("hex")}`;
  const taskId = `REC-${taskType}-${entityId}-${generation}`;

  try {
    const task = await LifecycleRecoveryTask.create({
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
    });
    return task;
  } catch (err: any) {
    // If unique key collided on race, fetch existing
    const fallback = await LifecycleRecoveryTask.findOne({ taskId });
    if (fallback) return fallback;
    throw err;
  }
}

/**
 * Reconciles lingering WorkerSlotReservations linked to cancelled/refunded bookings.
 */
export async function reconcileOrphanedSlotReservations(batchSize = 50): Promise<number> {
  const activeReservations = await WorkerSlotReservation.find({
    status: { $in: ["HELD", "CONFIRMED"] },
  })
    .limit(batchSize)
    .lean();

  if (activeReservations.length === 0) return 0;

  const bookingIds = [
    ...new Set(activeReservations.map((r) => r.bookingId).filter((id): id is string => Boolean(id))),
  ];
  const deadBookings = await Booking.find({
    bookingId: { $in: bookingIds },
    status: { $in: ["CANCELLED", "REFUNDED"] },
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
export async function reconcileUnrestoredPassCredits(batchSize = 50): Promise<number> {
  const unRestoredBookings = await Booking.find({
    status: { $in: ["CANCELLED", "REFUNDED"] },
    appliedUserPassId: { $ne: null },
    isPassRestored: { $ne: true },
  })
    .limit(batchSize)
    .lean();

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
export async function reconcileStaleSocietyPasses(batchSize = 500): Promise<number> {
  const activePasses = await SocietyPass.find({
    status: { $in: ["PRE_APPROVED", "GATE_CLEARED"] },
  })
    .sort({ updatedAt: -1 })
    .limit(batchSize)
    .lean();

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
 * Inverts query to scan HELD reservations first instead of scanning all historical confirmed bookings.
 */
export async function reconcileConfirmedBookingSlotHolds(batchSize = 50): Promise<number> {
  const heldReservations = await WorkerSlotReservation.find({
    status: "HELD",
  })
    .limit(batchSize)
    .lean();

  if (heldReservations.length === 0) return 0;

  const bookingIds = heldReservations
    .map((r) => r.bookingId)
    .filter((id): id is string => Boolean(id));

  if (bookingIds.length === 0) return 0;

  const confirmedBookings = await Booking.find({
    bookingId: { $in: bookingIds },
    status: { $in: ["CONFIRMED", "PARTNER_ASSIGNED"] },
  })
    .select("bookingId")
    .lean();

  if (confirmedBookings.length === 0) return 0;

  const confirmedBookingIds = new Set(confirmedBookings.map((b) => b.bookingId));
  let confirmedCount = 0;
  for (const res of heldReservations) {
    if (res.bookingId && confirmedBookingIds.has(res.bookingId)) {
      const result = await confirmOrReclaimSlotReservation(res.bookingId);
      if (result.outcome === "CONFIRMED" || result.outcome === "RECLAIMED") {
        confirmedCount++;
      }
    }
  }

  return confirmedCount;
}

/**
 * Re-engages dispatch for confirmed bookings left without active specialist offers.
 */
export async function reconcileUnassignedConfirmedBookings(batchSize = 50): Promise<number> {
  const now = new Date();
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

  const unassignedBookings = await Booking.find({
    status: "CONFIRMED",
    assignedPartner: null,
    $or: [
      { scheduledDate: { $gte: todayStr } },
      { scheduledDate: null },
      { scheduledDate: { $exists: false } },
    ],
  })
    .limit(batchSize)
    .lean();

  if (unassignedBookings.length === 0) return 0;

  let reengagedCount = 0;

  for (const booking of unassignedBookings) {
    // Check if an offer is already actively in-flight
    const activeOffer = await Assignment.findOne({
      bookingId: booking.bookingId,
      status: "OFFERED",
      assignmentExpiresAt: { $gt: now },
    }).lean();

    if (!activeOffer) {
      // Re-trigger auto-assign in background with error telemetry
      autoAssignPartner(booking.bookingId).catch((err) => {
        console.warn(`[RECONCILE] autoAssignPartner failed for booking ${booking.bookingId}:`, err?.message);
      });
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
    .sort({ nextRunAt: 1 })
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

      // Successfully processed - fence against lease theft by checking lockedBy
      const completedDoc = await LifecycleRecoveryTask.findOneAndUpdate(
        {
          _id: claimedTask._id,
          lockedBy: workerId,
          status: "PROCESSING",
        },
        {
          $set: {
            status: "COMPLETED",
            completedAt: new Date(),
            lockedAt: null,
            lockedBy: null,
            lastError: null,
          },
        },
        { returnDocument: "after" },
      );

      if (completedDoc) {
        completed++;
      }
    } catch (err: any) {
      failed++;
      const currentAttempts = claimedTask.attempts + 1;
      const isDeadLetter = currentAttempts >= claimedTask.maxAttempts;
      const updateFields: any = {
        attempts: currentAttempts,
        lockedAt: null,
        lockedBy: null,
        lastError: redactSensitiveData(err?.message || "Unknown execution failure"),
      };

      if (isDeadLetter) {
        updateFields.status = "DEAD_LETTER";
      } else {
        // Exponential backoff with jitter: 2s, 4s, 8s, 16s... capped at 5 mins
        const baseDelay = Math.min(300_000, 1000 * Math.pow(2, currentAttempts));
        const jitter = 0.8 + 0.4 * Math.random();
        const nextDelay = Math.floor(baseDelay * jitter);
        updateFields.status = "PENDING";
        updateFields.nextRunAt = new Date(Date.now() + nextDelay);
      }

      const failedDoc = await LifecycleRecoveryTask.findOneAndUpdate(
        {
          _id: claimedTask._id,
          lockedBy: workerId,
          status: "PROCESSING",
        },
        {
          $set: updateFields,
        },
        { returnDocument: "after" },
      );

      if (failedDoc && isDeadLetter) {
        deadLettered++;
      }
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
      let slotId = payload?.availabilitySlotId;
      if (!slotId) {
        const b = await Booking.findOne({ bookingId: entityId }).select("availabilitySlotId").lean();
        if (b?.availabilitySlotId) {
          slotId = b.availabilitySlotId;
        }
      }
      if (slotId) {
        await releaseAvailabilitySlotCapacity(slotId).catch(() => {});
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
        const result = await settleCapturedPayment({
          providerOrderId: payload.providerOrderId,
          providerPaymentId: payload.providerPaymentId,
          gatewayAmountPaise: payload.gatewayAmountPaise,
          gatewayCurrency: payload.gatewayCurrency,
          method: payload.method,
          source: "reconcile",
        });
        if (!result.ok) {
          throw new Error(result.error || `SETTLEMENT_REPAIR_FAILED_${result.code}`);
        }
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
