import { Schema, model } from "mongoose";

/**
 * Per-worker, per-day claim sequence (CDE-002).
 *
 * Every successful slot claim for a worker's day bumps `seq` with a compare-and-set, AFTER inserting its
 * hold. A claim that read the same `seq` but lost the CAS deletes its hold and re-checks availability, so
 * two overlapping holds can never both survive, regardless of instance clocks or interleaving.
 * `_id` is `${partnerUid}|${date}`: uniqueness needs no secondary index build.
 */
const workerDayLedgerSchema = new Schema(
  {
    _id: { type: String, required: true },
    partnerUid: { type: String, required: true },
    date: { type: String, required: true }, // YYYY-MM-DD
    seq: { type: Number, required: true, default: 0 },
  },
  { timestamps: true, versionKey: false },
);

// TTL index to automatically prune historical ledger records after 120 days
workerDayLedgerSchema.index({ updatedAt: 1 }, { expireAfterSeconds: 120 * 86400 });

export const WorkerDayLedger = model("WorkerDayLedger", workerDayLedgerSchema);

export function workerDayLedgerKey(partnerUid: string, date: string): string {
  return `${partnerUid}|${date}`;
}
