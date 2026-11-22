/**
 * TSK-MAX-DAILY-BOOKINGS-001 / CDE-014
 *
 * Verifies server-side enforcement of `maxDailyBookings`:
 *  1. Enforces hard daily limit per specialist on a single date.
 *  2. Day isolation: limits on date D do not affect date D+1.
 *  3. Reschedule exclusion: a booking rescheduling within the same date does not
 *     count against itself.
 *  4. Multi-worker load balancing: routes to another qualified worker when first
 *     worker reaches their daily limit.
 *  5. Concurrent claims race: under concurrent contention, OCC via WorkerDayLedger
 *     ensures strictly exactly one winner when only 1 daily slot remains.
 *  6. Public catalogue/slot availability reflection: findAvailableSlots returns
 *     availableCapacity = 0 when daily limit is reached.
 */
import "dotenv/config";
import { describe, it, expect, beforeAll, beforeEach, afterEach } from "vitest";
import mongoose from "mongoose";
import { randomBytes } from "node:crypto";
import { connectMongo } from "../lib/mongodb.js";
import { Booking } from "../models/Booking.js";
import { PartnerProfile } from "../models/Other.js";
import { WorkerSchedule, WorkerSlotReservation } from "../models/WorkerSlot.js";
import { WorkerDayLedger } from "../models/WorkerDayLedger.js";
import {
  claimSlotReservation,
  findAvailableSlots,
  isPartnerAvailableForWindow,
} from "../services/worker-slots.js";

const AREA = "area-max-daily";
const DATE_1 = "2030-11-25"; // Monday
const DATE_2 = "2030-11-26"; // Tuesday
const W1 = "ptr-maxdaily-1";
const W2 = "ptr-maxdaily-2";

let seq = 0;
function uniqueBookingId(prefix = "ZA-MDB") {
  return `${prefix}-${Date.now()}-${++seq}-${randomBytes(3).toString("hex")}`;
}

async function createWorker(uid: string, area: string, maxDaily: number) {
  await PartnerProfile.create({
    uid,
    fullName: `Worker ${uid}`,
    phone: `+91980000${(++seq).toString().padStart(4, "0")}`,
    verificationStatus: "APPROVED",
    serviceAreaId: area,
    primaryService: "cleaning",
    skills: ["cleaning"],
    isOnline: true,
  });

  await WorkerSchedule.create({
    partnerUid: uid,
    serviceAreaId: area,
    bufferMinutes: 15,
    maxDailyBookings: maxDaily,
    isActive: true,
    weeklySchedule: [0, 1, 2, 3, 4, 5, 6].map((day) => ({
      dayOfWeek: day,
      isWorking: true,
      shifts: [{ start: "08:00", end: "20:00" }],
    })),
  });
}

describe("TSK-MAX-DAILY-BOOKINGS-001 / CDE-014: Server-Side Daily Booking Limit Enforcement", () => {
  beforeAll(async () => {
    await connectMongo();
    expect(mongoose.connection.name).not.toBe("zoassist");
  });

  beforeEach(async () => {
    await Booking.deleteMany({ bookingId: /^ZA-MDB-/ });
    await PartnerProfile.deleteMany({ uid: /^ptr-maxdaily-/ });
    await WorkerSchedule.deleteMany({ partnerUid: /^ptr-maxdaily-/ });
    await WorkerSlotReservation.deleteMany({ partnerUid: /^ptr-maxdaily-/ });
    await WorkerDayLedger.deleteMany({ partnerUid: /^ptr-maxdaily-/ });
  });

  afterEach(async () => {
    await Booking.deleteMany({ bookingId: /^ZA-MDB-/ });
    await PartnerProfile.deleteMany({ uid: /^ptr-maxdaily-/ });
    await WorkerSchedule.deleteMany({ partnerUid: /^ptr-maxdaily-/ });
    await WorkerSlotReservation.deleteMany({ partnerUid: /^ptr-maxdaily-/ });
    await WorkerDayLedger.deleteMany({ partnerUid: /^ptr-maxdaily-/ });
  });

  it("1. enforces hard maxDailyBookings ceiling for a specialist on a single date", async () => {
    await createWorker(W1, AREA, 2);

    // First claim: 09:00 - 10:00 (1 of 2)
    const claim1 = await claimSlotReservation({
      bookingId: uniqueBookingId(),
      serviceAreaId: AREA,
      date: DATE_1,
      windowStart: "09:00",
      windowEnd: "10:00",
    });
    expect(claim1.success).toBe(true);
    expect(claim1.reservation?.partnerUid).toBe(W1);

    // Second claim: 13:00 - 14:00 (2 of 2)
    const claim2 = await claimSlotReservation({
      bookingId: uniqueBookingId(),
      serviceAreaId: AREA,
      date: DATE_1,
      windowStart: "13:00",
      windowEnd: "14:00",
    });
    expect(claim2.success).toBe(true);
    expect(claim2.reservation?.partnerUid).toBe(W1);

    // Third claim: 16:00 - 17:00 (exceeds cap of 2)
    const claim3 = await claimSlotReservation({
      bookingId: uniqueBookingId(),
      serviceAreaId: AREA,
      date: DATE_1,
      windowStart: "16:00",
      windowEnd: "17:00",
    });
    expect(claim3.success).toBe(false);
    expect(claim3.conflict).toBe(true);
    expect(claim3.reason).toBe("SLOT_UNAVAILABLE");
  });

  it("2. daily limits on date D do not exhaust availability on date D+1", async () => {
    await createWorker(W1, AREA, 1);

    // Claim on DATE_1 (1 of 1 for DATE_1)
    const claimDay1 = await claimSlotReservation({
      bookingId: uniqueBookingId(),
      serviceAreaId: AREA,
      date: DATE_1,
      windowStart: "09:00",
      windowEnd: "10:00",
    });
    expect(claimDay1.success).toBe(true);

    // 2nd claim on DATE_1 is blocked
    const claimDay1Second = await claimSlotReservation({
      bookingId: uniqueBookingId(),
      serviceAreaId: AREA,
      date: DATE_1,
      windowStart: "13:00",
      windowEnd: "14:00",
    });
    expect(claimDay1Second.success).toBe(false);

    // Claim on DATE_2 succeeds independently
    const claimDay2 = await claimSlotReservation({
      bookingId: uniqueBookingId(),
      serviceAreaId: AREA,
      date: DATE_2,
      windowStart: "09:00",
      windowEnd: "10:00",
    });
    expect(claimDay2.success).toBe(true);
    expect(claimDay2.reservation?.partnerUid).toBe(W1);
  });

  it("3. excludes booking being rescheduled so it does not count against its own daily cap", async () => {
    await createWorker(W1, AREA, 1);
    const bookingId = uniqueBookingId("ZA-MDB-RESCHED");

    // Initial booking: 09:00 - 10:00
    const initial = await claimSlotReservation({
      bookingId,
      serviceAreaId: AREA,
      date: DATE_1,
      windowStart: "09:00",
      windowEnd: "10:00",
    });
    expect(initial.success).toBe(true);

    // Rescheduling bookingId to 14:00 - 15:00 on the same date with excludeBookingId
    const resched = await claimSlotReservation({
      bookingId,
      serviceAreaId: AREA,
      date: DATE_1,
      windowStart: "14:00",
      windowEnd: "15:00",
      excludeBookingId: bookingId,
      excludeReservationId: initial.reservation?.reservationId,
    });
    expect(resched.success).toBe(true);
    expect(resched.reservation?.partnerUid).toBe(W1);
  });

  it("4. multi-worker load balancing: routes to Worker 2 when Worker 1 reaches daily cap", async () => {
    await createWorker(W1, AREA, 1);
    await createWorker(W2, AREA, 2);

    // First claim: lands on W1 or W2
    const claim1 = await claimSlotReservation({
      bookingId: uniqueBookingId(),
      serviceAreaId: AREA,
      date: DATE_1,
      windowStart: "09:00",
      windowEnd: "10:00",
      preferredPartnerUid: W1,
    });
    expect(claim1.success).toBe(true);
    expect(claim1.reservation?.partnerUid).toBe(W1);

    // Second claim: W1 cap (1) reached, must route to W2
    const claim2 = await claimSlotReservation({
      bookingId: uniqueBookingId(),
      serviceAreaId: AREA,
      date: DATE_1,
      windowStart: "12:00",
      windowEnd: "13:00",
      preferredPartnerUid: W1,
    });
    expect(claim2.success).toBe(true);
    expect(claim2.reservation?.partnerUid).toBe(W2);

    // Third claim: W2 has 1 booking, can take second
    const claim3 = await claimSlotReservation({
      bookingId: uniqueBookingId(),
      serviceAreaId: AREA,
      date: DATE_1,
      windowStart: "15:00",
      windowEnd: "16:00",
    });
    expect(claim3.success).toBe(true);
    expect(claim3.reservation?.partnerUid).toBe(W2);

    // Fourth claim: both W1 (1/1) and W2 (2/2) capped
    const claim4 = await claimSlotReservation({
      bookingId: uniqueBookingId(),
      serviceAreaId: AREA,
      date: DATE_1,
      windowStart: "18:00",
      windowEnd: "19:00",
    });
    expect(claim4.success).toBe(false);
    expect(claim4.conflict).toBe(true);
  });

  it("5. concurrent claims race: linearizable via WorkerDayLedger with strictly 1 winner", async () => {
    await createWorker(W1, AREA, 1);

    // 5 concurrent requests race for 5 different windows on the same date for W1
    const windows = [
      { start: "08:00", end: "09:00" },
      { start: "10:00", end: "11:00" },
      { start: "12:00", end: "13:00" },
      { start: "14:00", end: "15:00" },
      { start: "16:00", end: "17:00" },
    ];

    const results = await Promise.all(
      windows.map((w, idx) =>
        claimSlotReservation({
          bookingId: uniqueBookingId(`ZA-MDB-RACE-${idx}`),
          serviceAreaId: AREA,
          date: DATE_1,
          windowStart: w.start,
          windowEnd: w.end,
        }),
      ),
    );

    const successes = results.filter((r) => r.success);
    const failures = results.filter((r) => !r.success);

    // Exactly 1 winner can commit
    expect(successes.length).toBe(1);
    expect(failures.length).toBe(4);

    // Exactly 1 HELD reservation exists in database
    const totalHolds = await WorkerSlotReservation.countDocuments({
      partnerUid: W1,
      date: DATE_1,
      status: "HELD",
    });
    expect(totalHolds).toBe(1);
  });

  it("6. public slot availability reflects 0 capacity when all specialists reach daily cap", async () => {
    await createWorker(W1, AREA, 1);

    // Initially available
    const initialSlots = await findAvailableSlots({ serviceAreaId: AREA, date: DATE_1 });
    const slot09 = initialSlots.find((s) => s.windowStart === "09:00");
    expect(slot09?.availableCapacity).toBe(1);

    // Consume the single daily capacity
    const claim = await claimSlotReservation({
      bookingId: uniqueBookingId(),
      serviceAreaId: AREA,
      date: DATE_1,
      windowStart: "09:00",
      windowEnd: "11:00",
    });
    expect(claim.success).toBe(true);

    // findAvailableSlots for all windows on DATE_1 must now show 0 availableCapacity
    const updatedSlots = await findAvailableSlots({ serviceAreaId: AREA, date: DATE_1 });
    for (const slot of updatedSlots) {
      expect(slot.availableCapacity).toBe(0);
    }
  });
});
