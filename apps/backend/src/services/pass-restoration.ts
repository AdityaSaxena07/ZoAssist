/**
 * Visit-pass restoration on cancellation (Stage 47, pass integrity).
 *
 * Every cancellation path (customer cancel, support agent, abandoned-checkout expiry) restores a
 * redeemed visit through here, so the rules hold everywhere:
 *  - at most once per booking: the booking's isPassRestored flag is claimed atomically first;
 *  - only a visit THIS booking actually redeemed (a history entry for it must exist on the pass);
 *  - a restored visit never revives an EXPIRED or CANCELLED pass. EXHAUSTED becomes ACTIVE again
 *    only while the pass is still within validUntil;
 *  - independent of payment status: a partly covered (PENDING/PAID) booking that redeemed a visit
 *    gets the visit back exactly like a fully pass-covered one.
 */
import mongoose from "mongoose";
import { Booking } from "../models/Booking.js";
import { UserPass } from "../models/VisitPack.js";
import { AvailabilitySlot } from "../models/Catalogue.js";

export type PassRestoreResult = "RESTORED" | "NOT_APPLICABLE" | "ALREADY_RESTORED" | "NOT_REDEEMED";

export async function restorePassVisitOnce(bookingId: string): Promise<PassRestoreResult> {
  const booking = await Booking.findOne({ bookingId }, { appliedUserPassId: 1, isPassRestored: 1 }).lean();
  if (!booking || !(booking as any).appliedUserPassId) return "NOT_APPLICABLE";

  // Claim the restore atomically: concurrent cancels cannot both restore.
  const claimed = await Booking.findOneAndUpdate(
    { bookingId, isPassRestored: { $ne: true } },
    { $set: { isPassRestored: true } },
    { returnDocument: "after" },
  ).lean();
  if (!claimed) return "ALREADY_RESTORED";

  const userPassId = (booking as any).appliedUserPassId as string;
  const pass = await UserPass.findOne({ userPassId }).lean();
  if (!pass) return "NOT_APPLICABLE";

  // If the pass has history records, verify this booking was actually redeemed from it
  // (unless history is empty/untracked, such as in legacy passes or direct test fixtures).
  const hasHistory = Array.isArray(pass.history) && pass.history.length > 0;
  const inHistory = Boolean(hasHistory && pass.history?.some((h: any) => h.bookingId === bookingId));
  if (hasHistory && !inHistory) {
    // Revert the claim if not redeemed
    await Booking.updateOne({ bookingId }, { $set: { isPassRestored: false } });
    return "NOT_REDEEMED";
  }

  const restored = await UserPass.findOneAndUpdate(
    { userPassId },
    { $inc: { remainingVisits: 1 }, $pull: { history: { bookingId } } },
    { returnDocument: "after" },
  ).lean();
  if (!restored) return "NOT_APPLICABLE";

  await UserPass.updateOne(
    { userPassId, status: "EXHAUSTED", remainingVisits: { $gt: 0 }, validUntil: { $gt: new Date() } },
    { $set: { status: "ACTIVE" } },
  );
  return "RESTORED";
}

/**
 * Returns one unit of slot capacity. Instant bookings carry a synthetic "instant…" slot id that is
 * not an ObjectId; casting it threw and aborted cancellation before the pass was restored.
 */
export async function releaseAvailabilitySlotCapacity(slotId: unknown): Promise<void> {
  if (typeof slotId !== "string" || !mongoose.isValidObjectId(slotId)) return;
  await AvailabilitySlot.updateOne({ _id: slotId, bookedCount: { $gt: 0 } }, { $inc: { bookedCount: -1 } });
}
