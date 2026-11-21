/**
 * CDE-001 · Worker earnings and payout financial integrity.
 *
 * Accuracy (GET /v1/partner/earnings, red on 51472c5):
 *  - pending settlement subtracted only the 20 newest payouts → overstated what is owed;
 *  - test/waived visits counted as "pending" although payout generation never pays them;
 *  - "today"/month bucketed in UTC → wrong around Indian midnight;
 *  - "weekly" rows were single days; every job showed PENDING_PAYOUT even when paid.
 * Integrity (generatePartnerPayouts):
 *  - a booking can never land in two payouts, even when runs overlap on stale reads;
 *  - a crash between claiming and writing the payout is finished by the next run;
 *  - older payouts (no line items) are respected and double-paid legacy bookings are reported.
 * Commercial formulas are unchanged and not asserted here beyond consistency.
 */
import "dotenv/config";
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { connectMongo } from "../lib/mongodb.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { Booking } from "../models/Booking.js";
import { PartnerProfile } from "../models/Other.js";
import { PartnerPayout } from "../models/Payout.js";
import { PayoutLineItem } from "../models/PayoutLineItem.js";
import {
  calculatePartnerJobEarnings,
  computePartnerEarningsSummary,
  generatePartnerPayouts,
  istDateKey,
  istWeekStartKey,
} from "../services/partner-earnings.js";

const app = createApp();
const P = "ptr-pei-1";
const P2 = "ptr-pei-2";
const auth = (uid = P) => `Bearer ${signSessionToken({ uid, role: "PARTNER", phone: "+919800000701" } as any)}`;
let seq = 0;

function bookingDoc(over: Record<string, unknown> = {}) {
  seq += 1;
  return {
    bookingId: `ZA-PEI-${Date.now().toString(36)}-${seq}`,
    quoteId: `q-pei-${seq}-${Date.now()}`, customerUid: "usr-pei-1", serviceAreaId: "greater-noida",
    items: [{ serviceId: "cleaning", serviceName: "Cleaning", taskOptionId: "o", taskOptionName: "o", qty: 1, unitPaise: 20000, totalPaise: 20000 }],
    address: { label: "Home", flatOrHouse: "1", locality: "Alpha", city: "Greater Noida", state: "UP", pinCode: "201310", latitude: 28.47, longitude: 77.5 },
    location: { type: "Point", coordinates: [77.5, 28.47] },
    scheduledDate: "2026-11-10", scheduledWindowStart: "10:00", scheduledWindowEnd: "11:00", availabilitySlotId: "slot-pei",
    subtotalPaise: 20000, serviceFeePaise: 1900, discountPaise: 0, totalPaise: 21900,
    status: "COMPLETED" as const, paymentStatus: "PAID", amountPaidPaise: 21900,
    completedAt: new Date("2026-11-10T06:00:00Z"),
    assignedPartner: { partnerUid: P, name: "PEI", phone: "+919800000701" },
    ...over,
  } as any;
}
const net20000 = calculatePartnerJobEarnings(bookingDoc()).netEarningsPaise; // per formula, unchanged

describe("CDE-001 · earnings & payout integrity", () => {
  beforeAll(async () => {
    await connectMongo();
    expect(mongoose.connection.name).not.toBe("zoassist");
  });
  const clean = async () => {
    await Booking.deleteMany({ bookingId: /^ZA-PEI-/ });
    await PartnerPayout.deleteMany({ partnerUid: { $in: [P, P2] } });
    await PayoutLineItem.deleteMany({ partnerUid: { $in: [P, P2] } });
    await PartnerProfile.deleteMany({ uid: { $in: [P, P2] } });
  };
  beforeEach(async () => {
    await clean();
    for (const uid of [P, P2]) await PartnerProfile.create({ uid, fullName: `PEI ${uid}`, phone: "+919800000701", primaryService: "cleaning", verificationStatus: "APPROVED" });
  });
  afterAll(clean);

  describe("accuracy (GET /v1/partner/earnings)", () => {
    it("pending settlement subtracts ALL paid payouts, not just the 20 newest", async () => {
      const docs = Array.from({ length: 25 }, () => bookingDoc());
      await Booking.insertMany(docs);
      await PartnerPayout.insertMany(docs.map((d, i) => ({
        payoutId: `PO-PEI-${i}-${Date.now()}`, partnerUid: P, periodStart: d.completedAt, periodEnd: d.completedAt,
        grossEarningsPaise: net20000, netPayoutPaise: net20000, completedJobsCount: 1, bookingIds: [d.bookingId],
        status: "PAID", paidAt: new Date(), createdAt: new Date(Date.now() - i * 1000),
      })));
      const r = await request(app).get("/v1/partner/earnings").set("Authorization", auth());
      expect(r.status).toBe(200);
      expect(r.body.data.paidPayoutPaise).toBe(25 * net20000);
      expect(r.body.data.pendingPayoutPaise).toBe(0);
      expect(r.body.data.recentJobs.every((j: any) => j.status === "PAID")).toBe(true);
    });

    it("test or waived visits are never counted as owed", async () => {
      await Booking.insertMany([
        bookingDoc(),
        bookingDoc({ isTestBooking: true, paymentStatus: "WAIVED" }),
        bookingDoc({ paymentStatus: "REFUNDED" }),
      ]);
      const r = await request(app).get("/v1/partner/earnings").set("Authorization", auth());
      expect(r.body.data.pendingPayoutPaise).toBe(net20000);
      expect(r.body.data.totalEarningsPaise).toBe(net20000);
      expect(r.body.data.excludedJobsCount).toBe(2);
      expect(r.body.data.completedJobsCount).toBe(3);
      expect(r.body.data.recentJobs.filter((j: any) => j.status === "NOT_PAYABLE")).toHaveLength(2);
    });
  });

  describe("calendar correctness (India time)", () => {
    it("a visit finished at 00:10 IST counts as today in India, not yesterday (UTC)", () => {
      const now = new Date("2026-11-22T19:00:00Z"); // 00:30 IST on 23 Nov
      const b = bookingDoc({ completedAt: new Date("2026-11-22T18:40:00Z"), scheduledDate: "2026-11-23" }); // 00:10 IST 23 Nov
      const s = computePartnerEarningsSummary(P, [b], [], [], now);
      expect(istDateKey(now)).toBe("2026-11-23");
      expect(s.todayJobsCount).toBe(1);
      expect(s.todayEarningsPaise).toBe(net20000);
    });

    it("the weekly breakdown is real calendar weeks (Monday start), newest first", () => {
      const bs = [
        bookingDoc({ completedAt: new Date("2026-11-16T05:00:00Z") }), // Mon 16 Nov
        bookingDoc({ completedAt: new Date("2026-11-18T05:00:00Z") }), // Wed 18 Nov (same week)
        bookingDoc({ completedAt: new Date("2026-11-23T05:00:00Z") }), // Mon 23 Nov
      ];
      const s = computePartnerEarningsSummary(P, bs, [], [], new Date("2026-11-24T05:00:00Z"));
      expect(s.weeklyBreakdown).toEqual([
        { weekLabel: "2026-11-23", jobsCount: 1, earningsPaise: net20000 },
        { weekLabel: "2026-11-16", jobsCount: 2, earningsPaise: 2 * net20000 },
      ]);
      expect(istWeekStartKey("2026-11-22")).toBe("2026-11-16"); // Sunday belongs to the week starting Monday 16th
    });

    it("each job's status follows its payout: PENDING_PAYOUT → IN_PAYOUT → PAID", () => {
      const [a, b, c] = [bookingDoc(), bookingDoc(), bookingDoc()];
      const li = (bk: any, payoutId: string) => ({ bookingId: bk.bookingId, payoutId, baseFarePaise: 1, extensionsFarePaise: 0, incentivesPaise: 0, deductionsPaise: 0, netEarningsPaise: 123 });
      const s = computePartnerEarningsSummary(P, [a, b, c],
        [{ payoutId: "PX-1", status: "PAID", bookingIds: [], periodStart: new Date(), periodEnd: new Date() },
          { payoutId: "PX-2", status: "PENDING", bookingIds: [], periodStart: new Date(), periodEnd: new Date() }],
        [li(a, "PX-1"), li(b, "PX-2")]);
      const st = Object.fromEntries(s.recentJobs.map((j) => [j.bookingId, j.status]));
      expect(st).toEqual({ [a.bookingId]: "PAID", [b.bookingId]: "IN_PAYOUT", [c.bookingId]: "PENDING_PAYOUT" });
      expect(s.paidPayoutPaise).toBe(123); // frozen line-item amount, not a recomputation
      expect(s.inPayoutPaise).toBe(123);
      expect(s.pendingPayoutPaise).toBe(123 + net20000);
    });
  });

  describe("payout generation integrity", () => {
    it("is idempotent: a second run creates nothing and no booking is in two payouts", async () => {
      await Booking.insertMany([bookingDoc(), bookingDoc(), bookingDoc({ assignedPartner: { partnerUid: P2 } })]);
      const first = await generatePartnerPayouts({ partnerUids: [P, P2] });
      expect(first.generated.filter((p) => [P, P2].includes(p.partnerUid))).toHaveLength(2);
      const second = await generatePartnerPayouts({ partnerUids: [P, P2] });
      expect(second.generated.filter((p) => [P, P2].includes(p.partnerUid))).toHaveLength(0);
      const payouts = await PartnerPayout.find({ partnerUid: { $in: [P, P2] } }).lean();
      const all = payouts.flatMap((p) => p.bookingIds);
      expect(new Set(all).size).toBe(all.length);
      const mine = payouts.find((p) => p.partnerUid === P)!;
      expect(mine.netPayoutPaise).toBe(2 * net20000); // equals the sum of its line items
    });

    it("overlapping runs on stale reads never pay a booking twice", async () => {
      const [b1, b2, b3] = [bookingDoc(), bookingDoc(), bookingDoc()];
      await Booking.insertMany([b1, b2]);
      // Run A read the completed list before b3 completed; run B reads after.
      const realFind = Booking.find.bind(Booking);
      let staleServed = false;
      const spy = vi.spyOn(Booking, "find").mockImplementation(((filter: any, ...rest: any[]) => {
        const q = (realFind as any)(filter, ...rest);
        if (!staleServed && filter?.status === "COMPLETED" && filter?.isTestBooking) {
          staleServed = true;
          return { lean: async () => (await q.lean()).filter((b: any) => b.bookingId !== b3.bookingId) } as any;
        }
        return q;
      }) as any);
      try {
        await Booking.create(b3);
        await Promise.all([generatePartnerPayouts({ partnerUids: [P, P2] }), generatePartnerPayouts({ partnerUids: [P, P2] })]);
      } finally {
        spy.mockRestore();
      }
      const payouts = await PartnerPayout.find({ partnerUid: P }).lean();
      const ids = payouts.flatMap((p) => p.bookingIds);
      expect(new Set(ids).size).toBe(ids.length); // no double inclusion
      expect([...ids].sort()).toEqual([b1.bookingId, b2.bookingId, b3.bookingId].sort()); // nothing lost
      const total = payouts.reduce((n, p) => n + p.netPayoutPaise, 0);
      expect(total).toBe(3 * net20000);
    });

    it("finishes a payout whose run crashed after claiming its bookings", async () => {
      const b = bookingDoc();
      await Booking.create(b);
      await PayoutLineItem.create({ bookingId: b.bookingId, payoutId: "PO-PEI-CRASHED", partnerUid: P, baseFarePaise: 16000, extensionsFarePaise: 0, incentivesPaise: 0, deductionsPaise: 160, netEarningsPaise: net20000, completedAt: b.completedAt });
      // Within the lease the claim may still be in flight: recovery must wait.
      const early = await generatePartnerPayouts({ partnerUids: [P, P2] });
      expect(early.recoveredPayoutIds).not.toContain("PO-PEI-CRASHED");
      expect(await PartnerPayout.countDocuments({ payoutId: "PO-PEI-CRASHED" })).toBe(0);
      await PayoutLineItem.collection.updateOne({ bookingId: b.bookingId }, { $set: { createdAt: new Date(Date.now() - 10 * 60 * 1000) } });
      const r = await generatePartnerPayouts({ partnerUids: [P, P2] });
      expect(r.recoveredPayoutIds).toContain("PO-PEI-CRASHED");
      const p = await PartnerPayout.findOne({ payoutId: "PO-PEI-CRASHED" }).lean();
      expect(p).toMatchObject({ partnerUid: P, status: "PENDING", bookingIds: [b.bookingId], netPayoutPaise: net20000 });
      expect(await PartnerPayout.countDocuments({ partnerUid: P })).toBe(1);
    });

    const item = (b: any, payoutId: string) => ({ bookingId: b.bookingId, payoutId, partnerUid: P, baseFarePaise: 16000, extensionsFarePaise: 0, incentivesPaise: 0, deductionsPaise: 160, netEarningsPaise: net20000, completedAt: b.completedAt });

    it("a payout written with a partial membership (two claimers of one id) absorbs its late items", async () => {
      const [b1, b2] = [bookingDoc(), bookingDoc()];
      await Booking.insertMany([b1, b2]);
      await PayoutLineItem.insertMany([item(b1, "PO-PEI-SAME"), item(b2, "PO-PEI-SAME")]);
      await PartnerPayout.create({ payoutId: "PO-PEI-SAME", partnerUid: P, periodStart: new Date(), periodEnd: new Date(), grossEarningsPaise: 16000, netPayoutPaise: net20000, completedJobsCount: 1, bookingIds: [b1.bookingId], status: "PENDING" });
      await generatePartnerPayouts({ partnerUids: [P, P2] });
      const p = await PartnerPayout.findOne({ payoutId: "PO-PEI-SAME" }).lean();
      expect(p?.bookingIds).toEqual([b1.bookingId, b2.bookingId].sort());
      expect(p?.netPayoutPaise).toBe(2 * net20000);
      expect(await PartnerPayout.countDocuments({ partnerUid: P })).toBe(1);
    });

    it("a straggler claimed after its payout was paid is re-homed, never altering the paid payout", async () => {
      const [b1, b2] = [bookingDoc(), bookingDoc()];
      await Booking.insertMany([b1, b2]);
      await PayoutLineItem.insertMany([item(b1, "PO-PEI-PAID"), item(b2, "PO-PEI-PAID")]);
      await PartnerPayout.create({ payoutId: "PO-PEI-PAID", partnerUid: P, periodStart: new Date(), periodEnd: new Date(), grossEarningsPaise: 16000, netPayoutPaise: net20000, completedJobsCount: 1, bookingIds: [b1.bookingId], status: "PAID", utr: "UTRPEI1", paidAt: new Date() });
      const r = await generatePartnerPayouts({ partnerUids: [P, P2] });
      const paid = await PartnerPayout.findOne({ payoutId: "PO-PEI-PAID" }).lean();
      expect(paid).toMatchObject({ status: "PAID", bookingIds: [b1.bookingId], netPayoutPaise: net20000 });
      const fresh = r.generated.find((x) => x.partnerUid === P);
      expect(fresh?.bookingIds).toEqual([b2.bookingId]);
      expect((await PayoutLineItem.findOne({ bookingId: b2.bookingId }).lean())?.payoutId).toBe(fresh?.payoutId);
    });

    it("respects older payouts without line items and reports legacy double payments", async () => {
      const [b1, b2] = [bookingDoc(), bookingDoc()];
      await Booking.insertMany([b1, b2]);
      const base = { partnerUid: P, periodStart: new Date(), periodEnd: new Date(), grossEarningsPaise: 1, netPayoutPaise: net20000, completedJobsCount: 1, status: "PAID" as const };
      await PartnerPayout.create({ ...base, payoutId: "PO-PEI-LEG-1", bookingIds: [b1.bookingId] });
      await PartnerPayout.create({ ...base, payoutId: "PO-PEI-LEG-2", bookingIds: [b1.bookingId] }); // paid twice (old bug)
      const r = await generatePartnerPayouts({ partnerUids: [P, P2] });
      expect(r.legacyDuplicateBookingIds).toContain(b1.bookingId);
      const created = r.generated.filter((p) => p.partnerUid === P);
      expect(created).toHaveLength(1);
      expect(created[0].bookingIds).toEqual([b2.bookingId]); // b1 is not paid a third time
    });

    it("a booking listed in an older payout is never re-paid, even if reassigned to another worker", async () => {
      const b = bookingDoc({ assignedPartner: { partnerUid: P2 } }); // now assigned to P2
      await Booking.create(b);
      await PartnerPayout.create({ payoutId: "PO-PEI-OLD-P1", partnerUid: P, periodStart: new Date(), periodEnd: new Date(), grossEarningsPaise: 1, netPayoutPaise: net20000, completedJobsCount: 1, bookingIds: [b.bookingId], status: "PAID" });
      const r = await generatePartnerPayouts({ partnerUids: [P2] }); // scoped run that doesn't load P's payouts as legacy
      expect(r.generated.filter((p) => p.partnerUid === P2)).toHaveLength(0);
    });

    it("an invalid booking is skipped and reported, never silently dropped, and does not block other payouts", async () => {
      const good = bookingDoc();
      const bad = bookingDoc({ subtotalPaise: -5000 });
      await Booking.create(good);
      // Legacy/corrupted data written outside Mongoose validation (a negative fare).
      await Booking.collection.insertOne(bad as any);
      const r = await generatePartnerPayouts({ partnerUids: [P, P2] });
      expect(r.invalidBookingIds).toEqual([bad.bookingId]);
      expect(r.generated.find((p) => p.partnerUid === P)?.bookingIds).toEqual([good.bookingId]);
      expect(await PayoutLineItem.countDocuments({ bookingId: bad.bookingId })).toBe(0);
      // Still reported on the next run (not silently forgotten).
      expect((await generatePartnerPayouts({ partnerUids: [P, P2] })).invalidBookingIds).toEqual([bad.bookingId]);
    });

    it("never batches test or waived visits", async () => {
      await Booking.insertMany([bookingDoc({ isTestBooking: true, paymentStatus: "WAIVED" }), bookingDoc({ paymentStatus: "FAILED" })]);
      const r = await generatePartnerPayouts({ partnerUids: [P, P2] });
      expect(r.generated.filter((p) => p.partnerUid === P)).toHaveLength(0);
      expect(await PayoutLineItem.countDocuments({ partnerUid: P })).toBe(0);
    });
  });
});
