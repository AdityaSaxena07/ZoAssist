import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { Booking } from "../models/Booking.js";
import { Coupon, CouponRedemption } from "../models/Promotion.js";
import { AvailabilitySlot, ServiceDefinition, TaskOption } from "../models/Catalogue.js";
import { ServiceArea } from "../models/ServiceArea.js";
import { UserPass } from "../models/VisitPack.js";
import { signSessionToken } from "../lib/jwt-session.js";

describe("Remediation Wave 1 (R4): Quote Cryptographic Binding & Tamper Resistance (TSK-052)", () => {
  const originalEnv = { ...process.env };
  const app = createApp();

  const customerUidA = "usr_cust_r4_alice";
  const customerTokenA = signSessionToken({
    uid: customerUidA,
    phone: "+919999900011",
    role: "CUSTOMER",
  });

  const customerUidB = "usr_cust_r4_bob";
  const customerTokenB = signSessionToken({
    uid: customerUidB,
    phone: "+919999900012",
    role: "CUSTOMER",
  });

  let testSlotId: string;
  let testTaskOptionId: string;
  let testSecondOptionId: string;
  const testServiceAreaId = "bengaluru-central";

  beforeAll(async () => {
    const mongoUri = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test";
    const dbName = process.env["MONGODB_DB_NAME"] || "zoassist_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri, { dbName });
    }

    try {
      await Booking.collection.dropIndex("idempotencyKey_1");
    } catch {
      // index might not exist
    }
    await Booking.syncIndexes();

    // Create ServiceArea with bounded GPS box
    await ServiceArea.updateOne(
      { cityId: testServiceAreaId },
      {
        $set: {
          cityId: testServiceAreaId,
          name: "Bengaluru Central Test Zone",
          state: "Karnataka",
          isActive: true,
          isPaused: false,
          serviceIds: ["cleaning-regular"],
          boundingBox: {
            swLat: 12.8,
            neLat: 13.1,
            swLng: 77.4,
            neLng: 77.8,
          },
        },
      },
      { upsert: true },
    );

    // Create AvailabilitySlot
    const slot = await AvailabilitySlot.findOneAndUpdate(
      { date: "2026-11-28", windowStart: "10:00", serviceAreaId: testServiceAreaId },
      {
        $set: {
          date: "2026-11-28",
          windowStart: "10:00",
          windowEnd: "11:00",
          serviceAreaId: testServiceAreaId,
          capacity: 100,
          bookedCount: 0,
          isActive: true,
        },
      },
      { upsert: true, returnDocument: "after" },
    );
    testSlotId = slot._id.toString();

    // Ensure ServiceDefinition exists
    await ServiceDefinition.updateOne(
      { slug: "cleaning-regular" },
      {
        $set: {
          slug: "cleaning-regular",
          categoryId: "CLEANING",
          name: "Home Cleaning Regular",
          category: "CLEANING",
          isActive: true,
          isDraftOnly: false,
        },
      },
      { upsert: true },
    );

    // Create TaskOptions
    const opt1 = await TaskOption.findOneAndUpdate(
      { name: "R4 Standard 1-Hour Clean" },
      {
        $set: {
          serviceId: "cleaning-regular",
          name: "R4 Standard 1-Hour Clean",
          unitPaise: 14900,
          optionType: "quantity",
          minQty: 1,
          maxQty: 10,
          estimatedMinutes: 60,
          isActive: true,
        },
      },
      { upsert: true, returnDocument: "after" },
    );
    testTaskOptionId = opt1._id.toString();

    const opt2 = await TaskOption.findOneAndUpdate(
      { name: "R4 Premium 2-Hour Clean" },
      {
        $set: {
          serviceId: "cleaning-regular",
          name: "R4 Premium 2-Hour Clean",
          unitPaise: 29900,
          optionType: "quantity",
          minQty: 1,
          maxQty: 10,
          estimatedMinutes: 120,
          isActive: true,
        },
      },
      { upsert: true, returnDocument: "after" },
    );
    testSecondOptionId = opt2._id.toString();

    // Create a coupon for QTE-04 test
    await Coupon.updateOne(
      { code: "R4FESTIVE50" },
      {
        $set: {
          code: "R4FESTIVE50",
          description: "₹50 flat off for R4 test",
          discountType: "FIXED_AMOUNT",
          discountValue: 5000,
          minOrderValuePaise: 10000,
          isActive: true,
          expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        },
      },
      { upsert: true },
    );
  });

  afterAll(async () => {
    await Booking.deleteMany({ customerUid: { $in: [customerUidA, customerUidB] } });
    await CouponRedemption.deleteMany({ userId: { $in: [customerUidA, customerUidB] } });
    await UserPass.deleteMany({ customerUid: { $in: [customerUidA, customerUidB] } });
    await ServiceArea.deleteOne({ cityId: testServiceAreaId });
    await AvailabilitySlot.deleteMany({ serviceAreaId: testServiceAreaId });
  });

  beforeEach(async () => {
    process.env = { ...originalEnv };
    process.env["NODE_ENV"] = "development";
    process.env["ZOASSIST_TEST_MODE"] = "true";
    process.env["QUOTE_SECRET"] = process.env["QUOTE_SECRET"] || "test-secret-0123456789abcdef0123456789abcdef";
    await Booking.deleteMany({ customerUid: { $in: [customerUidA, customerUidB] } });
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  // ─── 1. Item Substitution Tamper Resistance (QTE-02) ────────────────────────
  describe("1. Item Substitution Tampering Defense (QTE-02)", () => {
    it("rejects booking when submitted items differ from quoted items (HTTP 409)", async () => {
      // Step 1: Request quote for opt1 (1-hour clean, ₹149)
      const quoteRes = await request(app)
        .post("/v1/quotes")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({
          serviceAreaId: testServiceAreaId,
          latitude: 12.9716,
          longitude: 77.5946,
          items: [
            {
              serviceId: "cleaning-regular",
              taskOptionId: testTaskOptionId,
              qty: 1,
              addOnIds: [],
            },
          ],
        });

      expect(quoteRes.status).toBe(200);
      const quote = quoteRes.body.data;
      expect(quote.quoteToken).toBeDefined();

      // Step 2: Attempt to book with substituted item (testSecondOptionId)
      const tamperedRes = await request(app)
        .post("/v1/bookings")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({
          quoteId: quote.quoteId,
          quoteToken: quote.quoteToken,
          quoteExpiresAt: quote.expiresAt,
          serviceAreaId: testServiceAreaId,
          availabilitySlotId: testSlotId,
          scheduledDate: "2026-11-28",
          address: {
            label: "Home",
            flatOrHouse: "101",
            locality: "Indiranagar",
            city: "Bengaluru",
            state: "Karnataka",
            pinCode: "560038",
            latitude: 12.9716,
            longitude: 77.5946,
          },
          items: [
            {
              serviceId: "cleaning-regular",
              serviceName: "Home Cleaning Regular",
              taskOptionId: testSecondOptionId, // Tampered option!
              taskOptionName: "R4 Premium 2-Hour Clean",
              qty: 1,
              unitPaise: 14900,
              totalPaise: 14900,
            },
          ],
          subtotalPaise: quote.subtotalPaise,
          discountPaise: quote.discountPaise,
          serviceFeePaise: quote.serviceFeePaise,
          totalPaise: quote.totalPaise,
        });

      expect(tamperedRes.status).toBe(409);
      expect(tamperedRes.body.error).toMatch(/not match/i);
    });

    it("rejects booking when item quantity is modified from quote (HTTP 409)", async () => {
      const quoteRes = await request(app)
        .post("/v1/quotes")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({
          serviceAreaId: testServiceAreaId,
          latitude: 12.9716,
          longitude: 77.5946,
          items: [
            {
              serviceId: "cleaning-regular",
              taskOptionId: testTaskOptionId,
              qty: 1,
              addOnIds: [],
            },
          ],
        });

      const quote = quoteRes.body.data;

      // Tamper quantity to 2
      const tamperedRes = await request(app)
        .post("/v1/bookings")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({
          quoteId: quote.quoteId,
          quoteToken: quote.quoteToken,
          quoteExpiresAt: quote.expiresAt,
          serviceAreaId: testServiceAreaId,
          availabilitySlotId: testSlotId,
          scheduledDate: "2026-11-28",
          address: {
            label: "Home",
            flatOrHouse: "101",
            locality: "Indiranagar",
            city: "Bengaluru",
            state: "Karnataka",
            pinCode: "560038",
            latitude: 12.9716,
            longitude: 77.5946,
          },
          items: [
            {
              serviceId: "cleaning-regular",
              serviceName: "Home Cleaning Regular",
              taskOptionId: testTaskOptionId,
              taskOptionName: "R4 Standard 1-Hour Clean",
              qty: 2, // Tampered quantity!
              unitPaise: 14900,
              totalPaise: 14900,
            },
          ],
          subtotalPaise: quote.subtotalPaise,
          discountPaise: quote.discountPaise,
          serviceFeePaise: quote.serviceFeePaise,
          totalPaise: quote.totalPaise,
        });

      expect(tamperedRes.status).toBe(409);
      expect(tamperedRes.body.error).toMatch(/not match/i);
    });
  });

  // ─── 2. Cross-Customer Quote Replay Defense (QTE-03) ────────────────────────
  describe("2. Cross-Customer Quote Replay Defense (QTE-03)", () => {
    it("rejects booking when Bob attempts to redeem Alice's quote token (HTTP 403)", async () => {
      // Alice generates an authenticated quote
      const quoteRes = await request(app)
        .post("/v1/quotes")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({
          serviceAreaId: testServiceAreaId,
          latitude: 12.9716,
          longitude: 77.5946,
          items: [
            {
              serviceId: "cleaning-regular",
              taskOptionId: testTaskOptionId,
              qty: 1,
              addOnIds: [],
            },
          ],
        });

      const quote = quoteRes.body.data;

      // Bob tries to create booking with Alice's quoteToken
      const replayRes = await request(app)
        .post("/v1/bookings")
        .set("Authorization", `Bearer ${customerTokenB}`) // Bob
        .send({
          quoteId: quote.quoteId,
          quoteToken: quote.quoteToken,
          quoteExpiresAt: quote.expiresAt,
          serviceAreaId: testServiceAreaId,
          availabilitySlotId: testSlotId,
          scheduledDate: "2026-11-28",
          address: {
            label: "Home",
            flatOrHouse: "202",
            locality: "Indiranagar",
            city: "Bengaluru",
            state: "Karnataka",
            pinCode: "560038",
            latitude: 12.9716,
            longitude: 77.5946,
          },
          items: [
            {
              serviceId: "cleaning-regular",
              serviceName: "Home Cleaning Regular",
              taskOptionId: testTaskOptionId,
              taskOptionName: "R4 Standard 1-Hour Clean",
              qty: 1,
              unitPaise: 14900,
              totalPaise: 14900,
            },
          ],
          subtotalPaise: quote.subtotalPaise,
          discountPaise: quote.discountPaise,
          serviceFeePaise: quote.serviceFeePaise,
          totalPaise: quote.totalPaise,
        });

      expect(replayRes.status).toBe(403);
      expect(replayRes.body.error).toMatch(/different customer/i);
    });

    it("returns idempotent success when same customer submits same quote twice", async () => {
      const quoteRes = await request(app)
        .post("/v1/quotes")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({
          serviceAreaId: testServiceAreaId,
          latitude: 12.9716,
          longitude: 77.5946,
          items: [
            {
              serviceId: "cleaning-regular",
              taskOptionId: testTaskOptionId,
              qty: 1,
              addOnIds: [],
            },
          ],
        });

      const quote = quoteRes.body.data;
      const bookingPayload = {
        quoteId: quote.quoteId,
        quoteToken: quote.quoteToken,
        quoteExpiresAt: quote.expiresAt,
        serviceAreaId: testServiceAreaId,
        availabilitySlotId: testSlotId,
        scheduledDate: "2026-11-28",
        address: {
          label: "Home",
          flatOrHouse: "101",
          locality: "Indiranagar",
          city: "Bengaluru",
          state: "Karnataka",
          pinCode: "560038",
          latitude: 12.9716,
          longitude: 77.5946,
        },
        items: [
          {
            serviceId: "cleaning-regular",
            serviceName: "Home Cleaning Regular",
            taskOptionId: testTaskOptionId,
            taskOptionName: "R4 Standard 1-Hour Clean",
            qty: 1,
            unitPaise: 14900,
            totalPaise: 14900,
          },
        ],
        subtotalPaise: quote.subtotalPaise,
        discountPaise: quote.discountPaise,
        serviceFeePaise: quote.serviceFeePaise,
        totalPaise: quote.totalPaise,
      };

      const res1 = await request(app)
        .post("/v1/bookings")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send(bookingPayload);

      expect(res1.status).toBe(201);
      const bookingId = res1.body.data.id;

      // Second submission with exact same quote
      const res2 = await request(app)
        .post("/v1/bookings")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send(bookingPayload);

      expect(res2.status).toBe(200);
      expect(res2.body.data.id).toBe(bookingId);
    });
  });

  // ─── 3. Coupon Cryptographic Binding & Auto-Redemption (QTE-04) ─────────────
  describe("3. Coupon Token Binding & Server-Enforced Redemption (QTE-04)", () => {
    it("binds couponCode from quoteToken and records redemption even if client omits it", async () => {
      // Step 1: Quote with coupon R4FESTIVE50
      const quoteRes = await request(app)
        .post("/v1/quotes")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({
          serviceAreaId: testServiceAreaId,
          latitude: 12.9716,
          longitude: 77.5946,
          couponCode: "R4FESTIVE50",
          items: [
            {
              serviceId: "cleaning-regular",
              taskOptionId: testTaskOptionId,
              qty: 1,
              addOnIds: [],
            },
          ],
        });

      expect(quoteRes.status).toBe(200);
      const quote = quoteRes.body.data;
      expect(quote.appliedCoupon).toBeDefined();
      expect(quote.appliedCoupon.code).toBe("R4FESTIVE50");

      // Step 2: Book WITHOUT passing couponCode in body
      const bookRes = await request(app)
        .post("/v1/bookings")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({
          quoteId: quote.quoteId,
          quoteToken: quote.quoteToken,
          quoteExpiresAt: quote.expiresAt,
          serviceAreaId: testServiceAreaId,
          availabilitySlotId: testSlotId,
          scheduledDate: "2026-11-28",
          // Notice: couponCode is omitted intentionally!
          address: {
            label: "Home",
            flatOrHouse: "101",
            locality: "Indiranagar",
            city: "Bengaluru",
            state: "Karnataka",
            pinCode: "560038",
            latitude: 12.9716,
            longitude: 77.5946,
          },
          items: [
            {
              serviceId: "cleaning-regular",
              serviceName: "Home Cleaning Regular",
              taskOptionId: testTaskOptionId,
              taskOptionName: "R4 Standard 1-Hour Clean",
              qty: 1,
              unitPaise: 14900,
              totalPaise: 14900,
            },
          ],
          subtotalPaise: quote.subtotalPaise,
          discountPaise: quote.discountPaise,
          serviceFeePaise: quote.serviceFeePaise,
          totalPaise: quote.totalPaise,
        });

      expect(bookRes.status).toBe(201);
      const bookingId = bookRes.body.data.id;

      // Verify the booking in DB has couponCode populated from the verified token
      const bookingInDb = await Booking.findOne({ bookingId }).lean();
      expect(bookingInDb?.couponCode).toBe("R4FESTIVE50");

      // Verify coupon redemption was recorded
      const redemption = await CouponRedemption.findOne({ bookingId }).lean();
      expect(redemption?.code).toBe("R4FESTIVE50");
    });
  });

  // ─── 4. Anonymous Pass Lookup Leak Prevention (QTE-06) ──────────────────────
  describe("4. Anonymous Pass Lookup Privacy (QTE-06)", () => {
    it("refuses to apply or disclose pass information in quote without customer authentication", async () => {
      // Create a pass belonging to Alice
      const passId = "PASS-ALICE-SECRET";
      await UserPass.updateOne(
        { userPassId: passId },
        {
          $set: {
            userPassId: passId,
            customerUid: customerUidA,
            packId: "pack-1",
            packName: "Cleaning Pass",
            serviceId: "cleaning-regular",
            totalVisits: 5,
            remainingVisits: 5,
            pricePaidPaise: 49900,
            validUntil: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
            status: "ACTIVE",
          },
        },
        { upsert: true },
      );

      // Anonymous quote request specifying Alice's pass ID
      const res = await request(app)
        .post("/v1/quotes")
        // No Authorization header!
        .send({
          serviceAreaId: testServiceAreaId,
          latitude: 12.9716,
          longitude: 77.5946,
          appliedUserPassId: passId,
          items: [
            {
              serviceId: "cleaning-regular",
              taskOptionId: testTaskOptionId,
              qty: 1,
              addOnIds: [],
            },
          ],
        });

      expect(res.status).toBe(200);
      // Must NOT apply or leak the pass
      expect(res.body.data.appliedUserPass).toBeNull();
      expect(res.body.data.passDiscountPaise).toBe(0);
    });
  });

  // ─── 5. Idempotency Key Isolation (QTE-07) ──────────────────────────────────
  describe("5. Idempotency Key Customer Isolation (QTE-07)", () => {
    it("ensures idempotency key matches are scoped strictly to the calling customer", async () => {
      // Alice creates a booking with an idempotencyKey
      const quoteAlice = await request(app)
        .post("/v1/quotes")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({
          serviceAreaId: testServiceAreaId,
          latitude: 12.9716,
          longitude: 77.5946,
          items: [
            {
              serviceId: "cleaning-regular",
              taskOptionId: testTaskOptionId,
              qty: 1,
              addOnIds: [],
            },
          ],
        });

      const qA = quoteAlice.body.data;
      const sharedIdemKey = `IDEM-TEST-SHARED-${Date.now()}-${Math.random().toString(36).slice(2)}`;

      const aliceRes = await request(app)
        .post("/v1/bookings")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({
          idempotencyKey: sharedIdemKey,
          quoteId: qA.quoteId,
          quoteToken: qA.quoteToken,
          quoteExpiresAt: qA.expiresAt,
          serviceAreaId: testServiceAreaId,
          availabilitySlotId: testSlotId,
          scheduledDate: "2026-11-28",
          address: {
            label: "Home",
            flatOrHouse: "101",
            locality: "Indiranagar",
            city: "Bengaluru",
            state: "Karnataka",
            pinCode: "560038",
            latitude: 12.9716,
            longitude: 77.5946,
          },
          items: [
            {
              serviceId: "cleaning-regular",
              serviceName: "Home Cleaning Regular",
              taskOptionId: testTaskOptionId,
              taskOptionName: "R4 Standard 1-Hour Clean",
              qty: 1,
              unitPaise: 14900,
              totalPaise: 14900,
            },
          ],
          subtotalPaise: qA.subtotalPaise,
          discountPaise: qA.discountPaise,
          serviceFeePaise: qA.serviceFeePaise,
          totalPaise: qA.totalPaise,
        });

      expect(aliceRes.status).toBe(201);
      const aliceBookingId = aliceRes.body.data.id;

      // Bob requests quote and submits with same idempotencyKey
      const quoteBob = await request(app)
        .post("/v1/quotes")
        .set("Authorization", `Bearer ${customerTokenB}`)
        .send({
          serviceAreaId: testServiceAreaId,
          latitude: 12.9716,
          longitude: 77.5946,
          items: [
            {
              serviceId: "cleaning-regular",
              taskOptionId: testTaskOptionId,
              qty: 1,
              addOnIds: [],
            },
          ],
        });

      const qB = quoteBob.body.data;

      const bobRes = await request(app)
        .post("/v1/bookings")
        .set("Authorization", `Bearer ${customerTokenB}`)
        .send({
          idempotencyKey: sharedIdemKey,
          quoteId: qB.quoteId,
          quoteToken: qB.quoteToken,
          quoteExpiresAt: qB.expiresAt,
          serviceAreaId: testServiceAreaId,
          availabilitySlotId: testSlotId,
          scheduledDate: "2026-11-28",
          address: {
            label: "Home",
            flatOrHouse: "202",
            locality: "Indiranagar",
            city: "Bengaluru",
            state: "Karnataka",
            pinCode: "560038",
            latitude: 12.9716,
            longitude: 77.5946,
          },
          items: [
            {
              serviceId: "cleaning-regular",
              serviceName: "Home Cleaning Regular",
              taskOptionId: testTaskOptionId,
              taskOptionName: "R4 Standard 1-Hour Clean",
              qty: 1,
              unitPaise: 14900,
              totalPaise: 14900,
            },
          ],
          subtotalPaise: qB.subtotalPaise,
          discountPaise: qB.discountPaise,
          serviceFeePaise: qB.serviceFeePaise,
          totalPaise: qB.totalPaise,
        });

      // Bob should create his OWN booking, NOT get Alice's booking ID
      expect(bobRes.status).toBe(201);
      expect(bobRes.body.data.id).not.toBe(aliceBookingId);
    });
  });

  // ─── 6. GPS Bounding Box Forgery Prevention (QTE-08) ────────────────────────
  describe("6. Out-of-Bounds GPS vs Forged Service Area (QTE-08)", () => {
    it("rejects quote request when coordinates fall outside any active service area (HTTP 422)", async () => {
      // London coordinates with forged serviceAreaId
      const res = await request(app)
        .post("/v1/quotes")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({
          serviceAreaId: testServiceAreaId,
          latitude: 51.5074, // London
          longitude: -0.1278,
          items: [
            {
              serviceId: "cleaning-regular",
              taskOptionId: testTaskOptionId,
              qty: 1,
              addOnIds: [],
            },
          ],
        });

      expect(res.status).toBe(422);
      expect(res.body.comingSoon).toBe(true);
    });

    it("rejects booking request when address coordinates fall outside active service area (HTTP 422)", async () => {
      // Valid quote within Bengaluru
      const quoteRes = await request(app)
        .post("/v1/quotes")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({
          serviceAreaId: testServiceAreaId,
          latitude: 12.9716,
          longitude: 77.5946,
          items: [
            {
              serviceId: "cleaning-regular",
              taskOptionId: testTaskOptionId,
              qty: 1,
              addOnIds: [],
            },
          ],
        });

      const quote = quoteRes.body.data;

      // Attempt to book at out-of-bounds London coordinates
      const res = await request(app)
        .post("/v1/bookings")
        .set("Authorization", `Bearer ${customerTokenA}`)
        .send({
          quoteId: quote.quoteId,
          quoteToken: quote.quoteToken,
          quoteExpiresAt: quote.expiresAt,
          serviceAreaId: testServiceAreaId,
          availabilitySlotId: testSlotId,
          scheduledDate: "2026-11-28",
          address: {
            label: "London Apartment",
            flatOrHouse: "10 Downing Street",
            locality: "Westminster",
            city: "London",
            state: "Greater London",
            pinCode: "560038",
            latitude: 51.5074,
            longitude: -0.1278,
          },
          items: [
            {
              serviceId: "cleaning-regular",
              serviceName: "Home Cleaning Regular",
              taskOptionId: testTaskOptionId,
              taskOptionName: "R4 Standard 1-Hour Clean",
              qty: 1,
              unitPaise: 14900,
              totalPaise: 14900,
            },
          ],
          subtotalPaise: quote.subtotalPaise,
          discountPaise: quote.discountPaise,
          serviceFeePaise: quote.serviceFeePaise,
          totalPaise: quote.totalPaise,
        });

      expect(res.status).toBe(422);
      expect(res.body.error).toMatch(/outside all active/i);
    });
  });
});
