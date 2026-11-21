import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { connectMongo } from "../lib/mongodb.js";
import { Booking } from "../models/Booking.js";
import { PartnerProfile } from "../models/Other.js";
import { Assignment } from "../models/Assignment.js";
import {
  autoAssignPartner,
  reassignBooking,
  sweepExpiredOffers,
  MAX_LOCATION_STALENESS_MS,
} from "../services/partner-assignment.js";

describe("TSK-DISPATCH-AUTO-001: Instant Dispatch Engine & Geospatial Assignment CAS", () => {
  const TEST_PREFIX = "BK-DISP-";
  const TARGET_LAT = 28.474;
  const TARGET_LON = 77.503;

  const PARTNER_FRESH_RING1 = "ptr-disp-fresh-r1";
  const PARTNER_STALE_RING1 = "ptr-disp-stale-r1";
  const PARTNER_RING2 = "ptr-disp-r2";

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
          taskOptionId: "opt-1",
          taskOptionName: "Regular",
          qty: 1,
          unitPaise: 29900,
          totalPaise: 29900,
        },
      ],
      address: {
        label: "Home",
        flatOrHouse: "Flat 101",
        societyOrBuilding: "Galaxy Heights",
        locality: "Knowledge Park",
        city: "Greater Noida",
        state: "UP",
        pinCode: "201308",
        latitude: TARGET_LAT,
        longitude: TARGET_LON,
        contactName: "Test Customer",
        contactPhone: "+919999900001",
      },
      location: { type: "Point", coordinates: [TARGET_LON, TARGET_LAT] },
      scheduledDate: "2026-11-25",
      scheduledWindowStart: "10:00",
      scheduledWindowEnd: "11:00",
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

  beforeAll(async () => {
    await connectMongo();
  });

  afterAll(async () => {
    await PartnerProfile.deleteMany({
      uid: { $in: [PARTNER_FRESH_RING1, PARTNER_STALE_RING1, PARTNER_RING2] },
    });
    await Booking.deleteMany({ bookingId: { $regex: `^${TEST_PREFIX}` } });
    await Assignment.deleteMany({ bookingId: { $regex: `^${TEST_PREFIX}` } });
  });

  beforeEach(async () => {
    await Booking.deleteMany({
      $or: [
        { bookingId: { $regex: `^${TEST_PREFIX}` } },
        { "assignedPartner.partnerUid": { $in: [PARTNER_FRESH_RING1, PARTNER_STALE_RING1, PARTNER_RING2] } },
      ],
    });
    await Assignment.deleteMany({
      $or: [
        { bookingId: { $regex: `^${TEST_PREFIX}` } },
        { partnerUid: { $in: [PARTNER_FRESH_RING1, PARTNER_STALE_RING1, PARTNER_RING2] } },
      ],
    });
    await PartnerProfile.deleteMany({
      uid: { $in: [PARTNER_FRESH_RING1, PARTNER_STALE_RING1, PARTNER_RING2] },
    });

    // Isolate test: set non-test partners offline so only our controlled candidates participate
    await PartnerProfile.updateMany(
      { uid: { $nin: [PARTNER_FRESH_RING1, PARTNER_STALE_RING1, PARTNER_RING2] } },
      { $set: { isOnline: false } },
    );

    const now = new Date();

    // 1. Fresh specialist in Ring 1 (~1.8 km away, fresh GPS from 2 minutes ago)
    await PartnerProfile.create({
      uid: PARTNER_FRESH_RING1,
      fullName: "Fresh Specialist Ring 1",
      phone: "+919876543201",
      primaryService: "general-housekeeping",
      skills: ["general-housekeeping", "cleaning"],
      verificationStatus: "APPROVED",
      isOnline: true,
      dutyState: "AVAILABLE",
      rating: 4.8,
      location: {
        type: "Point",
        coordinates: [77.515, 28.485], // ~1.8 km
      },
      locationUpdatedAt: new Date(now.getTime() - 2 * 60 * 1000), // 2 min ago
      lastOnlineAt: new Date(now.getTime() - 2 * 60 * 1000),
    });

    // 2. Stale specialist in Ring 1 (~0.8 km away, but location is 45 min stale > 15 min limit)
    await PartnerProfile.create({
      uid: PARTNER_STALE_RING1,
      fullName: "Stale Specialist Ring 1",
      phone: "+919876543202",
      primaryService: "general-housekeeping",
      skills: ["general-housekeeping", "cleaning"],
      verificationStatus: "APPROVED",
      isOnline: true,
      dutyState: "AVAILABLE",
      rating: 5.0, // Higher rating, but stale coordinates
      location: {
        type: "Point",
        coordinates: [77.508, 28.478], // ~0.8 km
      },
      locationUpdatedAt: new Date(now.getTime() - 45 * 60 * 1000), // 45 min ago (STALE)
      lastOnlineAt: new Date(now.getTime() - 45 * 60 * 1000),
    });

    // 3. Specialist in Ring 2 (~5.2 km away, fresh GPS)
    await PartnerProfile.create({
      uid: PARTNER_RING2,
      fullName: "Specialist Ring 2",
      phone: "+919876543203",
      primaryService: "general-housekeeping",
      skills: ["general-housekeeping"],
      verificationStatus: "APPROVED",
      isOnline: true,
      dutyState: "AVAILABLE",
      rating: 4.9,
      location: {
        type: "Point",
        coordinates: [77.545, 28.51], // ~5.2 km
      },
      locationUpdatedAt: new Date(now.getTime() - 1 * 60 * 1000),
      lastOnlineAt: new Date(now.getTime() - 1 * 60 * 1000),
    });
  });

  describe("1. Location Freshness & Staleness Prioritization", () => {
    it("prioritizes fresh GPS specialist over stale GPS specialist despite higher rating", async () => {
      const bookingId = `${TEST_PREFIX}FRESH-001`;
      await createTestBooking(bookingId);

      const result = await autoAssignPartner(bookingId);

      expect(result.success).toBe(true);
      // Candidate with fresh GPS must be selected over the stale 5.0 candidate
      expect(result.partner?.partnerUid).toBe(PARTNER_FRESH_RING1);
      expect(result.partner?.isLocationFresh).toBe(true);
      expect(result.partner?.locationAgeMs).toBeLessThanOrEqual(MAX_LOCATION_STALENESS_MS);

      // Verify active assignment was linked on the partner profile
      const profile = await PartnerProfile.findOne({ uid: PARTNER_FRESH_RING1 }).lean();
      expect(profile?.activeAssignment).toBeDefined();
    });
  });

  describe("2. Concentric Ring Distance Expansion", () => {
    it("cascades to Ring 2 when all Ring 1 candidates are excluded", async () => {
      const bookingId = `${TEST_PREFIX}RING2-002`;
      await createTestBooking(bookingId);

      // Exclude both Ring 1 partners
      const result = await autoAssignPartner(bookingId, [PARTNER_FRESH_RING1, PARTNER_STALE_RING1]);

      expect(result.success).toBe(true);
      expect(result.partner?.partnerUid).toBe(PARTNER_RING2);
      expect(result.partner?.searchRing).toContain("Neighborhood Cluster (3 - 7km)");
    });
  });

  describe("3. Multi-Offer Concurrency & Race Protection", () => {
    it("excludes specialists who currently hold an active in-flight 45s offer on another booking", async () => {
      const booking1 = `${TEST_PREFIX}MULTI-003A`;
      const booking2 = `${TEST_PREFIX}MULTI-003B`;

      await createTestBooking(booking1);
      await createTestBooking(booking2);

      // Dispatch booking 1: claims PARTNER_FRESH_RING1
      const res1 = await autoAssignPartner(booking1);
      expect(res1.success).toBe(true);
      expect(res1.partner?.partnerUid).toBe(PARTNER_FRESH_RING1);

      // Dispatch booking 2 concurrently: PARTNER_FRESH_RING1 has active unexpired offer, so engine must NOT double-offer
      const res2 = await autoAssignPartner(booking2);
      expect(res2.success).toBe(true);
      expect(res2.partner?.partnerUid).not.toBe(PARTNER_FRESH_RING1);
      // Receives next candidate (Stale Ring 1 or Ring 2)
      expect([PARTNER_STALE_RING1, PARTNER_RING2]).toContain(res2.partner?.partnerUid);
    });
  });

  describe("4. Atomic Compare-And-Swap (CAS) Protection", () => {
    it("fails closed when booking was cancelled concurrently before assignment is attached", async () => {
      const bookingId = `${TEST_PREFIX}CAS-004`;
      await createTestBooking(bookingId, {
        status: "CANCELLED", // Already cancelled
        paymentStatus: "REFUNDED",
      });

      const res = await autoAssignPartner(bookingId);
      expect(res.success).toBe(false);
      expect(res.reason).toContain("concurrently claimed or cancelled");

      // Verify no assignment document was created
      const asg = await Assignment.findOne({ bookingId });
      expect(asg).toBeNull();
    });
  });

  describe("5. Reassignment & Exhaustion State Machine", () => {
    it("marks booking as ASSIGNMENT_FAILED when all concentric rings and candidates are exhausted", async () => {
      const bookingId = `${TEST_PREFIX}EXHAUST-005`;
      await createTestBooking(bookingId);

      // Initial assignment
      await autoAssignPartner(bookingId);

      // Reassign repeatedly until all 3 candidates are exhausted
      await reassignBooking(bookingId, "DISPATCH_TIMEOUT");
      await reassignBooking(bookingId, "DISPATCH_TIMEOUT");
      const finalReassign = await reassignBooking(bookingId, "DISPATCH_TIMEOUT");

      expect(finalReassign.success).toBe(false);

      // Booking status must transition to ASSIGNMENT_FAILED
      const booking = await Booking.findOne({ bookingId }).lean();
      expect(booking?.status).toBe("ASSIGNMENT_FAILED");
      expect(booking?.assignedPartner).toBeNull();
    });

    it("clears partner activeAssignment when offer is swept upon expiration", async () => {
      const bookingId = `${TEST_PREFIX}SWEEP-006`;
      await createTestBooking(bookingId);

      const assignRes = await autoAssignPartner(bookingId);
      const assignedUid = assignRes.partner!.partnerUid;

      // Force assignment offer expiry into the past
      await Assignment.updateOne(
        { bookingId, partnerUid: assignedUid },
        { $set: { assignmentExpiresAt: new Date(Date.now() - 5000) } },
      );

      // Clean other stale test offers so sweeper only operates on this booking
      await Assignment.deleteMany({ status: "OFFERED", bookingId: { $ne: bookingId } });

      // Run sweeper
      await sweepExpiredOffers();

      // Verify the assignment status is EXPIRED
      const asg = await Assignment.findOne({ bookingId, partnerUid: assignedUid }).lean();
      expect(asg?.status).toBe("EXPIRED");

      // Verify partner's activeAssignment was cleared
      const profile = await PartnerProfile.findOne({ uid: assignedUid }).lean();
      expect(profile?.activeAssignment).toBeNull();
    });
  });
});
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { connectMongo } from "../lib/mongodb.js";
import { Booking } from "../models/Booking.js";
import { PartnerProfile } from "../models/Other.js";
import { Assignment } from "../models/Assignment.js";
import {
  autoAssignPartner,
  reassignBooking,
  sweepExpiredOffers,
  MAX_LOCATION_STALENESS_MS,
} from "../services/partner-assignment.js";

describe("TSK-DISPATCH-AUTO-001: Instant Dispatch Engine & Geospatial Assignment CAS", () => {
  const TEST_PREFIX = "BK-DISP-";
  const TARGET_LAT = 28.474;
  const TARGET_LON = 77.503;

  const PARTNER_FRESH_RING1 = "ptr-disp-fresh-r1";
  const PARTNER_STALE_RING1 = "ptr-disp-stale-r1";
  const PARTNER_RING2 = "ptr-disp-r2";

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
          taskOptionId: "opt-1",
          taskOptionName: "Regular",
          qty: 1,
          unitPaise: 29900,
          totalPaise: 29900,
        },
      ],
      address: {
        label: "Home",
        flatOrHouse: "Flat 101",
        societyOrBuilding: "Galaxy Heights",
        locality: "Knowledge Park",
        city: "Greater Noida",
        state: "UP",
        pinCode: "201308",
        latitude: TARGET_LAT,
        longitude: TARGET_LON,
        contactName: "Test Customer",
        contactPhone: "+919999900001",
      },
      location: { type: "Point", coordinates: [TARGET_LON, TARGET_LAT] },
      scheduledDate: "2026-11-25",
      scheduledWindowStart: "10:00",
      scheduledWindowEnd: "11:00",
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

  beforeAll(async () => {
    await connectMongo();
  });

  afterAll(async () => {
    await PartnerProfile.deleteMany({
      uid: { $in: [PARTNER_FRESH_RING1, PARTNER_STALE_RING1, PARTNER_RING2] },
    });
    await Booking.deleteMany({
      $or: [
        { bookingId: { $regex: `^${TEST_PREFIX}` } },
        { "assignedPartner.partnerUid": { $in: [PARTNER_FRESH_RING1, PARTNER_STALE_RING1, PARTNER_RING2] } },
      ],
    });
    await Assignment.deleteMany({
      $or: [
        { bookingId: { $regex: `^${TEST_PREFIX}` } },
        { partnerUid: { $in: [PARTNER_FRESH_RING1, PARTNER_STALE_RING1, PARTNER_RING2] } },
      ],
    });
  });

  beforeEach(async () => {
    await Booking.deleteMany({
      $or: [
        { bookingId: { $regex: `^${TEST_PREFIX}` } },
        { "assignedPartner.partnerUid": { $in: [PARTNER_FRESH_RING1, PARTNER_STALE_RING1, PARTNER_RING2] } },
      ],
    });
    await Assignment.deleteMany({
      $or: [
        { bookingId: { $regex: `^${TEST_PREFIX}` } },
        { partnerUid: { $in: [PARTNER_FRESH_RING1, PARTNER_STALE_RING1, PARTNER_RING2] } },
      ],
    });
    await PartnerProfile.deleteMany({
      uid: { $in: [PARTNER_FRESH_RING1, PARTNER_STALE_RING1, PARTNER_RING2] },
    });

    // Isolate test: set non-test partners offline so only our controlled candidates participate
    await PartnerProfile.updateMany(
      { uid: { $nin: [PARTNER_FRESH_RING1, PARTNER_STALE_RING1, PARTNER_RING2] } },
      { $set: { isOnline: false } },
    );

    const now = new Date();

    // 1. Fresh specialist in Ring 1 (~1.8 km away, fresh GPS from 2 minutes ago)
    await PartnerProfile.create({
      uid: PARTNER_FRESH_RING1,
      fullName: "Fresh Specialist Ring 1",
      phone: "+919876543201",
      primaryService: "general-housekeeping",
      skills: ["general-housekeeping", "cleaning"],
      verificationStatus: "APPROVED",
      isOnline: true,
      dutyState: "AVAILABLE",
      rating: 4.8,
      location: {
        type: "Point",
        coordinates: [77.515, 28.485], // ~1.8 km
      },
      locationUpdatedAt: new Date(now.getTime() - 2 * 60 * 1000), // 2 min ago
      lastOnlineAt: new Date(now.getTime() - 2 * 60 * 1000),
    });

    // 2. Stale specialist in Ring 1 (~0.8 km away, but location is 45 min stale > 15 min limit)
    await PartnerProfile.create({
      uid: PARTNER_STALE_RING1,
      fullName: "Stale Specialist Ring 1",
      phone: "+919876543202",
      primaryService: "general-housekeeping",
      skills: ["general-housekeeping", "cleaning"],
      verificationStatus: "APPROVED",
      isOnline: true,
      dutyState: "AVAILABLE",
      rating: 5.0, // Higher rating, but stale coordinates
      location: {
        type: "Point",
        coordinates: [77.508, 28.478], // ~0.8 km
      },
      locationUpdatedAt: new Date(now.getTime() - 45 * 60 * 1000), // 45 min ago (STALE)
      lastOnlineAt: new Date(now.getTime() - 45 * 60 * 1000),
    });

    // 3. Specialist in Ring 2 (~5.2 km away, fresh GPS)
    await PartnerProfile.create({
      uid: PARTNER_RING2,
      fullName: "Specialist Ring 2",
      phone: "+919876543203",
      primaryService: "general-housekeeping",
      skills: ["general-housekeeping"],
      verificationStatus: "APPROVED",
      isOnline: true,
      dutyState: "AVAILABLE",
      rating: 4.9,
      location: {
        type: "Point",
        coordinates: [77.545, 28.51], // ~5.2 km
      },
      locationUpdatedAt: new Date(now.getTime() - 1 * 60 * 1000),
      lastOnlineAt: new Date(now.getTime() - 1 * 60 * 1000),
    });
  });

  describe("1. Location Freshness & Staleness Prioritization", () => {
    it("prioritizes fresh GPS specialist over stale GPS specialist despite higher rating", async () => {
      const bookingId = `${TEST_PREFIX}FRESH-001`;
      await createTestBooking(bookingId);

      const result = await autoAssignPartner(bookingId);

      expect(result.success).toBe(true);
      // Candidate with fresh GPS must be selected over the stale 5.0 candidate
      expect(result.partner?.partnerUid).toBe(PARTNER_FRESH_RING1);
      expect(result.partner?.isLocationFresh).toBe(true);
      expect(result.partner?.locationAgeMs).toBeLessThanOrEqual(MAX_LOCATION_STALENESS_MS);

      // Verify active assignment was linked on the partner profile
      const profile = await PartnerProfile.findOne({ uid: PARTNER_FRESH_RING1 }).lean();
      expect(profile?.activeAssignment).toBeDefined();
    });
  });

  describe("2. Concentric Ring Distance Expansion", () => {
    it("cascades to Ring 2 when all Ring 1 candidates are excluded", async () => {
      const bookingId = `${TEST_PREFIX}RING2-002`;
      await createTestBooking(bookingId);

      // Exclude both Ring 1 partners
      const result = await autoAssignPartner(bookingId, [PARTNER_FRESH_RING1, PARTNER_STALE_RING1]);

      expect(result.success).toBe(true);
      expect(result.partner?.partnerUid).toBe(PARTNER_RING2);
      expect(result.partner?.searchRing).toContain("Neighborhood Cluster (3 - 7km)");
    });
  });

  describe("3. Multi-Offer Concurrency & Race Protection", () => {
    it("excludes specialists who currently hold an active in-flight 45s offer on another booking", async () => {
      const booking1 = `${TEST_PREFIX}MULTI-003A`;
      const booking2 = `${TEST_PREFIX}MULTI-003B`;

      await createTestBooking(booking1);
      await createTestBooking(booking2);

      // Dispatch booking 1: claims PARTNER_FRESH_RING1
      const res1 = await autoAssignPartner(booking1);
      expect(res1.success).toBe(true);
      expect(res1.partner?.partnerUid).toBe(PARTNER_FRESH_RING1);

      // Dispatch booking 2 concurrently: PARTNER_FRESH_RING1 has active unexpired offer, so engine must NOT double-offer
      const res2 = await autoAssignPartner(booking2);
      expect(res2.success).toBe(true);
      expect(res2.partner?.partnerUid).not.toBe(PARTNER_FRESH_RING1);
      // Receives next candidate (Stale Ring 1 or Ring 2)
      expect([PARTNER_STALE_RING1, PARTNER_RING2]).toContain(res2.partner?.partnerUid);
    });
  });

  describe("4. Atomic Compare-And-Swap (CAS) Protection", () => {
    it("fails closed when booking was cancelled concurrently before assignment is attached", async () => {
      const bookingId = `${TEST_PREFIX}CAS-004`;
      await createTestBooking(bookingId, {
        status: "CANCELLED", // Already cancelled
        paymentStatus: "REFUNDED",
      });

      const res = await autoAssignPartner(bookingId);
      expect(res.success).toBe(false);
      expect(res.reason).toContain("concurrently claimed or cancelled");

      // Verify no assignment document was created
      const asg = await Assignment.findOne({ bookingId });
      expect(asg).toBeNull();
    });
  });

  describe("5. Reassignment & Exhaustion State Machine", () => {
    it("marks booking as ASSIGNMENT_FAILED when all concentric rings and candidates are exhausted", async () => {
      const bookingId = `${TEST_PREFIX}EXHAUST-005`;
      await createTestBooking(bookingId);

      // Initial assignment
      await autoAssignPartner(bookingId);

      // Reassign repeatedly until all 3 candidates are exhausted
      await reassignBooking(bookingId, "DISPATCH_TIMEOUT");
      await reassignBooking(bookingId, "DISPATCH_TIMEOUT");
      const finalReassign = await reassignBooking(bookingId, "DISPATCH_TIMEOUT");

      expect(finalReassign.success).toBe(false);

      // Booking status must transition to ASSIGNMENT_FAILED
      const booking = await Booking.findOne({ bookingId }).lean();
      expect(booking?.status).toBe("ASSIGNMENT_FAILED");
      expect(booking?.assignedPartner).toBeNull();
    });

    it("clears partner activeAssignment when offer is swept upon expiration", async () => {
      const bookingId = `${TEST_PREFIX}SWEEP-006`;
      await createTestBooking(bookingId);

      const assignRes = await autoAssignPartner(bookingId);
      const assignedUid = assignRes.partner!.partnerUid;

      // Force assignment offer expiry into the past
      await Assignment.updateOne(
        { bookingId, partnerUid: assignedUid },
        { $set: { assignmentExpiresAt: new Date(Date.now() - 5000) } },
      );

      // Clean other stale test offers so sweeper only operates on this booking
      await Assignment.deleteMany({ status: "OFFERED", bookingId: { $ne: bookingId } });

      // Run sweeper
      await sweepExpiredOffers();

      // Verify the assignment status is EXPIRED
      const asg = await Assignment.findOne({ bookingId, partnerUid: assignedUid }).lean();
      expect(asg?.status).toBe("EXPIRED");

      // Verify partner's activeAssignment was cleared
      const profile = await PartnerProfile.findOne({ uid: assignedUid }).lean();
      expect(profile?.activeAssignment).toBeNull();
    });
  });
});
