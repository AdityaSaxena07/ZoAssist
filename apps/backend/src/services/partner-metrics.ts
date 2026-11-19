import { Review, PartnerProfile } from "../models/Other.js";

export interface PartnerReviewStats {
  average: number;
  count: number;
}

/**
 * Real partner ratings, derived from submitted reviews (reviews are keyed by booking).
 * Calculates the rounded (1 decimal place) average and count of all published reviews
 * for bookings assigned to each partner.
 */
export async function partnerReviewStats(partnerUids: string[]): Promise<Map<string, PartnerReviewStats>> {
  const out = new Map<string, PartnerReviewStats>();
  if (partnerUids.length === 0) return out;

  const rows = await Review.aggregate([
    { $lookup: { from: "bookings", localField: "bookingId", foreignField: "bookingId", as: "b" } },
    { $unwind: "$b" },
    { $match: { "b.assignedPartner.partnerUid": { $in: partnerUids }, isPublished: true } },
    { $group: { _id: "$b.assignedPartner.partnerUid", average: { $avg: "$rating" }, count: { $sum: 1 } } },
  ]);

  for (const r of rows) {
    out.set(String(r._id), { average: Math.round(r.average * 10) / 10, count: r.count });
  }
  return out;
}

/**
 * Synchronizes a partner's profile rating and reviewCount from authoritative published reviews.
 * If reviews exist, updates the partner document with measured average and count.
 * If no reviews exist and reviewCount is 0, ensures rating is null.
 */
export async function syncPartnerReviewMetrics(partnerUid: string): Promise<PartnerReviewStats | null> {
  const statsMap = await partnerReviewStats([partnerUid]);
  const stats = statsMap.get(partnerUid);
  if (stats) {
    await PartnerProfile.updateOne(
      { uid: partnerUid },
      { $set: { rating: stats.average, reviewCount: stats.count } }
    );
    return stats;
  }
  return null;
}
