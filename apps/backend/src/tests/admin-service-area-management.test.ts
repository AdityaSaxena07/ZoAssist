import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { ServiceArea } from "../models/ServiceArea.js";
import { ServiceDefinition, TaskOption } from "../models/Catalogue.js";
import { AuditLog } from "../models/AuditLog.js";
import { signSessionToken } from "../lib/jwt-session.js";

const TEST_ADMIN_API_KEY = "zoassist-super-admin-api-key-test-32chars!";
const TEST_CUSTOMER_UID = "usr-adm-area-test-01";
const TEST_CUSTOMER_PHONE = "+919876543210";

describe("TSK-ADM-AREA-MGMT: Admin Service Area Management & Operational Truth Lifecycle", () => {
  const originalEnv = { ...process.env };
  const app = createApp();

  const customerToken = signSessionToken({
    uid: TEST_CUSTOMER_UID,
    phone: TEST_CUSTOMER_PHONE,
    role: "CUSTOMER",
    sessionId: "ses-area-test-01",
  });

  const testServiceSlug = "cleaning-area-test";
  let testOptionId: string;

  beforeAll(async () => {
    process.env["ADMIN_API_KEY"] = TEST_ADMIN_API_KEY;
    process.env["ADMIN_UIDS"] = "admin-test-uid";
    process.env["ZOASSIST_TEST_MODE"] = "true";
    process.env["IS_TEST_MODE"] = "true";

    const mongoUri = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test";
    const dbName = process.env["MONGODB_DB_NAME"] || "zoassist_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri, { dbName });
    }

    // Seed a test catalogue service
    await ServiceDefinition.deleteOne({ slug: testServiceSlug });
    const svc = await ServiceDefinition.create({
      name: "Area Management Test Cleaning",
      slug: testServiceSlug,
      categoryId: "home-cleaning",
      pricingModel: "FIXED_TASK",
      unitLabel: "session",
      baseFeePaise: 29900,
      operationalStatus: "ACTIVE",
      isActive: true,
      isDraftOnly: false,
      isCustomerVisible: true,
      isBookingAvailable: true,
    });

    await TaskOption.deleteMany({ serviceId: testServiceSlug });
    const opt = await TaskOption.create({
      serviceId: testServiceSlug,
      name: "Standard 1 Hour",
      optionType: "quantity",
      unitPaise: 29900,
      isActive: true,
    });
    testOptionId = opt._id.toString();
  });

  afterAll(async () => {
    await ServiceDefinition.deleteMany({ slug: testServiceSlug });
    await TaskOption.deleteMany({ serviceId: testServiceSlug });
    await ServiceArea.deleteMany({ cityId: { $regex: /^test-area-/ } });
    await AuditLog.deleteMany({ entityId: { $regex: /^test-area-/ } });
    process.env = { ...originalEnv };
  });

  beforeEach(async () => {
    process.env["ADMIN_API_KEY"] = TEST_ADMIN_API_KEY;
    process.env["ZOASSIST_TEST_MODE"] = "true";
    process.env["IS_TEST_MODE"] = "true";
    await ServiceArea.deleteMany({ cityId: { $regex: /^test-area-/ } });
    await AuditLog.deleteMany({ entityId: { $regex: /^test-area-/ } });
  });

  const TEST_CITY_ID = "test-area-pune-west";
  const TEST_STATE = "TestState-MH";
  const TEST_REGION = "Pune Metropolitan";
  const PUNE_BOUNDING_BOX = {
    swLat: 18.45,
    swLng: 73.70,
    neLat: 18.65,
    neLng: 73.95,
  };
  const PUNE_INSIDE_POINT = { latitude: 18.5204, longitude: 73.8567 };

  it("1. POST /v1/admin/service-areas creates new service area dynamically with bounding box & localities", async () => {
    const res = await request(app)
      .post("/v1/admin/service-areas")
      .set("x-admin-key", TEST_ADMIN_API_KEY)
      .send({
        cityId: TEST_CITY_ID,
        displayName: "Pune West",
        state: TEST_STATE,
        stateActive: true,
        region: TEST_REGION,
        regionActive: true,
        isActive: true,
        isPaused: false,
        boundingBox: PUNE_BOUNDING_BOX,
        serviceIds: [testServiceSlug],
        localities: [{ name: "Hinjawadi", pinCode: "411057", isActive: true }],
      });

    expect(res.status).toBe(201);
    expect(res.body.data.cityId).toBe(TEST_CITY_ID);
    expect(res.body.data.displayName).toBe("Pune West");
    expect(res.body.data.isActive).toBe(true);

    // Verify AuditLog creation
    const audit = await AuditLog.findOne({ entityId: TEST_CITY_ID, action: "SERVICE_AREA_CREATED" }).lean();
    expect(audit).toBeDefined();
    expect(audit?.action).toBe("SERVICE_AREA_CREATED");
  });

  it("2. GET /v1/admin/service-areas & /states return active hierarchy and operational telemetry", async () => {
    await ServiceArea.create({
      cityId: TEST_CITY_ID,
      displayName: "Pune West",
      state: TEST_STATE,
      stateActive: true,
      region: TEST_REGION,
      regionActive: true,
      isActive: true,
      isPaused: false,
      boundingBox: PUNE_BOUNDING_BOX,
      serviceIds: [testServiceSlug],
      localities: [{ name: "Hinjawadi", pinCode: "411057", isActive: true }],
    });

    const resList = await request(app)
      .get("/v1/admin/service-areas")
      .set("x-admin-key", TEST_ADMIN_API_KEY);

    expect(resList.status).toBe(200);
    expect(Array.isArray(resList.body.data)).toBe(true);
    expect(resList.body.data.some((a: any) => a.cityId === TEST_CITY_ID)).toBe(true);

    const resStates = await request(app)
      .get("/v1/admin/service-areas/states")
      .set("x-admin-key", TEST_ADMIN_API_KEY);

    expect(resStates.status).toBe(200);
    const mhState = resStates.body.data.find((s: any) => s.state === TEST_STATE);
    expect(mhState).toBeDefined();
    expect(mhState.stateActive).toBe(true);
    expect(mhState.regions.some((r: any) => r.region === TEST_REGION)).toBe(true);
  });

  it("3. Public /v1/service-areas/check and /v1/quotes immediately resolve new data-driven service area", async () => {
    await ServiceArea.create({
      cityId: TEST_CITY_ID,
      displayName: "Pune West",
      state: TEST_STATE,
      stateActive: true,
      region: TEST_REGION,
      regionActive: true,
      isActive: true,
      isPaused: false,
      boundingBox: PUNE_BOUNDING_BOX,
      serviceIds: [testServiceSlug],
      localities: [{ name: "Hinjawadi", pinCode: "411057", isActive: true }],
    });

    // Check serviceability
    const checkRes = await request(app)
      .get(`/v1/service-areas/check?lat=${PUNE_INSIDE_POINT.latitude}&lng=${PUNE_INSIDE_POINT.longitude}`);

    expect(checkRes.status).toBe(200);
    expect(checkRes.body.data.isServiceable).toBe(true);
    expect(checkRes.body.data.serviceArea.cityId).toBe(TEST_CITY_ID);

    // Calculate quote without specifying serviceAreaId (pure coordinates)
    const quoteRes = await request(app)
      .post("/v1/quotes")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        latitude: PUNE_INSIDE_POINT.latitude,
        longitude: PUNE_INSIDE_POINT.longitude,
        items: [{ serviceId: testServiceSlug, taskOptionId: testOptionId, qty: 1 }],
      });

    expect(quoteRes.status).toBe(200);
    expect(quoteRes.body.data.serviceAreaId).toBe(TEST_CITY_ID);
    expect(quoteRes.body.data.totalPaise).toBe(29900 + 1900); // 29900 item + 1900 service fee
  });

  it("4. PATCH /v1/admin/service-areas/state/:stateName disables state, causing 422 comingSoon on check & quotes", async () => {
    await ServiceArea.create({
      cityId: TEST_CITY_ID,
      displayName: "Pune West",
      state: TEST_STATE,
      stateActive: true,
      region: TEST_REGION,
      regionActive: true,
      isActive: true,
      isPaused: false,
      boundingBox: PUNE_BOUNDING_BOX,
      serviceIds: [testServiceSlug],
      localities: [{ name: "Hinjawadi", pinCode: "411057", isActive: true }],
    });

    // Admin disables Maharashtra state
    const toggleRes = await request(app)
      .patch(`/v1/admin/service-areas/state/${encodeURIComponent(TEST_STATE)}`)
      .set("x-admin-key", TEST_ADMIN_API_KEY)
      .send({ active: false });

    expect(toggleRes.status).toBe(200);
    expect(toggleRes.body.data.stateActive).toBe(false);

    // /check returns isServiceable: false, comingSoon: true
    const checkRes = await request(app)
      .get(`/v1/service-areas/check?lat=${PUNE_INSIDE_POINT.latitude}&lng=${PUNE_INSIDE_POINT.longitude}`);

    expect(checkRes.status).toBe(200);
    expect(checkRes.body.data.isServiceable).toBe(false);
    expect(checkRes.body.data.comingSoon).toBe(true);

    // /quotes returns HTTP 422 with comingSoon: true
    const quoteRes = await request(app)
      .post("/v1/quotes")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        latitude: PUNE_INSIDE_POINT.latitude,
        longitude: PUNE_INSIDE_POINT.longitude,
        items: [{ serviceId: testServiceSlug, taskOptionId: testOptionId, qty: 1 }],
      });

    expect(quoteRes.status).toBe(422);
    expect(quoteRes.body.comingSoon).toBe(true);
  });

  it("5. PUT /v1/admin/service-areas/:cityId sets isPaused: true, returning 422 isPaused: true on quotes", async () => {
    await ServiceArea.create({
      cityId: TEST_CITY_ID,
      displayName: "Pune West",
      state: TEST_STATE,
      stateActive: true,
      region: TEST_REGION,
      regionActive: true,
      isActive: true,
      isPaused: false,
      boundingBox: PUNE_BOUNDING_BOX,
      serviceIds: [testServiceSlug],
      localities: [{ name: "Hinjawadi", pinCode: "411057", isActive: true }],
    });

    // Admin pauses the city
    const pauseRes = await request(app)
      .put(`/v1/admin/service-areas/${TEST_CITY_ID}`)
      .set("x-admin-key", TEST_ADMIN_API_KEY)
      .send({ isPaused: true });

    expect(pauseRes.status).toBe(200);
    expect(pauseRes.body.data.isPaused).toBe(true);

    // /quotes returns HTTP 422 with isPaused: true
    const quoteRes = await request(app)
      .post("/v1/quotes")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        serviceAreaId: TEST_CITY_ID,
        latitude: PUNE_INSIDE_POINT.latitude,
        longitude: PUNE_INSIDE_POINT.longitude,
        items: [{ serviceId: testServiceSlug, taskOptionId: testOptionId, qty: 1 }],
      });

    expect(quoteRes.status).toBe(422);
    expect(quoteRes.body.isPaused).toBe(true);
    expect(quoteRes.body.error).toContain("temporarily unavailable");
  });

  it("6. DELETE /v1/admin/service-areas/:cityId removes area and records audit log", async () => {
    await ServiceArea.create({
      cityId: TEST_CITY_ID,
      displayName: "Pune West",
      state: TEST_STATE,
      stateActive: true,
      region: TEST_REGION,
      regionActive: true,
      isActive: true,
      isPaused: false,
      boundingBox: PUNE_BOUNDING_BOX,
      serviceIds: [testServiceSlug],
      localities: [],
    });

    const delRes = await request(app)
      .delete(`/v1/admin/service-areas/${TEST_CITY_ID}`)
      .set("x-admin-key", TEST_ADMIN_API_KEY);

    expect(delRes.status).toBe(200);

    const checkDb = await ServiceArea.findOne({ cityId: TEST_CITY_ID }).lean();
    expect(checkDb).toBeNull();

    const audit = await AuditLog.findOne({ entityId: TEST_CITY_ID, action: "SERVICE_AREA_DELETED" }).lean();
    expect(audit).toBeDefined();
  });
});
