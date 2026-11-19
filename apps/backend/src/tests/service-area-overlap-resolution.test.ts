/**
 * TSK-QTE-GEO: Service-Area Resolution & Quote Integrity Regression Suite
 *
 * Verifies:
 * 1. Explicit Area A selection inside Area A's boundary.
 * 2. Explicit Area B selection inside Area B's boundary.
 * 3. Explicit requested area outside its boundary returns a validation error without fallback.
 * 4. Explicit inactive or paused area is rejected.
 * 5. Unknown explicit area is rejected.
 * 6. Omitted service area resolves to the smallest containing area.
 * 7. Equal-sized overlapping areas resolve alphabetically by cityId.
 * 8. No matching area returns the expected 422 error.
 * 9. Quote response and signed token contain the same canonical area ID.
 * 10. Quote-to-booking succeeds in overlapping-area conditions.
 * 11. Tampered or mismatched booking area is rejected (HTTP 409).
 * 12. Reproduction and fix of the Greater Noida / Noida overlap boundary condition.
 */
import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { Booking } from "../models/Booking.js";
import { AvailabilitySlot, ServiceDefinition, TaskOption } from "../models/Catalogue.js";
import { ServiceArea } from "../models/ServiceArea.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { verifyQuoteToken } from "../lib/quote-token.js";

describe("TSK-QTE-GEO: Service-Area Resolution & Quote Integrity Suite", () => {
  const originalEnv = { ...process.env };
  const app = createApp();

  const customerUid = "usr_cust_geo_tester";
  const customerToken = signSessionToken({
    uid: customerUid,
    phone: "+919811001122",
    role: "CUSTOMER",
  });

  const AREA_BROAD = "test-zone-broad";
  const AREA_LOCAL = "test-zone-local";
  const AREA_LOCAL_ALT = "test-zone-alt-local";
  const AREA_PAUSED = "test-zone-paused";
  const AREA_INACTIVE = "test-zone-inactive";

  let testServiceId: string = "geo-cleaning";
  let testOptionId: string;
  let broadSlotId: string;
  let localSlotId: string;

  beforeAll(async () => {
    const mongoUri = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_e2e";
    const dbName = process.env["MONGODB_DB_NAME"] || "zoassist_e2e";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri, { dbName });
    }

    // Guard: strictly isolated database
    expect(mongoose.connection.name).toBe("zoassist_e2e");

    // Clean up any previous fixtures
    await ServiceArea.deleteMany({ cityId: /^test-zone-/ });
    await AvailabilitySlot.deleteMany({ serviceAreaId: /^test-zone-/ });
    await ServiceDefinition.deleteOne({ slug: testServiceId });
    await TaskOption.deleteMany({ serviceId: testServiceId });

    // 1. Create ServiceDefinition and TaskOption
    await ServiceDefinition.create({
      slug: testServiceId,
      name: "Geo Test Service",
      categoryId: "CLEANING",
      isActive: true,
      isDraftOnly: false,
    });

    const opt = await TaskOption.create({
      serviceId: testServiceId,
      name: "Standard Geo Clean",
      unitPaise: 19900,
      optionType: "quantity",
      minQty: 1,
      maxQty: 10,
      durationMinutes: 60,
      isActive: true,
    });
    testOptionId = opt._id.toString();

    // 2. Create Overlapping Test Service Areas:
    // AREA_BROAD: (28.0 to 29.0 lat, 77.0 to 78.0 lng) - box area 1.00
    await ServiceArea.create({
      cityId: AREA_BROAD,
      displayName: "Broad Regional Zone",
      state: "Test State",
      isActive: true,
      isPaused: false,
      serviceIds: [testServiceId],
      boundingBox: { swLat: 28.0, neLat: 29.0, swLng: 77.0, neLng: 78.0 },
    });

    // AREA_LOCAL: (28.38 to 28.42 lat, 77.38 to 77.42 lng) - box area 0.0016 (distinctly smaller than regional zones)
    await ServiceArea.create({
      cityId: AREA_LOCAL,
      displayName: "Local Neighborhood Zone",
      state: "Test State",
      isActive: true,
      isPaused: false,
      serviceIds: [testServiceId],
      boundingBox: { swLat: 28.38, neLat: 28.42, swLng: 77.38, neLng: 77.42 },
    });

    // AREA_LOCAL_ALT: identical size to AREA_LOCAL (area 0.0016), but cityId sorts alphabetically before AREA_LOCAL
    await ServiceArea.create({
      cityId: AREA_LOCAL_ALT,
      displayName: "Alt Local Zone",
      state: "Test State",
      isActive: true,
      isPaused: false,
      serviceIds: [testServiceId],
      boundingBox: { swLat: 28.38, neLat: 28.42, swLng: 77.38, neLng: 77.42 },
    });

    // AREA_PAUSED: active but paused
    await ServiceArea.create({
      cityId: AREA_PAUSED,
      displayName: "Paused Zone",
      state: "Test State",
      isActive: true,
      isPaused: true,
      serviceIds: [testServiceId],
      boundingBox: { swLat: 28.38, neLat: 28.42, swLng: 77.38, neLng: 77.42 },
    });

    // AREA_INACTIVE: inactive zone
    await ServiceArea.create({
      cityId: AREA_INACTIVE,
      displayName: "Inactive Zone",
      state: "Test State",
      isActive: false,
      isPaused: false,
      serviceIds: [testServiceId],
      boundingBox: { swLat: 28.38, neLat: 28.42, swLng: 77.38, neLng: 77.42 },
    });

    // Availability slots
    const s1 = await AvailabilitySlot.create({
      date: "2026-11-29",
      windowStart: "10:00",
      windowEnd: "11:00",
      serviceAreaId: AREA_BROAD,
      capacity: 100,
      bookedCount: 0,
      isActive: true,
    });
    broadSlotId = s1._id.toString();

    const s2 = await AvailabilitySlot.create({
      date: "2026-11-29",
      windowStart: "10:00",
      windowEnd: "11:00",
      serviceAreaId: AREA_LOCAL,
      capacity: 100,
      bookedCount: 0,
      isActive: true,
    });
    localSlotId = s2._id.toString();
  });

  afterAll(async () => {
    await Booking.deleteMany({ customerUid });
    await ServiceArea.deleteMany({ cityId: /^test-zone-/ });
    await AvailabilitySlot.deleteMany({ serviceAreaId: /^test-zone-/ });
    await ServiceDefinition.deleteOne({ slug: testServiceId });
    await TaskOption.deleteMany({ serviceId: testServiceId });
  });

  beforeEach(async () => {
    process.env = { ...originalEnv };
    process.env["NODE_ENV"] = "development";
    process.env["ZOASSIST_TEST_MODE"] = "true";
    await Booking.deleteMany({ customerUid });
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  // ─── 1. Explicit Customer Selection (Rule A) ──────────────────────────────────
  it("1. Explicit Area A selection inside boundary is respected and bound into quote", async () => {
    // Point (28.40, 77.40) is inside BOTH AREA_BROAD and AREA_LOCAL.
    // Client explicitly selects AREA_BROAD.
    const res = await request(app)
      .post("/v1/quotes")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        serviceAreaId: AREA_BROAD,
        latitude: 28.40,
        longitude: 77.40,
        items: [{ serviceId: testServiceId, taskOptionId: testOptionId, qty: 1 }],
      });

    expect(res.status).toBe(200);
    expect(res.body.data.serviceAreaId).toBe(AREA_BROAD);

    // Verify token binds canonical AREA_BROAD
    const verified = verifyQuoteToken(
      {
        quoteId: res.body.data.quoteId,
        serviceAreaId: AREA_BROAD,
        totalPaise: res.body.data.totalPaise,
        expiresAt: res.body.data.expiresAt,
        customerUid,
      },
      res.body.data.quoteToken,
    );
    expect(verified.serviceAreaId).toBe(AREA_BROAD);
  });

  it("2. Explicit Area B selection inside boundary is respected and bound into quote", async () => {
    // Client explicitly selects AREA_LOCAL at the same point.
    const res = await request(app)
      .post("/v1/quotes")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        serviceAreaId: AREA_LOCAL,
        latitude: 28.40,
        longitude: 77.40,
        items: [{ serviceId: testServiceId, taskOptionId: testOptionId, qty: 1 }],
      });

    expect(res.status).toBe(200);
    expect(res.body.data.serviceAreaId).toBe(AREA_LOCAL);

    const verified = verifyQuoteToken(
      {
        quoteId: res.body.data.quoteId,
        serviceAreaId: AREA_LOCAL,
        totalPaise: res.body.data.totalPaise,
        expiresAt: res.body.data.expiresAt,
        customerUid,
      },
      res.body.data.quoteToken,
    );
    expect(verified.serviceAreaId).toBe(AREA_LOCAL);
  });

  it("3. Explicit requested area outside boundary returns 422 error without fallback", async () => {
    // Point (28.8, 77.8) is inside AREA_BROAD, but outside AREA_LOCAL (which ends at 28.42, 77.42).
    // Client explicitly asks for AREA_LOCAL.
    // Must NOT silently fall back to AREA_BROAD!
    const res = await request(app)
      .post("/v1/quotes")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        serviceAreaId: AREA_LOCAL,
        latitude: 28.8,
        longitude: 77.8,
        items: [{ serviceId: testServiceId, taskOptionId: testOptionId, qty: 1 }],
      });

    expect(res.status).toBe(422);
    expect(res.body.error).toContain("Location is outside the requested service area");
  });

  it("4. Explicit paused or inactive area is rejected with 422", async () => {
    const resPaused = await request(app)
      .post("/v1/quotes")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        serviceAreaId: AREA_PAUSED,
        latitude: 28.40,
        longitude: 77.40,
        items: [{ serviceId: testServiceId, taskOptionId: testOptionId, qty: 1 }],
      });
    expect(resPaused.status).toBe(422);
    expect(resPaused.body.isPaused).toBe(true);

    const resInactive = await request(app)
      .post("/v1/quotes")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        serviceAreaId: AREA_INACTIVE,
        latitude: 28.40,
        longitude: 77.40,
        items: [{ serviceId: testServiceId, taskOptionId: testOptionId, qty: 1 }],
      });
    expect(resInactive.status).toBe(422);
    expect(resInactive.body.comingSoon).toBe(true);
  });

  it("5. Unknown explicit area is rejected with 422", async () => {
    const res = await request(app)
      .post("/v1/quotes")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        serviceAreaId: "test-zone-does-not-exist",
        latitude: 28.40,
        longitude: 77.40,
        items: [{ serviceId: testServiceId, taskOptionId: testOptionId, qty: 1 }],
      });
    expect(res.status).toBe(422);
    expect(res.body.error).toContain("Requested service area does not exist");
  });

  // ─── 2. Deterministic Fallback (Rule B) ─────────────────────────────────────────
  it("6. Omitted service area resolves to the smallest containing area", async () => {
    // Point (28.40, 77.40) is inside AREA_BROAD (1.00) and AREA_LOCAL / AREA_LOCAL_ALT (0.0016).
    // AREA_LOCAL_ALT ("test-zone-alt-local") and AREA_LOCAL ("test-zone-local") have area 0.0016.
    // AREA_LOCAL_ALT outranks AREA_LOCAL alphabetically.
    const res = await request(app)
      .post("/v1/quotes")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        latitude: 28.40,
        longitude: 77.40,
        items: [{ serviceId: testServiceId, taskOptionId: testOptionId, qty: 1 }],
      });

    expect(res.status).toBe(200);
    expect(res.body.data.serviceAreaId).toBe(AREA_LOCAL_ALT);
    expect(res.body.data.quoteToken).toBeDefined();
  });

  it("7. Equal-sized overlapping areas resolve alphabetically by cityId", async () => {
    // Both AREA_LOCAL_ALT ("test-zone-alt-local") and AREA_LOCAL ("test-zone-local") have area 0.0016.
    // "test-zone-alt-local".localeCompare("test-zone-local") < 0, so alt-local wins deterministically.
    const res = await request(app)
      .post("/v1/quotes")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        latitude: 28.40,
        longitude: 77.40,
        items: [{ serviceId: testServiceId, taskOptionId: testOptionId, qty: 1 }],
      });

    expect(res.status).toBe(200);
    expect(res.body.data.serviceAreaId).toBe(AREA_LOCAL_ALT);
  });

  it("8. Point outside all serviceable areas returns 422 comingSoon", async () => {
    // Point (0, 0) is well outside all Indian service areas
    const res = await request(app)
      .post("/v1/quotes")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        latitude: 0,
        longitude: 0,
        items: [{ serviceId: testServiceId, taskOptionId: testOptionId, qty: 1 }],
      });

    expect(res.status).toBe(422);
    expect(res.body.comingSoon).toBe(true);
    expect(res.body.error).toContain("outside all serviceable areas");
  });

  // ─── 3. Contract Consistency & Booking Integrity (Rule C) ────────────────────
  it("9. Quote response and signed token contain identical canonical area IDs", async () => {
    const res = await request(app)
      .post("/v1/quotes")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        serviceAreaId: AREA_LOCAL,
        latitude: 28.40,
        longitude: 77.40,
        items: [{ serviceId: testServiceId, taskOptionId: testOptionId, qty: 1 }],
      });

    expect(res.status).toBe(200);
    const token = res.body.data.quoteToken;
    const responseAreaId = res.body.data.serviceAreaId;

    const parts = token.split(".");
    const decoded = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));

    expect(decoded.serviceAreaId).toBe(responseAreaId);
    expect(decoded.serviceAreaId).toBe(AREA_LOCAL);
  });

  it("10. Quote-to-booking succeeds cleanly under overlapping boundary conditions", async () => {
    // 1. Get quote for AREA_LOCAL
    const quoteRes = await request(app)
      .post("/v1/quotes")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        serviceAreaId: AREA_LOCAL,
        latitude: 28.40,
        longitude: 77.40,
        items: [{ serviceId: testServiceId, taskOptionId: testOptionId, qty: 1 }],
      });

    expect(quoteRes.status).toBe(200);
    const quote = quoteRes.body.data;

    // 2. Submit booking for AREA_LOCAL
    const bookingRes = await request(app)
      .post("/v1/bookings")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        quoteId: quote.quoteId,
        quoteToken: quote.quoteToken,
        quoteExpiresAt: quote.expiresAt,
        serviceAreaId: AREA_LOCAL,
        availabilitySlotId: localSlotId,
        scheduledDate: "2026-11-29",
        address: {
          label: "Office",
          flatOrHouse: "Floor 3",
          locality: "Sector 1",
          city: "Test City",
          state: "Test State",
          pinCode: "201310",
          latitude: 28.40,
          longitude: 77.40,
        },
        items: [
          {
            serviceId: testServiceId,
            serviceName: "Geo Test Service",
            taskOptionId: testOptionId,
            taskOptionName: "Standard Geo Clean",
            qty: 1,
            unitPaise: 19900,
            totalPaise: 19900,
            addOns: [],
          },
        ],
        subtotalPaise: quote.subtotalPaise,
        discountPaise: quote.discountPaise,
        serviceFeePaise: quote.serviceFeePaise,
        totalPaise: quote.totalPaise,
      });

    expect(bookingRes.status).toBe(201);
    expect(bookingRes.body.data.id).toBeDefined();

    // Verify stored booking has canonical AREA_LOCAL
    const saved = await Booking.findOne({ bookingId: bookingRes.body.data.id }).lean();
    expect(saved?.serviceAreaId).toBe(AREA_LOCAL);
  });

  it("11. Tampered or mismatched booking area is rejected (HTTP 409)", async () => {
    // 1. Quote is generated for AREA_LOCAL
    const quoteRes = await request(app)
      .post("/v1/quotes")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        serviceAreaId: AREA_LOCAL,
        latitude: 28.40,
        longitude: 77.40,
        items: [{ serviceId: testServiceId, taskOptionId: testOptionId, qty: 1 }],
      });

    expect(quoteRes.status).toBe(200);
    const quote = quoteRes.body.data;

    // 2. Client tampers with serviceAreaId to submit under AREA_BROAD
    const tamperedRes = await request(app)
      .post("/v1/bookings")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        quoteId: quote.quoteId,
        quoteToken: quote.quoteToken,
        quoteExpiresAt: quote.expiresAt,
        serviceAreaId: AREA_BROAD, // Mismatched!
        availabilitySlotId: broadSlotId,
        scheduledDate: "2026-11-29",
        address: {
          label: "Office",
          flatOrHouse: "Floor 3",
          locality: "Sector 1",
          city: "Test City",
          state: "Test State",
          pinCode: "201310",
          latitude: 28.40,
          longitude: 77.40,
        },
        items: [
          {
            serviceId: testServiceId,
            serviceName: "Geo Test Service",
            taskOptionId: testOptionId,
            taskOptionName: "Standard Geo Clean",
            qty: 1,
            unitPaise: 19900,
            totalPaise: 19900,
            addOns: [],
          },
        ],
        subtotalPaise: quote.subtotalPaise,
        discountPaise: quote.discountPaise,
        serviceFeePaise: quote.serviceFeePaise,
        totalPaise: quote.totalPaise,
      });

    // verifyQuoteToken catches the mismatched serviceAreaId
    expect(tamperedRes.status).toBe(409);
    expect(tamperedRes.body.error).toContain("Quote token is invalid");
  });

  it("12. Greater Noida / Noida real boundary overlap resolution", async () => {
    // Greater Noida: [28.43 - 28.65, 77.48 - 77.62] (or [28.3 - 28.7, 77.3 - 77.7] in e2e)
    // Noida: [28.50 - 28.68, 77.30 - 77.50]
    // Coordinate (28.55, 77.49) lies in the overlap region of both cities.
    const overlapLat = 28.55;
    const overlapLng = 77.49;

    // A. Explicit selection of greater-noida succeeds and selects greater-noida
    const gnRes = await request(app)
      .post("/v1/quotes")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        serviceAreaId: "greater-noida",
        latitude: overlapLat,
        longitude: overlapLng,
        items: [{ serviceId: testServiceId, taskOptionId: testOptionId, qty: 1 }],
      });

    // Both greater-noida and noida enclose (28.55, 77.49).
    // Rule A tests greater-noida explicitly:
    // greater-noida is active and unpaused, so greater-noida is selected!
    // Since testServiceId is not in greater-noida.serviceIds, it returns 400 with "Service ... is not available in your area"
    // which confirms greater-noida was selected (instead of falling back or picking another zone).
    expect(gnRes.status).toBe(400);
    expect(gnRes.body.error).toContain("is not available in your area");

    // B. Explicit selection of inactive noida returns 422 comingSoon without falling back to greater-noida:
    const noidaRes = await request(app)
      .post("/v1/quotes")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        serviceAreaId: "noida",
        latitude: overlapLat,
        longitude: overlapLng,
        items: [{ serviceId: testServiceId, taskOptionId: testOptionId, qty: 1 }],
      });

    expect(noidaRes.status).toBe(422);
    expect(noidaRes.body.comingSoon).toBe(true);
  });
});
