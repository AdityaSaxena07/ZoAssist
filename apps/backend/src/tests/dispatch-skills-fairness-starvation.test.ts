import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { connectMongo } from "../lib/mongodb.js";
import { Booking } from "../models/Booking.js";
import { PartnerProfile } from "../models/Other.js";
import { Assignment } from "../models/Assignment.js";
import { autoAssignPartner } from "../services/partner-assignment.js";

describe("STAGE 55: Dispatch Matching, Skills Fallback, Fairness & Starvation Defense (CDE-004)", () => {
  const TEST_PREFIX = "BK-DISP-MATCH-";
  const TARGET_LAT = 28.474;
  const TARGET_LON = 77.503;

  const WORKER_NEW_UNRATED = "ptr-disp-new-unrated";
  const WORKER_ESTABLISHED_49 = "ptr-disp-est-49";
  const WORKER_POOR_42 = "ptr-disp-poor-42";
  const WORKER_TOP_50 = "ptr-disp-top-50";
  const WORKER_COOK_ONLY = "ptr-disp-cook-only";
  const WORKER_CLEANER_ONLY = "ptr-disp-cleaner-only";
  const WORKER_MULTI_SKILLED = "ptr-disp-multi-skilled";

  const ALL_TEST_WORKERS = [
    WORKER_NEW_UNRATED,
    WORKER_ESTABLISHED_49,
    WORKER_POOR_42,
    WORKER_TOP_50,
    WORKER_COOK_ONLY,
    WORKER_CLEANER_ONLY,
    WORKER_MULTI_SKILLED,
  ];

  async function createTestBooking(bookingId: string, overrides: Record<string, any> = {}) {
    return Booking.create({
      bookingId,
      quoteId: `q-${bookingId}`,
      customerUid: "usr-disp-cust",
      serviceAreaId: "greater-noida",
      items: [
        {
          serviceId: "general-housekeeping",
          serviceName: "Housekeeping",
          taskOptionId: "opt-disp",
          taskOptionName: "Regular",
          qty: 1,
          unitPaise: 29900,
          totalPaise: 29900,
        },
      ],
      address: {
        label: "Home",
        flatOrHouse: "Flat 101",
        societyOrBuilding: "Dispatch Tower",
        locality: "Alpha 1",
        city: "Greater Noida",
        state: "UP",
        pinCode: "201308",
        latitude: TARGET_LAT,
        longitude: TARGET_LON,
        contactName: "Dispatch Customer",
        contactPhone: "+919999900004",
      },
      location: { type: "Point", coordinates: [TARGET_LON, TARGET_LAT] },
      scheduledDate: "2030-11-28",
      scheduledWindowStart: "10:00",
      scheduledWindowEnd: "12:00",
      availabilitySlotId: "slot-disp-test",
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

  async function cleanupTestData() {
    await Booking.deleteMany({ bookingId: { $regex: `^${TEST_PREFIX}` } });
    await Assignment.deleteMany({ bookingId: { $regex: `^${TEST_PREFIX}` } });
    await PartnerProfile.deleteMany({ uid: { $in: ALL_TEST_WORKERS } });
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
      { $set: { isOnline: false, dutyState: "OFFLINE" } },
    );
  });

  // ─── 1. Cold-Start Starvation & Rating Fairness ──────────────────────────────
  describe("1. Cold-Start Starvation & Rating Fairness", () => {
    it("1. cold-start starvation defense: newly onboarded specialist with unrated rating (null) and 0 jobs is prioritized over established 4.9 specialist with high workload", async () => {
      const now = new Date();

      // Established specialist: 4.9 rating, 30 completed jobs, 1.2 km away
      await PartnerProfile.create({
        uid: WORKER_ESTABLISHED_49,
        fullName: "Specialist Established",
        phone: "+919876543401",
        primaryService: "general-housekeeping",
        skills: ["general-housekeeping"],
        verificationStatus: "APPROVED",
        isOnline: true,
        dutyState: "AVAILABLE",
        rating: 4.9,
        location: { type: "Point", coordinates: [TARGET_LON, TARGET_LAT + 0.010] }, // ~1.1 km
        locationUpdatedAt: now,
        lastOnlineAt: now,
        completedBookings: 30,
      });

      // Newly onboarded specialist: unrated (null), 0 completed jobs, 1.3 km away
      await PartnerProfile.create({
        uid: WORKER_NEW_UNRATED,
        fullName: "Specialist New Cohort",
        phone: "+919876543402",
        primaryService: "general-housekeeping",
        skills: ["general-housekeeping"],
        verificationStatus: "APPROVED",
        isOnline: true,
        dutyState: "AVAILABLE",
        rating: null,
        location: { type: "Point", coordinates: [TARGET_LON, TARGET_LAT + 0.011] }, // ~1.2 km
        locationUpdatedAt: now,
        lastOnlineAt: now,
        completedBookings: 0,
      });

      const booking = await createTestBooking(`${TEST_PREFIX}STARVE-01`);
      const result = await autoAssignPartner(booking);

      expect(result.success).toBe(true);
      // New specialist receives baseline 4.85; |4.9 - 4.85| = 0.05 <= 0.1, so workload rotation breaks tie in favor of 0-job newcomer!
      expect(result.partner?.partnerUid).toBe(WORKER_NEW_UNRATED);
    });

    it("2. poor performance defense: newly verified specialist (baseline 4.85) is prioritized over poorly rated 4.2 specialist", async () => {
      const now = new Date();

      // Poorly rated specialist: 4.2 rating, 2 completed bookings, 1.0 km away
      await PartnerProfile.create({
        uid: WORKER_POOR_42,
        fullName: "Specialist Low Rating",
        phone: "+919876543403",
        primaryService: "general-housekeeping",
        skills: ["general-housekeeping"],
        verificationStatus: "APPROVED",
        isOnline: true,
        dutyState: "AVAILABLE",
        rating: 4.2,
        location: { type: "Point", coordinates: [TARGET_LON, TARGET_LAT + 0.009] }, // ~1.0 km
        locationUpdatedAt: now,
        lastOnlineAt: now,
        completedBookings: 2,
      });

      // Newly verified specialist: unrated (null), 0 completed bookings, 1.4 km away
      await PartnerProfile.create({
        uid: WORKER_NEW_UNRATED,
        fullName: "Specialist New Cohort",
        phone: "+919876543402",
        primaryService: "general-housekeeping",
        skills: ["general-housekeeping"],
        verificationStatus: "APPROVED",
        isOnline: true,
        dutyState: "AVAILABLE",
        rating: null,
        location: { type: "Point", coordinates: [TARGET_LON, TARGET_LAT + 0.012] }, // ~1.4 km
        locationUpdatedAt: now,
        lastOnlineAt: now,
        completedBookings: 0,
      });

      const booking = await createTestBooking(`${TEST_PREFIX}POOR-02`);
      const result = await autoAssignPartner(booking);

      expect(result.success).toBe(true);
      // 4.85 baseline - 4.2 = 0.65 > 0.1; new verified partner wins over poorly rated partner!
      expect(result.partner?.partnerUid).toBe(WORKER_NEW_UNRATED);
    });

    it("3. top-tier rating priority: verified 5.0 specialist maintains priority over unrated specialist", async () => {
      const now = new Date();

      // Top-tier specialist: 5.0 rating, 10 completed bookings, 1.3 km away
      await PartnerProfile.create({
        uid: WORKER_TOP_50,
        fullName: "Specialist Top Tier",
        phone: "+919876543404",
        primaryService: "general-housekeeping",
        skills: ["general-housekeeping"],
        verificationStatus: "APPROVED",
        isOnline: true,
        dutyState: "AVAILABLE",
        rating: 5.0,
        location: { type: "Point", coordinates: [TARGET_LON, TARGET_LAT + 0.011] }, // ~1.2 km
        locationUpdatedAt: now,
        lastOnlineAt: now,
        completedBookings: 10,
      });

      // Newly verified specialist: unrated (null), 0 completed bookings, 1.2 km away
      await PartnerProfile.create({
        uid: WORKER_NEW_UNRATED,
        fullName: "Specialist New Cohort",
        phone: "+919876543402",
        primaryService: "general-housekeeping",
        skills: ["general-housekeeping"],
        verificationStatus: "APPROVED",
        isOnline: true,
        dutyState: "AVAILABLE",
        rating: null,
        location: { type: "Point", coordinates: [TARGET_LON, TARGET_LAT + 0.010] }, // ~1.1 km
        locationUpdatedAt: now,
        lastOnlineAt: now,
        completedBookings: 0,
      });

      const booking = await createTestBooking(`${TEST_PREFIX}TOP-03`);
      const result = await autoAssignPartner(booking);

      expect(result.success).toBe(true);
      // 5.0 - 4.85 = 0.15 > 0.1; top 5.0 star rating retains priority
      expect(result.partner?.partnerUid).toBe(WORKER_TOP_50);
    });
  });

  // ─── 2. Skills Fallback & Cross-Domain Isolation ─────────────────────────────
  describe("2. Skills Fallback & Cross-Domain Isolation", () => {
    it("4. strict skill matching: booking for home-cook-service fails when only housekeeping specialists are online", async () => {
      const now = new Date();

      // Online cleaner only
      await PartnerProfile.create({
        uid: WORKER_CLEANER_ONLY,
        fullName: "Cleaner Only Specialist",
        phone: "+919876543405",
        primaryService: "general-housekeeping",
        skills: ["general-housekeeping", "utensil-washing", "floor-cleaning"],
        verificationStatus: "APPROVED",
        isOnline: true,
        dutyState: "AVAILABLE",
        rating: 4.9,
        location: { type: "Point", coordinates: [TARGET_LON, TARGET_LAT + 0.010] },
        locationUpdatedAt: now,
        lastOnlineAt: now,
        completedBookings: 5,
      });

      // Customer orders home-cook-service
      const booking = await createTestBooking(`${TEST_PREFIX}COOK-FAIL`, {
        items: [
          {
            serviceId: "home-cook-service",
            serviceName: "Home Cook",
            taskOptionId: "opt-cook",
            taskOptionName: "2 Meals",
            qty: 1,
            unitPaise: 49900,
            totalPaise: 49900,
          },
        ],
      });

      const result = await autoAssignPartner(booking);

      // Must fail closed: never dispatch an unqualified cleaner to cook
      expect(result.success).toBe(false);
      expect(result.reason).toContain("No eligible approved partners with matching skills available for dispatch");

      const refreshed = await Booking.findOne({ bookingId: booking.bookingId }).lean();
      expect(refreshed?.assignedPartner?.partnerUid).toBeFalsy();
    });

    it("5. housekeeping sub-service matching: general-housekeeping specialist can serve utensil-washing or floor-cleaning", async () => {
      const now = new Date();

      await PartnerProfile.create({
        uid: WORKER_CLEANER_ONLY,
        fullName: "Housekeeping Specialist",
        phone: "+919876543405",
        primaryService: "general-housekeeping",
        skills: ["general-housekeeping"],
        verificationStatus: "APPROVED",
        isOnline: true,
        dutyState: "AVAILABLE",
        rating: 4.9,
        location: { type: "Point", coordinates: [TARGET_LON, TARGET_LAT + 0.010] },
        locationUpdatedAt: now,
        lastOnlineAt: now,
        completedBookings: 5,
      });

      // Customer orders utensil washing
      const booking = await createTestBooking(`${TEST_PREFIX}UTENSIL-OK`, {
        items: [
          {
            serviceId: "utensil-washing",
            serviceName: "Utensil Washing",
            taskOptionId: "opt-utensils",
            taskOptionName: "1 Sink Load",
            qty: 1,
            unitPaise: 12900,
            totalPaise: 12900,
          },
        ],
      });

      const result = await autoAssignPartner(booking);

      expect(result.success).toBe(true);
      expect(result.partner?.partnerUid).toBe(WORKER_CLEANER_ONLY);
    });

    it("6. culinary specialization matching: home-cook-service booking is offered strictly to cook, never to a general cleaner", async () => {
      const now = new Date();

      // Cleaner online closer (1.0 km)
      await PartnerProfile.create({
        uid: WORKER_CLEANER_ONLY,
        fullName: "Cleaner Near",
        phone: "+919876543405",
        primaryService: "general-housekeeping",
        skills: ["general-housekeeping"],
        verificationStatus: "APPROVED",
        isOnline: true,
        dutyState: "AVAILABLE",
        rating: 5.0,
        location: { type: "Point", coordinates: [TARGET_LON, TARGET_LAT + 0.009] }, // 1.0 km
        locationUpdatedAt: now,
        lastOnlineAt: now,
        completedBookings: 0,
      });

      // Cook online further away in Ring 1 (2.0 km)
      await PartnerProfile.create({
        uid: WORKER_COOK_ONLY,
        fullName: "Chef Ramesh",
        phone: "+919876543406",
        primaryService: "home-cook-service",
        skills: ["home-cook-service", "north-indian"],
        verificationStatus: "APPROVED",
        isOnline: true,
        dutyState: "AVAILABLE",
        rating: 4.9,
        location: { type: "Point", coordinates: [TARGET_LON, TARGET_LAT + 0.018] }, // 2.0 km
        locationUpdatedAt: now,
        lastOnlineAt: now,
        completedBookings: 10,
      });

      const booking = await createTestBooking(`${TEST_PREFIX}COOK-MATCH`, {
        items: [
          {
            serviceId: "home-cook-service",
            serviceName: "Home Cook",
            taskOptionId: "opt-cook",
            taskOptionName: "2 Meals",
            qty: 1,
            unitPaise: 49900,
            totalPaise: 49900,
          },
        ],
      });

      const result = await autoAssignPartner(booking);

      expect(result.success).toBe(true);
      // Chef Ramesh is chosen because cleaner does not possess culinary skills
      expect(result.partner?.partnerUid).toBe(WORKER_COOK_ONLY);
    });

    it("7. cook specialization boundary: pure home cook without housekeeping skills is excluded from housekeeping bookings", async () => {
      const now = new Date();

      // Only a pure cook is online
      await PartnerProfile.create({
        uid: WORKER_COOK_ONLY,
        fullName: "Chef Ramesh",
        phone: "+919876543406",
        primaryService: "home-cook-service",
        skills: ["home-cook-service"],
        verificationStatus: "APPROVED",
        isOnline: true,
        dutyState: "AVAILABLE",
        rating: 4.9,
        location: { type: "Point", coordinates: [TARGET_LON, TARGET_LAT + 0.010] },
        locationUpdatedAt: now,
        lastOnlineAt: now,
        completedBookings: 10,
      });

      // Customer orders housekeeping
      const booking = await createTestBooking(`${TEST_PREFIX}COOK-NO-CLEAN`, {
        items: [
          {
            serviceId: "general-housekeeping",
            serviceName: "Housekeeping",
            taskOptionId: "opt-hk",
            taskOptionName: "Regular",
            qty: 1,
            unitPaise: 29900,
            totalPaise: 29900,
          },
        ],
      });

      const result = await autoAssignPartner(booking);

      // Must fail closed: never dispatch an unqualified cook for housekeeping
      expect(result.success).toBe(false);
      expect(result.reason).toContain("No eligible approved partners with matching skills available for dispatch");
    });

    it("8. multi-service composite booking requires partner to cover all requested services", async () => {
      const now = new Date();

      // Specialist A: Cook only
      await PartnerProfile.create({
        uid: WORKER_COOK_ONLY,
        fullName: "Chef Only",
        phone: "+919876543406",
        primaryService: "home-cook-service",
        skills: ["home-cook-service"],
        verificationStatus: "APPROVED",
        isOnline: true,
        dutyState: "AVAILABLE",
        rating: 4.9,
        location: { type: "Point", coordinates: [TARGET_LON, TARGET_LAT + 0.009] },
        locationUpdatedAt: now,
        lastOnlineAt: now,
        completedBookings: 0,
      });

      // Specialist B: Multi-skilled cook who also does utensil washing
      await PartnerProfile.create({
        uid: WORKER_MULTI_SKILLED,
        fullName: "Multi Skilled Specialist",
        phone: "+919876543407",
        primaryService: "home-cook-service",
        skills: ["home-cook-service", "utensil-washing"],
        verificationStatus: "APPROVED",
        isOnline: true,
        dutyState: "AVAILABLE",
        rating: 4.9,
        location: { type: "Point", coordinates: [TARGET_LON, TARGET_LAT + 0.011] },
        locationUpdatedAt: now,
        lastOnlineAt: now,
        completedBookings: 5,
      });

      // Booking requires BOTH cooking and utensil washing
      const booking = await createTestBooking(`${TEST_PREFIX}MULTI-SERVICE`, {
        items: [
          {
            serviceId: "home-cook-service",
            serviceName: "Home Cook",
            taskOptionId: "opt-cook",
            taskOptionName: "Lunch",
            qty: 1,
            unitPaise: 39900,
            totalPaise: 39900,
          },
          {
            serviceId: "utensil-washing",
            serviceName: "Utensil Washing",
            taskOptionId: "opt-utensil",
            taskOptionName: "Sink Load",
            qty: 1,
            unitPaise: 12900,
            totalPaise: 12900,
          },
        ],
      });

      const result = await autoAssignPartner(booking);

      expect(result.success).toBe(true);
      // Only Specialist B covers both services
      expect(result.partner?.partnerUid).toBe(WORKER_MULTI_SKILLED);
    });
  });
});
