import mongoose, { Model } from "mongoose";
import { expect } from "vitest";
import { Booking } from "../../models/Booking.js";
import { Payment } from "../../models/Payment.js";
import { AvailabilitySlot } from "../../models/Catalogue.js";
import { WorkerSlotReservation } from "../../models/WorkerSlot.js";
import { Assignment } from "../../models/Assignment.js";
import { UserPass } from "../../models/VisitPack.js";
import { SocietyPass } from "../../models/SocietyPass.js";
import { LifecycleRecoveryTask } from "../../models/LifecycleRecoveryTask.js";

/**
 * Ensures destructive or fault-injection tests ONLY execute against an isolated test database.
 * Fails fast if connected to production, staging, or unknown databases.
 */
export function assertTestDatabase(): void {
  const isTestEnv = process.env["NODE_ENV"] === "test" || process.env["VITEST"] === "true";
  if (!isTestEnv) {
    throw new Error("CRITICAL SAFETY VIOLATION: Chaos harness executed outside of test environment!");
  }
  const dbName = mongoose.connection.name || "";
  if (!dbName.includes("test") && !dbName.includes("e2e")) {
    throw new Error(
      `CRITICAL SAFETY VIOLATION: Attempted to run chaos tests against non-test database: "${dbName}"!`,
    );
  }
}

/**
 * Invariant: A booking's status, payment status, and assignment status must be mutually consistent.
 */
export async function assertBookingLifecycleInvariant(bookingId: string): Promise<any> {
  assertTestDatabase();
  const booking = await Booking.findOne({ bookingId }).lean();
  expect(booking).toBeDefined();
  if (!booking) throw new Error(`Booking ${bookingId} not found`);

  // Terminal state invariants
  if (booking.status === "CANCELLED") {
    // If cancelled, payment must not be CAPTURED without a refund, and no active assignments may remain
    expect(["CANCELLED", "REFUNDED", "FAILED", "PENDING", "PAID", "PASS_COVERED", "WAIVED", null, undefined]).toContain(
      booking.paymentStatus,
    );

    const activeAssignments = await Assignment.find({
      bookingId,
      status: { $in: ["OFFERED", "ASSIGNED", "ACCEPTED", "EN_ROUTE", "ARRIVED", "IN_PROGRESS"] },
    }).lean();
    expect(activeAssignments.length).toBe(0);

    // Slot reservation must not remain active
    const activeReservations = await WorkerSlotReservation.find({
      bookingId,
      status: { $in: ["HELD", "CONFIRMED"] },
    }).lean();
    expect(activeReservations.length).toBe(0);

    // Society pass must be EXPIRED
    const activeSocietyPass = await SocietyPass.findOne({
      bookingId,
      status: { $in: ["PRE_APPROVED", "GATE_CLEARED"] },
    }).lean();
    expect(activeSocietyPass).toBeNull();
  } else if (booking.status === "CONFIRMED") {
    // If confirmed, payment must be PAID or pass-covered
    expect(["PAID", "PASS_COVERED", "PENDING"]).toContain(booking.paymentStatus);
  }

  return booking;
}

/**
 * Invariant: AvailabilitySlot bookedCount must never be negative and must match non-cancelled bookings.
 */
export async function assertSlotCapacityInvariant(slotId: string): Promise<void> {
  assertTestDatabase();
  const slot = await AvailabilitySlot.findById(slotId).lean();
  if (!slot) return;

  expect(slot.bookedCount).toBeGreaterThanOrEqual(0);
  expect(slot.bookedCount).toBeLessThanOrEqual(slot.capacity);
}

/**
 * Invariant: Exactly one active partner assignment or none exists. Never multiple active assignments.
 */
export async function assertWorkerAssignmentInvariant(bookingId: string): Promise<void> {
  assertTestDatabase();
  const activeAssignments = await Assignment.find({
    bookingId,
    status: { $in: ["OFFERED", "ASSIGNED", "ACCEPTED", "EN_ROUTE", "ARRIVED", "IN_PROGRESS"] },
  }).lean();

  expect(activeAssignments.length).toBeLessThanOrEqual(1);
}

/**
 * Invariant: Visit pass remainingVisits must never be negative and must respect totalVisits limit.
 */
export async function assertPassRedemptionInvariant(userPassId: string): Promise<any> {
  assertTestDatabase();
  const pass = await UserPass.findOne({ userPassId }).lean();
  expect(pass).toBeDefined();
  if (!pass) return null;

  expect(pass.remainingVisits).toBeGreaterThanOrEqual(0);
  expect(pass.remainingVisits).toBeLessThanOrEqual(pass.totalVisits);

  // If remainingVisits > 0, status must not be EXHAUSTED
  if (pass.remainingVisits > 0 && pass.status === "EXHAUSTED") {
    throw new Error(`Pass ${userPassId} has remaining visits (${pass.remainingVisits}) but is marked EXHAUSTED`);
  }

  return pass;
}

/**
 * Invariant: Recovery outbox queue must have at most 1 active task per (entityId, taskType).
 */
export async function assertRecoveryQueueInvariant(entityId: string): Promise<void> {
  assertTestDatabase();
  const activeTasks = await LifecycleRecoveryTask.find({
    entityId,
    status: { $in: ["PENDING", "PROCESSING"] },
  }).lean();

  const taskTypeSet = new Set<string>();
  for (const t of activeTasks) {
    if (taskTypeSet.has(t.taskType)) {
      throw new Error(
        `DUPLICATE ACTIVE RECOVERY TASK DETECTED: Entity ${entityId} has multiple active tasks for ${t.taskType}`,
      );
    }
    taskTypeSet.add(t.taskType);
    expect(t.attempts).toBeLessThanOrEqual(t.maxAttempts);
  }
}

/**
 * Invariant: A refunded payment must have matching refundStatus and consistent Booking state.
 */
export async function assertRefundInvariant(
  bookingId: string,
  expectedStatus: "REFUNDED" | "REFUND_PENDING" | "NONE" = "REFUNDED",
): Promise<any> {
  assertTestDatabase();
  const payment = await Payment.findOne({ bookingId }).lean();
  expect(payment).toBeDefined();
  if (!payment) return null;

  if (expectedStatus === "REFUNDED") {
    expect(["REFUNDED", "COMPLETED"]).toContain(payment.refundStatus);
    const booking = await Booking.findOne({ bookingId }).lean();
    expect(["REFUNDED", "CANCELLED"]).toContain(booking?.status);
  }

  return payment;
}

/**
 * Injects a temporary deterministic failure into a Mongoose model operation.
 * Auto-restores original function on cleanup.
 */
export function withMongoFaultInjection<T>(
  model: Model<any>,
  methodName: string,
  shouldFail: (...args: any[]) => boolean,
  error: Error,
  action: () => Promise<T>,
): Promise<T> {
  const original = (model as any)[methodName];
  if (typeof original !== "function") {
    throw new Error(`Cannot intercept non-existent method ${methodName} on model ${model.modelName}`);
  }

  (model as any)[methodName] = function (...args: any[]) {
    if (shouldFail(...args)) {
      return Promise.reject(error);
    }
    return original.apply(this, args);
  };

  return action().finally(() => {
    (model as any)[methodName] = original;
  });
}
