/**
 * TSK-SERVICE-AREA-UX-001: Service Coverage Visibility, Availability Accuracy & Notify-Me / Waitlist Test Suite
 *
 * Validates:
 *  - Waitlist registration API (POST /v1/waitlist) with phone, email, services, consent
 *  - Duplicate waitlist interest deduplication & idempotent response
 *  - Rejection of invalid waitlist submissions (missing contact, missing consent)
 *  - Waitlist status check endpoint (GET /v1/waitlist/check)
 *  - Service Area coverage resolution & metadata (GET /v1/service-areas & /check)
 *  - Fail-closed booking rejection for unsupported coordinates (POST /v1/bookings)
 */
import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import { createApp } from "../app.js";
import { connectMongo } from "../lib/mongodb.js";
import { ServiceArea } from "../models/ServiceArea.js";
import { WaitlistRegistration } from "../models/Other.js";
import { Booking } from "../models/Booking.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { signQuote, computeCanonicalItemsHash } from "../lib/quote-token.js";

const app = createApp();

const TEST_CUSTOMER_UID = "cust-coverage-test-01";
const TEST_PHONE = "9876543210";
const TEST_EMAIL = "coverage-user@zoassist.in";

function customerAuth(uid: string = TEST_CUSTOMER_UID) {
  return `Bearer ${signSessionToken({ uid, role: "CUSTOMER", phone: TEST_PHONE })}`;
}

describe("TSK-SERVICE-AREA-UX-001: Service Coverage & Waitlist Flow Integration", () => {
  beforeAll(async () => {
    await connectMongo();
    await ServiceArea.updateOne(
      { cityId: "greater-noida" },
      {
        $set: {
          boundingBox: { swLat: 28.43, swLng: 77.48, neLat: 28.65, neLng: 77.62 },
        },
      },
    );
  });

  beforeEach(async () => {
    await WaitlistRegistration.deleteMany({
      $or: [{ phone: TEST_PHONE }, { email: TEST_EMAIL }, { city: "Ghaziabad" }],
    });
  });

  afterAll(async () => {
    await WaitlistRegistration.deleteMany({
      $or: [{ phone: TEST_PHONE }, { email: TEST_EMAIL }, { city: "Ghaziabad" }],
    });
  });

  describe("1. Waitlist / Notify-Me Registration API (POST /v1/waitlist)", () => {
    it("successfully registers customer coverage interest for an unserved locality", async () => {
      const res = await request(app)
        .post("/v1/waitlist")
        .set("Authorization", customerAuth())
        .send({
          name: "Aditya Test",
          phone: TEST_PHONE,
          email: TEST_EMAIL,
          city: "Ghaziabad",
          locality: "Chander Nagar",
          pinCode: "201011",
          services: ["cleaning", "cooking"],
          consentGiven: true,
        });

      expect(res.status).toBe(201);
      expect(res.body.data).toBeDefined();
      expect(res.body.data.alreadyRegistered).toBe(false);
      expect(res.body.data.message).toContain("You're on the list");

      // Verify persistence in MongoDB
      const saved = await WaitlistRegistration.findOne({ phone: TEST_PHONE, city: "Ghaziabad" }).lean();
      expect(saved).toBeTruthy();
      expect(saved?.locality).toBe("Chander Nagar");
      expect(saved?.pinCode).toBe("201011");
      expect(saved?.services).toContain("cleaning");
      expect(saved?.services).toContain("cooking");
      expect(saved?.status).toBe("REGISTERED");
      expect(saved?.customerUid).toBe(TEST_CUSTOMER_UID);
    });

    it("idempotently handles duplicate registrations without creating duplicate records", async () => {
      // First registration
      const firstRes = await request(app)
        .post("/v1/waitlist")
        .send({
          phone: TEST_PHONE,
          city: "Ghaziabad",
          locality: "Chander Nagar",
          consentGiven: true,
        });
      expect(firstRes.status).toBe(201);

      // Duplicate registration attempt with same phone and city
      const dupeRes = await request(app)
        .post("/v1/waitlist")
        .send({
          phone: TEST_PHONE,
          email: "alt-email@example.com",
          city: "Ghaziabad",
          locality: "Chander Nagar",
          consentGiven: true,
        });

      expect(dupeRes.status).toBe(200);
      expect(dupeRes.body.data.alreadyRegistered).toBe(true);
      expect(dupeRes.body.data.message).toContain("already registered");

      // Verify only 1 record exists in DB
      const count = await WaitlistRegistration.countDocuments({ phone: TEST_PHONE, city: "Ghaziabad" });
      expect(count).toBe(1);
    });

    it("rejects registrations missing both phone and email contact", async () => {
      const res = await request(app)
        .post("/v1/waitlist")
        .send({
          name: "Anonymous",
          city: "Ghaziabad",
          locality: "Chander Nagar",
          consentGiven: true,
        });

      expect(res.status).toBe(400);
      expect(res.body.error).toContain("Provide at least a phone number or email");
    });

    it("rejects registrations without explicit consent", async () => {
      const res = await request(app)
        .post("/v1/waitlist")
        .send({
          phone: TEST_PHONE,
          city: "Ghaziabad",
          locality: "Chander Nagar",
          consentGiven: false,
        });

      expect(res.status).toBe(400);
      expect(res.body.error).toContain("Invalid waitlist request");
    });

    it("verifies customer waitlist status via GET /v1/waitlist/check", async () => {
      // Initially not registered
      const check1 = await request(app)
        .get("/v1/waitlist/check")
        .query({ city: "Ghaziabad", phone: TEST_PHONE });
      expect(check1.status).toBe(200);
      expect(check1.body.data.isRegistered).toBe(false);

      // Register
      await WaitlistRegistration.create({
        phone: TEST_PHONE,
        city: "Ghaziabad",
        locality: "Chander Nagar",
        consentGiven: true,
      });

      // Verify registered
      const check2 = await request(app)
        .get("/v1/waitlist/check")
        .query({ city: "Ghaziabad", phone: TEST_PHONE });
      expect(check2.status).toBe(200);
      expect(check2.body.data.isRegistered).toBe(true);
      expect(check2.body.data.locality).toBe("Chander Nagar");
    });
  });

  describe("2. Service Area Visibility & Availability Accuracy (GET /v1/service-areas)", () => {
    it("returns real coverage zones with bounding boxes, localities, and status flags", async () => {
      const res = await request(app).get("/v1/service-areas");

      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data.length).toBeGreaterThan(0);

      const greaterNoida = res.body.data.find((a: any) => a.cityId === "greater-noida");
      expect(greaterNoida).toBeDefined();
      expect(greaterNoida.displayName).toBe("Greater Noida");
      expect(greaterNoida.isActive).toBe(true);
      expect(greaterNoida.boundingBox).toHaveProperty("swLat");
      expect(greaterNoida.boundingBox).toHaveProperty("neLat");
    });

    it("accurately reports an active covered area via GET /v1/service-areas/check", async () => {
      // Coordinates inside Greater Noida: 28.5355, 77.5355
      const res = await request(app)
        .get("/v1/service-areas/check")
        .query({ lat: 28.5355, lng: 77.5355 });

      expect(res.status).toBe(200);
      expect(res.body.data.isServiceable).toBe(true);
      expect(res.body.data.comingSoon).toBe(false);
      expect(res.body.data.serviceArea).toBeDefined();
      expect(res.body.data.serviceArea.cityId).toBe("greater-noida");
    });

    it("accurately reports unserviceable / coming soon for Chander Nagar, Ghaziabad", async () => {
      // Chander Nagar, Ghaziabad coordinates: lat ~28.67, lng ~77.33
      const res = await request(app)
        .get("/v1/service-areas/check")
        .query({ lat: 28.67, lng: 77.33 });

      expect(res.status).toBe(200);
      expect(res.body.data.isServiceable).toBe(false);
      expect(res.body.data.comingSoon).toBe(true);
      expect(res.body.data.message).toBeDefined();
    });
  });

  describe("3. Fail-Closed Booking Protection for Unsupported Addresses", () => {
    it("rejects booking creation if address coordinates fall outside active service areas", async () => {
      const unsupportedLat = 28.67;
      const unsupportedLng = 77.33; // Ghaziabad

      const items = [
        {
          serviceId: "cleaning",
          serviceName: "House Cleaning",
          taskOptionId: "opt-std",
          taskOptionName: "Standard",
          qty: 1,
          unitPaise: 15000,
          totalPaise: 15000,
          addOns: [],
        },
      ];

      const quoteId = "quote-cov-fail-01";
      const quoteExpiresAt = new Date(Date.now() + 3600000).toISOString();
      const itemsHash = computeCanonicalItemsHash(items);
      const quoteToken = signQuote({
        quoteId,
        serviceAreaId: "greater-noida",
        totalPaise: 15000,
        expiresAt: quoteExpiresAt,
        customerUid: TEST_CUSTOMER_UID,
        itemsHash,
      });

      const res = await request(app)
        .post("/v1/bookings")
        .set("Authorization", customerAuth())
        .send({
          serviceAreaId: "greater-noida",
          availabilitySlotId: "slot-0900",
          scheduledDate: "2026-11-29",
          quoteId,
          quoteToken,
          quoteExpiresAt,
          address: {
            label: "Home",
            flatOrHouse: "Flat 4B",
            societyOrBuilding: "Chander Heights",
            locality: "Chander Nagar",
            city: "Ghaziabad",
            state: "Uttar Pradesh",
            pinCode: "201011",
            latitude: unsupportedLat,
            longitude: unsupportedLng,
          },
          items,
          subtotalPaise: 15000,
          discountPaise: 0,
          serviceFeePaise: 0,
          totalPaise: 15000,
        });

      // Must be rejected with 422 or 400 because coordinates are outside greater-noida
      expect([400, 422]).toContain(res.status);
      expect(res.body.error).toMatch(/outside|serviceable|service area/i);
    });
  });
});
