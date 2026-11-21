import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { connectMongo } from "../lib/mongodb.js";
import { Booking } from "../models/Booking.js";
import { PartnerProfile } from "../models/Other.js";
import { Assignment } from "../models/Assignment.js";
import { WorkerSchedule, WorkerSlotReservation } from "../models/WorkerSlot.js";
import {
  claimSlotReservation,
  confirmSlotReservation,
  releaseSlotReservation,
  rescheduleSlotReservation,
  sweepExpiredHeldSlots,
  isPartnerAvailableForWindow,
  addDateOverride,
  timeStringToMinutes,
  minutesToTimeString,
} from "../services/worker-slots.js";
import { autoAssignPartner } from "../services/partner-assignment.js";

describe("STAGE 38: Scheduled Worker Availability & Slot Integrity Hardening", () => {
  const TEST_PREFIX = "BK-SLOT-";
  const TEST_DATE = "2026-11-28";
  const SERVICE_AREA_ID = "area-slot-integrity-test";

  const WORKER_ALPHA = "ptr-sched-alpha";
  const WORKER_BETA = "ptr-sched-beta";

  beforeAll(async () => {
    await connectMongo();
  });

  afterAll(async () => {
    await cleanupTestData();
  });

  beforeEach(async () => {
    await cleanupTestData();

    // Isolate non-test partners offline
    await PartnerProfile.updateMany(
      { uid: { $nin: [WORKER_ALPHA, WORKER_BETA] } },
      { $set: { isOnline: false } },
    );

    // Setup Worker Alpha
    await PartnerProfile.create({
      uid: WORKER_ALPHA,
      fullName: "Scheduled Specialist Alpha",
      phone: "+919876543201",
      primaryService: "general-housekeeping",
      skills: ["general-housekeeping"],
      verificationStatus: "APPROVED",
      isOnline: true,
      dutyState: "AVAILABLE",
      serviceAreaId: SERVICE_AREA_ID,
      location: {
        type: "Point",
        coordinates: [77.503, 28.474],
      },
      locationUpdatedAt: new Date(),
      lastOnlineAt: new Date(),
      rating: 4.9,
      completedBookings: 20,
    });

    await WorkerSchedule.create({
      partnerUid: WORKER_ALPHA,
      serviceAreaId: SERVICE_AREA_ID,
      weeklySchedule: [0, 1, 2, 3, 4, 5, 6].map((day) => ({
        dayOfWeek: day,
        isWorking: true,
        shifts: [{ start: "09:00", end: "19:00" }],
      })),
      dateOverrides: [],
      bufferMinutes: 15,
      maxDailyBookings: 6,
      isActive: true,
    });
  });

  async function cleanupTestData() {
    await PartnerProfile.deleteMany({ uid: { $in: [WORKER_ALPHA, WORKER_BETA] } });
    await WorkerSchedule.deleteMany({ partnerUid: { $in: [WORKER_ALPHA, WORKER_BETA] } });
    await WorkerSlotReservation.deleteMany({
      $or: [
        { partnerUid: { $in: [WORKER_ALPHA, WORKER_BETA] } },
        { bookingId: { $regex: `^${TEST_PREFIX}` } },
      ],
    });
    await Booking.deleteMany({
      $or: [
        { bookingId: { $regex: `^${TEST_PREFIX}` } },
        { "assignedPartner.partnerUid": { $in: [WORKER_ALPHA, WORKER_BETA] } },
      ],
    });
    await Assignment.deleteMany({
      $or: [
        { bookingId: { $regex: `^${TEST_PREFIX}` } },
        { partnerUid: { $in: [WORKER_ALPHA, WORKER_BETA] } },
      ],
    });
  }

  // ─── 1. Concurrent Slot Claims ──────────────────────────────────────────────
  describe("1. Concurrency & Contention", () => {
    it("Scenario 1: Two customers concurrently claiming the exact same specialist slot results in exactly 1 claim and 1 conflict", async () => {
      const claim1Promise = claimSlotReservation({
        bookingId: `${TEST_PREFIX}CONCUR-1`,
        serviceAreaId: SERVICE_AREA_ID,
        date: TEST_DATE,
        windowStart: "10:00",
        windowEnd: "12:00",
        durationMinutes: 120,
        preferredPartnerUid: WORKER_ALPHA,
      });

      const claim2Promise = claimSlotReservation({
        bookingId: `${TEST_PREFIX}CONCUR-2`,
        serviceAreaId: SERVICE_AREA_ID,
        date: TEST_DATE,
        windowStart: "10:00",
        windowEnd: "12:00",
        durationMinutes: 120,
        preferredPartnerUid: WORKER_ALPHA,
      });

      const [res1, res2] = await Promise.all([claim1Promise, claim2Promise]);

      const successCount = (res1.success ? 1 : 0) + (res2.success ? 1 : 0);
      const failCount = (!res1.success ? 1 : 0) + (!res2.success ? 1 : 0);

      expect(successCount).toBe(1);
      expect(failCount).toBe(1);

      // Verify DB has only 1 HELD reservation
      const activeReservations = await WorkerSlotReservation.find({
        partnerUid: WORKER_ALPHA,
        date: TEST_DATE,
        status: "HELD",
      });
      expect(activeReservations.length).toBe(1);
      expect(activeReservations[0]?.startMinutes).toBe(600);
      expect(activeReservations[0]?.endMinutes).toBe(720);
    });
  });

  // ─── 2. Partial Overlap & Buffer Collisions ─────────────────────────────────
  describe("2. Interval Overlaps & Travel Buffer Integrity", () => {
    it("Scenario 2: Partially overlapping intervals (11:00-13:00 vs 10:00-12:00) fail collision check", async () => {
      // Claim 10:00-12:00
      const initial = await claimSlotReservation({
        bookingId: `${TEST_PREFIX}OVERLAP-1`,
        serviceAreaId: SERVICE_AREA_ID,
        date: TEST_DATE,
        windowStart: "10:00",
        windowEnd: "12:00",
        durationMinutes: 120,
        preferredPartnerUid: WORKER_ALPHA,
      });
      expect(initial.success).toBe(true);

      // Attempt 11:00-13:00 (overlaps by 60 mins)
      const overlapping = await claimSlotReservation({
        bookingId: `${TEST_PREFIX}OVERLAP-2`,
        serviceAreaId: SERVICE_AREA_ID,
        date: TEST_DATE,
        windowStart: "11:00",
        windowEnd: "13:00",
        durationMinutes: 120,
        preferredPartnerUid: WORKER_ALPHA,
      });
      expect(overlapping.success).toBe(false);
      expect(overlapping.conflict).toBe(true);
    });

    it("Scenario 3: Travel buffer collision (15-min buffer before/after) prevents adjacent back-to-back bookings without rest", async () => {
      // Claim 10:00-12:00 (Buffer is 09:45 to 12:15)
      const initial = await claimSlotReservation({
        bookingId: `${TEST_PREFIX}BUF-1`,
        serviceAreaId: SERVICE_AREA_ID,
        date: TEST_DATE,
        windowStart: "10:00",
        windowEnd: "12:00",
        durationMinutes: 120,
        preferredPartnerUid: WORKER_ALPHA,
      });
      expect(initial.success).toBe(true);

      // Attempt 12:00-14:00 (buffer starts at 11:45, which violates 12:15 buffer end of initial)
      const bufferCollision = await claimSlotReservation({
        bookingId: `${TEST_PREFIX}BUF-COLLISION`,
        serviceAreaId: SERVICE_AREA_ID,
        date: TEST_DATE,
        windowStart: "12:00",
        windowEnd: "14:00",
        durationMinutes: 120,
        preferredPartnerUid: WORKER_ALPHA,
      });
      expect(bufferCollision.success).toBe(false);

      // Attempt 12:30-14:30 (buffer starts at 12:15, which matches 12:15 buffer end without collision)
      const nonColliding = await claimSlotReservation({
        bookingId: `${TEST_PREFIX}BUF-SAFE`,
        serviceAreaId: SERVICE_AREA_ID,
        date: TEST_DATE,
        windowStart: "12:30",
        windowEnd: "14:30",
        durationMinutes: 120,
        preferredPartnerUid: WORKER_ALPHA,
      });
      expect(nonColliding.success).toBe(true);
    });
  });

  // ─── 3. Unified Worker Commitment Model ────────────────────────────────────
  describe("3. Unified Worker Commitment Model (Cross-Engine Collision Defense)", () => {
    it("Scenario 4: Confirmed scheduled slot reservation blocks worker from receiving instant dispatch offers for overlapping window", async () => {
      // Alpha has confirmed slot 10:00-12:00 on TEST_DATE
      const claim = await claimSlotReservation({
        bookingId: `${TEST_PREFIX}SCHED-CONFIRMED`,
        serviceAreaId: SERVICE_AREA_ID,
        date: TEST_DATE,
        windowStart: "10:00",
        windowEnd: "12:00",
        durationMinutes: 120,
        preferredPartnerUid: WORKER_ALPHA,
      });
      expect(claim.success).toBe(true);
      await confirmSlotReservation(claim.reservation.reservationId);

      // Create an instant booking scheduled for same date and time
      const instantBooking = await Booking.create({
        bookingId: `${TEST_PREFIX}INSTANT-1`,
        quoteId: `q-${TEST_PREFIX}INSTANT-1`,
        customerUid: "usr-instant-cust",
        serviceAreaId: SERVICE_AREA_ID,
        items: [
          {
            serviceId: "general-housekeeping",
            serviceName: "Housekeeping",
            taskOptionId: "opt-1",
            taskOptionName: "Regular",
            qty: 1,
            unitPaise: 29900,
            totalPaise: 29900,
          },
        ],
        address: {
          label: "Home",
          flatOrHouse: "101",
          societyOrBuilding: "Tower A",
          locality: "Alpha 1",
          city: "Greater Noida",
          state: "UP",
          pinCode: "201308",
          latitude: 28.474,
          longitude: 77.503,
          contactName: "Instant Cust",
          contactPhone: "+919999900001",
        },
        location: { type: "Point", coordinates: [77.503, 28.474] },
        scheduledDate: TEST_DATE,
        scheduledWindowStart: "10:30",
        scheduledWindowEnd: "12:30",
        availabilitySlotId: "slot-instant",
        subtotalPaise: 29900,
        serviceFeePaise: 0,
        discountPaise: 0,
        totalPaise: 29900,
        status: "CONFIRMED",
        paymentStatus: "PAID",
        amountPaidPaise: 29900,
        startOtp: "123456",
        endOtp: "654321",
      });

      // Dispatch should fail to allocate Alpha because of active slot reservation
      const dispatchResult = await autoAssignPartner(instantBooking);
      expect(dispatchResult.success).toBe(false);
      expect((dispatchResult as any).assignment).toBeFalsy();

      // Explicitly check that Alpha was never offered or assigned this booking
      const alphaAssignment = await Assignment.findOne({
        bookingId: instantBooking.bookingId,
        partnerUid: WORKER_ALPHA,
      });
      expect(alphaAssignment).toBeNull();
    });

    it("Scenario 5: Active in-flight instant job blocks worker from being booked for a scheduled slot", async () => {
      // Alpha is actively executing an in-flight booking on TEST_DATE from 10:00
      await Booking.create({
        bookingId: `${TEST_PREFIX}INFLIGHT-1`,
        quoteId: `q-${TEST_PREFIX}INFLIGHT-1`,
        customerUid: "usr-inflight-cust",
        serviceAreaId: SERVICE_AREA_ID,
        items: [
          {
            serviceId: "general-housekeeping",
            serviceName: "Housekeeping",
            taskOptionId: "opt-1",
            taskOptionName: "Regular",
            qty: 1,
            unitPaise: 29900,
            totalPaise: 29900,
          },
        ],
        address: {
          label: "Home",
          flatOrHouse: "101",
          societyOrBuilding: "Tower A",
          locality: "Alpha 1",
          city: "Greater Noida",
          state: "UP",
          pinCode: "201308",
          latitude: 28.474,
          longitude: 77.503,
          contactName: "Active Cust",
          contactPhone: "+919999900001",
        },
        location: { type: "Point", coordinates: [77.503, 28.474] },
        scheduledDate: TEST_DATE,
        scheduledWindowStart: "10:00",
        scheduledWindowEnd: "12:00",
        availabilitySlotId: "slot-active",
        subtotalPaise: 29900,
        serviceFeePaise: 0,
        discountPaise: 0,
        totalPaise: 29900,
        status: "IN_PROGRESS",
        paymentStatus: "PAID",
        amountPaidPaise: 29900,
        assignedPartner: {
          partnerUid: WORKER_ALPHA,
          name: "Scheduled Specialist Alpha",
          phone: "+919876543201",
          assignedAt: new Date(),
        },
      });

      // Now customer attempts to book Alpha for overlapping window
      const sched = await WorkerSchedule.findOne({ partnerUid: WORKER_ALPHA }).lean();
      const availCheck = await isPartnerAvailableForWindow(
        WORKER_ALPHA,
        sched,
        TEST_DATE,
        timeStringToMinutes("10:30"),
        timeStringToMinutes("12:30"),
        15,
      );

      expect(availCheck.available).toBe(false);
      expect(availCheck.reason).toContain("Conflict with active in-progress booking");
    });
  });

  // ─── 4. Specialist Schedule Overrides (Leave/Holiday vs Existing Slots) ──────
  describe("4. Specialist Schedule Overrides & Leave Integrity", () => {
    it("Scenario 6: Setting LEAVE on a date with existing confirmed reservations is rejected with EXISTING_RESERVATIONS_CONFLICT", async () => {
      // First, confirm a reservation for Alpha on TEST_DATE
      const claim = await claimSlotReservation({
        bookingId: `${TEST_PREFIX}LEAVE-CONF`,
        serviceAreaId: SERVICE_AREA_ID,
        date: TEST_DATE,
        windowStart: "10:00",
        windowEnd: "12:00",
        preferredPartnerUid: WORKER_ALPHA,
      });
      expect(claim.success).toBe(true);
      await confirmSlotReservation(claim.reservation.reservationId);

      // Alpha attempts to mark day as LEAVE without force
      const leaveResult = await addDateOverride(WORKER_ALPHA, {
        date: TEST_DATE,
        type: "LEAVE",
        reason: "Personal medical appointment",
      });

      expect(leaveResult.success).toBe(false);
      expect(leaveResult.error).toBe("EXISTING_RESERVATIONS_CONFLICT");
      expect(leaveResult.conflictingReservations?.length).toBe(1);

      // When calling with force: true, override succeeds
      const forcedResult = await addDateOverride(
        WORKER_ALPHA,
        {
          date: TEST_DATE,
          type: "LEAVE",
          reason: "Emergency medical leave",
        },
        { force: true },
      );
      expect(forcedResult.success).toBe(true);
    });
  });

  // ─── 5. Rescheduling Atomicity ──────────────────────────────────────────────
  describe("5. Rescheduling & Slot Release Atomicity", () => {
    it("Scenario 7: Rescheduling atomically holds/confirms the new slot and releases the previous reservation", async () => {
      const originalBookingId = `${TEST_PREFIX}RESCHED-1`;

      // 1. Initial reservation
      const claim = await claimSlotReservation({
        bookingId: originalBookingId,
        serviceAreaId: SERVICE_AREA_ID,
        date: TEST_DATE,
        windowStart: "10:00",
        windowEnd: "12:00",
        preferredPartnerUid: WORKER_ALPHA,
      });
      expect(claim.success).toBe(true);
      await confirmSlotReservation(claim.reservation.reservationId);

      // 2. Reschedule to 14:00-16:00
      const reschedResult = await rescheduleSlotReservation(
        originalBookingId,
        TEST_DATE,
        "14:00",
        120,
        SERVICE_AREA_ID,
      );

      expect(reschedResult.success).toBe(true);
      expect(reschedResult.reservation.windowStart).toBe("14:00");

      // Verify old slot is RELEASED
      const oldReservation = await WorkerSlotReservation.findOne({
        reservationId: claim.reservation.reservationId,
      });
      expect(oldReservation?.status).toBe("RELEASED");
      expect(oldReservation?.releaseReason).toContain("RESCHEDULED_TO_");

      // Verify the 10:00-12:00 window is now free again for someone else
      const reclaimOldWindow = await claimSlotReservation({
        bookingId: `${TEST_PREFIX}RECLAIM-1`,
        serviceAreaId: SERVICE_AREA_ID,
        date: TEST_DATE,
        windowStart: "10:00",
        windowEnd: "12:00",
        preferredPartnerUid: WORKER_ALPHA,
      });
      expect(reclaimOldWindow.success).toBe(true);
    });
  });

  // ─── 6. Hold Expiry & Sweeper ───────────────────────────────────────────────
  describe("6. Hold Expiry & Sweeper Behavior", () => {
    it("Scenario 8: Expired hold cannot be confirmed and is swept to EXPIRED status", async () => {
      // Create a hold that is already expired
      const expiredReservation = await WorkerSlotReservation.create({
        reservationId: `RES-EXP-${Date.now()}`,
        bookingId: `${TEST_PREFIX}EXPIRED-HOLD`,
        partnerUid: WORKER_ALPHA,
        serviceAreaId: SERVICE_AREA_ID,
        date: TEST_DATE,
        windowStart: "16:00",
        windowEnd: "18:00",
        startMinutes: 960,
        endMinutes: 1080,
        bufferStartMinutes: 945,
        bufferEndMinutes: 1095,
        status: "HELD",
        heldUntil: new Date(Date.now() - 5000), // 5 seconds in past
      });

      // Confirm attempt must fail closed
      const confirmRes = await confirmSlotReservation(expiredReservation.reservationId);
      expect(confirmRes.success).toBe(false);
      expect(confirmRes.reason).toBe("HOLD_EXPIRED_OR_NOT_FOUND");

      // Run sweeper
      const sweptCount = await sweepExpiredHeldSlots();
      expect(sweptCount).toBeGreaterThanOrEqual(1);

      const refreshed = await WorkerSlotReservation.findOne({
        reservationId: expiredReservation.reservationId,
      });
      expect(refreshed?.status).toBe("EXPIRED");
      expect(refreshed?.releaseReason).toBe("HOLD_EXPIRED");
    });
  });

  // ─── 7. Time Calculations & Offsets ────────────────────────────────────────
  describe("7. Time Calculations & Invariant Protection", () => {
    it("Scenario 9: timeStringToMinutes and minutesToTimeString handle boundary and arbitrary minute values deterministically", () => {
      expect(timeStringToMinutes("00:00")).toBe(0);
      expect(timeStringToMinutes("09:00")).toBe(540);
      expect(timeStringToMinutes("12:30")).toBe(750);
      expect(timeStringToMinutes("23:59")).toBe(1439);

      expect(minutesToTimeString(0)).toBe("00:00");
      expect(minutesToTimeString(540)).toBe("09:00");
      expect(minutesToTimeString(750)).toBe("12:30");
      expect(minutesToTimeString(1439)).toBe("23:59");
    });
  });
});
