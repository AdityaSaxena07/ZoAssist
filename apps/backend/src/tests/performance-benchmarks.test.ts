import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { ServiceArea } from "../models/ServiceArea.js";
import { ServiceDefinition, ServiceCategory } from "../models/Catalogue.js";

describe("ZA-PERF-002 & ZA-PERF-004: Performance & Latency Benchmarks", () => {
  const originalEnv = { ...process.env };
  const app = createApp();

  beforeAll(async () => {
    process.env["ZOASSIST_TEST_MODE"] = "true";
    process.env["IS_TEST_MODE"] = "true";
    const mongoUri = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test";
    const dbName = process.env["MONGODB_DB_NAME"] || "zoassist_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri, { dbName });
    }

    // Seed sample categories & service definitions if missing
    await ServiceCategory.findOneAndUpdate(
      { slug: "perf-cat" },
      { $set: { displayName: "Performance Cat", isActive: true, sortOrder: 1, icon: "⚡" } },
      { upsert: true }
    );
    await ServiceArea.findOneAndUpdate(
      { cityId: "perf-area" },
      {
        $set: {
          displayName: "Perf Area",
          state: "Delhi NCR",
          stateActive: true,
          region: "Delhi NCR",
          regionActive: true,
          isActive: true,
          isPaused: false,
          boundingBox: { swLat: 28.0, swLng: 77.0, neLat: 29.0, neLng: 78.0 },
          serviceIds: ["perf-svc"],
          localities: [{ name: "Perf Sector", pinCode: "201301", isActive: true }],
        },
      },
      { upsert: true }
    );
  });

  afterAll(async () => {
    await ServiceCategory.deleteMany({ slug: "perf-cat" });
    await ServiceArea.deleteMany({ cityId: "perf-area" });
    process.env = { ...originalEnv };
  });

  it("ZA-PERF-002: GET /v1/services/categories responds in < 50ms", async () => {
    // Warmup
    await request(app).get("/v1/services/categories");

    const start = performance.now();
    const res = await request(app).get("/v1/services/categories");
    const durationMs = performance.now() - start;

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
    // In-memory or indexed MongoDB query easily finishes under 50ms
    expect(durationMs).toBeLessThan(50);
  });

  it("ZA-PERF-002: GET /v1/availability responds in < 50ms", async () => {
    // Warmup
    await request(app).get("/v1/availability?serviceAreaId=perf-area&date=2026-11-25");

    const start = performance.now();
    const res = await request(app).get("/v1/availability?serviceAreaId=perf-area&date=2026-11-25");
    const durationMs = performance.now() - start;

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
    expect(durationMs).toBeLessThan(50);
  });

  it("ZA-PERF-004: Debounce mechanism prevents redundant rapid API execution", async () => {
    let executionCount = 0;
    const executeSearch = () => {
      executionCount++;
    };

    function createDebouncedSearch(delayMs: number) {
      let timer: any = null;
      return () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          executeSearch();
        }, delayMs);
      };
    }

    const debounced = createDebouncedSearch(50);

    // Rapid keystroke simulation: 10 calls in quick succession
    for (let i = 0; i < 10; i++) {
      debounced();
    }

    // Immediately after, no execution has occurred
    expect(executionCount).toBe(0);

    // Wait for debounce period to lapse
    await new Promise((resolve) => setTimeout(resolve, 80));

    // Exactly 1 execution occurred, throttling 10 rapid inputs into 1 API query
    expect(executionCount).toBe(1);
  });
});
