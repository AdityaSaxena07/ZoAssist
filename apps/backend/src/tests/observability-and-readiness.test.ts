import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { ServiceArea } from "../models/ServiceArea.js";
import { AvailabilitySlot } from "../models/Catalogue.js";

describe("TSK-062: Observability, Readiness Probe, Request Correlation & Mongoose Deprecation Migration", () => {
  const originalEnv = { ...process.env };
  const app = createApp();

  beforeAll(async () => {
    const mongoUri = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test";
    const dbName = process.env["MONGODB_DB_NAME"] || "zoassist_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri, { dbName });
    }
  });

  afterAll(async () => {
    process.env = { ...originalEnv };
  });

  // ─── 1. Request Correlation ID ──────────────────────────────────────────────
  describe("1. Request Correlation ID Middleware", () => {
    it("generates a valid UUID x-request-id header when client does not supply one", async () => {
      const res = await request(app).get("/v1/health");
      expect(res.status).toBe(200);
      expect(res.headers["x-request-id"]).toBeDefined();
      expect(res.headers["x-request-id"]).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      );
    });

    it("propagates client-supplied x-request-id header cleanly", async () => {
      const clientCorrelationId = "req-client-custom-correlation-9988";
      const res = await request(app)
        .get("/v1/health")
        .set("x-request-id", clientCorrelationId);

      expect(res.status).toBe(200);
      expect(res.headers["x-request-id"]).toBe(clientCorrelationId);
    });
  });

  // ─── 2. Readiness Probe ────────────────────────────────────────────────────
  describe("2. Deep Readiness Probe (/v1/ready & /v1/health/ready)", () => {
    it("returns HTTP 200 ready status with database ping metrics", async () => {
      const res = await request(app).get("/v1/ready");
      expect(res.status).toBe(200);
      expect(res.body.status).toBe("ready");
      expect(res.body.checks).toBeDefined();
      expect(res.body.checks.database.connected).toBe(true);
      expect(typeof res.body.checks.database.pingMs).toBe("number");
      expect(res.body.checks.database.pingMs).toBeGreaterThanOrEqual(0);
    });

    it("serves /v1/health/ready alias with identical readiness payload", async () => {
      const res = await request(app).get("/v1/health/ready");
      expect(res.status).toBe(200);
      expect(res.body.status).toBe("ready");
      expect(res.body.checks.database.connected).toBe(true);
    });
  });

  // ─── 3. Mongoose Modern returnDocument: 'after' Migration ──────────────────
  describe("3. Mongoose Modern ReturnDocument Migration (D8)", () => {
    it("updates and returns post-update document using returnDocument: 'after'", async () => {
      const testAreaId = "test-obs-area-99";
      await ServiceArea.deleteOne({ cityId: testAreaId });

      await ServiceArea.create({
        cityId: testAreaId,
        displayName: "Test Greater Area",
        state: "Uttar Pradesh",
        region: "NCR",
        boundingBox: { swLat: 28.0, swLng: 77.0, neLat: 28.5, neLng: 77.5 },
        serviceIds: ["cleaning-regular"],
        isActive: true,
      });

      const updated = await ServiceArea.findOneAndUpdate(
        { cityId: testAreaId },
        { $set: { displayName: "Updated Greater Area" } },
        { returnDocument: "after" },
      ).lean();

      expect(updated).toBeDefined();
      expect(updated?.displayName).toBe("Updated Greater Area");

      await ServiceArea.deleteOne({ cityId: testAreaId });
    });

    it("correctly executes upsert with returnDocument: 'after'", async () => {
      const updatedSlot = await AvailabilitySlot.findOneAndUpdate(
        {
          serviceAreaId: "test-obs-area-slot",
          date: "2026-12-15",
          windowStart: "09:00",
        },
        {
          $set: {
            serviceAreaId: "test-obs-area-slot",
            date: "2026-12-15",
            windowStart: "09:00",
            windowEnd: "10:00",
            capacity: 25,
            bookedCount: 5,
            isActive: true,
          },
        },
        { upsert: true, returnDocument: "after" },
      ).lean();

      expect(updatedSlot).toBeDefined();
      expect(updatedSlot?.capacity).toBe(25);
      expect(updatedSlot?.bookedCount).toBe(5);

      await AvailabilitySlot.deleteOne({ serviceAreaId: "test-obs-area-slot" });
    });
  });
});
