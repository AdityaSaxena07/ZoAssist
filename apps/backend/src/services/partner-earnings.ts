/**
 * Worker earnings and payout integrity (CDE-001).
 *
 * One implementation for the worker earnings screen, the worker dashboard and admin payout
 * generation, so every surface states the same numbers.
 *
 * Commercial formulas are unchanged (80% split, ₹50 bonus at ₹300+ subtotal, 1% deduction):
 * see calculatePartnerJobEarnings. What this module fixes is accuracy and integrity:
 *  - money is counted only for PAYABLE visits (the same rule payout generation uses), so
 *    "pending settlement" can never include amounts that will never be paid;
 *  - settled/pending come from per-booking payout line items over ALL payouts (previously only
 *    the 20 most recent payouts were subtracted, overstating what was owed);
 *  - day, week and month buckets use India time, not UTC; "weekly" is a real calendar week;
 *  - each job's status reflects its actual payout (PAID / IN_PAYOUT / ...), not a constant;
 *  - payout generation claims bookings through a unique per-booking line item before creating
 *    a payout, so concurrent or repeated runs can never pay a booking twice, and a crash between
 *    claim and payout creation is finished by the next run.
 */
import { createHash } from "node:crypto";
import { Booking } from "../models/Booking.js";
import { PartnerPayout } from "../models/Payout.js";
import { PayoutLineItem } from "../models/PayoutLineItem.js";
import { PartnerKyc } from "../models/PartnerKyc.js";

// ── Commercial formula (unchanged; owner-approved policy lives here and only here) ──────────
export interface PartnerJobEarnings {
  bookingId: string;
  serviceName: string;
  scheduledDate: string;
  completedAt: string | null;
  baseFarePaise: number;
  extensionsFarePaise: number;
  incentivesPaise: number;
  deductionsPaise: number;
  netEarningsPaise: number;
  /** PENDING_PAYOUT (not yet batched) · IN_PAYOUT · PAID · PAYOUT_FAILED · NOT_PAYABLE */
  status: string;
}

export function calculatePartnerJobEarnings(booking: any): PartnerJobEarnings {
  const serviceName = booking.items?.[0]?.serviceName || "Household Service";
  const baseSubtotal = Number(booking.subtotalPaise || 0);
  const baseFarePaise = Math.round(baseSubtotal * 0.8);

  let extensionsTotalPaise = 0;
  if (Array.isArray(booking.extensions)) {
    for (const ext of booking.extensions) {
      if (ext.status === "COMPLETED" || ext.status === "APPROVED") {
        extensionsTotalPaise += Number(ext.additionalPaise || 0);
      }
    }
  }
  const extensionsFarePaise = Math.round(extensionsTotalPaise * 0.8);
  const incentivesPaise = baseSubtotal >= 30000 ? 5000 : 0;
  const deductionsPaise = Math.round((baseFarePaise + extensionsFarePaise) * 0.01);
  const grossPayable = baseFarePaise + extensionsFarePaise + incentivesPaise;
  const netEarningsPaise = Math.max(0, grossPayable - deductionsPaise);

  const completedAt = booking.completedAt ? new Date(booking.completedAt).toISOString() : null;

  return {
    bookingId: booking.bookingId || "unknown",
    serviceName,
    scheduledDate: booking.scheduledDate || new Date().toISOString().split("T")[0]!,
    completedAt,
    baseFarePaise,
    extensionsFarePaise,
    incentivesPaise,
    deductionsPaise,
    netEarningsPaise,
    status: "PENDING_PAYOUT",
  };
}

// ── Payability (shared with payout generation) ──────────────────────────────────────────────
/** A completed visit is payable only if it brought in money: not a test/demo booking, not waived/refunded/failed. */
export function isPayableBooking(b: any): boolean {
  return b?.isTestBooking !== true && !["WAIVED", "REFUNDED", "FAILED"].includes(String(b?.paymentStatus));
}
export const PAYABLE_BOOKING_FILTER = {
  isTestBooking: { $ne: true },
  paymentStatus: { $nin: ["WAIVED", "REFUNDED", "FAILED"] },
} as const;

// ── India-time calendar helpers ──────────────────────────────────────────────────────────────
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000; // Asia/Kolkata has no DST

/** "YYYY-MM-DD" of the instant in India time. */
export function istDateKey(d: Date): string {
  return new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}
/** Monday ("YYYY-MM-DD") of the calendar week containing the given India-time date key. */
export function istWeekStartKey(dateKey: string): string {
  const d = new Date(`${dateKey}T00:00:00.000Z`);
  const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
  return new Date(d.getTime() - dow * 86400000).toISOString().slice(0, 10);
}
/** The India-time day a visit belongs to: when it was completed, else its scheduled date. */
export function jobDateKey(b: any): string {
  if (b?.completedAt) return istDateKey(new Date(b.completedAt));
  if (typeof b?.scheduledDate === "string" && /^\d{4}-\d{2}-\d{2}/.test(b.scheduledDate)) return b.scheduledDate.slice(0, 10);
  return istDateKey(new Date());
}

// ── Summary ─────────────────────────────────────────────────────────────────────────────────
export interface LineItemLike {
  bookingId: string;
  payoutId: string;
  baseFarePaise: number;
  extensionsFarePaise: number;
  incentivesPaise: number;
  deductionsPaise: number;
  netEarningsPaise: number;
}

export interface PartnerEarningsSummary {
  partnerUid: string;
  /** Net earned on payable visits (paid + pending). */
  totalEarningsPaise: number;
  baseTotalPaise: number;
  extensionsTotalPaise: number;
  todayEarningsPaise: number;
  todayJobsCount: number;
  todayGrossPaise: number;
  /** Rolling last 7 days. */
  weeklyEarningsPaise: number;
  weeklyJobsCount: number;
  /** Current calendar month, India time. */
  monthlyEarningsPaise: number;
  monthlyJobsCount: number;
  /** Earned but not yet paid: not batched + in an unpaid payout. */
  pendingPayoutPaise: number;
  /** Of pending: already in a payout that is being processed. */
  inPayoutPaise: number;
  /** Paid out (payout marked PAID). */
  paidPayoutPaise: number;
  /** All completed visits, payable or not. */
  completedJobsCount: number;
  payableJobsCount: number;
  /** Completed visits that are never paid out (test/demo, waived, refunded, failed payment). */
  excludedJobsCount: number;
  excludedEarningsPaise: number;
  incentivesTotalPaise: number;
  deductionsTotalPaise: number;
  /** weekLabel = Monday of the calendar week (India time), newest first. */
  weeklyBreakdown: Array<{ weekLabel: string; jobsCount: number; earningsPaise: number }>;
  monthlyBreakdown: Array<{ monthLabel: string; jobsCount: number; earningsPaise: number }>;
  payoutHistory: Array<{
    payoutId: string;
    netPayoutPaise: number;
    status: string;
    periodStart: string;
    periodEnd: string;
    paidAt?: string | null;
    utr?: string | null;
  }>;
  recentJobs: PartnerJobEarnings[];
}

export function computePartnerEarningsSummary(
  partnerUid: string,
  completedBookings: any[],
  payouts: any[] = [],
  lineItems: LineItemLike[] = [],
  now: Date = new Date(),
): PartnerEarningsSummary {
  const todayKey = istDateKey(now);
  const monthKey = todayKey.slice(0, 7);
  const weekAgo = now.getTime() - 7 * 86400000;

  const payoutById = new Map(payouts.map((p) => [p.payoutId, p]));
  // Membership: real line items first; older payouts without line items fall back to bookingIds.
  const lineByBooking = new Map<string, LineItemLike>(lineItems.map((li) => [li.bookingId, li]));
  const legacyPayoutByBooking = new Map<string, any>();
  for (const p of payouts) for (const bid of p.bookingIds || []) if (!legacyPayoutByBooking.has(bid)) legacyPayoutByBooking.set(bid, p);

  const s: PartnerEarningsSummary = {
    partnerUid,
    totalEarningsPaise: 0, baseTotalPaise: 0, extensionsTotalPaise: 0,
    todayEarningsPaise: 0, todayJobsCount: 0, todayGrossPaise: 0,
    weeklyEarningsPaise: 0, weeklyJobsCount: 0, monthlyEarningsPaise: 0, monthlyJobsCount: 0,
    pendingPayoutPaise: 0, inPayoutPaise: 0, paidPayoutPaise: 0,
    completedJobsCount: completedBookings.length, payableJobsCount: 0, excludedJobsCount: 0, excludedEarningsPaise: 0,
    incentivesTotalPaise: 0, deductionsTotalPaise: 0,
    weeklyBreakdown: [], monthlyBreakdown: [], payoutHistory: [], recentJobs: [],
  };
  const weekly = new Map<string, { jobsCount: number; earningsPaise: number }>();
  const monthly = new Map<string, { jobsCount: number; earningsPaise: number }>();
  const jobs: Array<PartnerJobEarnings & { sortKey: string }> = [];

  for (const b of completedBookings) {
    const computed = calculatePartnerJobEarnings(b);
    const li = lineByBooking.get(b.bookingId);
    const payout = li ? payoutById.get(li.payoutId) : legacyPayoutByBooking.get(b.bookingId);
    // A batched booking's amounts are the ones frozen in its payout.
    const job: PartnerJobEarnings = li
      ? { ...computed, baseFarePaise: li.baseFarePaise, extensionsFarePaise: li.extensionsFarePaise, incentivesPaise: li.incentivesPaise, deductionsPaise: li.deductionsPaise, netEarningsPaise: li.netEarningsPaise }
      : computed;
    const batched = Boolean(li || payout);
    const payable = batched || isPayableBooking(b);
    job.status = !payable
      ? "NOT_PAYABLE"
      : !batched
        ? "PENDING_PAYOUT"
        : payout?.status === "PAID"
          ? "PAID"
          : payout?.status === "FAILED"
            ? "PAYOUT_FAILED"
            : "IN_PAYOUT";
    const dateKey = jobDateKey(b);
    jobs.push({ ...job, sortKey: `${dateKey}|${b.completedAt ? new Date(b.completedAt).toISOString() : ""}` });

    if (!payable) {
      s.excludedJobsCount += 1;
      s.excludedEarningsPaise += job.netEarningsPaise;
      continue;
    }
    s.payableJobsCount += 1;
    s.totalEarningsPaise += job.netEarningsPaise;
    s.baseTotalPaise += job.baseFarePaise;
    s.extensionsTotalPaise += job.extensionsFarePaise;
    s.incentivesTotalPaise += job.incentivesPaise;
    s.deductionsTotalPaise += job.deductionsPaise;
    if (job.status === "PAID") s.paidPayoutPaise += job.netEarningsPaise;
    else {
      s.pendingPayoutPaise += job.netEarningsPaise;
      if (job.status === "IN_PAYOUT") s.inPayoutPaise += job.netEarningsPaise;
    }

    if (dateKey === todayKey) {
      s.todayEarningsPaise += job.netEarningsPaise;
      s.todayJobsCount += 1;
      s.todayGrossPaise += Number(b.subtotalPaise || 0);
    }
    const when = b.completedAt ? new Date(b.completedAt).getTime() : new Date(`${dateKey}T12:00:00+05:30`).getTime();
    if (when >= weekAgo && when <= now.getTime() + 86400000) {
      s.weeklyEarningsPaise += job.netEarningsPaise;
      s.weeklyJobsCount += 1;
    }
    if (dateKey.startsWith(monthKey)) {
      s.monthlyEarningsPaise += job.netEarningsPaise;
      s.monthlyJobsCount += 1;
    }
    const wk = istWeekStartKey(dateKey);
    const w = weekly.get(wk) || { jobsCount: 0, earningsPaise: 0 };
    w.jobsCount += 1;
    w.earningsPaise += job.netEarningsPaise;
    weekly.set(wk, w);
    const mk = dateKey.slice(0, 7);
    const m = monthly.get(mk) || { jobsCount: 0, earningsPaise: 0 };
    m.jobsCount += 1;
    m.earningsPaise += job.netEarningsPaise;
    monthly.set(mk, m);
  }

  s.weeklyBreakdown = [...weekly.entries()].sort((a, b) => b[0].localeCompare(a[0])).slice(0, 12)
    .map(([weekLabel, v]) => ({ weekLabel, ...v }));
  s.monthlyBreakdown = [...monthly.entries()].sort((a, b) => b[0].localeCompare(a[0])).slice(0, 6)
    .map(([monthLabel, v]) => ({ monthLabel, ...v }));
  s.recentJobs = jobs.sort((a, b) => b.sortKey.localeCompare(a.sortKey)).slice(0, 20).map(({ sortKey: _k, ...j }) => j);
  s.payoutHistory = [...payouts]
    .sort((a, b) => new Date(b.createdAt ?? b.periodEnd ?? 0).getTime() - new Date(a.createdAt ?? a.periodEnd ?? 0).getTime())
    .slice(0, 20)
    .map((p) => ({
      payoutId: p.payoutId,
      netPayoutPaise: p.netPayoutPaise,
      status: p.status,
      periodStart: istDateKey(new Date(p.periodStart)),
      periodEnd: istDateKey(new Date(p.periodEnd)),
      paidAt: p.paidAt ? new Date(p.paidAt).toISOString() : null,
      utr: p.utr || null,
    }));
  return s;
}

/** Loads everything the summary needs for one worker: ALL payouts and line items (no truncation). */
export async function loadPartnerEarningsSummary(partnerUid: string, now: Date = new Date()): Promise<PartnerEarningsSummary> {
  const [completedBookings, payouts, lineItems] = await Promise.all([
    Booking.find({ "assignedPartner.partnerUid": partnerUid, status: "COMPLETED" }).sort({ completedAt: -1, updatedAt: -1 }).lean(),
    PartnerPayout.find({ partnerUid }).lean(),
    PayoutLineItem.find({ partnerUid }).lean(),
  ]);
  return computePartnerEarningsSummary(partnerUid, completedBookings, payouts, lineItems as any, now);
}

// ── Payout generation ────────────────────────────────────────────────────────────────────────
function lineItemFor(b: any, payoutId: string, source: "generated" | "legacy") {
  const e = calculatePartnerJobEarnings(b);
  return {
    bookingId: b.bookingId,
    payoutId,
    partnerUid: b.assignedPartner?.partnerUid,
    baseFarePaise: e.baseFarePaise,
    extensionsFarePaise: e.extensionsFarePaise,
    incentivesPaise: e.incentivesPaise,
    deductionsPaise: e.deductionsPaise,
    netEarningsPaise: e.netEarningsPaise,
    completedAt: b.completedAt ?? null,
    source,
  };
}

/** A line item is valid only with finite, non-negative amounts and a worker. */
function isValidLineItem(d: any): boolean {
  return Boolean(d.partnerUid) && ["baseFarePaise", "extensionsFarePaise", "incentivesPaise", "deductionsPaise", "netEarningsPaise"]
    .every((k) => Number.isFinite(d[k]) && d[k] >= 0);
}

/** Inserts line items, ignoring ones whose booking is already claimed. Returns how many were refused. */
async function claimLineItems(docs: any[]): Promise<number> {
  if (!docs.length) return 0;
  try {
    // throwOnValidationError: never let an invalid line item be skipped silently (it would leave
    // the booking unclaimed and payable again).
    await PayoutLineItem.insertMany(docs, { ordered: false, throwOnValidationError: true } as any);
    return 0;
  } catch (err: any) {
    // Only "already claimed" (duplicate bookingId) is expected; anything else is a real failure.
    const raw = err?.writeErrors ?? err?.result?.writeErrors;
    const writeErrors: any[] = Array.isArray(raw) ? raw : raw ? [raw] : [];
    if (!writeErrors.length) {
      if (err?.code === 11000) return 1;
      throw err;
    }
    if (writeErrors.some((w: any) => (w?.code ?? w?.err?.code) !== 11000)) throw err;
    return writeErrors.length;
  }
}

function totalsFromItems(items: any[]) {
  const sum = (k: string) => items.reduce((n, i: any) => n + Number(i[k] || 0), 0);
  const dates = items.map((i: any) => (i.completedAt ? new Date(i.completedAt) : new Date(i.createdAt))).sort((a, b) => a.getTime() - b.getTime());
  return {
    periodStart: dates[0]!,
    periodEnd: dates[dates.length - 1]!,
    grossEarningsPaise: sum("baseFarePaise") + sum("extensionsFarePaise"),
    incentivesPaise: sum("incentivesPaise"),
    deductionsPaise: sum("deductionsPaise"),
    netPayoutPaise: sum("netEarningsPaise"),
    completedJobsCount: items.length,
    bookingIds: items.map((i: any) => i.bookingId).sort(),
  };
}

/**
 * Creates (or reconciles) the payout document for its claimed line items. Idempotent; safe after a
 * crash and under concurrent runs. Two runs that derive the SAME payoutId can each claim part of
 * its bookings; whichever finalizes first may see only its own part. So an existing payout is
 * reconciled: a still-PENDING payout absorbs late items (compare-and-set on its current
 * membership); items claimed after the payout moved past PENDING are re-homed into a new payout.
 * Invariant: every line item ends up in exactly one payout whose totals equal its items.
 */
export async function finalizePayout(payoutId: string, depth = 0): Promise<{ payout: any; created: boolean } | null> {
  const items = await PayoutLineItem.find({ payoutId }).lean();
  if (!items.length) return null;
  const existing: any = await PartnerPayout.findOne({ payoutId }).lean();
  const partnerUid = items[0]!.partnerUid;

  if (!existing) {
    const kyc = await PartnerKyc.findOne({ partnerUid }).lean();
    try {
      const payout = await PartnerPayout.create({
        payoutId,
        partnerUid,
        ...totalsFromItems(items),
        status: "PENDING",
        bankAccountMasked: (kyc as any)?.bankAccount?.maskedAccountNumber || null,
        ifscCode: (kyc as any)?.bankAccount?.ifscCode || null,
      });
      return { payout: payout.toObject(), created: true };
    } catch (err: any) {
      if (err?.code !== 11000 || depth > 3) throw err;
      return finalizePayout(payoutId, depth + 1); // lost the create race: reconcile instead
    }
  }

  const inPayout = new Set<string>(existing.bookingIds || []);
  const late = items.filter((i) => !inPayout.has(i.bookingId));
  if (!late.length) return { payout: existing, created: false };

  if (existing.status === "PENDING") {
    const updated = await PartnerPayout.findOneAndUpdate(
      { payoutId, status: "PENDING", bookingIds: existing.bookingIds },
      { $set: totalsFromItems(items) },
      { returnDocument: "after" },
    ).lean();
    if (updated) return { payout: updated, created: false };
    if (depth > 3) throw new Error(`Payout ${payoutId} membership is contended; retry generation.`);
    return finalizePayout(payoutId, depth + 1); // membership or status changed underneath: re-read
  }

  // Already processing/paid: never alter it. Move the stragglers into their own new payout.
  const lateIds = late.map((i) => i.bookingId).sort();
  const newId = `PO-${createHash("sha256").update(`${partnerUid}|late|${payoutId}|${lateIds.join(",")}`).digest("hex").slice(0, 12).toUpperCase()}`;
  await PayoutLineItem.updateMany({ payoutId, bookingId: { $in: lateIds } }, { $set: { payoutId: newId } });
  const moved = await finalizePayout(newId, depth + 1);
  return moved ? { payout: moved.payout, created: moved.created } : { payout: existing, created: false };
}

export interface PayoutGenerationResult {
  generated: any[];
  totalNetPaise: number;
  totalBookingsIncluded: number;
  recoveredPayoutIds: string[];
  legacyBackfilled: number;
  /** Bookings found in more than one older payout (paid twice before this fix). Needs finance review. */
  legacyDuplicateBookingIds: string[];
  /** Completed bookings whose amounts are invalid (e.g. negative or non-numeric fare): skipped, never paid, need data repair. */
  invalidBookingIds: string[];
}

/**
 * Batches every payable, completed, not-yet-claimed visit into one PENDING payout per worker.
 * Claim-first: each booking is claimed by a unique line item before any payout exists, so two
 * runs (two admins, two instances, a retry after a timeout) can never include a booking twice.
 */
export async function generatePartnerPayouts(opts: { partnerUids?: string[] } = {}): Promise<PayoutGenerationResult> {
  // Optional scope: one or more workers (operations: "pay this worker now"; tests: own fixtures).
  const scope = opts.partnerUids?.length ? { partnerUid: { $in: opts.partnerUids } } : {};
  const bookingScope = opts.partnerUids?.length ? { "assignedPartner.partnerUid": { $in: opts.partnerUids } } : {};
  // 1. Older payouts predate line items: record their membership so it is respected.
  const legacy = await PartnerPayout.find({ ...scope, "bookingIds.0": { $exists: true } }, { payoutId: 1, bookingIds: 1 }).lean();
  const known = new Set((await PayoutLineItem.find({}, { bookingId: 1 }).lean()).map((x) => x.bookingId));
  const seenLegacy = new Map<string, string>();
  const legacyDuplicateBookingIds: string[] = [];
  const legacyDocs: any[] = [];
  const legacyIds = new Set<string>();
  for (const p of legacy) {
    for (const bid of p.bookingIds || []) {
      if (seenLegacy.has(bid) && seenLegacy.get(bid) !== p.payoutId) legacyDuplicateBookingIds.push(bid);
      else seenLegacy.set(bid, p.payoutId);
      if (!known.has(bid)) legacyIds.add(bid);
    }
  }
  if (legacyIds.size) {
    const bookings = await Booking.find({ bookingId: { $in: [...legacyIds] } }).lean();
    for (const b of bookings) legacyDocs.push(lineItemFor(b, seenLegacy.get(b.bookingId)!, "legacy"));
  }
  const invalidBookingIds: string[] = [];
  const validLegacy = legacyDocs.filter((d) => (isValidLineItem(d) ? true : (invalidBookingIds.push(d.bookingId), false)));
  await claimLineItems(validLegacy);

  // 2. Crash recovery: line items claimed by a run that died before writing its payout.
  const claimedPayoutIds = await PayoutLineItem.distinct("payoutId", scope);
  const recoveredPayoutIds: string[] = [];
  const generated: any[] = [];
  const RECOVERY_LEASE_MS = 2 * 60 * 1000;
  const leaseCutoff = new Date(Date.now() - RECOVERY_LEASE_MS);
  const hasPayout = new Set((await PartnerPayout.find({ payoutId: { $in: claimedPayoutIds } }, { payoutId: 1 }).lean()).map((p) => p.payoutId));
  for (const pid of claimedPayoutIds) {
    // Existing payouts are always reconciled (partial membership is completed). A MISSING payout is
    // only created once its claim has been quiet for the lease period, so recovery never builds a
    // payout from a claim another run is still inserting.
    if (!hasPayout.has(pid)) {
      const newest = await PayoutLineItem.findOne({ payoutId: pid }).sort({ createdAt: -1 }).lean();
      if (newest && (newest as any).createdAt > leaseCutoff) continue;
    }
    const r = await finalizePayout(pid);
    if (r?.created) {
      recoveredPayoutIds.push(r.payout.payoutId);
      generated.push(r.payout);
    }
  }

  // 3. New payable visits not yet claimed. Exclude anything in a line item OR listed in ANY payout
  // (regardless of scope or current assignee), so a booking already paid is never paid again.
  const claimed = new Set((await PayoutLineItem.find({}, { bookingId: 1 }).lean()).map((x) => x.bookingId));
  for (const p of await PartnerPayout.find({ "bookingIds.0": { $exists: true } }, { bookingIds: 1 }).lean()) {
    for (const bid of p.bookingIds || []) claimed.add(bid);
  }
  const completed = await Booking.find({
    status: "COMPLETED",
    "assignedPartner.partnerUid": { $exists: true, $ne: null },
    ...bookingScope,
    ...PAYABLE_BOOKING_FILTER,
  }).lean();
  const byPartner = new Map<string, any[]>();
  for (const b of completed) {
    if (claimed.has(b.bookingId)) continue;
    const uid = b.assignedPartner?.partnerUid;
    if (!uid) continue;
    if (!byPartner.has(uid)) byPartner.set(uid, []);
    byPartner.get(uid)!.push(b);
  }
  let totalBookingsIncluded = 0;
  for (const [partnerUid, list] of byPartner.entries()) {
    const ids = list.map((b) => b.bookingId).sort();
    const payoutId = `PO-${createHash("sha256").update(`${partnerUid}|${ids.join(",")}`).digest("hex").slice(0, 12).toUpperCase()}`;
    const docs = list.map((b) => lineItemFor(b, payoutId, "generated"));
    await claimLineItems(docs.filter((d) => (isValidLineItem(d) ? true : (invalidBookingIds.push(d.bookingId), false))));
    const r = await finalizePayout(payoutId);
    if (r?.created) {
      generated.push(r.payout);
      totalBookingsIncluded += r.payout.completedJobsCount;
    }
  }

  return {
    generated,
    totalNetPaise: generated.reduce((n, p) => n + (p.netPayoutPaise || 0), 0),
    totalBookingsIncluded,
    recoveredPayoutIds,
    legacyBackfilled: validLegacy.length,
    legacyDuplicateBookingIds: [...new Set(legacyDuplicateBookingIds)],
    invalidBookingIds: [...new Set(invalidBookingIds)],
  };
}
