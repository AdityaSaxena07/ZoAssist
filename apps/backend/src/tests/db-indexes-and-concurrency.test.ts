import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { Booking } from "../models/Booking.js";
import { Assignment } from "../models/Assignment.js";
import { PartnerProfile } from "../models/Other.js";
import { SafetyIncident } from "../models/SafetyIncident.js";
import { PartnerPayout } from "../models/Payout.js";

describe("TSK-070: Database Indexes & Concurrency Guards", () => {
  const pUid1 = "ptr-idx-guard-01";
  const pUid2 = "ptr-idx-guard-02";
  const bId1 = "BK-IDX-GUARD-01";
  const bId2 = "BK-IDX-GUARD-02";

  beforeAll(async () => {
    process.env["NODE_ENV"] = "test";
    process.env["ZOASSIST_TEST_MODE"] = "true";
    createApp();

    const mongoUri = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test";
    const dbName = process.env["MONGODB_DB_NAME"] || "zoassist_e2e";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri, { dbName });
    }

    // Ensure all model indexes are built in the test database
    await Promise.all([
      Assignment.syncIndexes(),
      PartnerProfile.syncIndexes(),
      Booking.syncIndexes(),
      SafetyIncident.syncIndexes(),
      PartnerPayout.syncIndexes(),
    ]);
  });

  afterAll(async () => {
    await Assignment.deleteMany({ partnerUid: { $regex: /^ptr-idx-/ } });
    await PartnerProfile.deleteMany({ uid: { $regex: /^ptr-idx-/ } });
  });

  beforeEach(async () => {
    await Assignment.deleteMany({ partnerUid: { $regex: /^ptr-idx-/ } });
    await PartnerProfile.deleteMany({ uid: { $regex: /^ptr-idx-/ } });
  });

  describe("1. Assignment Concurrency Guard on Booking (Single Active Assignment)", () => {
    it("allows initial active assignment on a booking", async () => {
      const asg = await Assignment.create({
        assignmentId: `ASG-INIT-${Date.now().toString(36)}`,
        bookingId: bId1,
        partnerUid: pUid1,
        status: "ASSIGNED",
      });
      expect(asg._id).toBeDefined();
      expect(asg.status).toBe("ASSIGNED");
    });

    it("rejects duplicate active assignment on the same booking at database engine level", async () => {
      await Assignment.create({
        assignmentId: `ASG-ACTIVE-1-${Date.now().toString(36)}`,
        bookingId: bId1,
        partnerUid: pUid1,
        status: "ASSIGNED",
      });

      // Attempting to create a second active assignment for the same booking must throw E11000 duplicate key
      await expect(
        Assignment.create({
          assignmentId: `ASG-ACTIVE-2-${Date.now().toString(36)}`,
          bookingId: bId1,
          partnerUid: pUid2,
          status: "ACCEPTED",
        }),
      ).rejects.toThrow(/E11000 duplicate key error/);
    });

    it("allows multiple terminal assignments (REJECTED/CANCELLED) alongside an active one on the same booking", async () => {
      // Historical rejected and cancelled offers
      await Assignment.create([
        {
          assignmentId: `ASG-REJ-${Date.now().toString(36)}`,
          bookingId: bId1,
          partnerUid: pUid1,
          status: "REJECTED",
        },
        {
          assignmentId: `ASG-CANC-${Date.now().toString(36)}`,
          bookingId: bId1,
          partnerUid: "ptr-idx-other",
          status: "CANCELLED",
        },
      ]);

      // Now create current active assignment
      const activeAsg = await Assignment.create({
        assignmentId: `ASG-LIVE-${Date.now().toString(36)}`,
        bookingId: bId1,
        partnerUid: pUid2,
        status: "IN_PROGRESS",
      });

      expect(activeAsg.status).toBe("IN_PROGRESS");
    });
  });

  describe("2. Assignment Concurrency Guard on Partner (Single In-Flight Job Execution)", () => {
    it("rejects multiple concurrent in-flight jobs for the same specialist at database engine level", async () => {
      // Partner is currently on job 1 (IN_PROGRESS)
      await Assignment.create({
        assignmentId: `ASG-JOB1-${Date.now().toString(36)}`,
        bookingId: bId1,
        partnerUid: pUid1,
        status: "IN_PROGRESS",
      });

      // Attempting to concurrently start or accept job 2 for the same partner must be rejected
      await expect(
        Assignment.create({
          assignmentId: `ASG-JOB2-${Date.now().toString(36)}`,
          bookingId: bId2,
          partnerUid: pUid1,
          status: "EN_ROUTE",
        }),
      ).rejects.toThrow(/E11000 duplicate key error/);
    });

    it("allows an upcoming ASSIGNED job while currently IN_PROGRESS", async () => {
      // Current active in-progress job
      await Assignment.create({
        assignmentId: `ASG-CURR-${Date.now().toString(36)}`,
        bookingId: bId1,
        partnerUid: pUid1,
        status: "IN_PROGRESS",
      });

      // Scheduled upcoming job (assigned for later slot, not yet accepted/started)
      const upcoming = await Assignment.create({
        assignmentId: `ASG-UPCOMING-${Date.now().toString(36)}`,
        bookingId: bId2,
        partnerUid: pUid1,
        status: "ASSIGNED",
      });

      expect(upcoming.status).toBe("ASSIGNED");
    });
  });

  describe("3. PartnerProfile Geospatial 2dsphere Index", () => {
    it("indexes PartnerProfile location with 2dsphere and supports $near queries", async () => {
      // Seed two partners: one nearby (Sector 62), one far (Indirapuram)
      await PartnerProfile.create([
        {
          uid: pUid1,
          fullName: "Sector 62 Specialist",
          phone: "+919800000011",
          primaryService: "cleaning",
          verificationStatus: "APPROVED",
          isOnline: true,
          location: {
            type: "Point",
            coordinates: [77.3649, 28.628], // Sector 62
          },
        },
        {
          uid: pUid2,
          fullName: "Indirapuram Specialist",
          phone: "+919800000022",
          primaryService: "cleaning",
          verificationStatus: "APPROVED",
          isOnline: true,
          location: {
            type: "Point",
            coordinates: [77.379, 28.641], // Indirapuram (~2km away)
          },
        },
      ]);

      // Query specialists near Sector 62 target [77.365, 28.628]
      const results = await PartnerProfile.find({
        uid: { $in: [pUid1, pUid2] },
        location: {
          $near: {
            $geometry: { type: "Point", coordinates: [77.365, 28.628] },
            $maxDistance: 5000, // 5km
          },
        },
      }).lean();

      expect(results.length).toBe(2);
      // Closest specialist returned first by 2dsphere index
      expect(results[0]?.uid).toBe(pUid1);
      expect(results[1]?.uid).toBe(pUid2);
    });
  });

  describe("4. Schema Indexes Existence & Registration", () => {
    it("confirms compound and partial indexes exist across collections", async () => {
      const assignmentIndexes = await Assignment.collection.indexes();
      const assignmentIndexNames = assignmentIndexes.map((idx) => idx.name);

      expect(assignmentIndexNames.some((n) => n?.includes("bookingId"))).toBe(true);
      expect(assignmentIndexNames.some((n) => n?.includes("partnerUid"))).toBe(true);

      const bookingIndexes = await Booking.collection.indexes();
      const bookingIndexNames = bookingIndexes.map((idx) => idx.name);

      expect(bookingIndexNames.some((n) => n?.includes("assignedPartner.partnerUid"))).toBe(true);
      expect(bookingIndexNames.some((n) => n?.includes("serviceAreaId"))).toBe(true);

      const safetyIndexes = await SafetyIncident.collection.indexes();
      const safetyIndexNames = safetyIndexes.map((idx) => idx.name);
      expect(safetyIndexNames.some((n) => n?.includes("bookingId"))).toBe(true);

      const payoutIndexes = await PartnerPayout.collection.indexes();
      const payoutIndexNames = payoutIndexes.map((idx) => idx.name);
      expect(payoutIndexNames.some((n) => n?.includes("status"))).toBe(true);
    });
  });
});
