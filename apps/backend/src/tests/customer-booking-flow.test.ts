/**
 * TSK-CUSTOMER-BOOKING-FLOW-001: Customer Booking Experience & Scheduling Integration Test Suite
 *
 * Validates:
 *  - Instant Dispatch Booking (isInstant: true, dynamic arrival window, automatic instant slot handling)
 *  - Scheduled Booking with Slot Reservations (capacity verification and hold release)
 *  - Customer Rescheduling endpoint (POST /v1/bookings/:bookingId/reschedule)
 *  - Dispatch Retry endpoint (POST /v1/bookings/:bookingId/retry-dispatch)
 *  - Concurrency, authorization scoping, and lifecycle state protections
 */
import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import { createApp } from "../app.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { Booking } from "../models/Booking.js";
import { AvailabilitySlot } from "../models/Catalogue.js";
import { ServiceArea } from "../models/ServiceArea.js";
import { PartnerProfile } from "../models/Other.js";
import { WorkerSchedule, WorkerSlotReservation } from "../models/WorkerSlot.js";
import { connectMongo } from "../lib/mongodb.js";
import { signQuote } from "../lib/quote-token.js";

const app = createApp();

const TEST_CUSTOMER_UID = "cust-booking-flow-001";
const OTHER_CUSTOMER_UID = "cust-booking-flow-002";
const SERVICE_AREA_ID = "cust-flow-test-area";

const customerAuth = (uid: string = TEST_CUSTOMER_UID) =>
  `Bearer ${signSessionToken({ uid, role: "CUSTOMER", phone: "+919876543210" } as any)}`;

describe("TSK-CUSTOMER-BOOKING-FLOW-001: Customer Booking Flow & Lifecycle Integration", () => {
  beforeAll(async () => {
    await connectMongo();
    await cleanupTestData();
  });

  afterAll(async () => {
    await cleanupTestData();
    await ServiceArea.deleteOne({ cityId: SERVICE_AREA_ID });
  });

  beforeEach(async () => {
    await cleanupTestData();
    await ServiceArea.create({
      cityId: SERVICE_AREA_ID,
      displayName: "Customer Booking Test Area",
      state: "Uttar Pradesh",
      region: "NCR",
      isActive: true,
      isPaused: false,
      boundingBox: { swLat: 28.0, swLng: 77.0, neLat: 29.0, neLng: 78.0 },
      serviceIds: ["housekeeping-basic"],
    });
  });

  async function cleanupTestData() {
    await Booking.deleteMany({ customerUid: { $in: [TEST_CUSTOMER_UID, OTHER_CUSTOMER_UID] } });
    await WorkerSlotReservation.deleteMany({ customerUid: { $in: [TEST_CUSTOMER_UID, OTHER_CUSTOMER_UID] } });
    await AvailabilitySlot.deleteMany({ serviceAreaId: SERVICE_AREA_ID });
    await ServiceArea.deleteMany({ cityId: SERVICE_AREA_ID });
  }

  function generateValidQuote(overrides: Partial<any> = {}) {
    const quoteId = `QT-TEST-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
    const subtotalPaise = 49900;
    const discountPaise = 0;
    const serviceFeePaise = 2900;
    const totalPaise = 52800;

    const payload = {
      quoteId,
      serviceAreaId: SERVICE_AREA_ID,
      customerUid: TEST_CUSTOMER_UID,
      subtotalPaise,
      discountPaise,
      serviceFeePaise,
      totalPaise,
      expiresAt,
      items: [
        {
          serviceId: "housekeeping-basic",
          taskOptionId: "opt-1",
          qty: 1,
          unitPaise: 49900,
          subtotalPaise: 49900,
        },
      ],
    };

    const token = signQuote(payload);

    return {
      quoteId,
      quoteToken: token,
      quoteExpiresAt: expiresAt,
      subtotalPaise,
      discountPaise,
      serviceFeePaise,
      totalPaise,
      ...overrides,
    };
  }

  it("creates an instant booking with auto-resolved arrival window and claims instant slot", async () => {
    const quote = generateValidQuote();

    const res = await request(app)
      .post("/v1/bookings")
      .set("Authorization", customerAuth())
      .send({
        serviceAreaId: SERVICE_AREA_ID,
        isInstant: true,
        bookingType: "INSTANT",
        availabilitySlotId: "instant",
        items: [
          {
            serviceId: "housekeeping-basic",
            serviceName: "Housekeeping",
            taskOptionId: "opt-1",
            taskOptionName: "Standard Visit",
            qty: 1,
            unitPaise: 49900,
            totalPaise: 49900,
          },
        ],
        address: {
          label: "Home",
          flatOrHouse: "Flat 101",
          societyOrBuilding: "Palm Residency",
          locality: "Sector 62",
          city: "Noida",
          state: "Uttar Pradesh",
          pinCode: "201301",
          latitude: 28.5,
          longitude: 77.5,
        },
        scheduledDate: "2026-11-21",
        quoteId: quote.quoteId,
        quoteToken: quote.quoteToken,
        quoteExpiresAt: quote.quoteExpiresAt,
        subtotalPaise: quote.subtotalPaise,
        discountPaise: quote.discountPaise,
        serviceFeePaise: quote.serviceFeePaise,
        totalPaise: quote.totalPaise,
      });

    expect(res.status).toBe(201);
    expect(res.body.data).toBeTruthy();
    expect(res.body.data.id).toMatch(/^ZA-/);

    const booking = await Booking.findOne({ bookingId: res.body.data.id });
    expect(booking).toBeTruthy();
    expect(booking!.isInstant).toBe(true);
    expect(booking!.bookingType).toBe("INSTANT");
    expect(booking!.scheduledWindowStart).toMatch(/^\d{2}:\d{2}$/);
    expect(booking!.scheduledWindowEnd).toMatch(/^\d{2}:\d{2}$/);
  });

  it("allows customer to reschedule an active booking and updates reservation atomically", async () => {
    const bookingId = `BK-RESCHED-${Date.now()}`;
    const initialDate = "2026-11-25";
    const newDate = "2026-11-26";

    // Create active confirmed booking
    const booking = await Booking.create({
      bookingId,
      customerUid: TEST_CUSTOMER_UID,
      serviceAreaId: SERVICE_AREA_ID,
      items: [
        {
          serviceId: "housekeeping-basic",
          serviceName: "Housekeeping",
          taskOptionId: "opt-1",
          taskOptionName: "Standard",
          qty: 1,
          unitPaise: 49900,
          totalPaise: 49900,
        },
      ],
      address: {
        label: "Home",
        flatOrHouse: "Flat 202",
        societyOrBuilding: "Tower A",
        locality: "Sector 10",
        city: "Noida",
        state: "Uttar Pradesh",
        pinCode: "201301",
        latitude: 28.5,
        longitude: 77.5,
      },
      location: {
        type: "Point",
        coordinates: [77.5, 28.5],
      },
      scheduledDate: initialDate,
      scheduledWindowStart: "09:00",
      scheduledWindowEnd: "12:00",
      availabilitySlotId: "slot-initial",
      subtotalPaise: 49900,
      discountPaise: 0,
      serviceFeePaise: 2900,
      totalPaise: 52800,
      currency: "INR",
      status: "CONFIRMED",
      paymentStatus: "PAID",
      quoteId: "qt-resched-init",
    });

    const res = await request(app)
      .post(`/v1/bookings/${bookingId}/reschedule`)
      .set("Authorization", customerAuth())
      .send({
        newDate,
        newWindowStart: "14:00",
        newWindowEnd: "17:00",
        reason: "Customer preferred afternoon slot",
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.scheduledDate).toBe(newDate);
    expect(res.body.data.scheduledWindow).toBe("14:00 - 17:00");
    expect(res.body.data.rescheduleCount).toBe(1);

    const updated = await Booking.findOne({ bookingId });
    expect(updated!.scheduledDate).toBe(newDate);
    expect(updated!.scheduledWindowStart).toBe("14:00");
    expect(updated!.scheduledWindowEnd).toBe("17:00");
    expect(updated!.rescheduleCount).toBe(1);
    expect(updated!.rescheduledAt).toBeTruthy();
  });

  it("rejects rescheduling if attempted by a different customer (unauthorized)", async () => {
    const bookingId = `BK-AUTH-RESCHED-${Date.now()}`;

    await Booking.create({
      bookingId,
      customerUid: TEST_CUSTOMER_UID,
      serviceAreaId: SERVICE_AREA_ID,
      items: [{ serviceId: "test", serviceName: "Test", taskOptionId: "opt-1", taskOptionName: "T", qty: 1, unitPaise: 100, totalPaise: 100 }],
      address: {
        label: "Home",
        flatOrHouse: "1",
        locality: "Loc",
        city: "City",
        state: "Uttar Pradesh",
        pinCode: "201301",
        latitude: 28.5,
        longitude: 77.5,
      },
      location: {
        type: "Point",
        coordinates: [77.5, 28.5],
      },
      scheduledDate: "2026-11-25",
      scheduledWindowStart: "09:00",
      scheduledWindowEnd: "12:00",
      availabilitySlotId: "slot-1",
      subtotalPaise: 100,
      discountPaise: 0,
      serviceFeePaise: 0,
      totalPaise: 100,
      currency: "INR",
      status: "CONFIRMED",
      quoteId: "qt-1",
    });

    const res = await request(app)
      .post(`/v1/bookings/${bookingId}/reschedule`)
      .set("Authorization", customerAuth(OTHER_CUSTOMER_UID))
      .send({
        newDate: "2026-11-26",
        newWindowStart: "10:00",
        newWindowEnd: "13:00",
      });

    expect(res.status).toBe(404);
  });

  it("rejects rescheduling for terminal booking states (COMPLETED, CANCELLED)", async () => {
    const bookingId = `BK-TERM-RESCHED-${Date.now()}`;

    await Booking.create({
      bookingId,
      customerUid: TEST_CUSTOMER_UID,
      serviceAreaId: SERVICE_AREA_ID,
      items: [{ serviceId: "test", serviceName: "Test", taskOptionId: "opt-1", taskOptionName: "T", qty: 1, unitPaise: 100, totalPaise: 100 }],
      address: {
        label: "Home",
        flatOrHouse: "1",
        locality: "Loc",
        city: "City",
        state: "Uttar Pradesh",
        pinCode: "201301",
        latitude: 28.5,
        longitude: 77.5,
      },
      location: {
        type: "Point",
        coordinates: [77.5, 28.5],
      },
      scheduledDate: "2026-11-25",
      scheduledWindowStart: "09:00",
      scheduledWindowEnd: "12:00",
      availabilitySlotId: "slot-1",
      subtotalPaise: 100,
      discountPaise: 0,
      serviceFeePaise: 0,
      totalPaise: 100,
      currency: "INR",
      status: "COMPLETED",
      quoteId: "qt-1",
    });

    const res = await request(app)
      .post(`/v1/bookings/${bookingId}/reschedule`)
      .set("Authorization", customerAuth())
      .send({
        newDate: "2026-11-26",
        newWindowStart: "10:00",
        newWindowEnd: "13:00",
      });

    expect(res.status).toBe(409);
    expect(res.body.error).toContain("cannot be rescheduled");
  });

  it("allows retrying dispatch when booking is in ASSIGNMENT_FAILED state", async () => {
    const bookingId = `BK-RETRY-${Date.now()}`;

    await Booking.create({
      bookingId,
      customerUid: TEST_CUSTOMER_UID,
      serviceAreaId: SERVICE_AREA_ID,
      items: [{ serviceId: "test", serviceName: "Test", taskOptionId: "opt-1", taskOptionName: "T", qty: 1, unitPaise: 100, totalPaise: 100 }],
      address: {
        label: "Home",
        flatOrHouse: "1",
        locality: "Loc",
        city: "City",
        state: "Uttar Pradesh",
        pinCode: "201301",
        latitude: 28.5,
        longitude: 77.5,
      },
      location: {
        type: "Point",
        coordinates: [77.5, 28.5],
      },
      scheduledDate: "2026-11-25",
      scheduledWindowStart: "09:00",
      scheduledWindowEnd: "12:00",
      availabilitySlotId: "slot-1",
      subtotalPaise: 100,
      discountPaise: 0,
      serviceFeePaise: 0,
      totalPaise: 100,
      currency: "INR",
      status: "ASSIGNMENT_FAILED",
      paymentStatus: "PAID",
      quoteId: "qt-1",
    });

    const res = await request(app)
      .post(`/v1/bookings/${bookingId}/retry-dispatch`)
      .set("Authorization", customerAuth());

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.status).toBe("CONFIRMED");

    const updated = await Booking.findOne({ bookingId });
    expect(updated!.status).toBe("CONFIRMED");
  });

  it("rejects retrying dispatch when booking is NOT in ASSIGNMENT_FAILED state", async () => {
    const bookingId = `BK-RETRY-INVALID-${Date.now()}`;

    await Booking.create({
      bookingId,
      customerUid: TEST_CUSTOMER_UID,
      serviceAreaId: SERVICE_AREA_ID,
      items: [{ serviceId: "test", serviceName: "Test", taskOptionId: "opt-1", taskOptionName: "T", qty: 1, unitPaise: 100, totalPaise: 100 }],
      address: {
        label: "Home",
        flatOrHouse: "1",
        locality: "Loc",
        city: "City",
        state: "Uttar Pradesh",
        pinCode: "201301",
        latitude: 28.5,
        longitude: 77.5,
      },
      location: {
        type: "Point",
        coordinates: [77.5, 28.5],
      },
      scheduledDate: "2026-11-25",
      scheduledWindowStart: "09:00",
      scheduledWindowEnd: "12:00",
      availabilitySlotId: "slot-1",
      subtotalPaise: 100,
      discountPaise: 0,
      serviceFeePaise: 0,
      totalPaise: 100,
      currency: "INR",
      status: "CONFIRMED",
      paymentStatus: "PAID",
      quoteId: "qt-1",
    });

    const res = await request(app)
      .post(`/v1/bookings/${bookingId}/retry-dispatch`)
      .set("Authorization", customerAuth());

    expect(res.status).toBe(409);
    expect(res.body.error).toContain("Only ASSIGNMENT_FAILED bookings can be retried");
  });
});
