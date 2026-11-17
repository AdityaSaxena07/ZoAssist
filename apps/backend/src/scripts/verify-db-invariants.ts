import "dotenv/config";
import mongoose from "mongoose";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { Assignment } from "../models/Assignment.js";

export interface InvariantVerifierOptions {
  dbUri?: string;
  scope?: {
    customerUid?: string;
    bookingIdPattern?: RegExp;
  };
}

export async function verifyDatabaseInvariants(
  dbUriOrOptions?: string | InvariantVerifierOptions,
): Promise<{ valid: boolean; errors: string[] }> {
  const options: InvariantVerifierOptions =
    typeof dbUriOrOptions === "string"
      ? { dbUri: dbUriOrOptions }
      : dbUriOrOptions || {};

  let openedOwnConnection = false;
  if (!mongoose.connection || mongoose.connection.readyState !== 1) {
    const uri = options.dbUri || process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist";
    await mongoose.connect(uri);
    openedOwnConnection = true;
  }

  const errors: string[] = [];

  const bookingFilter: Record<string, any> = {};
  if (options.scope?.customerUid) {
    bookingFilter["customerUid"] = options.scope.customerUid;
  }
  if (options.scope?.bookingIdPattern) {
    bookingFilter["bookingId"] = options.scope.bookingIdPattern;
  }

  try {
    // ── Invariant 1: Every CONFIRMED booking has paymentStatus PAID or PASS_COVERED ──
    const invalidConfirmed = await Booking.find({
      ...bookingFilter,
      status: "CONFIRMED",
      paymentStatus: { $nin: ["PAID", "PASS_COVERED"] },
    });
    for (const b of invalidConfirmed) {
      errors.push(
        `Invariant 1 Violation: Booking ${b.bookingId} is CONFIRMED with invalid paymentStatus '${b.paymentStatus}' (expected PAID or PASS_COVERED).`,
      );
    }

    // ── Invariant 2: Every partner has at most 1 simultaneous active/in-progress job ──
    const activeStatuses: Array<
      "PARTNER_ASSIGNED" | "PARTNER_EN_ROUTE" | "PARTNER_ARRIVED" | "IN_PROGRESS"
    > = ["PARTNER_ASSIGNED", "PARTNER_EN_ROUTE", "PARTNER_ARRIVED", "IN_PROGRESS"];
    const activeBookings = await Booking.find({
      ...bookingFilter,
      status: { $in: activeStatuses },
      "assignedPartner.partnerUid": { $ne: null, $exists: true },
    }).lean();

    const partnerActiveJobs = new Map<string, string[]>();
    for (const b of activeBookings as any[]) {
      const pUid = b.assignedPartner?.partnerUid;
      if (!pUid) continue;
      const list = partnerActiveJobs.get(pUid) || [];
      list.push(b.bookingId);
      partnerActiveJobs.set(pUid, list);
    }

    for (const [pUid, bookingIds] of partnerActiveJobs.entries()) {
      if (bookingIds.length > 1) {
        errors.push(
          `Invariant 2 Violation: Partner ${pUid} has ${bookingIds.length} simultaneous active jobs: ${bookingIds.join(", ")}.`,
        );
      }
    }

    // ── Invariant 3: No open active booking has a scheduledDate in the past ──
    const todayStr = new Date().toISOString().slice(0, 10);
    const openActiveStatuses: Array<
      "CONFIRMED" | "PARTNER_ASSIGNED" | "PARTNER_EN_ROUTE" | "PARTNER_ARRIVED" | "IN_PROGRESS"
    > = ["CONFIRMED", "PARTNER_ASSIGNED", "PARTNER_EN_ROUTE", "PARTNER_ARRIVED", "IN_PROGRESS"];
    const staleActiveBookings = await Booking.find({
      ...bookingFilter,
      status: { $in: openActiveStatuses },
      scheduledDate: { $lt: todayStr },
    }).lean();
    for (const b of staleActiveBookings as any[]) {
      errors.push(
        `Invariant 3 Violation: Active booking ${b.bookingId} (${b.status}) has scheduledDate '${b.scheduledDate}' in the past (today is ${todayStr}).`,
      );
    }

    // ── Invariant 4: No orphan captured payments without a corresponding booking ──
    const paymentFilter: Record<string, any> = { status: "CAPTURED" };
    if (options.scope?.customerUid) {
      paymentFilter["customerUid"] = options.scope.customerUid;
    }
    if (options.scope?.bookingIdPattern) {
      paymentFilter["bookingId"] = options.scope.bookingIdPattern;
    }
    const capturedPayments = await Payment.find(paymentFilter);
    for (const p of capturedPayments) {
      const booking = await Booking.findOne({ bookingId: p.bookingId });
      if (!booking) {
        errors.push(
          `Invariant 4 Violation: Orphan captured payment ${p._id} references non-existent bookingId '${p.bookingId}'.`,
        );
      }
    }

    // ── Invariant 5: No orphan assignments without a corresponding booking ──
    const assignmentFilter: Record<string, any> = {};
    if (options.scope?.bookingIdPattern) {
      assignmentFilter["bookingId"] = options.scope.bookingIdPattern;
    }
    const assignments = await Assignment.find(assignmentFilter);
    for (const a of assignments) {
      const booking = await Booking.findOne({ bookingId: a.bookingId });
      if (!booking) {
        errors.push(
          `Invariant 5 Violation: Orphan assignment ${a.assignmentId} references non-existent bookingId '${a.bookingId}'.`,
        );
      }
    }
  } finally {
    if (openedOwnConnection) {
      await mongoose.disconnect();
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

// CLI direct execution
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  (async () => {
    try {
      const result = await verifyDatabaseInvariants();
      if (!result.valid) {
        console.error("❌ Database Invariant Violations Found:");
        for (const err of result.errors) {
          console.error(`  - ${err}`);
        }
        process.exit(1);
      } else {
        console.log("✅ All database invariants verified successfully (0 violations).");
        process.exit(0);
      }
    } catch (err) {
      console.error("Error verifying invariants:", err);
      process.exit(1);
    }
  })();
}
