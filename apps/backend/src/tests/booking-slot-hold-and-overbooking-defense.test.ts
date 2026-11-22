/**
 * TSK-BOOKING-SLOT-HOLD (Finding 0d / CDE-002 Handoff):
 * Scheduled Booking Worker Slot Hold Awaiting & Zero-Overbooking Defense
 *
 * Validates:
 *  1. Scheduled booking creation awaits claimSlotReservation and creates a HELD reservation
 *  2. Capacity exhaustion rejects booking with HTTP 409 SLOT_CAPACITY_EXHAUSTED without ghost bookings
 *  3. Rollback integrity: AvailabilitySlot.bookedCount and UserPass remainingVisits restored on slot exhaustion
 *  4. High-concurrency race: 2 concurrent bookings for a 1-worker slot produces exactly 1 winner and 1 409
 *  5. Immediate confirmation: 100% pass-covered bookings immediately confirm the held slot reservation
 *  6. On-demand fallback: Areas without configured scheduled workers proceed to on-demand dispatch pool
 */
import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { connectMongo } from "../lib/mongodb.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { signQuote } from "../lib/quote-token.js";
import { Booking } from "../models/Booking.js";
import { AvailabilitySlot } from "../models/Catalogue.js";
import { ServiceArea } from "../models/ServiceArea.js";
import { PartnerProfile } from "../models/Other.js";
import { UserPass } from "../models/VisitPack.js";
import { WorkerSchedule, WorkerSlotReservation } from "../models/WorkerSlot.js";

const app = createApp();
const TEST_AREA = "slot-defense-area";
const FUTURE_DATE = "2030-11-27"; // Wednesday far in future
const CUST_1_UID = "cust-slot-hold-1";
const CUST_2_UID = "cust-slot-hold-2";
const WORKER_1_UID = "ptr-slot-def-1";

function customerToken(uid: string) {
  return `Bearer ${signSessionToken({ uid, role: "CUSTOMER", phone: "+919876543210" } as any)}`;
}

describe("TSK-BOOKING-SLOT-HOLD: Scheduled Booking Slot Reservation & Overbooking Defense", () => {
  let slotId: string;

  const clean = async () => {
    await Booking.deleteMany({ serviceAreaId: TEST_AREA });
    await PartnerProfile.deleteMany({ uid: { $in: [WORKER_1_UID] } });
    await WorkerSchedule.deleteMany({ partnerUid: { $in: [WORKER_1_UID] } });
    await WorkerSlotReservation.deleteMany({ serviceAreaId: TEST_AREA });
    await AvailabilitySlot.deleteMany({ serviceAreaId: TEST_AREA });
    await ServiceArea.deleteMany({ cityId: TEST_AREA });
    await UserPass.deleteMany({ customerUid: { $in: [CUST_1_UID, CUST_2_UID] } });
  };

  beforeAll(async () => {
    await connectMongo();
  });

  afterAll(clean);

  beforeEach(async () => {
    await clean();

    await ServiceArea.create({
      cityId: TEST_AREA,
      displayName: "Slot Defense Area",
      state: "Uttar Pradesh",
      region: "NCR",
      isActive: true,
      isPaused: false,
      boundingBox: { swLat: 28.4, swLng: 77.4, neLat: 28.6, neLng: 77.6 },
      serviceIds: ["cleaning"],
    });

    const slot = await AvailabilitySlot.create({
      date: FUTURE_DATE,
      windowStart: "09:00",
      windowEnd: "11:00",
      serviceAreaId: TEST_AREA,
      capacity: 5,
      bookedCount: 0,
      isActive: true,
    });
    slotId = slot._id.toString();
  });

  function makeQuote(customerUid: string, quoteId: string, totalPaise: number = 49900) {
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
    const payload = {
      quoteId,
      serviceAreaId: TEST_AREA,
      customerUid,
      subtotalPaise: totalPaise,
      discountPaise: 0,
      serviceFeePaise: 0,
      totalPaise,
      expiresAt,
      items: [
        {
          serviceId: "cleaning",
          taskOptionId: "opt-1",
          qty: 1,
          unitPaise: totalPaise,
          subtotalPaise: totalPaise,
        },
      ],
    };
    return {
      quoteId,
      quoteToken: signQuote(payload),
      quoteExpiresAt: expiresAt,
      subtotalPaise: totalPaise,
      discountPaise: 0,
      serviceFeePaise: 0,
      totalPaise,
    };
  }

  it("1. successfully awaits claimSlotReservation and creates a HELD reservation for scheduled booking", async () => {
    // Seed exactly one specialist with default Wednesday shift
    await PartnerProfile.create({
      uid: WORKER_1_UID,
      fullName: "Worker One",
      phone: "+919800000801",
      primaryService: "cleaning",
      verificationStatus: "APPROVED",
      serviceAreaId: TEST_AREA,
      zones: [TEST_AREA],
      skills: ["cleaning"],
    });

    const quote = makeQuote(CUST_1_UID, "q-hold-success-01");

    const res = await request(app)
      .post("/v1/bookings")
      .set("Authorization", customerToken(CUST_1_UID))
      .send({
        serviceAreaId: TEST_AREA,
        availabilitySlotId: slotId,
        scheduledDate: FUTURE_DATE,
        isInstant: false,
        bookingType: "SCHEDULED",
        items: [
          {
            serviceId: "cleaning",
            serviceName: "House Cleaning",
            taskOptionId: "opt-1",
            taskOptionName: "Standard",
            qty: 1,
            unitPaise: 49900,
            totalPaise: 49900,
          },
        ],
        address: {
          label: "Home",
          flatOrHouse: "101",
          locality: "Sector 1",
          city: "Noida",
          state: "Uttar Pradesh",
          pinCode: "201310",
          latitude: 28.5,
          longitude: 77.5,
        },
        quoteId: quote.quoteId,
        quoteToken: quote.quoteToken,
        quoteExpiresAt: quote.quoteExpiresAt,
        subtotalPaise: quote.subtotalPaise,
        discountPaise: 0,
        serviceFeePaise: 0,
        totalPaise: quote.totalPaise,
      });

    expect(res.status).toBe(201);
    const bookingId = res.body.data.id;
    expect(bookingId).toBeTruthy();

    // Verify reservation was created in HELD status bound to this booking
    const reservation = await WorkerSlotReservation.findOne({ bookingId }).lean();
    expect(reservation).toBeTruthy();
    expect(reservation?.partnerUid).toBe(WORKER_1_UID);
    expect(reservation?.status).toBe("HELD");
    expect(reservation?.windowStart).toBe("09:00");
    expect(reservation?.windowEnd).toBe("11:00");
  });

  it("2. rejects booking with HTTP 409 SLOT_CAPACITY_EXHAUSTED when worker capacity is full", async () => {
    // Seed exactly one specialist
    await PartnerProfile.create({
      uid: WORKER_1_UID,
      fullName: "Worker One",
      phone: "+919800000801",
      primaryService: "cleaning",
      verificationStatus: "APPROVED",
      serviceAreaId: TEST_AREA,
      zones: [TEST_AREA],
      skills: ["cleaning"],
    });

    // Worker already has an existing active booking during 09:00-11:00
    await Booking.create({
      bookingId: "ZA-EXISTING-OCCUPIED",
      quoteId: "q-existing",
      customerUid: "usr-other",
      serviceAreaId: TEST_AREA,
      items: [
        {
          serviceId: "cleaning",
          serviceName: "Cleaning",
          taskOptionId: "opt-1",
          taskOptionName: "Standard",
          qty: 1,
          unitPaise: 100,
          totalPaise: 100,
        },
      ],
      address: {
        label: "Home",
        flatOrHouse: "1",
        locality: "A",
        city: "C",
        state: "S",
        pinCode: "201310",
        latitude: 28.5,
        longitude: 77.5,
      },
      location: { type: "Point", coordinates: [77.5, 28.5] },
      scheduledDate: FUTURE_DATE,
      scheduledWindowStart: "09:00",
      scheduledWindowEnd: "11:00",
      availabilitySlotId: slotId,
      subtotalPaise: 100,
      serviceFeePaise: 0,
      totalPaise: 100,
      status: "PARTNER_ASSIGNED",
      paymentStatus: "PAID",
      assignedPartner: { partnerUid: WORKER_1_UID, name: "Worker One", phone: "+919800000801" },
    });

    // Also record initial bookedCount on AvailabilitySlot
    await AvailabilitySlot.findByIdAndUpdate(slotId, { $set: { bookedCount: 1 } });

    const quote = makeQuote(CUST_1_UID, "q-capacity-exhausted-01");

    const res = await request(app)
      .post("/v1/bookings")
      .set("Authorization", customerToken(CUST_1_UID))
      .send({
        serviceAreaId: TEST_AREA,
        availabilitySlotId: slotId,
        scheduledDate: FUTURE_DATE,
        isInstant: false,
        bookingType: "SCHEDULED",
        items: [
          {
            serviceId: "cleaning",
            serviceName: "House Cleaning",
            taskOptionId: "opt-1",
            taskOptionName: "Standard",
            qty: 1,
            unitPaise: 49900,
            totalPaise: 49900,
          },
        ],
        address: {
          label: "Home",
          flatOrHouse: "101",
          locality: "Sector 1",
          city: "Noida",
          state: "Uttar Pradesh",
          pinCode: "201310",
          latitude: 28.5,
          longitude: 77.5,
        },
        quoteId: quote.quoteId,
        quoteToken: quote.quoteToken,
        quoteExpiresAt: quote.quoteExpiresAt,
        subtotalPaise: quote.subtotalPaise,
        discountPaise: 0,
        serviceFeePaise: 0,
        totalPaise: quote.totalPaise,
      });

    // Must be rejected with 409 Conflict
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("SLOT_CAPACITY_EXHAUSTED");

    // Zero ghost bookings created
    const createdBooking = await Booking.findOne({ quoteId: quote.quoteId });
    expect(createdBooking).toBeNull();

    // AvailabilitySlot bookedCount was decremented back to 1
    const slotDoc = await AvailabilitySlot.findById(slotId).lean();
    expect(slotDoc?.bookedCount).toBe(1);
  });

  it("3. rolls back visit pass deduction when scheduled slot is unavailable", async () => {
    await PartnerProfile.create({
      uid: WORKER_1_UID,
      fullName: "Worker One",
      phone: "+919800000801",
      primaryService: "cleaning",
      verificationStatus: "APPROVED",
      serviceAreaId: TEST_AREA,
      zones: [TEST_AREA],
      skills: ["cleaning"],
    });

    // Make worker busy
    await WorkerSlotReservation.create({
      reservationId: "RES-EXISTING-BUSY",
      partnerUid: WORKER_1_UID,
      serviceAreaId: TEST_AREA,
      date: FUTURE_DATE,
      windowStart: "09:00",
      windowEnd: "11:00",
      startMinutes: 9 * 60,
      endMinutes: 11 * 60,
      bufferStartMinutes: 9 * 60 - 15,
      bufferEndMinutes: 11 * 60 + 15,
      status: "CONFIRMED",
    });

    const passId = "PASS-TEST-ROLLBACK";
    await UserPass.create({
      userPassId: passId,
      customerUid: CUST_1_UID,
      packId: "pack-1",
      packName: "5-Visit Pass",
      serviceId: "cleaning",
      totalVisits: 5,
      remainingVisits: 5,
      status: "ACTIVE",
      pricePaidPaise: 199900,
      validUntil: new Date(Date.now() + 30 * 86400000),
    });

    const quote = makeQuote(CUST_1_UID, "q-pass-rollback-01", 0);

    const res = await request(app)
      .post("/v1/bookings")
      .set("Authorization", customerToken(CUST_1_UID))
      .send({
        serviceAreaId: TEST_AREA,
        availabilitySlotId: slotId,
        scheduledDate: FUTURE_DATE,
        isInstant: false,
        bookingType: "SCHEDULED",
        appliedUserPassId: passId,
        items: [
          {
            serviceId: "cleaning",
            serviceName: "House Cleaning",
            taskOptionId: "opt-1",
            taskOptionName: "Standard",
            qty: 1,
            unitPaise: 0,
            totalPaise: 0,
          },
        ],
        address: {
          label: "Home",
          flatOrHouse: "101",
          locality: "Sector 1",
          city: "Noida",
          state: "Uttar Pradesh",
          pinCode: "201310",
          latitude: 28.5,
          longitude: 77.5,
        },
        quoteId: quote.quoteId,
        quoteToken: quote.quoteToken,
        quoteExpiresAt: quote.quoteExpiresAt,
        subtotalPaise: 0,
        discountPaise: 0,
        serviceFeePaise: 0,
        totalPaise: 0,
      });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe("SLOT_CAPACITY_EXHAUSTED");

    // Pass visits remain intact at 5
    const pass = await UserPass.findOne({ userPassId: passId }).lean();
    expect(pass?.remainingVisits).toBe(5);
    expect(pass?.history?.length ?? 0).toBe(0);
  });

  it("4. high-concurrency race: 2 concurrent bookings for 1-worker slot produces exactly 1 winner and 1 409", async () => {
    await PartnerProfile.create({
      uid: WORKER_1_UID,
      fullName: "Worker One",
      phone: "+919800000801",
      primaryService: "cleaning",
      verificationStatus: "APPROVED",
      serviceAreaId: TEST_AREA,
      zones: [TEST_AREA],
      skills: ["cleaning"],
    });

    const q1 = makeQuote(CUST_1_UID, "q-race-01");
    const q2 = makeQuote(CUST_2_UID, "q-race-02");

    const reqPayload = (customerUid: string, q: any) => ({
      serviceAreaId: TEST_AREA,
      availabilitySlotId: slotId,
      scheduledDate: FUTURE_DATE,
      isInstant: false,
      bookingType: "SCHEDULED",
      items: [
        {
          serviceId: "cleaning",
          serviceName: "House Cleaning",
          taskOptionId: "opt-1",
          taskOptionName: "Standard",
          qty: 1,
          unitPaise: 49900,
          totalPaise: 49900,
        },
      ],
      address: {
        label: "Home",
        flatOrHouse: "101",
        locality: "Sector 1",
        city: "Noida",
        state: "Uttar Pradesh",
        pinCode: "201310",
        latitude: 28.5,
        longitude: 77.5,
      },
      quoteId: q.quoteId,
      quoteToken: q.quoteToken,
      quoteExpiresAt: q.quoteExpiresAt,
      subtotalPaise: q.subtotalPaise,
      discountPaise: 0,
      serviceFeePaise: 0,
      totalPaise: q.totalPaise,
    });

    const [r1, r2] = await Promise.all([
      request(app).post("/v1/bookings").set("Authorization", customerToken(CUST_1_UID)).send(reqPayload(CUST_1_UID, q1)),
      request(app).post("/v1/bookings").set("Authorization", customerToken(CUST_2_UID)).send(reqPayload(CUST_2_UID, q2)),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);

    // Exactly 1 booking was created
    const bookings = await Booking.find({ serviceAreaId: TEST_AREA }).lean();
    expect(bookings.length).toBe(1);

    // Exactly 1 reservation exists
    const reservations = await WorkerSlotReservation.find({ serviceAreaId: TEST_AREA, status: "HELD" }).lean();
    expect(reservations.length).toBe(1);
  });

  it("5. confirms reservation immediately when booking is 100% pass covered (status: CONFIRMED)", async () => {
    await PartnerProfile.create({
      uid: WORKER_1_UID,
      fullName: "Worker One",
      phone: "+919800000801",
      primaryService: "cleaning",
      verificationStatus: "APPROVED",
      serviceAreaId: TEST_AREA,
      zones: [TEST_AREA],
      skills: ["cleaning"],
    });

    const passId = "PASS-TEST-AUTO-CONFIRM";
    await UserPass.create({
      userPassId: passId,
      customerUid: CUST_1_UID,
      packId: "pack-1",
      packName: "5-Visit Pass",
      serviceId: "cleaning",
      totalVisits: 5,
      remainingVisits: 5,
      status: "ACTIVE",
      pricePaidPaise: 199900,
      validUntil: new Date(Date.now() + 30 * 86400000),
    });

    const quote = makeQuote(CUST_1_UID, "q-pass-auto-confirm", 0);

    const res = await request(app)
      .post("/v1/bookings")
      .set("Authorization", customerToken(CUST_1_UID))
      .send({
        serviceAreaId: TEST_AREA,
        availabilitySlotId: slotId,
        scheduledDate: FUTURE_DATE,
        isInstant: false,
        bookingType: "SCHEDULED",
        appliedUserPassId: passId,
        items: [
          {
            serviceId: "cleaning",
            serviceName: "House Cleaning",
            taskOptionId: "opt-1",
            taskOptionName: "Standard",
            qty: 1,
            unitPaise: 0,
            totalPaise: 0,
          },
        ],
        address: {
          label: "Home",
          flatOrHouse: "101",
          locality: "Sector 1",
          city: "Noida",
          state: "Uttar Pradesh",
          pinCode: "201310",
          latitude: 28.5,
          longitude: 77.5,
        },
        quoteId: quote.quoteId,
        quoteToken: quote.quoteToken,
        quoteExpiresAt: quote.quoteExpiresAt,
        subtotalPaise: 0,
        discountPaise: 0,
        serviceFeePaise: 0,
        totalPaise: 0,
      });

    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe("CONFIRMED");

    const reservation = await WorkerSlotReservation.findOne({ bookingId: res.body.data.id }).lean();
    expect(reservation).toBeTruthy();
    expect(reservation?.status).toBe("CONFIRMED");
    expect(reservation?.confirmedAt).toBeTruthy();
  });

  it("6. safely falls back to on-demand dispatch when an area has no configured scheduled workers", async () => {
    // Zero PartnerProfiles or WorkerSchedules seeded in TEST_AREA
    const quote = makeQuote(CUST_1_UID, "q-fallback-ondemand-01");

    const res = await request(app)
      .post("/v1/bookings")
      .set("Authorization", customerToken(CUST_1_UID))
      .send({
        serviceAreaId: TEST_AREA,
        availabilitySlotId: slotId,
        scheduledDate: FUTURE_DATE,
        isInstant: false,
        bookingType: "SCHEDULED",
        items: [
          {
            serviceId: "cleaning",
            serviceName: "House Cleaning",
            taskOptionId: "opt-1",
            taskOptionName: "Standard",
            qty: 1,
            unitPaise: 49900,
            totalPaise: 49900,
          },
        ],
        address: {
          label: "Home",
          flatOrHouse: "101",
          locality: "Sector 1",
          city: "Noida",
          state: "Uttar Pradesh",
          pinCode: "201310",
          latitude: 28.5,
          longitude: 77.5,
        },
        quoteId: quote.quoteId,
        quoteToken: quote.quoteToken,
        quoteExpiresAt: quote.quoteExpiresAt,
        subtotalPaise: quote.subtotalPaise,
        discountPaise: 0,
        serviceFeePaise: 0,
        totalPaise: quote.totalPaise,
      });

    // Succeeds and delegates fulfillment to on-demand dispatch pool
    expect(res.status).toBe(201);
    const booking = await Booking.findOne({ bookingId: res.body.data.id }).lean();
    expect(booking).toBeTruthy();
    expect(booking?.status).toBe("PENDING_PAYMENT");
  });

  it("7. high-concurrency race: 8 concurrent requests with the same body idempotency key create exactly 1 booking and consume exactly 1 catalogue seat (CHK-02 compensation)", async () => {
    const raceSlot = await AvailabilitySlot.create({
      date: FUTURE_DATE,
      windowStart: "14:00",
      windowEnd: "16:00",
      serviceAreaId: TEST_AREA,
      capacity: 30,
      bookedCount: 0,
      isActive: true,
    });

    const quote = makeQuote(CUST_1_UID, "q-race-chk02-01");
    const raceKey = `chk_race_chk02_${Date.now()}`;

    const payload = {
      serviceAreaId: TEST_AREA,
      availabilitySlotId: raceSlot._id.toString(),
      scheduledDate: FUTURE_DATE,
      isInstant: false,
      bookingType: "SCHEDULED",
      idempotencyKey: raceKey,
      items: [
        {
          serviceId: "cleaning",
          serviceName: "House Cleaning",
          taskOptionId: "opt-1",
          taskOptionName: "Standard",
          qty: 1,
          unitPaise: 49900,
          totalPaise: 49900,
        },
      ],
      address: {
        label: "Home",
        flatOrHouse: "101",
        locality: "Sector 1",
        city: "Noida",
        state: "Uttar Pradesh",
        pinCode: "201310",
        latitude: 28.5,
        longitude: 77.5,
      },
      quoteId: quote.quoteId,
      quoteToken: quote.quoteToken,
      quoteExpiresAt: quote.quoteExpiresAt,
      subtotalPaise: quote.subtotalPaise,
      discountPaise: 0,
      serviceFeePaise: 0,
      totalPaise: quote.totalPaise,
    };

    // Dispatch 8 concurrent requests with the same body idempotencyKey and independent headers
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        request(app)
          .post("/v1/bookings")
          .set("Authorization", customerToken(CUST_1_UID))
          .set("x-idempotency-key", `hdr_race_${i}_${Date.now()}`)
          .send(payload),
      ),
    );

    // Exactly 1 winner should return 201, other 7 return 409 (in-flight lock) or 200 (duplicate winner)
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 201).length).toBe(1);
    expect(statuses.filter((s) => s === 200 || s === 409).length).toBe(7);

    // Verify all successful responses return the exact same booking ID
    const winnerId = results.find((r) => r.status === 201)?.body.data.id;
    expect(winnerId).toBeTruthy();
    const successfulResponses = results.filter((r) => r.status === 201 || r.status === 200);
    for (const res of successfulResponses) {
      expect(res.body.data.id || res.body.data.bookingId).toBe(winnerId);
    }

    // Exactly 1 Booking document created in MongoDB
    const bookingCount = await Booking.countDocuments({ customerUid: CUST_1_UID, idempotencyKey: raceKey });
    expect(bookingCount).toBe(1);

    // CHK-02 CRITICAL INVARIANT: The AvailabilitySlot MUST have bookedCount === 1, NOT 2 or 8!
    const slotAfterRace = await AvailabilitySlot.findById(raceSlot._id).lean();
    expect(slotAfterRace?.bookedCount).toBe(1);
  });
});
