import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { ServiceDefinition, ServiceCategory, TaskOption, AddOn } from "../models/Catalogue.js";
import { Booking } from "../models/Booking.js";

const ADMIN_KEY = "zoassist-operations-catalogue-admin-key-32chars!!";

describe("Admin Service Catalogue Operations & Lifecycle", () => {
  let app: any;

  beforeAll(async () => {
    process.env["ADMIN_API_KEY"] = ADMIN_KEY;
    process.env["NODE_ENV"] = "test";
    process.env["ZOASSIST_TEST_MODE"] = "true";
    app = createApp();

    // Ensure connection is established
    if (mongoose.connection.readyState !== 1) {
      await mongoose.connect(process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test");
    }

    // Seed a test category
    await ServiceCategory.findOneAndUpdate(
      { slug: "test-category" },
      { $set: { displayName: "Test Category", isActive: true, sortOrder: 1, icon: "🧹" } },
      { upsert: true },
    );
  });

  afterAll(async () => {
    // Clean up test services
    await ServiceDefinition.deleteMany({ slug: { $regex: /^test-svc-/ } });
    await TaskOption.deleteMany({ serviceId: { $regex: /^test-svc-/ } });
    await AddOn.deleteMany({ serviceId: { $regex: /^test-svc-/ } });
  });

  it("1. GET /v1/admin/categories returns service categories", async () => {
    const res = await request(app)
      .get("/v1/admin/categories")
      .set("x-admin-key", ADMIN_KEY);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
    expect(res.body.data.some((c: any) => c.slug === "test-category")).toBe(true);
  });

  it("2. POST /v1/admin/services creates a new service in DRAFT status with validation", async () => {
    // Missing name
    const badRes1 = await request(app)
      .post("/v1/admin/services")
      .set("x-admin-key", ADMIN_KEY)
      .send({ categoryId: "test-category" });
    expect(badRes1.status).toBe(400);

    // Missing category
    const badRes2 = await request(app)
      .post("/v1/admin/services")
      .set("x-admin-key", ADMIN_KEY)
      .send({ name: "Deep Floor Scrubbing" });
    expect(badRes2.status).toBe(400);

    // Valid create
    const slug = `test-svc-scrub-${Date.now().toString(36)}`;
    const createRes = await request(app)
      .post("/v1/admin/services")
      .set("x-admin-key", ADMIN_KEY)
      .send({
        name: "Deep Floor Scrubbing",
        slug,
        categoryId: "test-category",
        pricingModel: "HOURLY",
        unitLabel: "hour",
        baseFeePaise: 29900,
        description: "Intense machine scrubbing for stone and tile floors.",
        scope: "Deep floor restoration",
        operationalStatus: "DRAFT",
      });

    expect(createRes.status).toBe(201);
    expect(createRes.body.data.slug).toBe(slug);
    expect(createRes.body.data.operationalStatus).toBe("DRAFT");
    expect(createRes.body.data.isCustomerVisible).toBe(true);
    expect(createRes.body.data.isBookingAvailable).toBe(false); // Draft is not bookable
    expect(createRes.body.data.baseFeePaise).toBe(29900);

    // Duplicate slug is refused
    const dupRes = await request(app)
      .post("/v1/admin/services")
      .set("x-admin-key", ADMIN_KEY)
      .send({
        name: "Deep Floor Scrubbing Copy",
        slug,
        categoryId: "test-category",
      });
    expect(dupRes.status).toBe(409);
  });

  it("3. PUT /v1/admin/services/:slug updates fields and preserves operational invariants", async () => {
    const slug = `test-svc-upd-${Date.now().toString(36)}`;
    await ServiceDefinition.create({
      slug,
      name: "Update Test Service",
      categoryId: "test-category",
      pricingModel: "FIXED_TASK",
      unitLabel: "room",
      isActive: true,
      isDraftOnly: true,
      operationalStatus: "DRAFT",
    });

    const updateRes = await request(app)
      .put(`/v1/admin/services/${slug}`)
      .set("x-admin-key", ADMIN_KEY)
      .send({
        name: "Renamed Test Service",
        baseFeePaise: 15000,
        scope: "Clean 2 rooms",
        operationalStatus: "ACTIVE",
      });

    expect(updateRes.status).toBe(200);
    expect(updateRes.body.data.name).toBe("Renamed Test Service");
    expect(updateRes.body.data.operationalStatus).toBe("ACTIVE");
    expect(updateRes.body.data.isCustomerVisible).toBe(true);
    expect(updateRes.body.data.isBookingAvailable).toBe(true); // Active is bookable
  });

  it("4. POST /v1/admin/services/:slug/status changes operational lifecycle", async () => {
    const slug = `test-svc-status-${Date.now().toString(36)}`;
    await ServiceDefinition.create({
      slug,
      name: "Lifecycle Service",
      categoryId: "test-category",
      isActive: true,
      isDraftOnly: false,
      operationalStatus: "ACTIVE",
    });

    // Pause service via operationalStatus body property (admin UI compatibility)
    const pauseRes = await request(app)
      .post(`/v1/admin/services/${slug}/status`)
      .set("x-admin-key", ADMIN_KEY)
      .send({ operationalStatus: "PAUSED", reason: "Worker equipment shortage" });

    expect(pauseRes.status).toBe(200);
    expect(pauseRes.body.data.operationalStatus).toBe("PAUSED");
    expect(pauseRes.body.data.isCustomerVisible).toBe(true);
    expect(pauseRes.body.data.isBookingAvailable).toBe(false); // Paused is not bookable

    // Mark unavailable
    const unavailRes = await request(app)
      .post(`/v1/admin/services/${slug}/status`)
      .set("x-admin-key", ADMIN_KEY)
      .send({ status: "UNAVAILABLE", reason: "Seasonal suspension" });

    expect(unavailRes.status).toBe(200);
    expect(unavailRes.body.data.operationalStatus).toBe("UNAVAILABLE");
    expect(unavailRes.body.data.isBookingAvailable).toBe(false);

    // Reactivate
    const activeRes = await request(app)
      .post(`/v1/admin/services/${slug}/status`)
      .set("x-admin-key", ADMIN_KEY)
      .send({ status: "ACTIVE" });

    expect(activeRes.status).toBe(200);
    expect(activeRes.body.data.operationalStatus).toBe("ACTIVE");
    expect(activeRes.body.data.isBookingAvailable).toBe(true);
  });

  it("5. POST /v1/admin/services/:slug/visibility hides and publishes service from customer view", async () => {
    const slug = `test-svc-vis-${Date.now().toString(36)}`;
    await ServiceDefinition.create({
      slug,
      name: "Visibility Test Service",
      categoryId: "test-category",
      isActive: true,
      isDraftOnly: false,
      operationalStatus: "ACTIVE",
    });

    // Hide from customers
    const hideRes = await request(app)
      .post(`/v1/admin/services/${slug}/visibility`)
      .set("x-admin-key", ADMIN_KEY)
      .send({ isVisible: false });

    expect(hideRes.status).toBe(200);
    expect(hideRes.body.data.isCustomerVisible).toBe(false);

    // Unhide (publish)
    const pubRes = await request(app)
      .post(`/v1/admin/services/${slug}/visibility`)
      .set("x-admin-key", ADMIN_KEY)
      .send({ isVisible: true });

    expect(pubRes.status).toBe(200);
    expect(pubRes.body.data.isCustomerVisible).toBe(true);
  });

  it("6. POST /v1/admin/services/:slug/duplicate duplicates service with its options & addons", async () => {
    const slug = `test-svc-orig-${Date.now().toString(36)}`;
    await ServiceDefinition.create({
      slug,
      name: "Original Window Wash",
      categoryId: "test-category",
      pricingModel: "QUANTITY_UNIT",
      unitLabel: "window",
      isActive: true,
      isDraftOnly: false,
      operationalStatus: "ACTIVE",
    });

    await TaskOption.create({
      serviceId: slug,
      name: "Standard Window",
      unitPaise: 4900,
      optionType: "quantity",
      minQty: 1,
      maxQty: 10,
    });

    await AddOn.create({
      serviceId: slug,
      name: "Mesh Screen Cleaning",
      unitPaise: 1500,
      isActive: true,
    });

    const targetSlug = `${slug}-cloned`;
    const dupRes = await request(app)
      .post(`/v1/admin/services/${slug}/duplicate`)
      .set("x-admin-key", ADMIN_KEY)
      .send({ newSlug: targetSlug, newName: "Cloned Window Wash" });

    expect(dupRes.status).toBe(201);
    expect(dupRes.body.data.slug).toBe(targetSlug);
    expect(dupRes.body.data.name).toBe("Cloned Window Wash");
    expect(dupRes.body.data.operationalStatus).toBe("DRAFT"); // Starts in Draft
    expect(dupRes.body.data.taskOptions.length).toBe(1);
    expect(dupRes.body.data.taskOptions[0].name).toBe("Standard Window");
    expect(dupRes.body.data.addOns.length).toBe(1);
    expect(dupRes.body.data.addOns[0].name).toBe("Mesh Screen Cleaning");
  });

  it("7. GET /v1/admin/services/:slug/impact inspects active and historical bookings", async () => {
    const slug = `test-svc-impact-${Date.now().toString(36)}`;
    await ServiceDefinition.create({
      slug,
      name: "Impact Check Service",
      categoryId: "test-category",
      isActive: true,
      isDraftOnly: false,
      operationalStatus: "ACTIVE",
    });

    const impactRes = await request(app)
      .get(`/v1/admin/services/${slug}/impact`)
      .set("x-admin-key", ADMIN_KEY);

    expect(impactRes.status).toBe(200);
    expect(impactRes.body.data.serviceSlug).toBe(slug);
    expect(impactRes.body.data.totalBookings).toBe(0);
    expect(impactRes.body.data.historicalBookingsCount).toBe(0);
    expect(impactRes.body.data.activeBookings).toBe(0);
    expect(impactRes.body.data.activeBookingsCount).toBe(0);
    expect(impactRes.body.data.canSafelyRetire).toBe(true);
    expect(impactRes.body.data.canHardDelete).toBe(true);
  });

  it("8. POST /v1/admin/services/:slug/retire and restore safely handles service retirement", async () => {
    const slug = `test-svc-retire-${Date.now().toString(36)}`;
    await ServiceDefinition.create({
      slug,
      name: "Retire Test Service",
      categoryId: "test-category",
      isActive: true,
      isDraftOnly: false,
      operationalStatus: "ACTIVE",
    });

    // Retire
    const retireRes = await request(app)
      .post(`/v1/admin/services/${slug}/retire`)
      .set("x-admin-key", ADMIN_KEY)
      .send({ reason: "Replaced by Deluxe Cleaning v2" });

    expect(retireRes.status).toBe(200);
    expect(retireRes.body.data.operationalStatus).toBe("RETIRED");
    expect(retireRes.body.data.isRetired).toBe(true);
    expect(retireRes.body.data.isCustomerVisible).toBe(false);
    expect(retireRes.body.data.isBookingAvailable).toBe(false);

    // Verify it still exists in DB so historical bookings never break
    const dbSvc = await ServiceDefinition.findOne({ slug }).lean();
    expect(dbSvc).not.toBeNull();
    expect(dbSvc?.isRetired).toBe(true);

    // Restore
    const restoreRes = await request(app)
      .post(`/v1/admin/services/${slug}/restore`)
      .set("x-admin-key", ADMIN_KEY);

    expect(restoreRes.status).toBe(200);
    expect(restoreRes.body.data.operationalStatus).toBe("DRAFT");
    expect(restoreRes.body.data.isRetired).toBe(false);
    expect(restoreRes.body.data.isCustomerVisible).toBe(true);
  });

  it("9. Task options and Add-ons can be created, updated and safely deactivated", async () => {
    const slug = `test-svc-opts-${Date.now().toString(36)}`;
    await ServiceDefinition.create({
      slug,
      name: "Options Test Service",
      categoryId: "test-category",
      isActive: true,
      isDraftOnly: false,
      operationalStatus: "ACTIVE",
    });

    // Create option
    const optRes = await request(app)
      .post(`/v1/admin/services/${slug}/options`)
      .set("x-admin-key", ADMIN_KEY)
      .send({
        name: "1 BHK Regular",
        description: "Living room, 1 bedroom, 1 bath",
        unitPaise: 49900,
        optionType: "quantity",
        minQty: 1,
        maxQty: 3,
        durationMinutes: 90,
      });

    expect(optRes.status).toBe(201);
    const optionId = optRes.body.data._id;
    expect(optionId).toBeDefined();

    // Delete/deactivate option
    const delOptRes = await request(app)
      .delete(`/v1/admin/services/${slug}/options/${optionId}`)
      .set("x-admin-key", ADMIN_KEY);

    expect(delOptRes.status).toBe(200);
    expect(delOptRes.body.data.success).toBe(true);

    // Create AddOn
    const addRes = await request(app)
      .post(`/v1/admin/services/${slug}/addons`)
      .set("x-admin-key", ADMIN_KEY)
      .send({
        name: "Fridge Interior Cleaning",
        description: "Empty, wipe and sanitize shelves",
        unitPaise: 19900,
      });

    expect(addRes.status).toBe(201);
    const addonId = addRes.body.data._id;
    expect(addonId).toBeDefined();

    // Delete/deactivate AddOn
    const delAddRes = await request(app)
      .delete(`/v1/admin/services/${slug}/addons/${addonId}`)
      .set("x-admin-key", ADMIN_KEY);

    expect(delAddRes.status).toBe(200);
    expect(delAddRes.body.data.success).toBe(true);
  });

  it("10. RBAC: READONLY_ANALYST is refused on mutating operations", async () => {
    const slug = `test-svc-rbac-${Date.now().toString(36)}`;
    await ServiceDefinition.create({
      slug,
      name: "RBAC Service",
      categoryId: "test-category",
      isActive: true,
      isDraftOnly: true,
      operationalStatus: "DRAFT",
    });

    // READONLY_ANALYST can read
    const readRes = await request(app)
      .get("/v1/admin/services")
      .set("x-admin-key", ADMIN_KEY)
      .set("x-admin-role", "READONLY_ANALYST");
    expect(readRes.status).toBe(200);

    // READONLY_ANALYST cannot create
    const createRes = await request(app)
      .post("/v1/admin/services")
      .set("x-admin-key", ADMIN_KEY)
      .set("x-admin-role", "READONLY_ANALYST")
      .send({ name: "Hacked", categoryId: "test-category" });
    expect(createRes.status).toBe(403);

    // READONLY_ANALYST cannot status change
    const statusRes = await request(app)
      .post(`/v1/admin/services/${slug}/status`)
      .set("x-admin-key", ADMIN_KEY)
      .set("x-admin-role", "READONLY_ANALYST")
      .send({ status: "ACTIVE" });
    expect(statusRes.status).toBe(403);

    // READONLY_ANALYST cannot retire
    const retireRes = await request(app)
      .post(`/v1/admin/services/${slug}/retire`)
      .set("x-admin-key", ADMIN_KEY)
      .set("x-admin-role", "READONLY_ANALYST");
    expect(retireRes.status).toBe(403);
  });
});
