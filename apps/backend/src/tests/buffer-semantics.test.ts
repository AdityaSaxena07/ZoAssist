/**
 * CDE-008 · Characterisation of the worker buffer (NO behaviour change; owner decision 2026-11-22).
 * These tests pin down what the system does today so a future policy change is deliberate and visible.
 * Findings and the recommendation: docs/engineering/deep-engineering/CDE-008-buffer-semantics.md
 */
import "dotenv/config";
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import mongoose from "mongoose";
import { connectMongo } from "../lib/mongodb.js";
import { Booking } from "../models/Booking.js";
import { PartnerProfile } from "../models/Other.js";
import { ServiceArea } from "../models/ServiceArea.js";
import { WorkerSchedule, WorkerSlotReservation } from "../models/WorkerSlot.js";
import {
  claimSlotReservation,
  findAvailableSlots,
  getWorkerSchedule,
  isPartnerAvailableForWindow,
  timeStringToMinutes as m,
} from "../services/worker-slots.js";
import { checkPartnerAvailability } from "../routes/bookings.js";

const AREA = "buffer-sem-area";
const DATE = "2030-11-27"; // a future Wednesday
const W = "ptr-bufsem-1";
let n = 0;
const claim = (start: string, end: string) =>
  claimSlotReservation({ bookingId: `ZA-BUFSEM-${++n}`, serviceAreaId: AREA, date: DATE, windowStart: start, windowEnd: end });

async function assignedBooking(start: string, end: string) {
  const bookingId = `ZA-BUFSEM-B${++n}`;
  await Booking.create({
    bookingId, quoteId: `q-${bookingId}`, customerUid: "usr-bufsem", serviceAreaId: AREA,
    items: [{ serviceId: "cleaning", serviceName: "Cleaning", taskOptionId: "o", taskOptionName: "o", qty: 1, unitPaise: 100, totalPaise: 100 }],
    address: { label: "Home", flatOrHouse: "1", locality: "A", city: "C", state: "S", pinCode: "201310", latitude: 28.47, longitude: 77.5 },
    location: { type: "Point", coordinates: [77.5, 28.47] },
    scheduledDate: DATE, scheduledWindowStart: start, scheduledWindowEnd: end, availabilitySlotId: "slot-bufsem",
    subtotalPaise: 100, serviceFeePaise: 0, totalPaise: 100, status: "PARTNER_ASSIGNED", paymentStatus: "PAID",
    assignedPartner: { partnerUid: W, name: "B", phone: "+919800000881" },
  });
  return bookingId;
}

async function setWorker(fields: { bufferMinutes?: number; maxDailyBookings?: number }) {
  await WorkerSchedule.updateOne({ partnerUid: W }, { $set: fields });
}

describe("CDE-008 · buffer semantics as implemented today", () => {
  beforeAll(async () => {
    await connectMongo();
    expect(mongoose.connection.name).not.toBe("zoassist");
  });
  const clean = async () => {
    await Booking.deleteMany({ bookingId: /^ZA-BUFSEM-/ });
    await PartnerProfile.deleteMany({ uid: /^ptr-bufsem-/ });
    await WorkerSchedule.deleteMany({ partnerUid: /^ptr-bufsem-/ });
    await WorkerSlotReservation.deleteMany({ serviceAreaId: AREA });
    await ServiceArea.deleteMany({ cityId: AREA });
  };
  beforeEach(async () => {
    await clean();
    await ServiceArea.create({ cityId: AREA, displayName: "Buffer", state: "UP", region: "NCR", isActive: true, isPaused: false, boundingBox: { swLat: 28, swLng: 77, neLat: 29, neLng: 78 }, serviceIds: ["cleaning"] });
    await PartnerProfile.create({ uid: W, fullName: "Buffer Worker", phone: "+919800000881", primaryService: "cleaning", verificationStatus: "APPROVED", serviceAreaId: AREA, zones: [AREA] });
    await getWorkerSchedule(W); // default: buffer 15, maxDailyBookings 6, Mon–Sat 09:00–19:00
  });
  afterAll(clean);

  it("S1. between two holds the required gap is the SUM of both buffers (15 + 15 = 30 min)", async () => {
    expect((await claim("09:00", "11:00")).success).toBe(true);
    expect((await claim("11:29", "12:29")).success).toBe(false); // 29 min gap
    expect((await claim("11:30", "12:30")).success).toBe(true); // 30 min gap
  });

  it("S2. each hold keeps the buffer it was created with; the new window adds the worker's current one", async () => {
    expect((await claim("09:00", "11:00")).success).toBe(true); // stored buffer 15
    await setWorker({ bufferMinutes: 0 });
    expect((await claim("11:14", "12:00")).success).toBe(false);
    expect((await claim("11:15", "12:00")).success).toBe(true); // 15 (stored) + 0 (current)
  });

  it("S3. against an assigned booking without a hold, the gap is 2 × the worker's buffer", async () => {
    await assignedBooking("09:00", "11:00");
    const sched = await getWorkerSchedule(W);
    expect((await isPartnerAvailableForWindow(W, sched, DATE, m("11:29"), m("12:29"), 15)).available).toBe(false);
    expect((await isPartnerAvailableForWindow(W, sched, DATE, m("11:30"), m("12:30"), 15)).available).toBe(true);
  });

  it("S4. on the standard 2-hour grid, adjacent slots exclude each other under ANY positive buffer (single or double)", async () => {
    expect((await claim("09:00", "11:00")).success).toBe(true);
    let grid = await findAvailableSlots({ serviceAreaId: AREA, date: DATE });
    expect(grid.find((s) => s.windowStart === "11:00")!.availableCapacity).toBe(0);
    expect(grid.find((s) => s.windowStart === "13:00")!.availableCapacity).toBe(1);
    // Even a 1-minute buffer still excludes the adjacent slot: the double counting is not what blocks it.
    await WorkerSlotReservation.deleteMany({ serviceAreaId: AREA });
    await setWorker({ bufferMinutes: 1 });
    expect((await claim("09:00", "11:00")).success).toBe(true);
    grid = await findAvailableSlots({ serviceAreaId: AREA, date: DATE });
    expect(grid.find((s) => s.windowStart === "11:00")!.availableCapacity).toBe(0);
    // Only with no buffer at all can one worker take back-to-back grid slots.
    await WorkerSlotReservation.deleteMany({ serviceAreaId: AREA });
    await setWorker({ bufferMinutes: 0 });
    expect((await claim("09:00", "11:00")).success).toBe(true);
    expect((await claim("11:00", "13:00")).success).toBe(true);
  });

  it("S5. with the seeded 3-hour catalogue windows (09–12, 12–15, 15–18) one worker can serve at most 2 of 3", async () => {
    expect((await claim("09:00", "12:00")).success).toBe(true);
    expect((await claim("12:00", "15:00")).success).toBe(false);
    expect((await claim("15:00", "18:00")).success).toBe(true);
  });

  it("S6. the extension check uses a SINGLE 15-min gap against assigned bookings only; the engine requires 30", async () => {
    const a = await assignedBooking("09:00", "11:00");
    await assignedBooking("11:30", "13:30");
    // Extension rule: extending A to 11:15 is allowed (11:15 + 15 = 11:30, not later than B's start).
    expect((await checkPartnerAvailability(W, a, DATE, "11:15")).available).toBe(true);
    // The engine's rule for the same pair (A ending 11:15, then 11:30): conflict, needs 2 × 15.
    await Booking.updateOne({ bookingId: a }, { $set: { scheduledWindowEnd: "11:15" } });
    const sched = await getWorkerSchedule(W);
    expect((await isPartnerAvailableForWindow(W, sched, DATE, m("11:30"), m("13:30"), 15, undefined, "ZA-BUFSEM-none")).available).toBe(false);
  });

  it("S7. the extension check detects the worker's holds and rejects overrunning not-yet-assigned bookings", async () => {
    const a = await assignedBooking("09:00", "11:00");
    expect((await claim("11:30", "13:30")).success).toBe(true); // next job held for this worker, not assigned yet
    expect((await checkPartnerAvailability(W, a, DATE, "12:00")).available).toBe(false); // correctly rejects overrun of held 11:30 job
  });

  it("S8. maxDailyBookings is enforced server-side as a hard capacity cap", async () => {
    await setWorker({ maxDailyBookings: 1, bufferMinutes: 15 });
    expect((await claim("09:00", "10:00")).success).toBe(true);
    const second = await claim("13:00", "14:00");
    expect(second.success).toBe(false);
    expect(second.conflict).toBe(true);
  });
});
