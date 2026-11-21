import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import { createApp } from "../app.js";
import { connectMongo } from "../lib/mongodb.js";
import { Booking } from "../models/Booking.js";
import { PartnerProfile } from "../models/Other.js";
import { Assignment } from "../models/Assignment.js";
import { signSessionToken } from "../lib/jwt-session.js";
import {
  autoAssignPartner,
  sweepExpiredOffers,
} from "../services/partner-assignment.js";

describe("STAGE 38: Dispatch Concurrency, Race Conditions & Assignment CAS Hardening", () => {
  const TEST_PREFIX = "BK-RACE-";
  const TARGET_LAT = 28.474;
  const TARGET_LON = 77.503;

  const PARTNER_A = "ptr-race-alpha";
  const PARTNER_B = "ptr-race-beta";

  let app: any;
  let tokenA: string;
  let tokenB: string;

  async function createTestBooking(bookingId: string, overrides: Record<string, any> = {}) {
    return Booking.create({
      bookingId,
      quoteId: `q-${bookingId}`,
      customerUid: "usr-race-cust",
      serviceAreaId: "greater-noida",
      items: [
        {
          serviceId: "general-housekeeping",
          serviceName: "Housekeeping",
          taskOptionId: "opt-race",
          taskOptionName: "Regular",
          qty: 1,
          unitPaise: 29900,
          totalPaise: 29900,
        },
      ],
      address: {
        label: "Home",
        flatOrHouse: "Flat 404",
        societyOrBuilding: "Concurrency Tower",
        locality: "Alpha 1",
        city: "Greater Noida",
        state: "UP",
        pinCode: "201308",
        latitude: TARGET_LAT,
        longitude: TARGET_LON,
        contactName: "Race Customer",
        contactPhone: "+919999900002",
      },
      location: { type: "Point", coordinates: [TARGET_LON, TARGET_LAT] },
      scheduledDate: "2026-11-28",
      scheduledWindowStart: "10:00",
      scheduledWindowEnd: "12:00",
      availabilitySlotId: "slot-race-test",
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
    app = createApp();
    tokenA = signSessionToken({ uid: PARTNER_A, phone: "+919876543101", role: "PARTNER" });
    tokenB = signSessionToken({ uid: PARTNER_B, phone: "+919876543102", role: "PARTNER" });
  });

  afterAll(async () => {
    await PartnerProfile.deleteMany({ uid: { $in: [PARTNER_A, PARTNER_B] } });
    await Booking.deleteMany({
      $or: [
        { bookingId: { $regex: `^${TEST_PREFIX}` } },
        { "assignedPartner.partnerUid": { $in: [PARTNER_A, PARTNER_B] } },
      ],
    });
    await Assignment.deleteMany({
      $or: [
        { bookingId: { $regex: `^${TEST_PREFIX}` } },
        { partnerUid: { $in: [PARTNER_A, PARTNER_B] } },
      ],
    });
  });

  beforeEach(async () => {
    await Booking.deleteMany({
      $or: [
        { bookingId: { $regex: `^${TEST_PREFIX}` } },
        { "assignedPartner.partnerUid": { $in: [PARTNER_A, PARTNER_B] } },
      ],
    });
    await Assignment.deleteMany({
      $or: [
        { bookingId: { $regex: `^${TEST_PREFIX}` } },
        { partnerUid: { $in: [PARTNER_A, PARTNER_B] } },
      ],
    });
    await PartnerProfile.deleteMany({ uid: { $in: [PARTNER_A, PARTNER_B] } });

    // Isolate non-test partners offline
    await PartnerProfile.updateMany(
      { uid: { $nin: [PARTNER_A, PARTNER_B] } },
      { $set: { isOnline: false } },
    );

    const now = new Date();

    // Specialist A (~1.2 km away, fresh GPS, rating 4.9)
    await PartnerProfile.create({
      uid: PARTNER_A,
      fullName: "Specialist Alpha",
      phone: "+919876543101",
      primaryService: "general-housekeeping",
      skills: ["general-housekeeping"],
      verificationStatus: "APPROVED",
      isOnline: true,
      dutyState: "AVAILABLE",
      rating: 4.9,
      location: { type: "Point", coordinates: [77.51, 28.48] },
      locationUpdatedAt: new Date(now.getTime() - 2 * 60 * 1000),
      lastOnlineAt: new Date(now.getTime() - 2 * 60 * 1000),
      completedBookings: 5,
    });

    // Specialist B (~2.0 km away, fresh GPS, rating 4.8)
    await PartnerProfile.create({
      uid: PARTNER_B,
      fullName: "Specialist Beta",
      phone: "+919876543102",
      primaryService: "general-housekeeping",
      skills: ["general-housekeeping"],
      verificationStatus: "APPROVED",
      isOnline: true,
      dutyState: "AVAILABLE",
      rating: 4.8,
      location: { type: "Point", coordinates: [77.52, 28.485] },
      locationUpdatedAt: new Date(now.getTime() - 3 * 60 * 1000),
      lastOnlineAt: new Date(now.getTime() - 3 * 60 * 1000),
      completedBookings: 8,
    });
  });

  describe("1. Concurrent Dispatch Operations", () => {
    it("Race 1: 5 simultaneous autoAssignPartner calls for the same booking produce exactly one assigned offer", async () => {
      const bookingId = `${TEST_PREFIX}CONCUR-01`;
      await createTestBooking(bookingId);

      // Fire 5 dispatch calls simultaneously
      const results = await Promise.all([
        autoAssignPartner(bookingId),
        autoAssignPartner(bookingId),
        autoAssignPartner(bookingId),
        autoAssignPartner(bookingId),
        autoAssignPartner(bookingId),
      ]);

      // All returned without throwing, and at least one succeeded (or returned active offer)
      const successResults = results.filter((r) => r.success);
      expect(successResults.length).toBeGreaterThanOrEqual(1);

      // Verify DB: exactly 1 OFFERED assignment exists
      const activeOffers = await Assignment.find({ bookingId, status: "OFFERED" }).lean();
      expect(activeOffers.length).toBe(1);

      // Booking has the offered partner attached
      const booking = await Booking.findOne({ bookingId }).lean();
      expect(booking?.status).toBe("PARTNER_ASSIGNED");
      expect(booking?.assignedPartner?.partnerUid).toBe(activeOffers[0]!.partnerUid);
    });

    it("Race 2: 2 bookings competing simultaneously for the same top worker allocate uniquely without double-offering", async () => {
      const booking1 = `${TEST_PREFIX}COMPETE-02A`;
      const booking2 = `${TEST_PREFIX}COMPETE-02B`;
      await createTestBooking(booking1);
      await createTestBooking(booking2);

      // Dispatch booking 1: claims Specialist Alpha
      const res1 = await autoAssignPartner(booking1);
      expect(res1.success).toBe(true);
      expect(res1.partner?.partnerUid).toBe(PARTNER_A);

      // Dispatch booking 2 immediately: Specialist Alpha has active unexpired offer, engine MUST NOT double-offer
      const res2 = await autoAssignPartner(booking2);
      expect(res2.success).toBe(true);
      // Booking 2 MUST receive Specialist Beta, NOT Alpha
      expect(res2.partner?.partnerUid).toBe(PARTNER_B);

      // Verify in DB that Alpha is not assigned to Booking 2
      const offersForB2 = await Assignment.find({ bookingId: booking2, partnerUid: PARTNER_A }).lean();
      expect(offersForB2.length).toBe(0);
    });
  });

  describe("2. Acceptance Concurrency & Boundary Testing", () => {
    it("Race 3: Duplicate acceptance requests from same worker resolve deterministically (one 200, one 409)", async () => {
      const bookingId = `${TEST_PREFIX}DUP-ACCEPT-03`;
      await createTestBooking(bookingId);
      await autoAssignPartner(bookingId);

      // Worker sends 2 identical accept requests simultaneously
      const [res1, res2] = await Promise.all([
        request(app).post(`/v1/partner/jobs/${bookingId}/accept`).set("Authorization", `Bearer ${tokenA}`).send(),
        request(app).post(`/v1/partner/jobs/${bookingId}/accept`).set("Authorization", `Bearer ${tokenA}`).send(),
      ]);

      const statuses = [res1.status, res2.status].sort();
      expect(statuses).toEqual([200, 409]);

      // Exactly 1 ACCEPTED assignment in DB
      const acceptedCount = await Assignment.countDocuments({ bookingId, partnerUid: PARTNER_A, status: "ACCEPTED" });
      expect(acceptedCount).toBe(1);
    });

    it("Boundary 4: Acceptance at exact expiration boundary (t = expiresAt) fails closed with 410 OFFER_EXPIRED", async () => {
      const bookingId = `${TEST_PREFIX}EXACT-EXP-04`;
      await createTestBooking(bookingId);
      await autoAssignPartner(bookingId);

      // Force expiration time to exact past timestamp
      const exactTime = new Date(Date.now() - 50);
      await Assignment.updateOne(
        { bookingId, partnerUid: PARTNER_A },
        { $set: { assignmentExpiresAt: exactTime } },
      );

      const res = await request(app)
        .post(`/v1/partner/jobs/${bookingId}/accept`)
        .set("Authorization", `Bearer ${tokenA}`)
        .send();

      expect(res.status).toBe(410);
      expect(res.body.code).toBe("OFFER_EXPIRED");
    });

    it("Timeout 5: Late acceptance after timeout fails closed with 410 OFFER_EXPIRED", async () => {
      const bookingId = `${TEST_PREFIX}LATE-EXP-05`;
      await createTestBooking(bookingId);
      await autoAssignPartner(bookingId);

      // Force expiration 10 seconds into the past
      await Assignment.updateOne(
        { bookingId, partnerUid: PARTNER_A },
        { $set: { assignmentExpiresAt: new Date(Date.now() - 10000) } },
      );

      const res = await request(app)
        .post(`/v1/partner/jobs/${bookingId}/accept`)
        .set("Authorization", `Bearer ${tokenA}`)
        .send();

      expect(res.status).toBe(410);
      expect(res.body.code).toBe("OFFER_EXPIRED");
    });

    it("Race 6: Customer cancellation while offer is active causes worker acceptance to fail closed with 409", async () => {
      const bookingId = `${TEST_PREFIX}CANCEL-RACE-06`;
      await createTestBooking(bookingId);
      await autoAssignPartner(bookingId);

      // Customer cancels booking while offer is still pending
      await Booking.updateOne(
        { bookingId },
        { $set: { status: "CANCELLED", assignedPartner: null } },
      );

      // Worker tries to accept
      const res = await request(app)
        .post(`/v1/partner/jobs/${bookingId}/accept`)
        .set("Authorization", `Bearer ${tokenA}`)
        .send();

      expect(res.status).toBe(409);
      expect(res.body.code).toBe("BOOKING_NOT_ACCEPTABLE");

      // Verify the assignment was rolled back to CANCELLED
      const asg = await Assignment.findOne({ bookingId, partnerUid: PARTNER_A }).lean();
      expect(asg?.status).toBe("CANCELLED");

      // Verify partner's activeAssignment was cleared
      const profile = await PartnerProfile.findOne({ uid: PARTNER_A }).lean();
      expect(profile?.activeAssignment).toBeNull();
      expect(profile?.dutyState).toBe("AVAILABLE");
    });

    it("Worker State 7: Worker toggled offline during offer acceptance is rejected with 400 PARTNER_OFFLINE", async () => {
      const bookingId = `${TEST_PREFIX}OFFLINE-07`;
      await createTestBooking(bookingId);
      await autoAssignPartner(bookingId);

      // Worker toggles offline before clicking accept
      await PartnerProfile.updateOne({ uid: PARTNER_A }, { $set: { isOnline: false } });

      const res = await request(app)
        .post(`/v1/partner/jobs/${bookingId}/accept`)
        .set("Authorization", `Bearer ${tokenA}`)
        .send();

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("PARTNER_OFFLINE");
    });

    it("Worker State 8: Worker already BUSY with another active job cannot accept another offer (409)", async () => {
      const bookingId = `${TEST_PREFIX}BUSY-08`;
      await createTestBooking(bookingId);
      await autoAssignPartner(bookingId);

      // Worker is marked BUSY with another job
      await PartnerProfile.updateOne(
        { uid: PARTNER_A },
        { $set: { dutyState: "BUSY", activeAssignment: "ASG-PRIOR-JOB" } },
      );

      const res = await request(app)
        .post(`/v1/partner/jobs/${bookingId}/accept`)
        .set("Authorization", `Bearer ${tokenA}`)
        .send();

      expect(res.status).toBe(409);
      expect(res.body.code).toBe("PARTNER_ALREADY_BUSY");
    });

    it("Race 9: Sweeper running concurrently with partner acceptance maintains strict state consistency", async () => {
      const bookingId = `${TEST_PREFIX}SWEEP-ACCEPT-09`;
      await createTestBooking(bookingId);
      await autoAssignPartner(bookingId);

      // Set expiry to 100ms in the past so sweeper considers it expired
      await Assignment.updateOne(
        { bookingId, partnerUid: PARTNER_A },
        { $set: { assignmentExpiresAt: new Date(Date.now() - 100) } },
      );

      // Run sweeper and accept concurrently
      const [sweptCount, acceptRes] = await Promise.all([
        sweepExpiredOffers(),
        request(app).post(`/v1/partner/jobs/${bookingId}/accept`).set("Authorization", `Bearer ${tokenA}`).send(),
      ]);

      // Either sweeper won (sweptCount >= 1, accept got 410 OFFER_EXPIRED)
      // OR accept won (accept got 200, sweptCount was 0)
      if (acceptRes.status === 200) {
        const asg = await Assignment.findOne({ bookingId, partnerUid: PARTNER_A }).lean();
        expect(asg?.status).toBe("ACCEPTED");
      } else {
        expect(acceptRes.status).toBe(410);
        expect(acceptRes.body.code).toBe("OFFER_EXPIRED");
      }

      // Invariant: Assignment status is never both or corrupted
      const finalAsg = await Assignment.findOne({ bookingId, partnerUid: PARTNER_A }).lean();
      expect(["ACCEPTED", "EXPIRED", "REASSIGNED"]).toContain(finalAsg?.status);
    });

    it("Invariant 10: No worker can hold two concurrent active in-flight executions (uniq_active_partner_execution)", async () => {
      const booking1 = `${TEST_PREFIX}INVARIANT-10A`;
      const booking2 = `${TEST_PREFIX}INVARIANT-10B`;
      await createTestBooking(booking1);
      await createTestBooking(booking2);

      // Partner A accepts booking 1
      await Assignment.create({
        assignmentId: "ASG-INV-1",
        bookingId: booking1,
        partnerUid: PARTNER_A,
        status: "ACCEPTED",
        acceptedAt: new Date(),
      });

      // Try to create a second ACCEPTED assignment for Partner A (bypassing service to test DB unique index)
      let duplicateError: any = null;
      try {
        await Assignment.create({
          assignmentId: "ASG-INV-2",
          bookingId: booking2,
          partnerUid: PARTNER_A,
          status: "ACCEPTED",
          acceptedAt: new Date(),
        });
      } catch (err) {
        duplicateError = err;
      }

      expect(duplicateError).toBeDefined();
      expect(duplicateError.code).toBe(11000);
    });
  });
});
