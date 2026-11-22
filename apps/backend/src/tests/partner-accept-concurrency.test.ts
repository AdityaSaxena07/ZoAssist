/**
 * TSK-MARKETPLACE-RELIABILITY-UX-002 (Stage 47) · P0: concurrent offer acceptance.
 *
 * Defect: with two live offers on one booking, both workers could LOSE. The real lock is the
 * partial unique index `uniq_active_booking_assignment` (one ACCEPTED+ assignment per booking).
 * The worker whose claim landed first was then refused by a second guard that required the
 * booking's `assignedPartner` (the last-offered candidate) to be that worker. Meanwhile the
 * other worker had already received "already accepted" from the index. Result: no winner, a
 * PARTNER_ASSIGNED booking naming a worker who does not hold it.
 *
 * Invariants proven here, with forced interleavings and a stress loop:
 *  - exactly one eligible worker wins; every other gets a clear 409;
 *  - the booking names the winner; the winner is BUSY with activeAssignment set;
 *  - losers' offers are closed (never left OFFERED) and losers are not BUSY;
 *  - a cancelled booking yields no winner and no stuck worker.
 */
import "dotenv/config";
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { connectMongo } from "../lib/mongodb.js";
import { Booking } from "../models/Booking.js";
import { Assignment } from "../models/Assignment.js";
import { PartnerProfile } from "../models/Other.js";

const app = createApp();
const WORKERS = ["ptr-pac-1", "ptr-pac-2", "ptr-pac-3", "ptr-pac-4", "ptr-pac-5", "ptr-pac-6"];
const [A, B] = WORKERS as [string, string];
const auth = (uid: string) => `Bearer ${signSessionToken({ uid, role: "PARTNER", phone: "+919800000501" } as any)}`;
const accept = (id: string, uid: string) => request(app).post(`/v1/partner/jobs/${id}/accept`).set("Authorization", auth(uid));

let seq = 0;
async function booking(over: Record<string, unknown> = {}) {
  seq += 1;
  const bookingId = `PAC-${Date.now().toString(36)}-${seq}`;
  await Booking.create({
    bookingId, quoteId: `q-${bookingId}`, customerUid: "usr-pac-1", serviceAreaId: "greater-noida",
    items: [{ serviceId: "cleaning", serviceName: "Deep Cleaning", taskOptionId: "o", taskOptionName: "1 BHK", qty: 1, unitPaise: 30000, totalPaise: 30000 }],
    address: { label: "Home", flatOrHouse: "PAC-1", locality: "Sector 62", city: "Greater Noida", state: "UP", pinCode: "201309", latitude: 28.47, longitude: 77.5 },
    location: { type: "Point", coordinates: [77.5, 28.47] },
    scheduledDate: "2026-11-29", scheduledWindowStart: "10:00", scheduledWindowEnd: "11:00", availabilitySlotId: "slot-pac",
    subtotalPaise: 30000, serviceFeePaise: 0, discountPaise: 0, totalPaise: 30000,
    status: "PARTNER_ASSIGNED", paymentStatus: "PAID", amountPaidPaise: 30000,
    // Dispatch writes the LAST offered candidate here.
    assignedPartner: { partnerUid: A, name: "PAC A", phone: "+919800000501" },
    ...over,
  });
  return bookingId;
}
async function offer(bookingId: string, partnerUid: string) {
  await (Assignment as any).create({
    assignmentId: `ASG-${bookingId}-${partnerUid}`, bookingId, partnerUid, status: "OFFERED",
    offeredAt: new Date(), assignmentExpiresAt: new Date(Date.now() + 45000),
  });
}

async function expectSingleWinner(bookingId: string, contenders: string[], results: { uid: string; status: number; code?: string }[]) {
  const winners = results.filter((r) => r.status === 200);
  expect(winners).toHaveLength(1);
  const winner = winners[0]!.uid;
  for (const r of results.filter((x) => x.uid !== winner)) {
    expect(r.status).toBe(409);
    expect(r.code).toBe("OFFER_TAKEN");
  }
  const b = (await Booking.findOne({ bookingId }).lean()) as any;
  expect(b.status).toBe("PARTNER_ASSIGNED");
  expect(b.assignedPartner.partnerUid).toBe(winner);
  const asgs = await Assignment.find({ bookingId }).lean();
  expect(asgs.filter((a) => a.status === "ACCEPTED").map((a) => a.partnerUid)).toEqual([winner]);
  expect(asgs.filter((a) => a.status === "OFFERED")).toHaveLength(0); // losers' offers are closed
  const profiles = await PartnerProfile.find({ uid: { $in: contenders } }).lean();
  for (const p of profiles) {
    if (p.uid === winner) expect(p).toMatchObject({ dutyState: "BUSY", activeAssignment: `ASG-${bookingId}-${winner}` });
    else expect((p as any).dutyState).not.toBe("BUSY");
  }
  return winner;
}

describe("Stage 47 · P0 concurrent offer acceptance", () => {
  beforeAll(async () => {
    await connectMongo();
    expect(mongoose.connection.name).not.toBe("zoassist");
  });
  afterAll(async () => {
    await Booking.deleteMany({ bookingId: /^PAC-/ });
    await Assignment.deleteMany({ bookingId: /^PAC-/ });
    await PartnerProfile.deleteMany({ uid: /^ptr-pac-/ });
  });
  beforeEach(async () => {
    await Booking.deleteMany({ bookingId: /^PAC-/ });
    await Assignment.deleteMany({ bookingId: /^PAC-/ });
    await PartnerProfile.deleteMany({ uid: /^ptr-pac-/ });
    for (const uid of WORKERS) {
      await PartnerProfile.create({ uid, fullName: `PAC ${uid}`, phone: "+919800000501", primaryService: "cleaning", verificationStatus: "APPROVED", isOnline: true, dutyState: "AVAILABLE", zones: ["greater-noida"] });
    }
  });

  /**
   * Forces the exact losing interleaving: B claims the index slot, then pauses before its booking
   * step; A tries while B holds the slot; then B resumes.
   */
  async function forcedInterleaving(bookingOver: Record<string, unknown>) {
    const id = await booking(bookingOver);
    await offer(id, A);
    await offer(id, B);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const original = Booking.findOneAndUpdate.bind(Booking);
    // Gate only THIS booking's first booking step (a stray call from earlier async work must not consume it).
    let gated = false;
    const spy = vi.spyOn(Booking, "findOneAndUpdate").mockImplementation(((...args: any[]) => {
      const q = (original as any)(...args);
      if (gated || JSON.stringify(args[0] ?? {}).indexOf(id) === -1) return q;
      gated = true;
      return { lean: async () => { await gate; return q.lean(); }, then: (ok: any, ko: any) => gate.then(() => q).then(ok, ko) } as any;
    }) as any);
    try {
      const pB = accept(id, B).then((r) => r);
      // Wait until B holds the slot (its assignment is ACCEPTED) while its booking step is paused.
      for (let i = 0; i < 500 && !(await Assignment.exists({ bookingId: id, partnerUid: B, status: "ACCEPTED" })); i++) {
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(await Assignment.exists({ bookingId: id, partnerUid: B, status: "ACCEPTED" })).toBeTruthy();
      const rA = await accept(id, A);
      release();
      const rB = await pB;
      return {
        id,
        results: [
          { uid: A, status: rA.status, code: rA.body.code },
          { uid: B, status: rB.status, code: rB.body.code },
        ],
      };
    } finally {
      release();
      spy.mockRestore();
    }
  }

  it("forced race: the first claimant wins even when the booking names the other offered worker", async () => {
    const { id, results } = await forcedInterleaving({});
    const winner = await expectSingleWinner(id, [A, B], results);
    expect(winner).toBe(B);
  });

  it("forced race with no named candidate on the booking", async () => {
    const { id, results } = await forcedInterleaving({ status: "CONFIRMED", assignedPartner: { partnerUid: null } });
    expect(await expectSingleWinner(id, [A, B], results)).toBe(B);
  });

  it("stress: 6 workers accept at once, 15 rounds, exactly one winner every time", async () => {
    for (let round = 0; round < 15; round++) {
      // Finish the previous round's job so every worker is genuinely free (one active job per worker).
      await Assignment.updateMany({ bookingId: /^PAC-/, status: "ACCEPTED" }, { $set: { status: "COMPLETED" } });
      await PartnerProfile.updateMany({ uid: /^ptr-pac-/ }, { $set: { dutyState: "AVAILABLE", activeAssignment: null } });
      const id = await booking({ assignedPartner: { partnerUid: WORKERS[round % WORKERS.length] } });
      for (const w of WORKERS) await offer(id, w);
      const res = await Promise.all(WORKERS.map((w) => accept(id, w).then((r) => ({ uid: w, status: r.status, code: r.body.code }))));
      await expectSingleWinner(id, WORKERS, res);
    }
  });

  it("a losing worker retrying later gets a clear conflict and does not re-open its offer", async () => {
    const id = await booking();
    await offer(id, A);
    await offer(id, B);
    expect((await accept(id, B)).status).toBe(200);
    const again = await accept(id, A);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe("OFFER_TAKEN");
    expect((await Assignment.findOne({ bookingId: id, partnerUid: A }).lean())?.status).not.toBe("OFFERED");
    expect((await Booking.findOne({ bookingId: id }).lean() as any).assignedPartner.partnerUid).toBe(B);
  });

  it("a cancelled booking yields no winner and leaves no worker stuck", async () => {
    const id = await booking({ status: "CANCELLED" });
    for (const w of [A, B]) await offer(id, w);
    const res = await Promise.all([A, B].map((w) => accept(id, w)));
    expect(res.filter((r) => r.status === 200)).toHaveLength(0);
    expect(await Assignment.countDocuments({ bookingId: id, status: "ACCEPTED" })).toBe(0);
    const busy = await PartnerProfile.countDocuments({ uid: { $in: [A, B] }, dutyState: "BUSY" });
    expect(busy).toBe(0);
  });
});
