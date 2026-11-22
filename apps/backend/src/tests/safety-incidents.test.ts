/**
 * Dedicated Integration Test Suite for Safety Incidents & Operational Triage (TSK-SAF-002).
 *
 * Verifies:
 * 1. Mobile emergency telemetry ingestion (`POST /v1/safety/incident`) with P0 severity and timeline.
 * 2. Missing telemetry tolerance (coordinates/booking absent -> flags `telemetryMissing: true`).
 * 3. Resilience to missing/expired auth (never fails closed or drops telemetry).
 * 4. Public incident status tracking (`GET /v1/safety/incident/:id`).
 * 5. Admin incident listing with SLA timers and escalation telemetry (`GET /v1/admin/safety/incidents`).
 * 6. Admin 360-degree incident detail (`GET /v1/admin/safety/incidents/:id`).
 * 7. Incident lifecycle: Acknowledge (`POST .../acknowledge`), Assign (`POST .../assign`), Resolve (`POST .../resolve`).
 * 8. Validation rules: double acknowledge rejection, mandatory resolution notes.
 * 9. RBAC floor: READONLY_ANALYST cannot acknowledge or resolve.
 */
import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { SafetyIncident } from "../models/SafetyIncident.js";
import { Booking } from "../models/Booking.js";
import { Assignment } from "../models/Assignment.js";
import { PartnerProfile } from "../models/Other.js";
import { AuditLog } from "../models/AuditLog.js";
import { signSessionToken } from "../lib/jwt-session.js";

const KEY = "zoassist-safety-suite-admin-key-32chars!!";
const originalKey = process.env["ADMIN_API_KEY"];

const SUPER_ADMIN_HEADERS = {
  "x-admin-key": KEY,
  "x-admin-role": "SUPER_ADMIN",
};

const READONLY_ADMIN_HEADERS = {
  "x-admin-key": KEY,
  "x-admin-role": "READONLY_ANALYST",
};

async function seedTestBooking(bookingId: string, customerUid: string) {
  await Booking.create({
    bookingId,
    quoteId: `q-${bookingId}`,
    customerUid,
    serviceAreaId: "greater-noida",
    status: "IN_PROGRESS",
    items: [
      {
        serviceId: "cleaning",
        serviceName: "Deep Cleaning",
        taskOptionId: "opt-1",
        taskOptionName: "Standard",
        qty: 1,
        unitPaise: 40000,
        totalPaise: 40000,
      },
    ],
    address: {
      label: "Home",
      flatOrHouse: "Tower C-1204",
      societyOrBuilding: "Stellar Park",
      locality: "Sector 62",
      city: "Greater Noida",
      state: "UP",
      pinCode: "201309",
      latitude: 28.474,
      longitude: 77.503,
      contactName: "Safety Customer",
      contactPhone: "+919876543210",
      serviceInstructions: "Urgent",
    },
    location: { type: "Point", coordinates: [77.503, 28.474] },
    scheduledDate: "2026-11-27",
    scheduledWindowStart: "10:00",
    scheduledWindowEnd: "12:00",
    availabilitySlotId: "slot-safe",
    subtotalPaise: 40000,
    serviceFeePaise: 4900,
    discountPaise: 0,
    totalPaise: 44900,
  });
}

describe("TSK-SAF-002: Safety Incidents & Operational Triage", () => {
  let app: any;

  beforeAll(async () => {
    app = createApp();
    const mongoUri = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test";
    const dbName = process.env["MONGODB_DB_NAME"] || "zoassist_e2e";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri, { dbName });
    }
  });

  afterAll(async () => {
    if (originalKey !== undefined) {
      process.env["ADMIN_API_KEY"] = originalKey;
    } else {
      delete process.env["ADMIN_API_KEY"];
    }
    await SafetyIncident.deleteMany({});
    await Booking.deleteMany({ bookingId: /^BK-SAFTEST-/ });
    await Assignment.deleteMany({ assignmentId: /^ASG-TEST-/ });
    await PartnerProfile.deleteMany({ uid: /^ptr-safe-/ });
    await AuditLog.deleteMany({ entityType: "SAFETY_INCIDENT" });
  });

  beforeEach(async () => {
    process.env["ADMIN_API_KEY"] = KEY;
    await SafetyIncident.deleteMany({});
    await Booking.deleteMany({ bookingId: /^BK-SAFTEST-/ });
    await Assignment.deleteMany({ assignmentId: /^ASG-TEST-/ });
    await PartnerProfile.deleteMany({ uid: /^ptr-safe-/ });
    await AuditLog.deleteMany({ entityType: "SAFETY_INCIDENT" });
  });

  describe("1. Mobile Safety Incident Telemetry Ingestion (POST /v1/safety/incident)", () => {
    it("creates a P0 safety incident with full telemetry and initial timeline entry", async () => {
      const bookingId = "BK-SAFTEST-001";
      await seedTestBooking(bookingId, "usr-safe-01");

      const customerToken = signSessionToken({
        uid: "usr-safe-01",
        role: "CUSTOMER",
        phone: "+919876543210",
      } as any);

      const res = await request(app)
        .post("/v1/safety/incident")
        .set("Authorization", `Bearer ${customerToken}`)
        .send({
          bookingId,
          source: "CUSTOMER_APP",
          dialerTarget: "112",
          latitude: 28.6139,
          longitude: 77.3588,
          accuracyMetres: 12,
          metadata: { appVersion: "1.2.0", batteryLevel: 0.85 },
        });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.incidentId).toMatch(/^INC-\d{8}-[A-F0-9]{8}$/);
      expect(res.body.data.severity).toBe("P0");
      expect(res.body.data.status).toBe("REPORTED");
      expect(res.body.data.targetResponseSeconds).toBe(300);

      const incident = await SafetyIncident.findOne({ incidentId: res.body.data.incidentId });
      expect(incident).toBeDefined();
      expect(incident?.reporterUid).toBe("usr-safe-01");
      expect(incident?.reporterRole).toBe("CUSTOMER");
      expect(incident?.telemetryMissing).toBe(false);
      expect(incident?.location?.latitude).toBe(28.6139);
      expect(incident?.location?.accuracyMetres).toBe(12);
      expect(incident?.timeline.length).toBe(1);
      expect(incident?.timeline[0]?.action).toBe("REPORTED");
      expect(incident?.timeline[0]?.performedBy).toBe("CUSTOMER:usr-safe-01");

      const audit = await AuditLog.findOne({ entityId: res.body.data.incidentId });
      expect(audit).toBeDefined();
      expect(audit?.action).toBe("SAFETY_INCIDENT_REPORTED");
    });

    it("accepts incident when coordinates or booking are missing and flags telemetryMissing: true", async () => {
      const res = await request(app)
        .post("/v1/safety/incident")
        .send({
          source: "CUSTOMER_APP",
          dialerTarget: "112",
        });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);

      const incident = await SafetyIncident.findOne({ incidentId: res.body.data.incidentId });
      expect(incident).toBeDefined();
      expect(incident?.telemetryMissing).toBe(true);
      expect(incident?.timeline[0]?.notes).toContain("[WARNING: Incomplete telemetry]");
    });

    it("ingests emergency telemetry with unauthenticated or invalid token (fail-safe safety invariant)", async () => {
      const res = await request(app)
        .post("/v1/safety/incident")
        .set("Authorization", "Bearer invalid-garbage-token")
        .send({
          source: "CUSTOMER_APP",
          dialerTarget: "112",
          latitude: 28.5355,
          longitude: 77.391,
        });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.status).toBe("REPORTED");

      const incident = await SafetyIncident.findOne({ incidentId: res.body.data.incidentId });
      expect(incident?.reporterRole).toBe("CUSTOMER");
      expect(incident?.reporterUid).toBeNull();
    });

    it("handles malformed triggeredAt without throwing CastError (resilient timestamp fallback)", async () => {
      const res = await request(app)
        .post("/v1/safety/incident")
        .send({
          source: "CUSTOMER_APP",
          dialerTarget: "112",
          triggeredAt: "invalid-timestamp-format-1234",
        });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);

      const incident = await SafetyIncident.findOne({ incidentId: res.body.data.incidentId });
      expect(incident?.triggeredAt).toBeInstanceOf(Date);
      expect(isNaN(incident!.triggeredAt.getTime())).toBe(false);
    });

    it("5. ingests parallel silent telemetry via POST /v1/safety/sos matching Master Spec 20.1", async () => {
      const bookingId = "BK-SAFTEST-SOS01";
      await seedTestBooking(bookingId, "usr-safe-sos");

      const res = await request(app)
        .post("/v1/safety/sos")
        .send({
          bookingId,
          initiatorRole: "CUSTOMER",
          currentCoordinates: {
            latitude: 28.471,
            longitude: 77.501,
          },
          batteryLevel: 72,
          timestamp: new Date().toISOString(),
          dialerTarget: "112",
        });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.incidentId).toMatch(/^INC-\d{8}-[A-F0-9]{8}$/);
      expect(res.body.data.severity).toBe("P0");
      expect(res.body.data.status).toBe("REPORTED");
      expect(res.body.data.targetResponseSeconds).toBe(300);

      const incident = await SafetyIncident.findOne({ incidentId: res.body.data.incidentId });
      expect(incident).toBeDefined();
      expect(incident?.reporterRole).toBe("CUSTOMER");
      expect(incident?.location?.latitude).toBe(28.471);
      expect(incident?.location?.longitude).toBe(77.501);
      expect(incident?.metadata?.batteryLevel).toBe(72);
      expect(incident?.telemetryMissing).toBe(false);
    });
  });

  describe("2. Public Incident Status Check (GET /v1/safety/incident/:id)", () => {
    it("returns public status for reported incident", async () => {
      const incident = await SafetyIncident.create({
        incidentId: "INC-TEST-PUB01",
        severity: "P0",
        status: "REPORTED",
        source: "CUSTOMER_APP",
        dialerTarget: "112",
        triggeredAt: new Date(),
        telemetryMissing: false,
        timeline: [{ action: "REPORTED", performedBy: "CUSTOMER:test", timestamp: new Date() }],
        targetResponseSeconds: 300,
      });

      const res = await request(app).get(`/v1/safety/incident/${incident.incidentId}`);
      expect(res.status).toBe(200);
      expect(res.body.data.incidentId).toBe(incident.incidentId);
      expect(res.body.data.status).toBe("REPORTED");
      expect(res.body.data.targetResponseSeconds).toBe(300);
    });

    it("returns 404 for non-existent incident", async () => {
      const res = await request(app).get("/v1/safety/incident/INC-DOESNOTEXIST");
      expect(res.status).toBe(404);
      expect(res.body.error).toContain("not found");
    });
  });

  describe("3. Admin Safety Incident Queue & Operational Triage (GET /v1/admin/safety/incidents)", () => {
    it("lists safety incidents with elapsedSeconds, isEscalated and targetRemainingSeconds", async () => {
      const pastTime = new Date(Date.now() - 350 * 1000); // 350 seconds ago (> 300s SLA)
      const recentTime = new Date(Date.now() - 30 * 1000); // 30 seconds ago

      await SafetyIncident.create([
        {
          incidentId: "INC-TEST-ESC01",
          severity: "P0",
          status: "REPORTED",
          source: "CUSTOMER_APP",
          dialerTarget: "112",
          triggeredAt: pastTime,
          telemetryMissing: false,
          timeline: [{ action: "REPORTED", performedBy: "CUSTOMER:u1", timestamp: pastTime }],
          targetResponseSeconds: 300,
        },
        {
          incidentId: "INC-TEST-REC02",
          severity: "P0",
          status: "REPORTED",
          source: "CUSTOMER_APP",
          dialerTarget: "112",
          triggeredAt: recentTime,
          telemetryMissing: false,
          timeline: [{ action: "REPORTED", performedBy: "CUSTOMER:u2", timestamp: recentTime }],
          targetResponseSeconds: 300,
        },
        {
          incidentId: "INC-TEST-RES03",
          severity: "P0",
          status: "RESOLVED",
          source: "CUSTOMER_APP",
          dialerTarget: "112",
          triggeredAt: pastTime,
          resolvedAt: new Date(),
          resolvedBy: "admin@zoassist.com",
          resolutionNotes: "Resolved with police presence",
          telemetryMissing: false,
          timeline: [{ action: "REPORTED", performedBy: "CUSTOMER:u3", timestamp: pastTime }],
          targetResponseSeconds: 300,
        },
      ]);

      const res = await request(app)
        .get("/v1/admin/safety/incidents")
        .set(SUPER_ADMIN_HEADERS);

      expect(res.status).toBe(200);
      expect(res.body.data.length).toBe(3);
      expect(res.body.telemetry.totalCount).toBe(3);
      expect(res.body.telemetry.unacknowledgedP0Count).toBe(2);
      expect(res.body.telemetry.escalatedCount).toBe(1);

      const escalated = res.body.data.find((i: any) => i.incidentId === "INC-TEST-ESC01");
      expect(escalated.isEscalated).toBe(true);
      expect(escalated.elapsedSeconds).toBeGreaterThanOrEqual(350);
      expect(escalated.targetRemainingSeconds).toBe(0);

      const recent = res.body.data.find((i: any) => i.incidentId === "INC-TEST-REC02");
      expect(recent.isEscalated).toBe(false);
      expect(recent.elapsedSeconds).toBeLessThan(100);
      expect(recent.targetRemainingSeconds).toBeGreaterThan(0);
    });

    it("filters incidents by status", async () => {
      await SafetyIncident.create([
        { incidentId: "INC-TEST-F1", severity: "P0", status: "REPORTED", source: "CUSTOMER_APP", dialerTarget: "112", triggeredAt: new Date(), telemetryMissing: false, timeline: [], targetResponseSeconds: 300 },
        { incidentId: "INC-TEST-F2", severity: "P0", status: "ACKNOWLEDGED", source: "CUSTOMER_APP", dialerTarget: "112", triggeredAt: new Date(), telemetryMissing: false, timeline: [], targetResponseSeconds: 300 },
      ]);

      const res = await request(app)
        .get("/v1/admin/safety/incidents?status=ACKNOWLEDGED")
        .set(SUPER_ADMIN_HEADERS);

      expect(res.status).toBe(200);
      expect(res.body.data.length).toBe(1);
      expect(res.body.data[0].incidentId).toBe("INC-TEST-F2");
    });
  });

  describe("4. 360-Degree Incident Detail (GET /v1/admin/safety/incidents/:id)", () => {
    it("returns complete incident with linked booking, customer, and partner context", async () => {
      const suffix = Date.now().toString(36);
      const bookingId = `BK-SAFTEST-360-${suffix}`;
      const partnerUid = `ptr-safe-360-${suffix}`;
      const assignmentId = `ASG-TEST-360-${suffix}`;
      const incidentId = `INC-TEST-360-${suffix}`;
      await seedTestBooking(bookingId, "usr-safe-360");

      await Assignment.create({
        assignmentId,
        bookingId,
        partnerUid,
        status: "IN_PROGRESS",
      });
      await PartnerProfile.create({
        uid: partnerUid,
        fullName: "Vikram Specialist",
        phone: "+919800000305",
        primaryService: "cleaning",
        verificationStatus: "APPROVED",
      });

      const incident = await SafetyIncident.create({
        incidentId,
        bookingId,
        reporterUid: "usr-safe-360",
        reporterRole: "CUSTOMER",
        severity: "P0",
        status: "REPORTED",
        source: "CUSTOMER_APP",
        dialerTarget: "112",
        triggeredAt: new Date(),
        telemetryMissing: false,
        timeline: [{ action: "REPORTED", performedBy: "CUSTOMER:usr-safe-360", timestamp: new Date() }],
        targetResponseSeconds: 300,
      });

      const res = await request(app)
        .get(`/v1/admin/safety/incidents/${incident.incidentId}`)
        .set(SUPER_ADMIN_HEADERS);

      expect(res.status).toBe(200);
      expect(res.body.data.incidentId).toBe(incidentId);
      expect(res.body.data.booking).toBeDefined();
      expect(res.body.data.booking.bookingId).toBe(bookingId);
      expect(res.body.data.booking.address.city).toBe("Greater Noida");
      expect(res.body.data.partner).toBeDefined();
      expect(res.body.data.partner.fullName).toBe("Vikram Specialist");
      expect(res.body.data.partner.phone).toBe("+919800000305");
    });
  });

  describe("5. Incident Triage State Machine & Lifecycle Mutations", () => {
    let incidentId: string;

    beforeEach(async () => {
      const inc = await SafetyIncident.create({
        incidentId: `INC-TEST-MUT-${Date.now()}`,
        severity: "P0",
        status: "REPORTED",
        source: "CUSTOMER_APP",
        dialerTarget: "112",
        triggeredAt: new Date(),
        telemetryMissing: false,
        timeline: [{ action: "REPORTED", performedBy: "CUSTOMER:u1", timestamp: new Date() }],
        targetResponseSeconds: 300,
      });
      incidentId = inc.incidentId;
    });

    it("POST .../acknowledge transitions to ACKNOWLEDGED, records operator and appends timeline", async () => {
      const res = await request(app)
        .post(`/v1/admin/safety/incidents/${incidentId}/acknowledge`)
        .set(SUPER_ADMIN_HEADERS)
        .send({ notes: "Dispatcher Sarah contacted local emergency team." });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.status).toBe("ACKNOWLEDGED");
      expect(res.body.data.acknowledgedBy).toBe("admin@zoassist.com");
      expect(res.body.data.acknowledgedAt).toBeDefined();

      const timeline = res.body.data.timeline;
      expect(timeline.length).toBe(2);
      expect(timeline[1].action).toBe("ACKNOWLEDGED");
      expect(timeline[1].notes).toBe("Dispatcher Sarah contacted local emergency team.");

      const audit = await AuditLog.findOne({ entityId: incidentId, action: "SAFETY_INCIDENT_ACKNOWLEDGED" });
      expect(audit).toBeDefined();
    });

    it("POST .../acknowledge returns 400 if already acknowledged", async () => {
      await request(app)
        .post(`/v1/admin/safety/incidents/${incidentId}/acknowledge`)
        .set(SUPER_ADMIN_HEADERS)
        .send({});

      const retryRes = await request(app)
        .post(`/v1/admin/safety/incidents/${incidentId}/acknowledge`)
        .set(SUPER_ADMIN_HEADERS)
        .send({});

      expect(retryRes.status).toBe(400);
      expect(retryRes.body.error).toContain("already in 'ACKNOWLEDGED' status");
    });

    it("POST .../assign assigns an operator and sets status to INVESTIGATING", async () => {
      const res = await request(app)
        .post(`/v1/admin/safety/incidents/${incidentId}/assign`)
        .set(SUPER_ADMIN_HEADERS)
        .send({ assignedOperator: "operator-rajesh@zoassist.com", notes: "Rajesh taking over call." });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.assignedOperator).toBe("operator-rajesh@zoassist.com");
      expect(res.body.data.status).toBe("INVESTIGATING");
    });

    it("POST .../assign returns 400 if incident is already closed as RESOLVED", async () => {
      await request(app)
        .post(`/v1/admin/safety/incidents/${incidentId}/resolve`)
        .set(SUPER_ADMIN_HEADERS)
        .send({ notes: "Resolved and closed call." });

      const assignRes = await request(app)
        .post(`/v1/admin/safety/incidents/${incidentId}/assign`)
        .set(SUPER_ADMIN_HEADERS)
        .send({ assignedOperator: "operator-rajesh@zoassist.com" });

      expect(assignRes.status).toBe(400);
      expect(assignRes.body.error).toContain("already closed as 'RESOLVED'");
    });

    it("POST .../resolve requires resolution notes of at least 5 characters", async () => {
      const shortRes = await request(app)
        .post(`/v1/admin/safety/incidents/${incidentId}/resolve`)
        .set(SUPER_ADMIN_HEADERS)
        .send({ notes: "OK" });

      expect(shortRes.status).toBe(400);
      expect(shortRes.body.error).toContain("at least 5 characters");
    });

    it("POST .../resolve transitions to RESOLVED and records resolution", async () => {
      const res = await request(app)
        .post(`/v1/admin/safety/incidents/${incidentId}/resolve`)
        .set(SUPER_ADMIN_HEADERS)
        .send({ notes: "Customer safe. Accidental emergency trigger confirmed by phone call." });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.status).toBe("RESOLVED");
      expect(res.body.data.resolvedBy).toBe("admin@zoassist.com");
      expect(res.body.data.resolutionNotes).toContain("Accidental emergency trigger");
      expect(res.body.data.acknowledgedAt).toBeDefined();
      expect(res.body.data.acknowledgedBy).toBe("admin@zoassist.com");

      const audit = await AuditLog.findOne({ entityId: incidentId, action: "SAFETY_INCIDENT_RESOLVED" });
      expect(audit).toBeDefined();
    });
  });

  describe("6. RBAC Floor Enforcement on Safety Incidents", () => {
    let incidentId: string;

    beforeEach(async () => {
      const inc = await SafetyIncident.create({
        incidentId: `INC-TEST-RBAC-${Date.now()}`,
        severity: "P0",
        status: "REPORTED",
        source: "CUSTOMER_APP",
        dialerTarget: "112",
        triggeredAt: new Date(),
        telemetryMissing: false,
        timeline: [],
        targetResponseSeconds: 300,
      });
      incidentId = inc.incidentId;
    });

    it("READONLY_ANALYST can read incident queue (support:read)", async () => {
      const res = await request(app)
        .get("/v1/admin/safety/incidents")
        .set(READONLY_ADMIN_HEADERS);

      expect(res.status).toBe(200);
      expect(res.body.data).toBeDefined();
    });

    it("READONLY_ANALYST cannot acknowledge incident (HTTP 403 Forbidden)", async () => {
      const res = await request(app)
        .post(`/v1/admin/safety/incidents/${incidentId}/acknowledge`)
        .set(READONLY_ADMIN_HEADERS)
        .send({ notes: "Analyst attempt" });

      expect(res.status).toBe(403);
      expect(res.body.error).toContain("Insufficient admin permissions for support:write");
    });

    it("READONLY_ANALYST cannot resolve incident (HTTP 403 Forbidden)", async () => {
      const res = await request(app)
        .post(`/v1/admin/safety/incidents/${incidentId}/resolve`)
        .set(READONLY_ADMIN_HEADERS)
        .send({ notes: "Analyst resolution attempt" });

      expect(res.status).toBe(403);
      expect(res.body.error).toContain("Insufficient admin permissions for support:write");
    });
  });
});
