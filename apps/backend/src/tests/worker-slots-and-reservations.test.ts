import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { connectMongo } from "../lib/mongodb.js";
import { WorkerSchedule, WorkerSlotReservation } from "../models/WorkerSlot.js";
import { PartnerProfile } from "../models/Other.js";
import {
  timeStringToMinutes,
  minutesToTimeString,
  getWorkingShiftsForDate,
  isPartnerAvailableForWindow,
  claimSlotReservation,
  confirmSlotReservation,
  releaseSlotReservation,
  rescheduleSlotReservation,
  sweepExpiredHeldSlots,
  findAvailableSlots,
  updateWorkerSchedule,
} from "../services/worker-slots.js";

describe("TSK-WORKER-SLOTS-001: Scheduled Worker Availability & Conflict-Free Slot Reservations", () => {
  const TEST_PARTNER_1 = "ptr-slot-test-1";
  const TEST_PARTNER_2 = "ptr-slot-test-2";
  const SERVICE_AREA = "greater-noida";

  beforeAll(async () => {
    await connectMongo();
  });

  afterAll(async () => {
    await WorkerSchedule.deleteMany({ partnerUid: { $in: [TEST_PARTNER_1, TEST_PARTNER_2] } });
    await WorkerSlotReservation.deleteMany({ partnerUid: { $in: [TEST_PARTNER_1, TEST_PARTNER_2] } });
    await PartnerProfile.deleteMany({ uid: { $in: [TEST_PARTNER_1, TEST_PARTNER_2] } });
  });

  beforeEach(async () => {
    await WorkerSchedule.deleteMany({ partnerUid: { $in: [TEST_PARTNER_1, TEST_PARTNER_2] } });
    await WorkerSlotReservation.deleteMany({ partnerUid: { $in: [TEST_PARTNER_1, TEST_PARTNER_2] } });
    await PartnerProfile.deleteMany({ uid: { $in: [TEST_PARTNER_1, TEST_PARTNER_2] } });

    // Seed test specialist 1 (Standard Mon-Sat schedule)
    await PartnerProfile.create({
      uid: TEST_PARTNER_1,
      fullName: "Slot Specialist 1",
      phone: "+919876543301",
      primaryService: "general-housekeeping",
      skills: ["general-housekeeping"],
      verificationStatus: "APPROVED",
      isOnline: true,
      dutyState: "AVAILABLE",
    });

    await WorkerSchedule.create({
      partnerUid: TEST_PARTNER_1,
      serviceAreaId: SERVICE_AREA,
      weeklySchedule: [
        { dayOfWeek: 0, isWorking: false, shifts: [] }, // Sunday Off
        { dayOfWeek: 1, isWorking: true, shifts: [{ start: "09:00", end: "19:00" }] }, // Mon
        { dayOfWeek: 2, isWorking: true, shifts: [{ start: "09:00", end: "19:00" }] }, // Tue
        { dayOfWeek: 3, isWorking: true, shifts: [{ start: "09:00", end: "19:00" }] }, // Wed
        { dayOfWeek: 4, isWorking: true, shifts: [{ start: "09:00", end: "19:00" }] }, // Thu
        { dayOfWeek: 5, isWorking: true, shifts: [{ start: "09:00", end: "19:00" }] }, // Fri
        { dayOfWeek: 6, isWorking: true, shifts: [{ start: "09:00", end: "19:00" }] }, // Sat
      ],
      dateOverrides: [],
      bufferMinutes: 15,
      maxDailyBookings: 6,
      isActive: true,
    });

    // Seed test specialist 2
    await PartnerProfile.create({
      uid: TEST_PARTNER_2,
      fullName: "Slot Specialist 2",
      phone: "+919876543302",
      primaryService: "general-housekeeping",
      skills: ["general-housekeeping"],
      verificationStatus: "APPROVED",
      isOnline: true,
      dutyState: "AVAILABLE",
    });

    await WorkerSchedule.create({
      partnerUid: TEST_PARTNER_2,
      serviceAreaId: SERVICE_AREA,
      weeklySchedule: [
        { dayOfWeek: 0, isWorking: false, shifts: [] },
        { dayOfWeek: 1, isWorking: true, shifts: [{ start: "09:00", end: "19:00" }] },
        { dayOfWeek: 2, isWorking: true, shifts: [{ start: "09:00", end: "19:00" }] },
        { dayOfWeek: 3, isWorking: true, shifts: [{ start: "09:00", end: "19:00" }] },
        { dayOfWeek: 4, isWorking: true, shifts: [{ start: "09:00", end: "19:00" }] },
        { dayOfWeek: 5, isWorking: true, shifts: [{ start: "09:00", end: "19:00" }] },
        { dayOfWeek: 6, isWorking: true, shifts: [{ start: "09:00", end: "19:00" }] },
      ],
      dateOverrides: [],
      bufferMinutes: 15,
      maxDailyBookings: 6,
      isActive: true,
    });
  });

  describe("1. Time String Utilities", () => {
    it("converts between time strings and minutes correctly", () => {
      expect(timeStringToMinutes("00:00")).toBe(0);
      expect(timeStringToMinutes("09:30")).toBe(570);
      expect(timeStringToMinutes("18:45")).toBe(1125);

      expect(minutesToTimeString(0)).toBe("00:00");
      expect(minutesToTimeString(570)).toBe("09:30");
      expect(minutesToTimeString(1125)).toBe("18:45");
    });
  });

  describe("2. Shift Evaluation & Date Overrides (Leaves, Holidays, Custom Hours)", () => {
    it("correctly identifies working days and off days from weekly schedule", async () => {
      const schedule = await WorkerSchedule.findOne({ partnerUid: TEST_PARTNER_1 }).lean();
      
      // 2026-11-23 is Monday (working)
      const mondayShifts = getWorkingShiftsForDate(schedule, "2026-11-23");
      expect(mondayShifts.length).toBe(1);
      expect(mondayShifts[0]?.start).toBe("09:00");
      expect(mondayShifts[0]?.end).toBe("19:00");

      // 2026-11-22 is Sunday (day off)
      const sundayShifts = getWorkingShiftsForDate(schedule, "2026-11-22");
      expect(sundayShifts).toEqual([]);
    });

    it("honors date overrides for leaves and holidays", async () => {
      await updateWorkerSchedule(TEST_PARTNER_1, {
        dateOverrides: [
          { date: "2026-11-23", type: "LEAVE", reason: "Personal family leave" },
          { date: "2026-11-24", type: "HOLIDAY", reason: "National Holiday" },
        ],
      });

      const updated = await WorkerSchedule.findOne({ partnerUid: TEST_PARTNER_1 }).lean();
      expect(getWorkingShiftsForDate(updated, "2026-11-23")).toEqual([]);
      expect(getWorkingShiftsForDate(updated, "2026-11-24")).toEqual([]);
    });

    it("honors custom hours override for specific dates", async () => {
      await updateWorkerSchedule(TEST_PARTNER_1, {
        dateOverrides: [
          {
            date: "2026-11-25",
            type: "CUSTOM_HOURS",
            shifts: [{ start: "14:00", end: "18:00" }],
            reason: "Doctor appointment morning",
          },
        ],
      });

      const updated = await WorkerSchedule.findOne({ partnerUid: TEST_PARTNER_1 }).lean();
      const shifts = getWorkingShiftsForDate(updated, "2026-11-25");
      expect(shifts).toEqual([{ start: "14:00", end: "18:00" }]);
    });
  });

  describe("3. Travel Buffer Overlap & Conflict Detection", () => {
    it("detects buffer collision when next booking starts before previous buffer window finishes", async () => {
      const schedule = await WorkerSchedule.findOne({ partnerUid: TEST_PARTNER_1 }).lean();

      // Existing confirmed booking from 09:00 to 11:00 (buffer extends to 11:15)
      await WorkerSlotReservation.create({
        reservationId: "RES-TEST-101",
        bookingId: "BK-101",
        partnerUid: TEST_PARTNER_1,
        serviceAreaId: SERVICE_AREA,
        date: "2026-11-23",
        windowStart: "09:00",
        windowEnd: "11:00",
        startMinutes: 540,
        endMinutes: 660,
        bufferStartMinutes: 525, // 08:45
        bufferEndMinutes: 675,   // 11:15
        status: "CONFIRMED",
      });

      // A new request starting at 11:00 conflicts because 11:00 < 11:15 (buffer overlap)
      const conflictCheck = await isPartnerAvailableForWindow(
        TEST_PARTNER_1,
        schedule,
        "2026-11-23",
        660, // 11:00
        780, // 13:00
        15,
      );
      expect(conflictCheck.available).toBe(false);
      expect(conflictCheck.reason).toContain("Conflict with existing reservation");

      // A new request starting at 11:30 (buffer start 11:15 >= 11:15) succeeds without conflict
      const cleanCheck = await isPartnerAvailableForWindow(
        TEST_PARTNER_1,
        schedule,
        "2026-11-23",
        690, // 11:30
        810, // 13:30
        15,
      );
      expect(cleanCheck.available).toBe(true);
    });
  });

  describe("4. Atomic Slot Reservation Holds & Concurrency Protection", () => {
    it("places a 10-minute hold on a slot reservation and prevents double-booking", async () => {
      // Specialist 2 is put on leave so only Specialist 1 is available
      await updateWorkerSchedule(TEST_PARTNER_2, {
        dateOverrides: [{ date: "2026-11-23", type: "LEAVE" }],
      });

      // Customer 1 claims the 09:00-11:00 slot
      const claim1 = await claimSlotReservation({
        bookingId: "BK-CUST-1",
        serviceAreaId: SERVICE_AREA,
        date: "2026-11-23",
        windowStart: "09:00",
        durationMinutes: 120,
      });

      expect(claim1.success).toBe(true);
      expect(claim1.reservation?.status).toBe("HELD");
      expect(claim1.reservation?.partnerUid).toBe(TEST_PARTNER_1);

      // Customer 2 attempts to claim the same slot concurrently
      const claim2 = await claimSlotReservation({
        bookingId: "BK-CUST-2",
        serviceAreaId: SERVICE_AREA,
        date: "2026-11-23",
        windowStart: "09:00",
        durationMinutes: 120,
      });

      // Must fail closed with conflict because only 1 specialist existed and is currently HELD
      expect(claim2.success).toBe(false);
      expect(claim2.conflict).toBe(true);
      expect(claim2.reason).toBe("SLOT_UNAVAILABLE");
    });
  });

  describe("5. Checkout Hold Expiration Sweeper", () => {
    it("sweeps expired holds and releases capacity for other customers", async () => {
      // Put specialist 2 on leave
      await updateWorkerSchedule(TEST_PARTNER_2, {
        dateOverrides: [{ date: "2026-11-23", type: "LEAVE" }],
      });

      // Claim a slot with an expired hold timestamp (15 minutes ago)
      const pastTime = new Date(Date.now() - 15 * 60 * 1000);
      const res = await WorkerSlotReservation.create({
        reservationId: "RES-EXPIRED-HOLD",
        bookingId: "BK-ABANDONED",
        partnerUid: TEST_PARTNER_1,
        serviceAreaId: SERVICE_AREA,
        date: "2026-11-23",
        windowStart: "09:00",
        windowEnd: "11:00",
        startMinutes: 540,
        endMinutes: 660,
        bufferStartMinutes: 525,
        bufferEndMinutes: 675,
        status: "HELD",
        heldUntil: pastTime,
      });

      // Sweep expired holds
      const sweptCount = await sweepExpiredHeldSlots();
      expect(sweptCount).toBeGreaterThanOrEqual(1);

      const refreshed = await WorkerSlotReservation.findOne({ reservationId: res.reservationId }).lean();
      expect(refreshed?.status).toBe("EXPIRED");

      // Now the slot is available again for a new customer
      const newClaim = await claimSlotReservation({
        bookingId: "BK-NEW-CUST",
        serviceAreaId: SERVICE_AREA,
        date: "2026-11-23",
        windowStart: "09:00",
        durationMinutes: 120,
      });

      expect(newClaim.success).toBe(true);
      expect(newClaim.reservation?.status).toBe("HELD");
    });
  });

  describe("6. Confirmation, Release & Rescheduling Flow", () => {
    it("confirms a held reservation upon payment and releases it upon cancellation", async () => {
      const claim = await claimSlotReservation({
        bookingId: "BK-CONF-REL",
        serviceAreaId: SERVICE_AREA,
        date: "2026-11-24",
        windowStart: "10:00",
        durationMinutes: 120,
      });

      expect(claim.success).toBe(true);
      const resId = claim.reservation.reservationId;

      // 1. Confirm reservation
      const confirmRes = await confirmSlotReservation(resId);
      expect(confirmRes.success).toBe(true);
      expect(confirmRes.reservation?.status).toBe("CONFIRMED");
      expect(confirmRes.reservation?.heldUntil).toBeNull();

      // 2. Release reservation (cancellation)
      const releaseRes = await releaseSlotReservation(resId, "USER_CANCELLED");
      expect(releaseRes.success).toBe(true);
      expect(releaseRes.releasedCount).toBe(1);

      const inDb = await WorkerSlotReservation.findOne({ reservationId: resId }).lean();
      expect(inDb?.status).toBe("RELEASED");
      expect(inDb?.releaseReason).toBe("USER_CANCELLED");
    });

    it("reschedules a reservation atomically to a new date and time", async () => {
      const bookingId = "BK-RESCHEDULE-1";
      const claim = await claimSlotReservation({
        bookingId,
        serviceAreaId: SERVICE_AREA,
        date: "2026-11-24",
        windowStart: "10:00",
        durationMinutes: 120,
      });
      await confirmSlotReservation(claim.reservation.reservationId);

      // Reschedule to tomorrow at 14:00
      const rescheduleRes = await rescheduleSlotReservation(
        bookingId,
        "2026-11-25",
        "14:00",
        120,
        SERVICE_AREA,
      );

      expect(rescheduleRes.success).toBe(true);
      expect(rescheduleRes.reservation?.date).toBe("2026-11-25");
      expect(rescheduleRes.reservation?.windowStart).toBe("14:00");

      // Verify old reservation is marked RELEASED
      const oldRes = await WorkerSlotReservation.findOne({ reservationId: claim.reservation.reservationId }).lean();
      expect(oldRes?.status).toBe("RELEASED");
      expect(oldRes?.releaseReason).toContain("RESCHEDULED_TO");
    });
  });

  describe("7. Dynamic Slot Discovery Service", () => {
    it("calculates available capacity per slot window reflecting booked specialists", async () => {
      // Book specialist 1 from 09:00 to 11:00 on 2026-11-25
      await WorkerSlotReservation.create({
        reservationId: "RES-OCCUPIED-1",
        bookingId: "BK-OCC-1",
        partnerUid: TEST_PARTNER_1,
        serviceAreaId: SERVICE_AREA,
        date: "2026-11-25",
        windowStart: "09:00",
        windowEnd: "11:00",
        startMinutes: 540,
        endMinutes: 660,
        bufferStartMinutes: 525,
        bufferEndMinutes: 675,
        status: "CONFIRMED",
      });

      // Discover slots for 2026-11-25
      const slots = await findAvailableSlots({
        serviceAreaId: SERVICE_AREA,
        date: "2026-11-25",
      });

      expect(slots.length).toBeGreaterThan(0);
      const slot9am = slots.find((s) => s.windowStart === "09:00");
      expect(slot9am).toBeDefined();
      // Specialist 1 is booked, so Specialist 2 should be the only available specialist for 09:00
      expect(slot9am?.candidatePartnerUids).toContain(TEST_PARTNER_2);
      expect(slot9am?.candidatePartnerUids).not.toContain(TEST_PARTNER_1);
      expect(slot9am?.availableCapacity).toBe(1);
    });
  });
});
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { connectMongo } from "../lib/mongodb.js";
import { WorkerSchedule, WorkerSlotReservation } from "../models/WorkerSlot.js";
import { PartnerProfile } from "../models/Other.js";
import {
  timeStringToMinutes,
  minutesToTimeString,
  getWorkingShiftsForDate,
  isPartnerAvailableForWindow,
  claimSlotReservation,
  confirmSlotReservation,
  releaseSlotReservation,
  rescheduleSlotReservation,
  sweepExpiredHeldSlots,
  findAvailableSlots,
  updateWorkerSchedule,
} from "../services/worker-slots.js";

describe("TSK-WORKER-SLOTS-001: Scheduled Worker Availability & Conflict-Free Slot Reservations", () => {
  const TEST_PARTNER_1 = "ptr-slot-test-1";
  const TEST_PARTNER_2 = "ptr-slot-test-2";
  const SERVICE_AREA = "greater-noida";

  beforeAll(async () => {
    await connectMongo();
  });

  afterAll(async () => {
    await WorkerSchedule.deleteMany({ partnerUid: { $in: [TEST_PARTNER_1, TEST_PARTNER_2] } });
    await WorkerSlotReservation.deleteMany({ partnerUid: { $in: [TEST_PARTNER_1, TEST_PARTNER_2] } });
    await PartnerProfile.deleteMany({ uid: { $in: [TEST_PARTNER_1, TEST_PARTNER_2] } });
  });

  beforeEach(async () => {
    await WorkerSchedule.deleteMany({ partnerUid: { $in: [TEST_PARTNER_1, TEST_PARTNER_2] } });
    await WorkerSlotReservation.deleteMany({ partnerUid: { $in: [TEST_PARTNER_1, TEST_PARTNER_2] } });
    await PartnerProfile.deleteMany({ uid: { $in: [TEST_PARTNER_1, TEST_PARTNER_2] } });

    // Seed test specialist 1 (Standard Mon-Sat schedule)
    await PartnerProfile.create({
      uid: TEST_PARTNER_1,
      fullName: "Slot Specialist 1",
      phone: "+919876543301",
      primaryService: "general-housekeeping",
      skills: ["general-housekeeping"],
      verificationStatus: "APPROVED",
      serviceAreaId: SERVICE_AREA,
      isOnline: true,
      dutyState: "AVAILABLE",
    });

    await WorkerSchedule.create({
      partnerUid: TEST_PARTNER_1,
      serviceAreaId: SERVICE_AREA,
      weeklySchedule: [
        { dayOfWeek: 0, isWorking: false, shifts: [] }, // Sunday Off
        { dayOfWeek: 1, isWorking: true, shifts: [{ start: "09:00", end: "19:00" }] }, // Mon
        { dayOfWeek: 2, isWorking: true, shifts: [{ start: "09:00", end: "19:00" }] }, // Tue
        { dayOfWeek: 3, isWorking: true, shifts: [{ start: "09:00", end: "19:00" }] }, // Wed
        { dayOfWeek: 4, isWorking: true, shifts: [{ start: "09:00", end: "19:00" }] }, // Thu
        { dayOfWeek: 5, isWorking: true, shifts: [{ start: "09:00", end: "19:00" }] }, // Fri
        { dayOfWeek: 6, isWorking: true, shifts: [{ start: "09:00", end: "19:00" }] }, // Sat
      ],
      dateOverrides: [],
      bufferMinutes: 15,
      maxDailyBookings: 6,
      isActive: true,
    });

    // Seed test specialist 2
    await PartnerProfile.create({
      uid: TEST_PARTNER_2,
      fullName: "Slot Specialist 2",
      phone: "+919876543302",
      primaryService: "general-housekeeping",
      skills: ["general-housekeeping"],
      verificationStatus: "APPROVED",
      serviceAreaId: SERVICE_AREA,
      isOnline: true,
      dutyState: "AVAILABLE",
    });

    await WorkerSchedule.create({
      partnerUid: TEST_PARTNER_2,
      serviceAreaId: SERVICE_AREA,
      weeklySchedule: [
        { dayOfWeek: 0, isWorking: false, shifts: [] },
        { dayOfWeek: 1, isWorking: true, shifts: [{ start: "09:00", end: "19:00" }] },
        { dayOfWeek: 2, isWorking: true, shifts: [{ start: "09:00", end: "19:00" }] },
        { dayOfWeek: 3, isWorking: true, shifts: [{ start: "09:00", end: "19:00" }] },
        { dayOfWeek: 4, isWorking: true, shifts: [{ start: "09:00", end: "19:00" }] },
        { dayOfWeek: 5, isWorking: true, shifts: [{ start: "09:00", end: "19:00" }] },
        { dayOfWeek: 6, isWorking: true, shifts: [{ start: "09:00", end: "19:00" }] },
      ],
      dateOverrides: [],
      bufferMinutes: 15,
      maxDailyBookings: 6,
      isActive: true,
    });
  });

  describe("1. Time String Utilities", () => {
    it("converts between time strings and minutes correctly", () => {
      expect(timeStringToMinutes("00:00")).toBe(0);
      expect(timeStringToMinutes("09:30")).toBe(570);
      expect(timeStringToMinutes("18:45")).toBe(1125);

      expect(minutesToTimeString(0)).toBe("00:00");
      expect(minutesToTimeString(570)).toBe("09:30");
      expect(minutesToTimeString(1125)).toBe("18:45");
    });
  });

  describe("2. Shift Evaluation & Date Overrides (Leaves, Holidays, Custom Hours)", () => {
    it("correctly identifies working days and off days from weekly schedule", async () => {
      const schedule = await WorkerSchedule.findOne({ partnerUid: TEST_PARTNER_1 }).lean();
      
      // 2026-11-23 is Monday (working)
      const mondayShifts = getWorkingShiftsForDate(schedule, "2026-11-23");
      expect(mondayShifts.length).toBe(1);
      expect(mondayShifts[0]?.start).toBe("09:00");
      expect(mondayShifts[0]?.end).toBe("19:00");

      // 2026-11-22 is Sunday (day off)
      const sundayShifts = getWorkingShiftsForDate(schedule, "2026-11-22");
      expect(sundayShifts).toEqual([]);
    });

    it("honors date overrides for leaves and holidays", async () => {
      await updateWorkerSchedule(TEST_PARTNER_1, {
        dateOverrides: [
          { date: "2026-11-23", type: "LEAVE", reason: "Personal family leave" },
          { date: "2026-11-24", type: "HOLIDAY", reason: "National Holiday" },
        ],
      });

      const updated = await WorkerSchedule.findOne({ partnerUid: TEST_PARTNER_1 }).lean();
      expect(getWorkingShiftsForDate(updated, "2026-11-23")).toEqual([]);
      expect(getWorkingShiftsForDate(updated, "2026-11-24")).toEqual([]);
    });

    it("honors custom hours override for specific dates", async () => {
      await updateWorkerSchedule(TEST_PARTNER_1, {
        dateOverrides: [
          {
            date: "2026-11-25",
            type: "CUSTOM_HOURS",
            shifts: [{ start: "14:00", end: "18:00" }],
            reason: "Doctor appointment morning",
          },
        ],
      });

      const updated = await WorkerSchedule.findOne({ partnerUid: TEST_PARTNER_1 }).lean();
      const shifts = getWorkingShiftsForDate(updated, "2026-11-25");
      expect(shifts).toEqual([{ start: "14:00", end: "18:00" }]);
    });
  });

  describe("3. Travel Buffer Overlap & Conflict Detection", () => {
    it("detects buffer collision when next booking starts before previous buffer window finishes", async () => {
      const schedule = await WorkerSchedule.findOne({ partnerUid: TEST_PARTNER_1 }).lean();

      // Existing confirmed booking from 09:00 to 11:00 (buffer extends to 11:15)
      await WorkerSlotReservation.create({
        reservationId: "RES-TEST-101",
        bookingId: "BK-101",
        partnerUid: TEST_PARTNER_1,
        serviceAreaId: SERVICE_AREA,
        date: "2026-11-23",
        windowStart: "09:00",
        windowEnd: "11:00",
        startMinutes: 540,
        endMinutes: 660,
        bufferStartMinutes: 525, // 08:45
        bufferEndMinutes: 675,   // 11:15
        status: "CONFIRMED",
      });

      // A new request starting at 11:00 conflicts because 11:00 < 11:15 (buffer overlap)
      const conflictCheck = await isPartnerAvailableForWindow(
        TEST_PARTNER_1,
        schedule,
        "2026-11-23",
        660, // 11:00
        780, // 13:00
        15,
      );
      expect(conflictCheck.available).toBe(false);
      expect(conflictCheck.reason).toContain("Conflict with existing reservation");

      // A new request starting at 11:30 (buffer start 11:15 >= 11:15) succeeds without conflict
      const cleanCheck = await isPartnerAvailableForWindow(
        TEST_PARTNER_1,
        schedule,
        "2026-11-23",
        690, // 11:30
        810, // 13:30
        15,
      );
      expect(cleanCheck.available).toBe(true);
    });
  });

  describe("4. Atomic Slot Reservation Holds & Concurrency Protection", () => {
    it("places a 10-minute hold on a slot reservation and prevents double-booking", async () => {
      // Specialist 2 is put on leave so only Specialist 1 is available
      await updateWorkerSchedule(TEST_PARTNER_2, {
        dateOverrides: [{ date: "2026-11-23", type: "LEAVE" }],
      });

      // Customer 1 claims the 09:00-11:00 slot
      const claim1 = await claimSlotReservation({
        bookingId: "BK-CUST-1",
        serviceAreaId: SERVICE_AREA,
        date: "2026-11-23",
        windowStart: "09:00",
        durationMinutes: 120,
      });

      expect(claim1.success).toBe(true);
      expect(claim1.reservation?.status).toBe("HELD");
      expect(claim1.reservation?.partnerUid).toBe(TEST_PARTNER_1);

      // Customer 2 attempts to claim the same slot concurrently
      const claim2 = await claimSlotReservation({
        bookingId: "BK-CUST-2",
        serviceAreaId: SERVICE_AREA,
        date: "2026-11-23",
        windowStart: "09:00",
        durationMinutes: 120,
      });

      // Must fail closed with conflict because only 1 specialist existed and is currently HELD
      expect(claim2.success).toBe(false);
      expect(claim2.conflict).toBe(true);
      expect(claim2.reason).toBe("SLOT_UNAVAILABLE");
    });
  });

  describe("5. Checkout Hold Expiration Sweeper", () => {
    it("sweeps expired holds and releases capacity for other customers", async () => {
      // Put specialist 2 on leave
      await updateWorkerSchedule(TEST_PARTNER_2, {
        dateOverrides: [{ date: "2026-11-23", type: "LEAVE" }],
      });

      // Claim a slot with an expired hold timestamp (15 minutes ago)
      const pastTime = new Date(Date.now() - 15 * 60 * 1000);
      const res = await WorkerSlotReservation.create({
        reservationId: "RES-EXPIRED-HOLD",
        bookingId: "BK-ABANDONED",
        partnerUid: TEST_PARTNER_1,
        serviceAreaId: SERVICE_AREA,
        date: "2026-11-23",
        windowStart: "09:00",
        windowEnd: "11:00",
        startMinutes: 540,
        endMinutes: 660,
        bufferStartMinutes: 525,
        bufferEndMinutes: 675,
        status: "HELD",
        heldUntil: pastTime,
      });

      // Sweep expired holds
      const sweptCount = await sweepExpiredHeldSlots();
      expect(sweptCount).toBeGreaterThanOrEqual(1);

      const refreshed = await WorkerSlotReservation.findOne({ reservationId: res.reservationId }).lean();
      expect(refreshed?.status).toBe("EXPIRED");

      // Now the slot is available again for a new customer
      const newClaim = await claimSlotReservation({
        bookingId: "BK-NEW-CUST",
        serviceAreaId: SERVICE_AREA,
        date: "2026-11-23",
        windowStart: "09:00",
        durationMinutes: 120,
      });

      expect(newClaim.success).toBe(true);
      expect(newClaim.reservation?.status).toBe("HELD");
    });
  });

  describe("6. Confirmation, Release & Rescheduling Flow", () => {
    it("confirms a held reservation upon payment and releases it upon cancellation", async () => {
      const claim = await claimSlotReservation({
        bookingId: "BK-CONF-REL",
        serviceAreaId: SERVICE_AREA,
        date: "2026-11-24",
        windowStart: "10:00",
        durationMinutes: 120,
      });

      expect(claim.success).toBe(true);
      const resId = claim.reservation.reservationId;

      // 1. Confirm reservation
      const confirmRes = await confirmSlotReservation(resId);
      expect(confirmRes.success).toBe(true);
      expect(confirmRes.reservation?.status).toBe("CONFIRMED");
      expect(confirmRes.reservation?.heldUntil).toBeNull();

      // 2. Release reservation (cancellation)
      const releaseRes = await releaseSlotReservation(resId, "USER_CANCELLED");
      expect(releaseRes.success).toBe(true);
      expect(releaseRes.releasedCount).toBe(1);

      const inDb = await WorkerSlotReservation.findOne({ reservationId: resId }).lean();
      expect(inDb?.status).toBe("RELEASED");
      expect(inDb?.releaseReason).toBe("USER_CANCELLED");
    });

    it("reschedules a reservation atomically to a new date and time", async () => {
      const bookingId = "BK-RESCHEDULE-1";
      const claim = await claimSlotReservation({
        bookingId,
        serviceAreaId: SERVICE_AREA,
        date: "2026-11-24",
        windowStart: "10:00",
        durationMinutes: 120,
      });
      await confirmSlotReservation(claim.reservation.reservationId);

      // Reschedule to tomorrow at 14:00
      const rescheduleRes = await rescheduleSlotReservation(
        bookingId,
        "2026-11-25",
        "14:00",
        120,
        SERVICE_AREA,
      );

      expect(rescheduleRes.success).toBe(true);
      expect(rescheduleRes.reservation?.date).toBe("2026-11-25");
      expect(rescheduleRes.reservation?.windowStart).toBe("14:00");

      // Verify old reservation is marked RELEASED
      const oldRes = await WorkerSlotReservation.findOne({ reservationId: claim.reservation.reservationId }).lean();
      expect(oldRes?.status).toBe("RELEASED");
      expect(oldRes?.releaseReason).toContain("RESCHEDULED_TO");
    });
  });

  describe("7. Dynamic Slot Discovery Service", () => {
    it("calculates available capacity per slot window reflecting booked specialists", async () => {
      // Book specialist 1 from 09:00 to 11:00 on 2026-11-25
      await WorkerSlotReservation.create({
        reservationId: "RES-OCCUPIED-1",
        bookingId: "BK-OCC-1",
        partnerUid: TEST_PARTNER_1,
        serviceAreaId: SERVICE_AREA,
        date: "2026-11-25",
        windowStart: "09:00",
        windowEnd: "11:00",
        startMinutes: 540,
        endMinutes: 660,
        bufferStartMinutes: 525,
        bufferEndMinutes: 675,
        status: "CONFIRMED",
      });

      // Discover slots for 2026-11-25
      const slots = await findAvailableSlots({
        serviceAreaId: SERVICE_AREA,
        date: "2026-11-25",
      });

      expect(slots.length).toBeGreaterThan(0);
      const slot9am = slots.find((s) => s.windowStart === "09:00");
      expect(slot9am).toBeDefined();
      // Specialist 1 is booked, so Specialist 2 should be the only available specialist for 09:00
      expect(slot9am?.candidatePartnerUids).toContain(TEST_PARTNER_2);
      expect(slot9am?.candidatePartnerUids).not.toContain(TEST_PARTNER_1);
      expect(slot9am?.availableCapacity).toBe(1);
    });
  });
});

