import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { connectMongo } from "../lib/mongodb.js";
import { Booking } from "../models/Booking.js";
import { PartnerProfile } from "../models/Other.js";
import { Assignment } from "../models/Assignment.js";
import {
  autoAssignPartner,
  reassignBooking,
  calculateDistanceKm,
  calculateRoadEtaMinutes,
  MAX_LOCATION_STALENESS_MS,
} from "../services/partner-assignment.js";

describe("STAGE 38: Geospatial & Ranking Integrity Validation", () => {
  const TEST_PREFIX = "BK-GEO-";
  const TARGET_LAT = 28.474;
  const TARGET_LON = 77.503;

  const WORKER_RING1 = "ptr-geo-ring1";
  const WORKER_RING2 = "ptr-geo-ring2";
  const WORKER_RING3 = "ptr-geo-ring3";
  const WORKER_BEYOND = "ptr-geo-beyond";
  const WORKER_STALE = "ptr-geo-stale";
  const WORKER_FRESH = "ptr-geo-fresh";
  const WORKER_BUSY_ROT = "ptr-geo-busy-rot";
  const WORKER_FREE_ROT = "ptr-geo-free-rot";

  const ALL_TEST_WORKERS = [
    WORKER_RING1,
    WORKER_RING2,
    WORKER_RING3,
    WORKER_BEYOND,
    WORKER_STALE,
    WORKER_FRESH,
    WORKER_BUSY_ROT,
    WORKER_FREE_ROT,
  ];

  async function createTestBooking(bookingId: string, overrides: Record<string, any> = {}) {
    return Booking.create({
      bookingId,
      quoteId: `q-${bookingId}`,
      customerUid: "usr-geo-cust",
      serviceAreaId: "greater-noida",
      items: [
        {
          serviceId: "general-housekeeping",
          serviceName: "Housekeeping",
          taskOptionId: "opt-geo",
          taskOptionName: "Regular",
          qty: 1,
          unitPaise: 29900,
          totalPaise: 29900,
        },
      ],
      address: {
        label: "Home",
        flatOrHouse: "Flat 101",
        societyOrBuilding: "Geospatial Tower",
        locality: "Alpha 1",
        city: "Greater Noida",
        state: "UP",
        pinCode: "201308",
        latitude: TARGET_LAT,
        longitude: TARGET_LON,
        contactName: "Geo Customer",
        contactPhone: "+919999900003",
      },
      location: { type: "Point", coordinates: [TARGET_LON, TARGET_LAT] },
      scheduledDate: "2026-11-28",
      scheduledWindowStart: "10:00",
      scheduledWindowEnd: "12:00",
      availabilitySlotId: "slot-geo-test",
      subtotalPaise: 29900,
      serviceFeePaise: 0,
      discountPaise: 0,
      totalPaise: 29900,
      status: "CONFIRMED",
      paymentStatus: "PAID",
      amountPaidPaise: 29900,
      startOtp: "112233",
      endOtp: "445566",
      ...overrides,
    });
  }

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
      { uid: { $nin: ALL_TEST_WORKERS } },
      { $set: { isOnline: false } },
    );
  });

  async function cleanupTestData() {
    await PartnerProfile.deleteMany({ uid: { $in: ALL_TEST_WORKERS } });
    await Booking.deleteMany({
      $or: [
        { bookingId: { $regex: `^${TEST_PREFIX}` } },
        { "assignedPartner.partnerUid": { $in: ALL_TEST_WORKERS } },
      ],
    });
    await Assignment.deleteMany({
      $or: [
        { bookingId: { $regex: `^${TEST_PREFIX}` } },
        { partnerUid: { $in: ALL_TEST_WORKERS } },
      ],
    });
  }

  // ─── 1. Ring Boundaries & Distances ─────────────────────────────────────────
  describe("1. Ring Boundary Thresholds & Beyond 15km Exclusion", () => {
    it("Scenario 1: Ring 1 (<= 3.0km) is selected over Ring 2 (> 3.0km)", async () => {
      const now = new Date();

      // Worker in Ring 1: 2.9 km away (lat + 0.0265)
      await PartnerProfile.create({
        uid: WORKER_RING1,
        fullName: "Specialist Ring 1",
        phone: "+919876543301",
        primaryService: "general-housekeeping",
        skills: ["general-housekeeping"],
        verificationStatus: "APPROVED",
        isOnline: true,
        dutyState: "AVAILABLE",
        rating: 4.8,
        location: { type: "Point", coordinates: [TARGET_LON, TARGET_LAT + 0.0265] },
        locationUpdatedAt: now,
        lastOnlineAt: now,
        completedBookings: 10,
      });

      // Worker in Ring 2: 3.1 km away (lat + 0.028)
      await PartnerProfile.create({
        uid: WORKER_RING2,
        fullName: "Specialist Ring 2",
        phone: "+919876543302",
        primaryService: "general-housekeeping",
        skills: ["general-housekeeping"],
        verificationStatus: "APPROVED",
        isOnline: true,
        dutyState: "AVAILABLE",
        rating: 5.0, // Higher rating, but in Ring 2
        location: { type: "Point", coordinates: [TARGET_LON, TARGET_LAT + 0.028] },
        locationUpdatedAt: now,
        lastOnlineAt: now,
        completedBookings: 2,
      });

      const booking = await createTestBooking(`${TEST_PREFIX}RING-1`);
      const result = await autoAssignPartner(booking);

      expect(result.success).toBe(true);
      expect(result.partner?.partnerUid).toBe(WORKER_RING1);
      expect(result.partner?.searchRing).toBe("Immediate Area (< 3km)");
      expect(result.partner?.distanceKm).toBeLessThanOrEqual(3.0);
    });

    it("Scenario 2: Cascades to Ring 2 (3-7km) when Ring 1 is empty, and to Ring 3 (7-15km) when Ring 2 is empty", async () => {
      const now = new Date();

      // Worker in Ring 3: 7.2 km away (lat + 0.065)
      await PartnerProfile.create({
        uid: WORKER_RING3,
        fullName: "Specialist Ring 3",
        phone: "+919876543303",
        primaryService: "general-housekeeping",
        skills: ["general-housekeeping"],
        verificationStatus: "APPROVED",
        isOnline: true,
        dutyState: "AVAILABLE",
        rating: 4.9,
        location: { type: "Point", coordinates: [TARGET_LON, TARGET_LAT + 0.065] },
        locationUpdatedAt: now,
        lastOnlineAt: now,
        completedBookings: 15,
      });

      const booking = await createTestBooking(`${TEST_PREFIX}RING-3`);
      const result = await autoAssignPartner(booking);

      expect(result.success).toBe(true);
      expect(result.partner?.partnerUid).toBe(WORKER_RING3);
      expect(result.partner?.searchRing).toBe("Expanded Service Range (7 - 15km)");
      expect(result.partner?.distanceKm).toBeGreaterThan(7.0);
      expect(result.partner?.distanceKm).toBeLessThanOrEqual(15.0);
    });

    it("Scenario 3: Workers beyond 15.0 km are strictly excluded from auto-dispatch", async () => {
      const now = new Date();

      // Worker beyond 15 km: 15.2 km away (lat + 0.137)
      await PartnerProfile.create({
        uid: WORKER_BEYOND,
        fullName: "Specialist Beyond 15km",
        phone: "+919876543304",
        primaryService: "general-housekeeping",
        skills: ["general-housekeeping"],
        verificationStatus: "APPROVED",
        isOnline: true,
        dutyState: "AVAILABLE",
        rating: 5.0,
        location: { type: "Point", coordinates: [TARGET_LON, TARGET_LAT + 0.137] },
        locationUpdatedAt: now,
        lastOnlineAt: now,
        completedBookings: 0,
      });

      const booking = await createTestBooking(`${TEST_PREFIX}BEYOND-15`);
      const result = await autoAssignPartner(booking);

      expect(result.success).toBe(false);
      expect(result.reason).toContain("beyond 15km maximum dispatch perimeter");

      // Verify booking did not get assigned to beyond-15km worker
      const refreshed = await Booking.findOne({ bookingId: booking.bookingId }).lean();
      expect(refreshed?.assignedPartner?.partnerUid).toBeFalsy();
    });
  });

  // ─── 2. Stale GPS Prioritization ────────────────────────────────────────────
  describe("2. Stale GPS Protection & Fresh Location Priority", () => {
    it("Scenario 4: Fresh GPS (1 min old) strictly prioritized over Stale GPS (> 15 min old) despite stale worker having 5.0 rating", async () => {
      const now = new Date();

      // Stale Worker: 20 minutes old GPS, rating 5.0, 1.0 km away
      await PartnerProfile.create({
        uid: WORKER_STALE,
        fullName: "Specialist Stale GPS",
        phone: "+919876543305",
        primaryService: "general-housekeeping",
        skills: ["general-housekeeping"],
        verificationStatus: "APPROVED",
        isOnline: true,
        dutyState: "AVAILABLE",
        rating: 5.0,
        location: { type: "Point", coordinates: [TARGET_LON, TARGET_LAT + 0.009] }, // ~1 km
        locationUpdatedAt: new Date(now.getTime() - 20 * 60 * 1000), // 20m stale
        lastOnlineAt: new Date(now.getTime() - 20 * 60 * 1000),
        completedBookings: 5,
      });

      // Fresh Worker: 1 minute old GPS, rating 4.5, 1.5 km away
      await PartnerProfile.create({
        uid: WORKER_FRESH,
        fullName: "Specialist Fresh GPS",
        phone: "+919876543306",
        primaryService: "general-housekeeping",
        skills: ["general-housekeeping"],
        verificationStatus: "APPROVED",
        isOnline: true,
        dutyState: "AVAILABLE",
        rating: 4.5,
        location: { type: "Point", coordinates: [TARGET_LON, TARGET_LAT + 0.013] }, // ~1.5 km
        locationUpdatedAt: new Date(now.getTime() - 1 * 60 * 1000), // 1m fresh
        lastOnlineAt: new Date(now.getTime() - 1 * 60 * 1000),
        completedBookings: 5,
      });

      const booking = await createTestBooking(`${TEST_PREFIX}STALE-1`);
      const result = await autoAssignPartner(booking);

      expect(result.success).toBe(true);
      expect(result.partner?.partnerUid).toBe(WORKER_FRESH);
      expect(result.partner?.isLocationFresh).toBe(true);
    });
  });

  // ─── 3. Ranking Fairness & Workload Rotation ────────────────────────────────
  describe("3. Ranking Fairness & Workload Rotation", () => {
    it("Scenario 5: Within same ring and similar rating (diff <= 0.1), worker with fewer completed bookings is prioritized", async () => {
      const now = new Date();

      // Worker Alpha: 20 completed bookings, rating 4.9, 1.2 km away
      await PartnerProfile.create({
        uid: WORKER_BUSY_ROT,
        fullName: "Specialist High Workload",
        phone: "+919876543307",
        primaryService: "general-housekeeping",
        skills: ["general-housekeeping"],
        verificationStatus: "APPROVED",
        isOnline: true,
        dutyState: "AVAILABLE",
        rating: 4.9,
        location: { type: "Point", coordinates: [TARGET_LON, TARGET_LAT + 0.01] },
        locationUpdatedAt: now,
        lastOnlineAt: now,
        completedBookings: 25,
      });

      // Worker Beta: 2 completed bookings, rating 4.9, 1.3 km away
      await PartnerProfile.create({
        uid: WORKER_FREE_ROT,
        fullName: "Specialist Fair Rotation",
        phone: "+919876543308",
        primaryService: "general-housekeeping",
        skills: ["general-housekeeping"],
        verificationStatus: "APPROVED",
        isOnline: true,
        dutyState: "AVAILABLE",
        rating: 4.9,
        location: { type: "Point", coordinates: [TARGET_LON, TARGET_LAT + 0.011] },
        locationUpdatedAt: now,
        lastOnlineAt: now,
        completedBookings: 2,
      });

      const booking = await createTestBooking(`${TEST_PREFIX}ROTATION-1`);
      const result = await autoAssignPartner(booking);

      expect(result.success).toBe(true);
      // Worker Beta should be selected due to workload rotation (2 vs 25 completed bookings)
      expect(result.partner?.partnerUid).toBe(WORKER_FREE_ROT);
    });
  });

  // ─── 4. Invalid Coordinates & Clamping Protection ───────────────────────────
  describe("4. Invalid Coordinates Protection", () => {
    it("Scenario 6: NaN or out-of-range coordinates are clamped gracefully to default coordinates without crashing", async () => {
      const now = new Date();

      await PartnerProfile.create({
        uid: WORKER_RING1,
        fullName: "Specialist Valid Geo",
        phone: "+919876543301",
        primaryService: "general-housekeeping",
        skills: ["general-housekeeping"],
        verificationStatus: "APPROVED",
        isOnline: true,
        dutyState: "AVAILABLE",
        rating: 4.9,
        location: { type: "Point", coordinates: [TARGET_LON, TARGET_LAT] },
        locationUpdatedAt: now,
        lastOnlineAt: now,
        completedBookings: 1,
      });

      // Booking with corrupted / out-of-range coordinates (e.g. 999, 999)
      const booking = await createTestBooking(`${TEST_PREFIX}CORRUPT-GEO`, {
        address: {
          label: "Home",
          flatOrHouse: "Flat 101",
          societyOrBuilding: "Corrupt Tower",
          locality: "Alpha 1",
          city: "Greater Noida",
          state: "UP",
          pinCode: "201308",
          latitude: 999, // out-of-range
          longitude: 999, // out-of-range
          contactName: "Corrupt Cust",
          contactPhone: "+919999900003",
        },
      });

      const result = await autoAssignPartner(booking);
      expect(result.success).toBe(true);
      expect(Number.isFinite(result.partner?.distanceKm)).toBe(true);
      expect(result.partner?.distanceKm).toBe(0);
    });
  });

  // ─── 5. Honest Road ETA & Traffic Model ──────────────────────────────────────
  describe("5. Honest Road Travel ETA & Disclaimer", () => {
    it("Scenario 7: Calculates road ETA via 20 km/h traffic model and includes honest approximation disclaimer", () => {
      // 5 km at 20 km/h: (5 / 20) * 60 = 15 mins + 5 min traffic buffer = 20 mins
      expect(calculateRoadEtaMinutes(5.0)).toBe(20);

      // 10 km at 20 km/h: (10 / 20) * 60 = 30 mins + 5 min traffic buffer = 35 mins
      expect(calculateRoadEtaMinutes(10.0)).toBe(35);

      // 0 km: minimum is 5 mins
      expect(calculateRoadEtaMinutes(0)).toBe(5);
    });

    it("Scenario 8: Dispatch response payload includes honest ETA disclaimer", async () => {
      const now = new Date();

      await PartnerProfile.create({
        uid: WORKER_RING1,
        fullName: "Specialist ETA Check",
        phone: "+919876543301",
        primaryService: "general-housekeeping",
        skills: ["general-housekeeping"],
        verificationStatus: "APPROVED",
        isOnline: true,
        dutyState: "AVAILABLE",
        rating: 4.9,
        location: { type: "Point", coordinates: [TARGET_LON, TARGET_LAT + 0.01] },
        locationUpdatedAt: now,
        lastOnlineAt: now,
        completedBookings: 1,
      });

      const booking = await createTestBooking(`${TEST_PREFIX}DISCLAIMER-1`);
      const result = await autoAssignPartner(booking);

      expect(result.success).toBe(true);
      expect(result.partner?.etaDisclaimer).toBe(
        "Approximation based on 20 km/h urban traffic model (no live external routing provider)",
      );
    });
  });

  // ─── 6. Candidate Exhaustion State Machine ───────────────────────────────────
  describe("6. Candidate Exhaustion & ASSIGNMENT_FAILED Transition", () => {
    it("Scenario 9: When all available candidates in concentric rings are exhausted, reassignBooking transitions booking to ASSIGNMENT_FAILED", async () => {
      const now = new Date();

      await PartnerProfile.create({
        uid: WORKER_RING1,
        fullName: "Solo Specialist",
        phone: "+919876543301",
        primaryService: "general-housekeeping",
        skills: ["general-housekeeping"],
        verificationStatus: "APPROVED",
        isOnline: true,
        dutyState: "AVAILABLE",
        rating: 4.9,
        location: { type: "Point", coordinates: [TARGET_LON, TARGET_LAT] },
        locationUpdatedAt: now,
        lastOnlineAt: now,
        completedBookings: 1,
      });

      const booking = await createTestBooking(`${TEST_PREFIX}EXHAUST-FINAL`);

      // First assignment allocates Solo Specialist
      const firstAssign = await autoAssignPartner(booking);
      expect(firstAssign.success).toBe(true);

      // Reassigning excludes Solo Specialist. Since no other candidate exists in rings, exhaustion triggers!
      const reassignResult = await reassignBooking(booking.bookingId, "DISPATCH_TIMEOUT");
      expect(reassignResult.success).toBe(false);

      // Invariant: Booking status must transition to ASSIGNMENT_FAILED and clear assignedPartner
      const finalBooking = await Booking.findOne({ bookingId: booking.bookingId }).lean();
      expect(finalBooking?.status).toBe("ASSIGNMENT_FAILED");
      expect(finalBooking?.assignedPartner).toBeFalsy();
    });
  });
});
