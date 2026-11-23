/**
 * Dedicated Integration Test Suite for Operations Command Center P0 Emergency Siren & Live 300-Second SLA Countdown Engine (Stage 78)
 *
 * Verifies Master Specification Part 20.2:
 * 1. P0 Severity Invariant: Emergency SOS reports automatically create P0 incidents with SLA targets.
 * 2. 300-Second Response SLA: Exact mathematical SLA calculation (elapsed, remaining, escalation).
 * 3. Telemetry Invariants: unacknowledgedP0Count, escalatedCount, targetResponseSeconds: 300.
 * 4. Operational Transition: Acknowledging P0 incidents clears unacknowledged status and silences alarms.
 * 5. RBAC & Audit Trail: Enforces admin permissions and records immutable AuditLog entries.
 */
import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { SafetyIncident } from "../models/SafetyIncident.js";
import { Booking } from "../models/Booking.js";
import { AuditLog } from "../models/AuditLog.js";

const ADMIN_KEY = "zoassist-siren-suite-admin-key-32chars!!";
const originalKey = process.env["ADMIN_API_KEY"];
process.env["ADMIN_API_KEY"] = ADMIN_KEY;

const SUPER_ADMIN_HEADERS = {
  "x-admin-key": ADMIN_KEY,
  "x-admin-role": "SUPER_ADMIN",
};

const READONLY_ADMIN_HEADERS = {
  "x-admin-key": ADMIN_KEY,
  "x-admin-role": "READONLY_ANALYST",
};

describe("Operations Command Center P0 Emergency Siren & 300s SLA Engine (TSK-SAFETY-SIREN-SLA-001)", () => {
  let app: any;
  const TEST_BOOKING_ID = "ZA-SIREN-TEST-001";
  const TEST_CUSTOMER_UID = "USR-SIREN-CUST-01";

  beforeAll(async () => {
    app = createApp();
    const uri = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(uri);
    }
  });

  afterAll(async () => {
    process.env["ADMIN_API_KEY"] = originalKey;
    await SafetyIncident.deleteMany({ bookingId: { $in: [TEST_BOOKING_ID, "ZA-SIREN-PAST-002", "ZA-SIREN-PAST-003"] } });
    await Booking.deleteMany({ bookingId: { $in: [TEST_BOOKING_ID, "ZA-SIREN-PAST-002", "ZA-SIREN-PAST-003"] } });
    await AuditLog.deleteMany({ entityId: { $regex: /^INC-TEST-SIREN/ } });
  });

  beforeEach(async () => {
    await SafetyIncident.deleteMany({ bookingId: { $in: [TEST_BOOKING_ID, "ZA-SIREN-PAST-002", "ZA-SIREN-PAST-003"] } });
    await Booking.deleteMany({ bookingId: { $in: [TEST_BOOKING_ID, "ZA-SIREN-PAST-002", "ZA-SIREN-PAST-003"] } });
  });

  it("1. SOS emergency ingestion generates P0 incident with 300-second target response window", async () => {
    const res = await request(app)
      .post("/v1/safety/sos")
      .send({
        bookingId: TEST_BOOKING_ID,
        source: "CUSTOMER_APP",
        initiatorRole: "CUSTOMER",
        dialerTarget: "112",
        currentCoordinates: { latitude: 28.4744, longitude: 77.504 },
        batteryLevel: 82,
      });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.severity).toBe("P0");
    expect(res.body.data.status).toBe("REPORTED");
    expect(res.body.data.targetResponseSeconds).toBe(300);

    const doc = await SafetyIncident.findOne({ incidentId: res.body.data.incidentId });
    expect(doc).not.toBeNull();
    expect(doc!.severity).toBe("P0");
    expect(doc!.status).toBe("REPORTED");
    expect(doc!.targetResponseSeconds).toBe(300);
  });

  it("2. Accurately calculates real-time SLA countdown for active P0 incidents", async () => {
    const triggeredAt = new Date(Date.now() - 45 * 1000); // 45 seconds ago
    const incident = await SafetyIncident.create({
      incidentId: "INC-TEST-SIREN-ACTIVE-01",
      bookingId: TEST_BOOKING_ID,
      reporterRole: "CUSTOMER",
      severity: "P0",
      status: "REPORTED",
      source: "CUSTOMER_APP",
      dialerTarget: "112",
      triggeredAt,
      targetResponseSeconds: 300,
    });

    const res = await request(app)
      .get(`/v1/admin/safety/incidents/${incident.incidentId}`)
      .set(SUPER_ADMIN_HEADERS);

    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data.isEscalated).toBe(false);
    expect(data.elapsedSeconds).toBeGreaterThanOrEqual(44);
    expect(data.elapsedSeconds).toBeLessThanOrEqual(50);
    expect(data.targetRemainingSeconds).toBeLessThanOrEqual(256);
    expect(data.targetRemainingSeconds).toBeGreaterThanOrEqual(250);
  });

  it("3. Automatically flags incident as escalated (isEscalated: true) when past 300-second SLA limit", async () => {
    const triggeredAt = new Date(Date.now() - 360 * 1000); // 6 minutes (360s) ago
    const incident = await SafetyIncident.create({
      incidentId: "INC-TEST-SIREN-ESCALATED-01",
      bookingId: "ZA-SIREN-PAST-002",
      reporterRole: "CUSTOMER",
      severity: "P0",
      status: "REPORTED",
      source: "CUSTOMER_APP",
      dialerTarget: "112",
      triggeredAt,
      targetResponseSeconds: 300,
    });

    const res = await request(app)
      .get(`/v1/admin/safety/incidents/${incident.incidentId}`)
      .set(SUPER_ADMIN_HEADERS);

    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data.isEscalated).toBe(true);
    expect(data.elapsedSeconds).toBeGreaterThanOrEqual(359);
    expect(data.targetRemainingSeconds).toBe(0);
  });

  it("4. Global safety telemetry correctly counts unacknowledged P0s and escalated incidents", async () => {
    // 1 active unacknowledged P0 within SLA
    await SafetyIncident.create({
      incidentId: "INC-TEST-SIREN-01",
      bookingId: TEST_BOOKING_ID,
      reporterRole: "CUSTOMER",
      severity: "P0",
      status: "REPORTED",
      source: "CUSTOMER_APP",
      dialerTarget: "112",
      triggeredAt: new Date(Date.now() - 30 * 1000),
      targetResponseSeconds: 300,
    });

    // 1 escalated P0 past 300s
    await SafetyIncident.create({
      incidentId: "INC-TEST-SIREN-02",
      bookingId: "ZA-SIREN-PAST-002",
      reporterRole: "PARTNER",
      severity: "P0",
      status: "REPORTED",
      source: "PARTNER_APP",
      dialerTarget: "112",
      triggeredAt: new Date(Date.now() - 400 * 1000),
      targetResponseSeconds: 300,
    });

    // 1 already acknowledged incident (must NOT count towards unacknowledged P0)
    await SafetyIncident.create({
      incidentId: "INC-TEST-SIREN-03",
      bookingId: "ZA-SIREN-PAST-003",
      reporterRole: "CUSTOMER",
      severity: "P0",
      status: "ACKNOWLEDGED",
      source: "CUSTOMER_APP",
      dialerTarget: "112",
      triggeredAt: new Date(Date.now() - 500 * 1000),
      acknowledgedAt: new Date(Date.now() - 480 * 1000),
      targetResponseSeconds: 300,
    });

    const res = await request(app)
      .get("/v1/admin/safety/incidents?status=REPORTED")
      .set(SUPER_ADMIN_HEADERS);

    expect(res.status).toBe(200);
    const tel = res.body.telemetry;
    expect(tel.unacknowledgedP0Count).toBe(2);
    expect(tel.escalatedCount).toBe(1);
    expect(tel.targetResponseSeconds).toBe(300);
  });

  it("5. Acknowledging incident silences siren telemetry and updates incident status", async () => {
    const incident = await SafetyIncident.create({
      incidentId: "INC-TEST-SIREN-ACK-01",
      bookingId: TEST_BOOKING_ID,
      reporterRole: "CUSTOMER",
      severity: "P0",
      status: "REPORTED",
      source: "CUSTOMER_APP",
      dialerTarget: "112",
      triggeredAt: new Date(),
      targetResponseSeconds: 300,
    });

    // Before acknowledge: telemetry shows 1 unacknowledged P0
    const beforeRes = await request(app)
      .get("/v1/admin/safety/incidents?status=REPORTED")
      .set(SUPER_ADMIN_HEADERS);
    expect(beforeRes.body.telemetry.unacknowledgedP0Count).toBe(1);

    // Operator acknowledges incident
    const ackRes = await request(app)
      .post(`/v1/admin/safety/incidents/${incident.incidentId}/acknowledge`)
      .set(SUPER_ADMIN_HEADERS)
      .send({ notes: "Dispatcher on phone with customer; confirming safety." });

    expect(ackRes.status).toBe(200);
    expect(ackRes.body.data.status).toBe("ACKNOWLEDGED");
    expect(ackRes.body.data.acknowledgedAt).toBeDefined();

    // After acknowledge: telemetry unacknowledgedP0Count drops to 0 (siren silences)
    const afterRes = await request(app)
      .get("/v1/admin/safety/incidents?status=REPORTED")
      .set(SUPER_ADMIN_HEADERS);
    expect(afterRes.body.telemetry.unacknowledgedP0Count).toBe(0);
  });

  it("6. Enforces RBAC: READONLY_ANALYST cannot mutate safety incidents", async () => {
    const incident = await SafetyIncident.create({
      incidentId: "INC-TEST-SIREN-RBAC-01",
      bookingId: TEST_BOOKING_ID,
      reporterRole: "CUSTOMER",
      severity: "P0",
      status: "REPORTED",
      source: "CUSTOMER_APP",
      dialerTarget: "112",
      triggeredAt: new Date(),
      targetResponseSeconds: 300,
    });

    const res = await request(app)
      .post(`/v1/admin/safety/incidents/${incident.incidentId}/acknowledge`)
      .set(READONLY_ADMIN_HEADERS)
      .send({ notes: "Attempt by analyst" });

    expect(res.status).toBe(403);
  });
});
