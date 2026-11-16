import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { Booking } from "../models/Booking.js";
import { AvailabilitySlot } from "../models/Catalogue.js";
import { ServiceArea } from "../models/ServiceArea.js";
import { sweepExpiredPendingBookings } from "../services/partner-assignment.js";
import { geocodeCache } from "../routes/service-areas.js";

describe("TSK-055: Checkout Slot TTL Recovery, Map Defaults, and Reverse Geocode Caching", () => {
  const originalEnv = { ...process.env };
  const app = createApp();

  const testCustomerUid = "usr_cust_ttl_01";
  let testSlotId: string;
  const testServiceAreaId = "bengaluru-central";

  beforeAll(async () => {
    const mongoUri = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test";
    const dbName = process.env["MONGODB_DB_NAME"] || "zoassist_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri, { dbName });
    }

    // Ensure a Bengaluru service area exists with coordinates
    await ServiceArea.updateOne(
      { cityId: testServiceAreaId },
      {
        $set: {
          cityId: testServiceAreaId,
          name: "Bengaluru Central",
          displayName: "Bengaluru",
          state: "Karnataka",
          isActive: true,
          isPaused: false,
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

    const slot = await AvailabilitySlot.findOneAndUpdate(
      { date: "2026-11-30", windowStart: "10:00", serviceAreaId: testServiceAreaId },
      {
        $set: {
          date: "2026-11-30",
          windowStart: "10:00",
          windowEnd: "11:00",
          serviceAreaId: testServiceAreaId,
          capacity: 50,
          bookedCount: 10,
          isActive: true,
        },
      },
      { upsert: true, returnDocument: "after" },
    );
    testSlotId = slot._id.toString();
  });

  afterAll(async () => {
    await Booking.deleteMany({ customerUid: testCustomerUid });
  });

  beforeEach(async () => {
    process.env = { ...originalEnv };
    geocodeCache.clear();
    await Booking.deleteMany({ customerUid: testCustomerUid });
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  async function createBooking(overrides: Partial<any> = {}) {
    const bookingId = overrides.bookingId || `ZA-TTL-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    return Booking.create({
      bookingId,
      customerUid: testCustomerUid,
      serviceAreaId: testServiceAreaId,
      availabilitySlotId: testSlotId,
      scheduledDate: "2026-11-30",
      scheduledWindowStart: "10:00",
      scheduledWindowEnd: "11:00",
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
      location: {
        type: "Point",
        coordinates: [77.5946, 12.9716],
      },
      items: [
        {
          serviceId: "cleaning-regular",
          serviceName: "Home Cleaning",
          taskOptionId: "opt_1",
          taskOptionName: "1-Hour",
          qty: 1,
          unitPaise: 14900,
          totalPaise: 14900,
        },
      ],
      subtotalPaise: 14900,
      discountPaise: 0,
      serviceFeePaise: 4900,
      totalPaise: 19800,
      status: "PENDING_PAYMENT",
      paymentStatus: "PENDING",
      quoteId: `quote_${bookingId}`,
      ...overrides,
    });
  }

  // ─── 1. Slot TTL Capacity Recovery (TD-03) ──────────────────────────────────
  describe("1. Abandoned Checkout Slot TTL Recovery (TD-03)", () => {
    it("sweeps expired pending bookings older than maxAgeMs and decrements slot bookedCount", async () => {
      // Slot initial state
      await AvailabilitySlot.findByIdAndUpdate(testSlotId, { $set: { bookedCount: 5 } });

      const expiredCreatedAt = new Date(Date.now() - 15 * 60 * 1000); // 15 mins ago
      const expiredBooking = await createBooking({
        bookingId: "ZA-TTL-EXPIRED-01",
        createdAt: expiredCreatedAt,
      });

      // Manually update createdAt in DB to bypass timestamps auto-overwrite
      await Booking.collection.updateOne(
        { bookingId: expiredBooking.bookingId },
        { $set: { createdAt: expiredCreatedAt } },
      );

      // Run sweeper with 10 min threshold
      const swept = await sweepExpiredPendingBookings(10 * 60 * 1000);
      expect(swept).toBeGreaterThanOrEqual(1);

      // Verify booking status transitioned to CANCELLED and paymentStatus to FAILED
      const bDoc = await Booking.findOne({ bookingId: expiredBooking.bookingId });
      expect(bDoc?.status).toBe("CANCELLED");
      expect(bDoc?.paymentStatus).toBe("FAILED");

      // Verify slot bookedCount was decremented (5 -> 4)
      const slot = await AvailabilitySlot.findById(testSlotId);
      expect(slot?.bookedCount).toBe(4);
    });

    it("does NOT sweep recent pending bookings (< 10 minutes old)", async () => {
      await AvailabilitySlot.findByIdAndUpdate(testSlotId, { $set: { bookedCount: 5 } });

      const recentBooking = await createBooking({
        bookingId: "ZA-TTL-RECENT-01",
        status: "PENDING_PAYMENT",
      });

      const swept = await sweepExpiredPendingBookings(10 * 60 * 1000);

      // Recent booking must remain PENDING_PAYMENT
      const bDoc = await Booking.findOne({ bookingId: recentBooking.bookingId });
      expect(bDoc?.status).toBe("PENDING_PAYMENT");
      expect(bDoc?.paymentStatus).toBe("PENDING");

      // Slot count should not have changed
      const slot = await AvailabilitySlot.findById(testSlotId);
      expect(slot?.bookedCount).toBe(5);
    });
  });

  // ─── 2. Reverse Geocoding Cache & Contextual Fallbacks (TD-06) ──────────────
  describe("2. Reverse Geocoding Cache & Contextual Fallbacks (TD-06)", () => {
    it("caches reverse geocode results and returns cached entry on subsequent calls", async () => {
      const lat = 12.9716;
      const lng = 77.5946;
      const cacheKey = `${lat.toFixed(4)},${lng.toFixed(4)}`;

      // Prepopulate cache with test fixture
      const cachedData = {
        displayTitle: "MG Road, Bengaluru",
        fullFormatted: "MG Road, Bengaluru, Karnataka - 560001",
        locality: "MG Road",
        city: "Bengaluru",
        state: "Karnataka",
        pinCode: "560001",
        latitude: lat,
        longitude: lng,
      };
      geocodeCache.set(cacheKey, { data: cachedData, timestamp: Date.now() });

      const res = await request(app)
        .get(`/v1/service-areas/reverse-geocode?lat=${lat}&lng=${lng}`);

      expect(res.status).toBe(200);
      expect(res.body.data.city).toBe("Bengaluru");
      expect(res.body.data.state).toBe("Karnataka");
      expect(res.body.data.displayTitle).toBe("MG Road, Bengaluru");
    });

    it("uses contextual ServiceArea data for non-Greater-Noida coordinates without mislabeling as Greater Noida or UP", async () => {
      // Ensure geocodeCache is empty
      geocodeCache.clear();

      // Coordinates in Bengaluru
      const lat = 12.9716;
      const lng = 77.5946;

      const res = await request(app)
        .get(`/v1/service-areas/reverse-geocode?lat=${lat}&lng=${lng}`);

      expect(res.status).toBe(200);
      const data = res.body.data;
      expect(data).toBeDefined();

      // Crucial verification: Must NOT fall back to Greater Noida or Uttar Pradesh
      expect(data.city).not.toBe("Greater Noida");
      expect(data.state).not.toBe("Uttar Pradesh");
    });
  });
});
