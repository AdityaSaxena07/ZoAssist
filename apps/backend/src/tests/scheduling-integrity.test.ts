/**
 * CDE-002 · Scheduling & capacity engine integrity (red on 1a50b4c).
 *  1. Same-day cutoff used the SERVER's local clock: on a UTC host, already-passed IST slots were offered.
 *  2. The in-flight booking conflict check used findOne: a worker's second active booking that day was ignored.
 *  3. Rescheduling a booking tested availability against its OWN reservation/booking: same-worker moves failed.
 *  4. An unknown service area silently fell back to another area's workers and slots.
 *  5. Slot search was N+1 (≈2 queries per candidate per start time).
 * Plus a 10-way concurrent claim on one worker/window: exactly one reservation.
 * The "buffer before AND after each booking" semantics are intentionally unchanged.
 */
import "dotenv/config";
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { connectMongo } from "../lib/mongodb.js";
import { Booking } from "../models/Booking.js";
import { PartnerProfile } from "../models/Other.js";
import { ServiceArea } from "../models/ServiceArea.js";
import { WorkerSchedule, WorkerSlotReservation } from "../models/WorkerSlot.js";
import {
  claimSlotReservation,
  confirmSlotReservation,
  findAvailableSlots,
  isPartnerAvailableForWindow,
  getWorkerSchedule,
  rescheduleSlotReservation,
} from "../services/worker-slots.js";

const app = createApp();
const AREA = "sched-integrity-area";
const DATE = "2030-11-27"; // a future Wednesday: never "today", so same-day cutoffs cannot make the suite date-dependent
const W1 = "ptr-sched-1";
let seq = 0;

async function partner(uid: string) {
  await PartnerProfile.create({ uid, fullName: `Sched ${uid}`, phone: "+919800000801", primaryService: "cleaning", verificationStatus: "APPROVED", serviceAreaId: AREA, zones: [AREA] });
}
async function activeBooking(partnerUid: string, start: string, end: string, over: Record<string, unknown> = {}) {
  seq += 1;
  const bookingId = `ZA-SCHED-${Date.now().toString(36)}-${seq}`;
  await Booking.create({
    bookingId, quoteId: `q-${bookingId}`, customerUid: "usr-sched", serviceAreaId: AREA,
    items: [{ serviceId: "cleaning", serviceName: "Cleaning", taskOptionId: "o", taskOptionName: "o", qty: 1, unitPaise: 100, totalPaise: 100 }],
    address: { label: "Home", flatOrHouse: "1", locality: "A", city: "C", state: "S", pinCode: "201310", latitude: 28.47, longitude: 77.5 },
    location: { type: "Point", coordinates: [77.5, 28.47] },
    scheduledDate: DATE, scheduledWindowStart: start, scheduledWindowEnd: end, availabilitySlotId: "slot-sched",
    subtotalPaise: 100, serviceFeePaise: 0, totalPaise: 100, status: "PARTNER_ASSIGNED", paymentStatus: "PAID",
    assignedPartner: { partnerUid, name: "S", phone: "+919800000801" }, ...over,
  });
  return bookingId;
}

describe("CDE-002 · scheduling & capacity integrity", () => {
  const origTZ = process.env["TZ"];
  beforeAll(async () => {
    await connectMongo();
    expect(mongoose.connection.name).not.toBe("zoassist");
  });
  const clean = async () => {
    await Booking.deleteMany({ bookingId: /^ZA-SCHED-/ });
    await PartnerProfile.deleteMany({ uid: /^ptr-sched-/ });
    await WorkerSchedule.deleteMany({ partnerUid: /^ptr-sched-/ });
    await WorkerSlotReservation.deleteMany({ serviceAreaId: AREA });
    await ServiceArea.deleteMany({ cityId: AREA });
  };
  beforeEach(async () => {
    await clean();
    await ServiceArea.create({ cityId: AREA, displayName: "Sched Area", state: "UP", region: "NCR", isActive: true, isPaused: false, boundingBox: { swLat: 28, swLng: 77, neLat: 29, neLng: 78 }, serviceIds: ["cleaning"] });
  });
  afterEach(() => {
    vi.useRealTimers();
    if (origTZ === undefined) delete process.env["TZ"];
    else process.env["TZ"] = origTZ;
  });
  afterAll(clean);

  it("1. the same-day cutoff uses India time even on a UTC server", async () => {
    await partner(W1);
    process.env["TZ"] = "UTC";
    vi.useFakeTimers({ now: new Date("2030-11-27T08:30:00Z"), toFake: ["Date"] }); // 14:00 IST, 08:30 UTC
    const slots = await findAvailableSlots({ serviceAreaId: AREA, date: DATE });
    const starts = slots.map((s) => s.windowStart);
    expect(starts).not.toContain("09:00");
    expect(starts).not.toContain("11:00");
    expect(starts).not.toContain("13:00"); // 13:00 IST is already over
    expect(starts).toContain("15:00");
  });

  it("2. every active booking of the worker that day is checked, not just one", async () => {
    await partner(W1);
    await activeBooking(W1, "09:00", "11:00");
    await activeBooking(W1, "15:00", "17:00");
    const schedule = await getWorkerSchedule(W1);
    const r = await isPartnerAvailableForWindow(W1, schedule, DATE, 15 * 60, 17 * 60, 15);
    expect(r.available).toBe(false);
  });

  it("3. rescheduling within the same worker's day does not conflict with its own reservation", async () => {
    await partner(W1);
    const bookingId = await activeBooking(W1, "09:00", "11:00", { status: "CONFIRMED", assignedPartner: { partnerUid: null } });
    const claim = await claimSlotReservation({ bookingId, serviceAreaId: AREA, date: DATE, windowStart: "09:00", durationMinutes: 120 });
    expect(claim.success).toBe(true);
    await confirmSlotReservation(claim.reservation.reservationId);
    const moved = await rescheduleSlotReservation(bookingId, DATE, "10:00", 120, AREA); // overlaps its own old window
    expect(moved.success).toBe(true);
    expect(moved.reservation.partnerUid).toBe(W1);
    const live = await WorkerSlotReservation.find({ bookingId, status: { $in: ["HELD", "CONFIRMED"] } }).lean();
    expect(live).toHaveLength(1);
    expect(live[0]!.windowStart).toBe("10:00");
  });

  it("4. an unknown service area returns no slots instead of another area's", async () => {
    const r = await request(app).get(`/v1/availability/worker-slots?serviceAreaId=no-such-area-xyz&date=${DATE}`);
    expect(r.status).toBe(200);
    expect(r.body.data).toEqual([]);
    expect(r.body.reason).toBe("SERVICE_AREA_NOT_FOUND");
  });

  it("5. slot search does a constant number of reservation/booking queries, not one per worker", async () => {
    for (let i = 0; i < 12; i++) await partner(`ptr-sched-n${i}`);
    const resSpy = vi.spyOn(WorkerSlotReservation, "findOne");
    const resFind = vi.spyOn(WorkerSlotReservation, "find");
    const bkSpy = vi.spyOn(Booking, "findOne");
    const bkFind = vi.spyOn(Booking, "find");
    try {
      const slots = await findAvailableSlots({ serviceAreaId: AREA, date: DATE });
      expect(slots[0]!.capacity).toBe(12);
      const calls = resSpy.mock.calls.length + resFind.mock.calls.length + bkSpy.mock.calls.length + bkFind.mock.calls.length;
      expect(calls).toBeLessThanOrEqual(4);
    } finally {
      resSpy.mockRestore(); resFind.mockRestore(); bkSpy.mockRestore(); bkFind.mockRestore();
    }
  });

  it("6. ten concurrent claims for one worker's window produce exactly one live reservation", async () => {
    await partner(W1);
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) =>
      claimSlotReservation({ bookingId: `ZA-SCHED-RACE-${i}`, serviceAreaId: AREA, date: DATE, windowStart: "13:00", durationMinutes: 120 })));
    expect(results.filter((r) => r.success)).toHaveLength(1);
    const live = await WorkerSlotReservation.countDocuments({ partnerUid: W1, date: DATE, status: { $in: ["HELD", "CONFIRMED"] } });
    expect(live).toBe(1);
  });

  it("7. two backend instances with skewed clocks cannot both claim the same worker window", async () => {
    await partner(W1);
    // Instance A's clock is 5 s behind. Its insert is delayed until instance B has fully claimed.
    // The old guard ranked holds by the CLIENT-side createdAt, so A saw B as "later" and both won.
    const originalCreate = WorkerSlotReservation.create.bind(WorkerSlotReservation);
    let calls = 0;
    let markAReachedInsert!: () => void;
    let releaseA!: () => void;
    const aReachedInsert = new Promise<void>((r) => { markAReachedInsert = r; });
    const aMayInsert = new Promise<void>((r) => { releaseA = r; });
    const spy = vi.spyOn(WorkerSlotReservation, "create").mockImplementation((async (doc: any) => {
      calls += 1;
      if (calls === 1) {
        markAReachedInsert();
        await aMayInsert;
        return originalCreate({ ...doc, createdAt: new Date(Date.now() - 5000) });
      }
      return originalCreate(doc);
    }) as any);
    try {
      const a = claimSlotReservation({ bookingId: "ZA-SCHED-SKEW-A", serviceAreaId: AREA, date: DATE, windowStart: "15:00", durationMinutes: 120 });
      await aReachedInsert;
      const b = await claimSlotReservation({ bookingId: "ZA-SCHED-SKEW-B", serviceAreaId: AREA, date: DATE, windowStart: "15:00", durationMinutes: 120 });
      expect(b.success).toBe(true);
      releaseA();
      const aResult = await a;
      expect(aResult.success).toBe(false);
    } finally {
      spy.mockRestore();
    }
    const live = await WorkerSlotReservation.find({ partnerUid: W1, date: DATE, status: { $in: ["HELD", "CONFIRMED"] } }).lean();
    expect(live.map((r) => r.bookingId)).toEqual(["ZA-SCHED-SKEW-B"]);
  });

  it("7b. stress: 3 rounds × 16 concurrent mixed-window claims never leave two overlapping holds on one worker", async () => {
    await partner(W1);
    const starts = ["09:00", "09:30", "10:00", "11:00", "11:30", "12:00", "13:00", "13:45", "14:00", "15:00", "15:15", "16:00", "16:30", "17:00", "17:00", "09:00"];
    for (let round = 0; round < 3; round++) {
      await WorkerSlotReservation.deleteMany({ serviceAreaId: AREA });
      const results = await Promise.all(starts.map((s, i) =>
        claimSlotReservation({ bookingId: `ZA-SCHED-STRESS-${round}-${i}`, serviceAreaId: AREA, date: DATE, windowStart: s, durationMinutes: 60 })));
      const live = await WorkerSlotReservation.find({ partnerUid: W1, date: DATE, status: { $in: ["HELD", "CONFIRMED"] } }).lean();
      expect(live.length).toBe(results.filter((r) => r.success).length);
      expect(live.length).toBeGreaterThanOrEqual(3);
      for (let i = 0; i < live.length; i++) {
        for (let j = i + 1; j < live.length; j++) {
          const a = live[i]!, b = live[j]!;
          const overlap = a.bufferStartMinutes < b.bufferEndMinutes && a.bufferEndMinutes > b.bufferStartMinutes;
          expect(overlap, `${a.windowStart} vs ${b.windowStart}`).toBe(false);
        }
      }
    }
  });

  it("8. the public slot endpoint does not expose worker identities", async () => {
    await partner(W1);
    const r = await request(app).get(`/v1/availability/worker-slots?serviceAreaId=${AREA}&date=${DATE}`);
    expect(r.status).toBe(200);
    expect(r.body.data.length).toBeGreaterThan(0);
    expect(JSON.stringify(r.body)).not.toContain(W1);
    expect(r.body.data[0]).toEqual(expect.objectContaining({ windowStart: "09:00", availableCapacity: 1 }));
  });

  it("keeps the intended 'buffer before and after each booking' gap", async () => {
    await partner(W1);
    const a = await claimSlotReservation({ bookingId: "ZA-SCHED-GAP-A", serviceAreaId: AREA, date: DATE, windowStart: "09:00", durationMinutes: 120 });
    expect(a.success).toBe(true);
    const tooClose = await claimSlotReservation({ bookingId: "ZA-SCHED-GAP-B", serviceAreaId: AREA, date: DATE, windowStart: "11:15", durationMinutes: 60 });
    expect(tooClose.success).toBe(false);
    const ok = await claimSlotReservation({ bookingId: "ZA-SCHED-GAP-C", serviceAreaId: AREA, date: DATE, windowStart: "11:30", durationMinutes: 60 });
    expect(ok.success).toBe(true);
  });
});
