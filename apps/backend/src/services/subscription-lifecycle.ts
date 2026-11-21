/**
 * Recurring subscription lifecycle (TSK-SUBSCRIPTION-EXTENSION-LIFECYCLE-001).
 *
 * One implementation of cancel / pause / resume shared by the customer routes
 * (`/v1/subscriptions/:id/...`, owner-scoped) and the admin routes
 * (`/v1/admin/subscriptions/:id/...`, unscoped + audited).
 *
 * Every status change is a single compare-and-set on the Subscription document
 * (`findOneAndUpdate` filtered on the allowed source statuses), so two concurrent
 * requests can never both win — e.g. a pause racing a cancel leaves exactly one
 * outcome and the loser gets a 409, never a resurrected subscription.
 *
 * Visit cascade rules:
 *  - cancel: every non-terminal visit (SCHEDULED / ASSIGNED / PAUSED) becomes CANCELLED.
 *  - pause:  upcoming (date >= today IST) SCHEDULED / ASSIGNED visits become PAUSED and
 *            remember their prior status in `pausedFromStatus`.
 *  - resume: PAUSED visits dated today or later return to their prior status; PAUSED
 *            visits whose date passed while paused become SKIPPED (they were never served).
 * The visit cascade runs after the subscription CAS. Cancel re-sweeps visits even when the
 * subscription is already CANCELLED, so a crash between the two writes self-heals on retry.
 */
import mongoose from "mongoose";
import { Subscription, ScheduledVisit } from "../models/Subscription.js";

export type SubscriptionLifecycleAction = "CANCEL" | "PAUSE" | "RESUME";

export type SubscriptionLifecycleErrorCode =
  | "SUBSCRIPTION_NOT_FOUND"
  | "SUBSCRIPTION_ALREADY_TERMINAL"
  | "SUBSCRIPTION_NOT_ACTIVE"
  | "SUBSCRIPTION_NOT_PAUSED";

export class SubscriptionLifecycleError extends Error {
  constructor(
    public readonly httpStatus: 404 | 409,
    public readonly code: SubscriptionLifecycleErrorCode,
    message: string,
    public readonly currentStatus: string | null = null,
  ) {
    super(message);
    this.name = "SubscriptionLifecycleError";
  }
}

export const TERMINAL_SUBSCRIPTION_STATUSES = ["CANCELLED", "COMPLETED"] as const;
const CANCELLABLE_VISIT_STATUSES: ("SCHEDULED" | "ASSIGNED" | "PAUSED")[] = ["SCHEDULED", "ASSIGNED", "PAUSED"];
const PAUSABLE_VISIT_STATUSES = ["SCHEDULED", "ASSIGNED"] as const;
const MAX_REASON_LENGTH = 500;

export interface SubscriptionScope {
  /** Restrict to this owner (customer routes). Omit for admin routes. */
  userId?: string;
}

export interface LifecycleResult {
  before: Record<string, unknown>;
  subscription: Record<string, unknown>;
  affectedVisitsCount: number;
  skippedVisitsCount?: number;
}

/** "YYYY-MM-DD" for the given instant in Asia/Kolkata (visit dates are IST calendar days). */
export function istDateKeyForVisits(now: Date = new Date()): string {
  return new Date(now.getTime() + 330 * 60 * 1000).toISOString().slice(0, 10);
}

export function normalizeCancellationReason(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim().slice(0, MAX_REASON_LENGTH);
  return trimmed.length > 0 ? trimmed : fallback;
}

function baseFilter(id: string, scope: SubscriptionScope): Record<string, unknown> | null {
  if (!mongoose.isValidObjectId(id)) return null;
  const filter: Record<string, unknown> = { _id: id };
  if (scope.userId) filter["userId"] = scope.userId;
  return filter;
}

function notFound(): SubscriptionLifecycleError {
  return new SubscriptionLifecycleError(404, "SUBSCRIPTION_NOT_FOUND", "Subscription not found.");
}

async function loadOrThrow(id: string, scope: SubscriptionScope): Promise<Record<string, any>> {
  const filter = baseFilter(id, scope);
  if (!filter) throw notFound();
  const sub = await Subscription.findOne(filter).lean();
  if (!sub) throw notFound();
  return sub as Record<string, any>;
}

async function cancelOpenVisits(subscriptionId: mongoose.Types.ObjectId): Promise<number> {
  const result = await ScheduledVisit.updateMany(
    { subscriptionId, status: { $in: CANCELLABLE_VISIT_STATUSES } },
    { $set: { status: "CANCELLED" }, $unset: { pausedFromStatus: "" } },
  );
  return result.modifiedCount ?? 0;
}

export async function cancelSubscription(
  id: string,
  scope: SubscriptionScope,
  reason: string,
): Promise<LifecycleResult> {
  const before = await loadOrThrow(id, scope);
  const filter = baseFilter(id, scope)!;

  const updated = await Subscription.findOneAndUpdate(
    { ...filter, status: { $nin: [...TERMINAL_SUBSCRIPTION_STATUSES] } },
    { $set: { status: "CANCELLED", cancelledAt: new Date(), cancellationReason: reason } },
    { returnDocument: "after" },
  ).lean();

  if (!updated) {
    const current = await loadOrThrow(id, scope);
    if (current["status"] === "CANCELLED") {
      // Self-heal a previously interrupted cascade; the response is still a 409.
      await cancelOpenVisits(current["_id"] as mongoose.Types.ObjectId);
    }
    throw new SubscriptionLifecycleError(
      409,
      "SUBSCRIPTION_ALREADY_TERMINAL",
      `Subscription is already ${String(current["status"]).toLowerCase()}.`,
      String(current["status"]),
    );
  }

  const affectedVisitsCount = await cancelOpenVisits(updated._id);
  return { before, subscription: updated as Record<string, unknown>, affectedVisitsCount };
}

export async function pauseSubscription(id: string, scope: SubscriptionScope): Promise<LifecycleResult> {
  const before = await loadOrThrow(id, scope);
  const filter = baseFilter(id, scope)!;

  const updated = await Subscription.findOneAndUpdate(
    { ...filter, status: "ACTIVE" },
    { $set: { status: "PAUSED", pausedAt: new Date() } },
    { returnDocument: "after" },
  ).lean();

  if (!updated) {
    const current = await loadOrThrow(id, scope);
    const status = String(current["status"]);
    if ((TERMINAL_SUBSCRIPTION_STATUSES as readonly string[]).includes(status)) {
      throw new SubscriptionLifecycleError(409, "SUBSCRIPTION_ALREADY_TERMINAL", `Subscription is already ${status.toLowerCase()}.`, status);
    }
    throw new SubscriptionLifecycleError(409, "SUBSCRIPTION_NOT_ACTIVE", `Only an active subscription can be paused (current status: ${status}).`, status);
  }

  const today = istDateKeyForVisits();
  let affectedVisitsCount = 0;
  for (const fromStatus of PAUSABLE_VISIT_STATUSES) {
    const r = await ScheduledVisit.updateMany(
      { subscriptionId: updated._id, status: fromStatus, date: { $gte: today } },
      { $set: { status: "PAUSED", pausedFromStatus: fromStatus } },
    );
    affectedVisitsCount += r.modifiedCount ?? 0;
  }
  return { before, subscription: updated as Record<string, unknown>, affectedVisitsCount };
}

export async function resumeSubscription(id: string, scope: SubscriptionScope): Promise<LifecycleResult> {
  const before = await loadOrThrow(id, scope);
  const filter = baseFilter(id, scope)!;

  const updated = await Subscription.findOneAndUpdate(
    { ...filter, status: "PAUSED" },
    { $set: { status: "ACTIVE", resumedAt: new Date() } },
    { returnDocument: "after" },
  ).lean();

  if (!updated) {
    const current = await loadOrThrow(id, scope);
    const status = String(current["status"]);
    if ((TERMINAL_SUBSCRIPTION_STATUSES as readonly string[]).includes(status)) {
      throw new SubscriptionLifecycleError(409, "SUBSCRIPTION_ALREADY_TERMINAL", `Subscription is already ${status.toLowerCase()}.`, status);
    }
    throw new SubscriptionLifecycleError(409, "SUBSCRIPTION_NOT_PAUSED", `Only a paused subscription can be resumed (current status: ${status}).`, status);
  }

  const today = istDateKeyForVisits();
  const skipped = await ScheduledVisit.updateMany(
    { subscriptionId: updated._id, status: "PAUSED", date: { $lt: today } },
    { $set: { status: "SKIPPED", notes: "Skipped: date passed while the plan was paused." }, $unset: { pausedFromStatus: "" } },
  );
  let affectedVisitsCount = 0;
  for (const toStatus of PAUSABLE_VISIT_STATUSES) {
    const r = await ScheduledVisit.updateMany(
      {
        subscriptionId: updated._id,
        status: "PAUSED",
        date: { $gte: today },
        ...(toStatus === "SCHEDULED"
          ? { $or: [{ pausedFromStatus: "SCHEDULED" }, { pausedFromStatus: null }] }
          : { pausedFromStatus: toStatus }),
      },
      { $set: { status: toStatus }, $unset: { pausedFromStatus: "" } },
    );
    affectedVisitsCount += r.modifiedCount ?? 0;
  }
  return {
    before,
    subscription: updated as Record<string, unknown>,
    affectedVisitsCount,
    skippedVisitsCount: skipped.modifiedCount ?? 0,
  };
}
