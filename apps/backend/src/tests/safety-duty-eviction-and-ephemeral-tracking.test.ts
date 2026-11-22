/**
 * Dedicated Acceptance & Regression Test Suite for:
 * 1. TSK-SAFETY-EVICT-001: Instant Duty Eviction & One-Click Suspension (Master Spec Domain 5.3 Part 20.2 #3).
 * 2. TSK-EPHEMERAL-TRACKING-001: Ephemeral Location Governance & Aggregated Travel Metrics (Master Spec Domain 5.4 Part 21.2 / ZA-PRI-004).
 */
import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { SafetyIncident } from "../models/SafetyIncident.js";
import { Booking } from "../models/Booking.js";
import { Assignment } from "../models/Assignment.js";
import { PartnerProfile, LocationSession, PartnerLocationBreadcrumb } from "../models/Other.js";
import { AuditLog } from "../models/AuditLog.js";
import { signSessionToken } from "../lib/jwt-session.js";

const KEY = "zoassist-evict-suite-admin-key-32chars!!";
const originalKey = process.env["ADMIN_API_KEY"];

const SUPER_ADMIN_HEADERS = {
  "x-admin-key": KEY,
  "x-admin-role": "SUPER_ADMIN",
};

const READONLY_ADMIN_HEADERS = {
  "x-admin-key": KEY,
  "x-admin-role": "READONLY_ANALYST",
};

function makePartnerToken(uid: string): string {
  return signSessionToken({
    uid,
    role: "PARTNER",
    phone: "+919988776655",
  });
}

const app = createApp();

describe("Domain 5.3 & 5.4 — Safety Instant Duty Eviction & Ephemeral Location Governance", () => {
  beforeAll(async () => {
    process.env["ADMIN_API_KEY"] = KEY;
    if (mongoose.connection.readyState !== 1) {
      await mongoose.connect(process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27197/zoassist_test_evict");
    }
    await PartnerLocationBreadcrumb.createIndexes();
  });

  afterAll(async () => {
    if (originalKey) {
      process.env["ADMIN_API_KEY"] = originalKey;
    } else {
      delete process.env["ADMIN_API_KEY"];
    }
  });

  beforeEach(async () => {
    await Promise.all([
      SafetyIncident.deleteMany({}),
      Booking.deleteMany({ bookingId: /^BK-EVICT-/ }),
      Assignment.deleteMany({ partnerUid: /^ptr-evict-/ }),
      PartnerProfile.deleteMany({ uid: /^ptr-evict-/ }),
      LocationSession.deleteMany({ partnerUid: /^ptr-evict-/ }),
      PartnerLocationBreadcrumb.deleteMany({ partnerUid: /^ptr-evict-/ }),
      AuditLog.deleteMany({ action: "PARTNER_DUTY_EVICTED" }),
    ]);
  });

  describe("1. Instant Duty Eviction from Safety Incident (Master Spec 20.2 #3)", () => {
    it("admin executes one-click eviction from safety incident, suspending partner, cancelling assignments, unseating booking and ending location session", async () => {
      const partnerUid = "ptr-evict-001";
      const bookingId = "BK-EVICT-001";
      const assignmentId = "asg-evict-001";
      const incidentId = "INC-EVICT-TEST-001";

      // 1. Create active partner
      await PartnerProfile.create({
        uid: partnerUid,
        fullName: "Rohan Specialist",
        phone: "+919988776655",
        primaryService: "general-housekeeping",
        verificationStatus: "APPROVED",
        isOnline: true,
        dutyState: "BUSY",
        availabilityStatus: "ONLINE",
        activeAssignment: assignmentId,
      });

      // 2. Create booking in PARTNER_EN_ROUTE
      await Booking.create({
        bookingId,
        quoteId: `q-${bookingId}`,
        customerUid: "usr-evict-cust",
        serviceAreaId: "greater-noida",
        status: "PARTNER_EN_ROUTE",
        assignedPartner: {
          partnerUid,
          name: "Rohan Specialist",
          phone: "+919988776655",
        },
        items: [{ serviceId: "general-housekeeping", serviceName: "House Cleaning", taskOptionId: "opt-clean", taskOptionName: "Standard", qty: 1, unitPaise: 40000, totalPaise: 40000 }],
        scheduledDate: "2026-11-28",
        scheduledWindowStart: "10:00",
        scheduledWindowEnd: "12:00",
        availabilitySlotId: "slot-evict-1",
        serviceFeePaise: 4900,
        address: {
          label: "Home",
          flatOrHouse: "101",
          societyOrBuilding: "Sector 62",
          locality: "Sector 62",
          city: "Noida",
          state: "UP",
          pinCode: "201309",
          latitude: 28.628,
          longitude: 77.3649,
          contactName: "Customer",
          contactPhone: "+919876543210",
        },
        location: { type: "Point", coordinates: [77.3649, 28.628] },
        subtotalPaise: 40000,
        totalPaise: 44900,
      });

      // 3. Create active assignment
      await Assignment.create({
        assignmentId,
        bookingId,
        partnerUid,
        status: "EN_ROUTE",
        acceptedAt: new Date(),
      });

      // 4. Create active location tracking session
      await LocationSession.create({
        assignmentId,
        bookingId,
        partnerUid,
        consentedAt: new Date(),
        expiresAt: new Date(Date.now() + 3600000),
        status: "ACTIVE",
      });

      // 5. Create P0 safety incident
      await SafetyIncident.create({
        incidentId,
        bookingId,
        reporterRole: "CUSTOMER",
        severity: "P0",
        status: "REPORTED",
        source: "CUSTOMER_APP",
        dialerTarget: "112",
        triggeredAt: new Date(),
        telemetryMissing: false,
        timeline: [
          { action: "REPORTED", performedBy: "usr-evict-cust", timestamp: new Date() },
        ],
        targetResponseSeconds: 300,
      });

      // 6. Admin executes one-click duty eviction
      const res = await request(app)
        .post(`/v1/admin/safety/incidents/${incidentId}/evict-partner`)
        .set(SUPER_ADMIN_HEADERS)
        .send({
          reason: "Customer reported aggressive behavior during transit.",
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.partnerUid).toBe(partnerUid);
      expect(res.body.data.verificationStatus).toBe("SUSPENDED");
      expect(res.body.data.dutyState).toBe("OFFLINE");
      expect(res.body.data.cancelledAssignmentsCount).toBe(1);

      // Verify Partner Profile state
      const updatedPartner = await PartnerProfile.findOne({ uid: partnerUid }).lean();
      expect(updatedPartner?.verificationStatus).toBe("SUSPENDED");
      expect(updatedPartner?.dutyState).toBe("OFFLINE");
      expect(updatedPartner?.isOnline).toBe(false);
      expect(updatedPartner?.availabilityStatus).toBe("OFFLINE");
      expect(updatedPartner?.activeAssignment).toBeNull();
      expect(updatedPartner?.reviewNote).toContain("Customer reported aggressive behavior");

      // Verify Assignment is cancelled
      const updatedAssign = await Assignment.findOne({ assignmentId }).lean();
      expect(updatedAssign?.status).toBe("CANCELLED");
      expect(updatedAssign?.statusHistory?.slice(-1)[0]?.note).toContain("Safety Duty Eviction");

      // Verify Booking is unseated and moved to ASSIGNMENT_FAILED for fulfilment recovery
      const updatedBooking = await Booking.findOne({ bookingId }).lean();
      expect(updatedBooking?.status).toBe("ASSIGNMENT_FAILED");
      expect(updatedBooking?.assignedPartner).toBeNull();

      // Verify LocationSession is stopped
      const updatedSession = await LocationSession.findOne({ assignmentId }).lean();
      expect(updatedSession?.status).toBe("STOPPED");
      expect(updatedSession?.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 1000);

      // Verify SafetyIncident timeline has eviction record
      const updatedIncident = await SafetyIncident.findOne({ incidentId }).lean();
      const evictionEntry = updatedIncident?.timeline.find((t) => t.action === "PARTNER_DUTY_EVICTED");
      expect(evictionEntry).toBeDefined();
      expect(evictionEntry?.notes).toContain("Customer reported aggressive behavior");

      // Verify AuditLog
      const audit = await AuditLog.findOne({ action: "PARTNER_DUTY_EVICTED", entityId: partnerUid }).lean();
      expect(audit).toBeDefined();
      expect(audit?.details?.reason).toContain("Customer reported aggressive behavior");

      // Verify partner cannot go online
      const onlineRes = await request(app)
        .post("/v1/partner/availability")
        .set("Authorization", `Bearer ${makePartnerToken(partnerUid)}`)
        .send({ isOnline: true });
      expect(onlineRes.status).toBe(403);
      expect(onlineRes.body.code).toBe("PARTNER_NOT_VERIFIED");

      // Verify partner cannot accept dispatch offers
      const acceptRes = await request(app)
        .post(`/v1/partner/jobs/BK-DUMMY/accept`)
        .set("Authorization", `Bearer ${makePartnerToken(partnerUid)}`)
        .send({});
      expect(acceptRes.status).toBe(403);
      expect(acceptRes.body.code).toBe("PARTNER_NOT_VERIFIED");
    });
  });

  describe("2. Direct Partner Duty Eviction (POST /v1/admin/partners/:uid/evict)", () => {
    it("evicts partner directly by UID with validation and audit trail", async () => {
      const partnerUid = "ptr-evict-002";
      await PartnerProfile.create({
        uid: partnerUid,
        fullName: "Suresh Specialist",
        phone: "+919988776656",
        primaryService: "cooking",
        verificationStatus: "APPROVED",
        isOnline: true,
        dutyState: "AVAILABLE",
      });

      const res = await request(app)
        .post(`/v1/admin/partners/${partnerUid}/evict`)
        .set(SUPER_ADMIN_HEADERS)
        .send({
          reason: "Emergency safety suspension per phone complaint.",
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.verificationStatus).toBe("SUSPENDED");
      expect(res.body.data.dutyState).toBe("OFFLINE");

      const partner = await PartnerProfile.findOne({ uid: partnerUid }).lean();
      expect(partner?.verificationStatus).toBe("SUSPENDED");
      expect(partner?.dutyState).toBe("OFFLINE");
      expect(partner?.isOnline).toBe(false);
    });

    it("rejects eviction when reason is under 5 characters (fail-closed)", async () => {
      const res = await request(app)
        .post(`/v1/admin/partners/ptr-evict-002/evict`)
        .set(SUPER_ADMIN_HEADERS)
        .send({ reason: "bad" });

      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/at least 5 characters/i);
    });

    it("rejects eviction by READONLY_ANALYST per RBAC floor (403)", async () => {
      const res = await request(app)
        .post(`/v1/admin/partners/ptr-evict-002/evict`)
        .set(READONLY_ADMIN_HEADERS)
        .send({ reason: "Unauthorized attempt." });

      expect(res.status).toBe(403);
    });
  });

  describe("3. Ephemeral Location Governance & Aggregated Travel Metrics (Master Spec 21.2 / ZA-PRI-004)", () => {
    it("records breadcrumbs with 24-hour TTL index, and aggregates metrics on ARRIVED status transition", async () => {
      const partnerUid = "ptr-evict-003";
      const bookingId = "BK-EVICT-TRACK-001";
      const assignmentId = "asg-evict-track-001";

      await PartnerProfile.create({
        uid: partnerUid,
        fullName: "Karan Enroute",
        phone: "+919988776657",
        primaryService: "general-housekeeping",
        verificationStatus: "APPROVED",
        isOnline: true,
        dutyState: "BUSY",
      });

      await Booking.create({
        bookingId,
        quoteId: `q-${bookingId}`,
        customerUid: "usr-evict-cust-3",
        serviceAreaId: "greater-noida",
        status: "PARTNER_EN_ROUTE",
        assignedPartner: {
          partnerUid,
          name: "Karan Enroute",
          phone: "+919988776657",
        },
        items: [{ serviceId: "general-housekeeping", serviceName: "House Cleaning", taskOptionId: "opt-clean", taskOptionName: "Standard", qty: 1, unitPaise: 40000, totalPaise: 40000 }],
        scheduledDate: "2026-11-28",
        scheduledWindowStart: "10:00",
        scheduledWindowEnd: "12:00",
        availabilitySlotId: "slot-evict-2",
        serviceFeePaise: 4900,
        address: {
          label: "Home",
          flatOrHouse: "202",
          societyOrBuilding: "Stellar Park",
          locality: "Sector 62",
          city: "Noida",
          state: "UP",
          pinCode: "201309",
          latitude: 28.628,
          longitude: 77.3649,
          contactName: "Customer 3",
          contactPhone: "+919876543210",
        },
        location: { type: "Point", coordinates: [77.3649, 28.628] },
        subtotalPaise: 40000,
        totalPaise: 44900,
      });

      await Assignment.create({
        assignmentId,
        bookingId,
        partnerUid,
        status: "EN_ROUTE",
        acceptedAt: new Date(),
      });

      // 1. Verify 24-Hour TTL index exists on PartnerLocationBreadcrumb
      const indexes = await PartnerLocationBreadcrumb.collection.indexes();
      const ttlIndex = indexes.find((idx: any) => idx.expireAfterSeconds === 86400);
      expect(ttlIndex).toBeDefined();
      expect(ttlIndex?.key).toHaveProperty("createdAt");

      // 2. Emit 3 partner location ticks during en-route
      const partnerToken = makePartnerToken(partnerUid);

      const t1 = await request(app)
        .post("/v1/partner/location")
        .set("Authorization", `Bearer ${partnerToken}`)
        .send({
          bookingId,
          latitude: 28.628,
          longitude: 77.3649,
          bearingDegrees: 45,
          speedKmph: 22,
          accuracyMetres: 8,
        });
      expect(t1.status).toBe(200);

      const t2 = await request(app)
        .post("/v1/partner/location")
        .set("Authorization", `Bearer ${partnerToken}`)
        .send({
          bookingId,
          latitude: 28.638,
          longitude: 77.3649, // ~1.11 km north
          bearingDegrees: 0,
          speedKmph: 25,
          accuracyMetres: 5,
        });
      expect(t2.status).toBe(200);

      const t3 = await request(app)
        .post("/v1/partner/location")
        .set("Authorization", `Bearer ${partnerToken}`)
        .send({
          bookingId,
          latitude: 28.648,
          longitude: 77.3649, // another ~1.11 km north
          bearingDegrees: 0,
          speedKmph: 20,
          accuracyMetres: 6,
        });
      expect(t3.status).toBe(200);

      // Verify breadcrumb count in collection
      const breadcrumbs = await PartnerLocationBreadcrumb.find({ bookingId }).lean();
      expect(breadcrumbs.length).toBe(3);
      expect(breadcrumbs[0]?.location?.coordinates).toEqual([77.3649, 28.628]);
      expect(breadcrumbs[1]?.location?.coordinates).toEqual([77.3649, 28.638]);
      expect(breadcrumbs[2]?.location?.coordinates).toEqual([77.3649, 28.648]);

      // 3. Partner marks ARRIVED at doorstep
      const arriveRes = await request(app)
        .post(`/v1/partner/jobs/${bookingId}/status`)
        .set("Authorization", `Bearer ${partnerToken}`)
        .send({ status: "ARRIVED" });

      expect(arriveRes.status).toBe(200);
      expect(arriveRes.body.data.status).toBe("PARTNER_ARRIVED");

      // 4. Verify aggregated travel metrics are permanently finalized on Booking
      const bookingWithMetrics = await Booking.findOne({ bookingId }).lean();
      expect(bookingWithMetrics?.travelMetrics).toBeDefined();
      expect(bookingWithMetrics?.travelMetrics?.totalDistanceKm).toBeGreaterThan(2.0);
      expect(bookingWithMetrics?.travelMetrics?.totalDistanceKm).toBeLessThan(2.5);
      expect(bookingWithMetrics?.travelMetrics?.travelDurationMinutes).toBeGreaterThanOrEqual(1);
      expect(bookingWithMetrics?.travelMetrics?.averageSpeedKmph).toBeGreaterThanOrEqual(0);
      expect(bookingWithMetrics?.travelMetrics?.finalizedAt).toBeInstanceOf(Date);
    });
  });
});
