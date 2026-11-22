/**
 * TSK-BOOKING-SCHEDULE-AND-PASS-INTEGRITY-001 (Stage 56 / Findings 1, 6, 8):
 * Scheduled Booking Date Integrity, IST Timezone Alignment & Strict Atomic Pass Visit Restoration
 *
 * Validates:
 *  1. Scheduled booking creation rejects dates in the past (HTTP 400 PAST_SCHEDULED_DATE)
 *  2. Scheduled same-day booking rejects past arrival slot windows (<30m notice) (HTTP 400 PAST_SLOT_WINDOW)
 *  3. Valid future scheduled booking creation succeeds with HTTP 201 and reserves worker capacity
 *  4. Instant booking always pins scheduledDate to today's date in Indian Standard Time (IST)
 *  5. Rescheduling rejects dates in the past (HTTP 400 PAST_RESCHEDULE_DATE)
 *  6. Rescheduling on same day rejects arrival windows starting in the past or <30m notice (HTTP 400 PAST_SLOT_WINDOW)
 *  7. Strict atomic CAS in restorePassVisitOnce:
 *     - Only restores visits if the booking is explicitly found in pass.history
 *     - Idempotent: repeated cancellations return ALREADY_RESTORED without double-increment
 *     - Fails closed with NOT_REDEEMED if booking was not redeemed from pass, reverting isPassRestored claim
 *     - Reactivates EXHAUSTED pass to ACTIVE while validUntil is in the future
 *     - Preserves EXPIRED status for expired passes while restoring visit credit
 */
import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { connectMongo } from "../lib/mongodb.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { signQuote, computeCanonicalItemsHash } from "../lib/quote-token.js";
import { Booking } from "../models/Booking.js";
import { AvailabilitySlot } from "../models/Catalogue.js";
import { ServiceArea } from "../models/ServiceArea.js";
import { PartnerProfile } from "../models/Other.js";
import { UserPass } from "../models/VisitPack.js";
import { WorkerSchedule, WorkerSlotReservation } from "../models/WorkerSlot.js";
import { restorePassVisitOnce } from "../services/pass-restoration.js";
import { indiaClock } from "../services/worker-slots.js";

const app = createApp();
const TEST_AREA = "date-integrity-area";
const FUTURE_DATE = "2030-11-28"; // Thursday far in future
const CUST_UID = "cust-date-pass-01";
const WORKER_UID = "ptr-date-pass-01";

function customerToken(uid: string = CUST_UID) {
  return `Bearer ${signSessionToken({ uid, role: "CUSTOMER", phone: "+919876543210" } as any)}`;
}

function makeQuote(
  customerUid: string,
  quoteId: string,
  totalPaise = 49900,
  serviceAreaId = TEST_AREA,
  expiresInMinutes = 15,
) {
  const expiresAt = new Date(Date.now() + expiresInMinutes * 60 * 1000).toISOString();
  const items = [
    {
      serviceId: "cleaning-basic",
      taskOptionId: "opt-1",
      qty: 1,
      unitPaise: totalPaise,
      totalPaise,
    },
  ];
  const itemsHash = computeCanonicalItemsHash(items);
  const token = signQuote({
    quoteId,
    serviceAreaId,
    totalPaise,
    expiresAt,
    customerUid,
    itemsHash,
  });
  return { quoteId, quoteToken: token, quoteExpiresAt: expiresAt, totalPaise };
}

describe("TSK-BOOKING-SCHEDULE-AND-PASS-INTEGRITY-001: Date Integrity & Strict Pass Restoration", () => {
  let futureSlotId: string;
  let todayPastSlotId: string;

  const clean = async () => {
    await Booking.deleteMany({ serviceAreaId: TEST_AREA });
    await PartnerProfile.deleteMany({ uid: WORKER_UID });
    await WorkerSchedule.deleteMany({ partnerUid: WORKER_UID });
    await WorkerSlotReservation.deleteMany({ serviceAreaId: TEST_AREA });
    await AvailabilitySlot.deleteMany({ serviceAreaId: TEST_AREA });
    await UserPass.deleteMany({ customerUid: CUST_UID });
  };

  beforeAll(async () => {
    await connectMongo();
    await clean();

    await ServiceArea.create({
      cityId: TEST_AREA,
      displayName: "Date Integrity Test Area",
      state: "Uttar Pradesh",
      region: "NCR",
      isActive: true,
      boundingBox: { swLat: 28.0, swLng: 77.0, neLat: 29.0, neLng: 78.0 },
    });

    await PartnerProfile.create({
      uid: WORKER_UID,
      fullName: "Integrity Specialist",
      phone: "+919876543211",
      primaryService: "cleaning-basic",
      skills: ["cleaning-basic"],
      verificationStatus: "APPROVED",
      isOnline: true,
      dutyState: "AVAILABLE",
      serviceAreaId: TEST_AREA,
    });

    await WorkerSchedule.create({
      partnerUid: WORKER_UID,
      serviceAreaId: TEST_AREA,
      isActive: true,
      bufferMinutes: 15,
      weeklySchedule: [0, 1, 2, 3, 4, 5, 6].map((day) => ({
        dayOfWeek: day,
        isWorking: true,
        shifts: [{ start: "08:00", end: "20:00" }],
      })),
    });
  });

  afterAll(async () => {
    await clean();
    await ServiceArea.deleteOne({ cityId: TEST_AREA });
  });

  beforeEach(async () => {
    await Booking.deleteMany({ serviceAreaId: TEST_AREA });
    await WorkerSlotReservation.deleteMany({ serviceAreaId: TEST_AREA });
    await AvailabilitySlot.deleteMany({ serviceAreaId: TEST_AREA });
    await UserPass.deleteMany({ customerUid: CUST_UID });

    const fSlot = await AvailabilitySlot.create({
      serviceAreaId: TEST_AREA,
      date: FUTURE_DATE,
      windowStart: "10:00",
      windowEnd: "12:00",
      capacity: 5,
      bookedCount: 0,
      isActive: true,
    });
    futureSlotId = (fSlot._id as any).toString();

    const india = indiaClock();
    const pastMin = Math.max(0, india.minutes - 45);
    const pastH = String(Math.floor(pastMin / 60)).padStart(2, "0");
    const pastM = String(pastMin % 60).padStart(2, "0");
    const pastWindowStart = `${pastH}:${pastM}`;
    const endMin = Math.min(1439, pastMin + 60);
    const endH = String(Math.floor(endMin / 60)).padStart(2, "0");
    const endM = String(endMin % 60).padStart(2, "0");
    const pastWindowEnd = `${endH}:${endM}`;

    const tSlot = await AvailabilitySlot.create({
      serviceAreaId: TEST_AREA,
      date: india.dateKey,
      windowStart: pastWindowStart,
      windowEnd: pastWindowEnd,
      capacity: 5,
      bookedCount: 0,
      isActive: true,
    });
    todayPastSlotId = (tSlot._id as any).toString();
  });

  // ─── 1. Past-Date Rejection on Booking Creation ─────────────────────────────
  it("Scenario 1: Scheduled booking creation rejects past dates with HTTP 400 PAST_SCHEDULED_DATE", async () => {
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const pastSlot = await AvailabilitySlot.create({
      serviceAreaId: TEST_AREA,
      date: yesterday,
      windowStart: "10:00",
      windowEnd: "12:00",
      capacity: 5,
      bookedCount: 0,
      isActive: true,
    });

    const quote = makeQuote(CUST_UID, "q-past-date-01");
    const res = await request(app)
      .post("/v1/bookings")
      .set("Authorization", customerToken())
      .send({
        serviceAreaId: TEST_AREA,
        availabilitySlotId: (pastSlot._id as any).toString(),
        scheduledDate: yesterday,
        isInstant: false,
        bookingType: "SCHEDULED",
        items: [
          {
            serviceId: "cleaning-basic",
            serviceName: "Basic Cleaning",
            taskOptionId: "opt-1",
            taskOptionName: "Standard",
            qty: 1,
            unitPaise: quote.totalPaise,
            totalPaise: quote.totalPaise,
          },
        ],
        address: {
          label: "Home",
          flatOrHouse: "101",
          locality: "Alpha",
          city: "Greater Noida",
          state: "Uttar Pradesh",
          pinCode: "201310",
          latitude: 28.47,
          longitude: 77.5,
          contactName: "Test User",
          contactPhone: "+919876543210",
        },
        subtotalPaise: quote.totalPaise,
        discountPaise: 0,
        serviceFeePaise: 0,
        totalPaise: quote.totalPaise,
        quoteId: quote.quoteId,
        quoteToken: quote.quoteToken,
        quoteExpiresAt: quote.quoteExpiresAt,
      });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("PAST_SCHEDULED_DATE");
    expect(res.body.error).toContain("cannot be in the past");

    // Invariant: No booking created, no slot count incremented, no reservation created
    const count = await Booking.countDocuments({ serviceAreaId: TEST_AREA });
    expect(count).toBe(0);

    const freshSlot = await AvailabilitySlot.findById(pastSlot._id).lean();
    expect(freshSlot?.bookedCount).toBe(0);

    const resCount = await WorkerSlotReservation.countDocuments({ serviceAreaId: TEST_AREA });
    expect(resCount).toBe(0);
  });

  // ─── 2. Past Window Rejection on Same-Day Booking Creation ──────────────────
  it("Scenario 2: Scheduled same-day booking rejects slot window in the past or <30m notice (HTTP 400 PAST_SLOT_WINDOW)", async () => {
    const india = indiaClock();
    const quote = makeQuote(CUST_UID, "q-same-day-past-01");

    const res = await request(app)
      .post("/v1/bookings")
      .set("Authorization", customerToken())
      .send({
        serviceAreaId: TEST_AREA,
        availabilitySlotId: todayPastSlotId,
        scheduledDate: india.dateKey,
        isInstant: false,
        bookingType: "SCHEDULED",
        items: [
          {
            serviceId: "cleaning-basic",
            serviceName: "Basic Cleaning",
            taskOptionId: "opt-1",
            taskOptionName: "Standard",
            qty: 1,
            unitPaise: quote.totalPaise,
            totalPaise: quote.totalPaise,
          },
        ],
        address: {
          label: "Home",
          flatOrHouse: "101",
          locality: "Alpha",
          city: "Greater Noida",
          state: "Uttar Pradesh",
          pinCode: "201310",
          latitude: 28.47,
          longitude: 77.5,
          contactName: "Test User",
          contactPhone: "+919876543210",
        },
        subtotalPaise: quote.totalPaise,
        discountPaise: 0,
        serviceFeePaise: 0,
        totalPaise: quote.totalPaise,
        quoteId: quote.quoteId,
        quoteToken: quote.quoteToken,
        quoteExpiresAt: quote.quoteExpiresAt,
      });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("PAST_SLOT_WINDOW");
    expect(res.body.error).toContain("at least 30 minutes in advance");

    const count = await Booking.countDocuments({ serviceAreaId: TEST_AREA });
    expect(count).toBe(0);
  });

  // ─── 3. Future Scheduled Booking Creation ───────────────────────────────────
  it("Scenario 3: Valid future scheduled booking creation succeeds with HTTP 201 and creates HELD reservation", async () => {
    const quote = makeQuote(CUST_UID, "q-valid-future-01");
    const res = await request(app)
      .post("/v1/bookings")
      .set("Authorization", customerToken())
      .send({
        serviceAreaId: TEST_AREA,
        availabilitySlotId: futureSlotId,
        scheduledDate: FUTURE_DATE,
        isInstant: false,
        bookingType: "SCHEDULED",
        items: [
          {
            serviceId: "cleaning-basic",
            serviceName: "Basic Cleaning",
            taskOptionId: "opt-1",
            taskOptionName: "Standard",
            qty: 1,
            unitPaise: quote.totalPaise,
            totalPaise: quote.totalPaise,
          },
        ],
        address: {
          label: "Home",
          flatOrHouse: "101",
          locality: "Alpha",
          city: "Greater Noida",
          state: "Uttar Pradesh",
          pinCode: "201310",
          latitude: 28.47,
          longitude: 77.5,
          contactName: "Test User",
          contactPhone: "+919876543210",
        },
        subtotalPaise: quote.totalPaise,
        discountPaise: 0,
        serviceFeePaise: 0,
        totalPaise: quote.totalPaise,
        quoteId: quote.quoteId,
        quoteToken: quote.quoteToken,
        quoteExpiresAt: quote.quoteExpiresAt,
      });

    expect(res.status).toBe(201);
    const booking = await Booking.findOne({ bookingId: res.body.data.id }).lean();
    expect(booking?.scheduledDate).toBe(FUTURE_DATE);

    // Verify slot capacity incremented
    const freshSlot = await AvailabilitySlot.findById(futureSlotId).lean();
    expect(freshSlot?.bookedCount).toBe(1);

    // Verify worker reservation created
    const reservation = await WorkerSlotReservation.findOne({
      bookingId: res.body.data.id,
      date: FUTURE_DATE,
    }).lean();
    expect(reservation).toBeDefined();
    expect(reservation?.status).toBe("HELD");
    expect(reservation?.partnerUid).toBe(WORKER_UID);
  });

  // ─── 4. Instant Booking Scheduled Date Pins to India Today ──────────────────
  it("Scenario 4: Instant booking always pins scheduledDate to today in Indian Standard Time (IST)", async () => {
    const india = indiaClock();
    const quote = makeQuote(CUST_UID, "q-instant-ist-01");

    const res = await request(app)
      .post("/v1/bookings")
      .set("Authorization", customerToken())
      .send({
        serviceAreaId: TEST_AREA,
        availabilitySlotId: "instant",
        scheduledDate: "1999-01-01", // Client sent an arbitrary or stale date
        isInstant: true,
        bookingType: "INSTANT",
        items: [
          {
            serviceId: "cleaning-basic",
            serviceName: "Basic Cleaning",
            taskOptionId: "opt-1",
            taskOptionName: "Standard",
            qty: 1,
            unitPaise: quote.totalPaise,
            totalPaise: quote.totalPaise,
          },
        ],
        address: {
          label: "Home",
          flatOrHouse: "101",
          locality: "Alpha",
          city: "Greater Noida",
          state: "Uttar Pradesh",
          pinCode: "201310",
          latitude: 28.47,
          longitude: 77.5,
          contactName: "Test User",
          contactPhone: "+919876543210",
        },
        subtotalPaise: quote.totalPaise,
        discountPaise: 0,
        serviceFeePaise: 0,
        totalPaise: quote.totalPaise,
        quoteId: quote.quoteId,
        quoteToken: quote.quoteToken,
        quoteExpiresAt: quote.quoteExpiresAt,
      });

    expect(res.status).toBe(201);
    const booking = await Booking.findOne({ bookingId: res.body.data.id }).lean();
    expect(booking?.scheduledDate).toBe(india.dateKey);
    expect(booking?.isInstant).toBe(true);
  });

  // ─── 5. Past Date Rejection on Rescheduling ─────────────────────────────────
  it("Scenario 5: Rescheduling to a past date fails closed with HTTP 400 PAST_RESCHEDULE_DATE", async () => {
    const bookingId = `ZA-RESCHED-PAST-${Date.now().toString(36).toUpperCase()}`;
    await Booking.create({
      bookingId,
      customerUid: CUST_UID,
      serviceAreaId: TEST_AREA,
      items: [
        {
          serviceId: "cleaning-basic",
          serviceName: "Cleaning",
          taskOptionId: "opt-1",
          taskOptionName: "Opt",
          qty: 1,
          unitPaise: 49900,
          totalPaise: 49900,
        },
      ],
      address: {
        label: "Home",
        flatOrHouse: "101",
        locality: "Alpha",
        city: "Greater Noida",
        state: "UP",
        pinCode: "201310",
        latitude: 28.47,
        longitude: 77.5,
      },
      location: { type: "Point", coordinates: [77.5, 28.47] },
      scheduledDate: FUTURE_DATE,
      scheduledWindowStart: "10:00",
      scheduledWindowEnd: "12:00",
      availabilitySlotId: futureSlotId,
      subtotalPaise: 49900,
      discountPaise: 0,
      serviceFeePaise: 0,
      totalPaise: 49900,
      status: "CONFIRMED",
      paymentStatus: "PAID",
      quoteId: "q-resched-init",
    });

    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const res = await request(app)
      .post(`/v1/bookings/${bookingId}/reschedule`)
      .set("Authorization", customerToken())
      .send({
        newDate: yesterday,
        newWindowStart: "14:00",
        newWindowEnd: "16:00",
      });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("PAST_RESCHEDULE_DATE");
    expect(res.body.error).toContain("Cannot reschedule to a past date");

    const freshBooking = await Booking.findOne({ bookingId }).lean();
    expect(freshBooking?.scheduledDate).toBe(FUTURE_DATE);
    expect(freshBooking?.rescheduleCount || 0).toBe(0);
  });

  // ─── 6. Same-Day Reschedule Past Window Rejection ───────────────────────────
  it("Scenario 6: Same-day rescheduling rejects windows in the past or <30m in advance", async () => {
    const bookingId = `ZA-RESCHED-WIN-${Date.now().toString(36).toUpperCase()}`;
    const india = indiaClock();

    await Booking.create({
      bookingId,
      customerUid: CUST_UID,
      serviceAreaId: TEST_AREA,
      items: [
        {
          serviceId: "cleaning-basic",
          serviceName: "Cleaning",
          taskOptionId: "opt-1",
          taskOptionName: "Opt",
          qty: 1,
          unitPaise: 49900,
          totalPaise: 49900,
        },
      ],
      address: {
        label: "Home",
        flatOrHouse: "101",
        locality: "Alpha",
        city: "Greater Noida",
        state: "UP",
        pinCode: "201310",
        latitude: 28.47,
        longitude: 77.5,
      },
      location: { type: "Point", coordinates: [77.5, 28.47] },
      scheduledDate: FUTURE_DATE,
      scheduledWindowStart: "10:00",
      scheduledWindowEnd: "12:00",
      availabilitySlotId: futureSlotId,
      subtotalPaise: 49900,
      discountPaise: 0,
      serviceFeePaise: 0,
      totalPaise: 49900,
      status: "CONFIRMED",
      paymentStatus: "PAID",
      quoteId: "q-resched-init-2",
    });

    // Window in the past or <30m notice today
    const pastMin = Math.max(0, india.minutes - 45);
    const pastH = String(Math.floor(pastMin / 60)).padStart(2, "0");
    const pastM = String(pastMin % 60).padStart(2, "0");
    const pastWindowStart = `${pastH}:${pastM}`;
    const endMin = Math.min(1439, pastMin + 60);
    const endH = String(Math.floor(endMin / 60)).padStart(2, "0");
    const endM = String(endMin % 60).padStart(2, "0");
    const pastWindowEnd = `${endH}:${endM}`;

    const res = await request(app)
      .post(`/v1/bookings/${bookingId}/reschedule`)
      .set("Authorization", customerToken())
      .send({
        newDate: india.dateKey,
        newWindowStart: pastWindowStart,
        newWindowEnd: pastWindowEnd,
      });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("PAST_SLOT_WINDOW");
    expect(res.body.error).toContain("at least 30 minutes in advance");
  });

  // ─── 7. Strict Atomic Pass Visit Restoration CAS ────────────────────────────
  describe("7. Strict Atomic Pass Visit Restoration CAS (Finding 1)", () => {
    it("7.1 Restores visit credit when booking is legitimately recorded in pass.history", async () => {
      const passId = `PASS-STRICT-01-${Date.now()}`;
      const bookingId = `ZA-PASS-LEGIT-${Date.now()}`;

      await UserPass.create({
        userPassId: passId,
        customerUid: CUST_UID,
        packId: "pack-clean-5",
        packName: "5-Visit Pass",
        serviceId: "cleaning-basic",
        totalVisits: 5,
        remainingVisits: 2,
        pricePaidPaise: 199900,
        validUntil: new Date(Date.now() + 30 * 86400000),
        status: "ACTIVE",
        history: [{ bookingId, redeemedAt: new Date(), visitsDeducted: 1 }],
      });

      await Booking.create({
        bookingId,
        customerUid: CUST_UID,
        serviceAreaId: TEST_AREA,
        items: [{ serviceId: "cleaning-basic", serviceName: "Cleaning", taskOptionId: "opt-1", taskOptionName: "T", qty: 1, unitPaise: 100, totalPaise: 100 }],
        address: { label: "Home", flatOrHouse: "1", locality: "A", city: "B", state: "UP", pinCode: "201310", latitude: 28.47, longitude: 77.5 },
        location: { type: "Point", coordinates: [77.5, 28.47] },
        scheduledDate: FUTURE_DATE,
        scheduledWindowStart: "10:00",
        scheduledWindowEnd: "12:00",
        availabilitySlotId: futureSlotId,
        subtotalPaise: 100,
        discountPaise: 100,
        serviceFeePaise: 0,
        totalPaise: 0,
        status: "CONFIRMED",
        paymentStatus: "PASS_COVERED",
        appliedUserPassId: passId,
        isPassRestored: false,
        quoteId: `q-${bookingId}`,
      });

      const outcome = await restorePassVisitOnce(bookingId);
      expect(outcome).toBe("RESTORED");

      const updatedPass = await UserPass.findOne({ userPassId: passId }).lean();
      expect(updatedPass?.remainingVisits).toBe(3); // 2 + 1 = 3
      expect(updatedPass?.history?.some((h) => h.bookingId === bookingId)).toBe(false);

      const updatedBooking = await Booking.findOne({ bookingId }).lean();
      expect(updatedBooking?.isPassRestored).toBe(true);

      // Idempotency check: repeated call returns ALREADY_RESTORED without double-increment
      const duplicateOutcome = await restorePassVisitOnce(bookingId);
      expect(duplicateOutcome).toBe("ALREADY_RESTORED");

      const passAfterDuplicate = await UserPass.findOne({ userPassId: passId }).lean();
      expect(passAfterDuplicate?.remainingVisits).toBe(3);
    });

    it("7.2 Fails closed with NOT_REDEEMED if booking was never recorded in pass.history", async () => {
      const passId = `PASS-STRICT-02-${Date.now()}`;
      const bookingId = `ZA-PASS-UNREDEEMED-${Date.now()}`;

      // Pass has history of a different booking, not this one
      await UserPass.create({
        userPassId: passId,
        customerUid: CUST_UID,
        packId: "pack-clean-5",
        packName: "5-Visit Pass",
        serviceId: "cleaning-basic",
        totalVisits: 5,
        remainingVisits: 2,
        pricePaidPaise: 199900,
        validUntil: new Date(Date.now() + 30 * 86400000),
        status: "ACTIVE",
        history: [{ bookingId: "ZA-SOME-OTHER-BOOKING", redeemedAt: new Date(), visitsDeducted: 1 }],
      });

      await Booking.create({
        bookingId,
        customerUid: CUST_UID,
        serviceAreaId: TEST_AREA,
        items: [{ serviceId: "cleaning-basic", serviceName: "Cleaning", taskOptionId: "opt-1", taskOptionName: "T", qty: 1, unitPaise: 100, totalPaise: 100 }],
        address: { label: "Home", flatOrHouse: "1", locality: "A", city: "B", state: "UP", pinCode: "201310", latitude: 28.47, longitude: 77.5 },
        location: { type: "Point", coordinates: [77.5, 28.47] },
        scheduledDate: FUTURE_DATE,
        scheduledWindowStart: "10:00",
        scheduledWindowEnd: "12:00",
        availabilitySlotId: futureSlotId,
        subtotalPaise: 100,
        discountPaise: 100,
        serviceFeePaise: 0,
        totalPaise: 0,
        status: "CONFIRMED",
        paymentStatus: "PASS_COVERED",
        appliedUserPassId: passId,
        isPassRestored: false,
        quoteId: `q-${bookingId}`,
      });

      const outcome = await restorePassVisitOnce(bookingId);
      expect(outcome).toBe("NOT_REDEEMED");

      // Verify no credit added and history unperturbed
      const passDoc = await UserPass.findOne({ userPassId: passId }).lean();
      expect(passDoc?.remainingVisits).toBe(2);
      expect(passDoc?.history?.length).toBe(1);

      // Verify isPassRestored reverted back to false
      const bookingDoc = await Booking.findOne({ bookingId }).lean();
      expect(bookingDoc?.isPassRestored).toBe(false);
    });

    it("7.3 Reactivates EXHAUSTED pass to ACTIVE when restored while within validUntil", async () => {
      const passId = `PASS-STRICT-03-${Date.now()}`;
      const bookingId = `ZA-PASS-EXHAUST-${Date.now()}`;

      await UserPass.create({
        userPassId: passId,
        customerUid: CUST_UID,
        packId: "pack-clean-5",
        packName: "5-Visit Pass",
        serviceId: "cleaning-basic",
        totalVisits: 5,
        remainingVisits: 0,
        pricePaidPaise: 199900,
        validUntil: new Date(Date.now() + 15 * 86400000), // 15 days left
        status: "EXHAUSTED",
        history: [{ bookingId, redeemedAt: new Date(), visitsDeducted: 1 }],
      });

      await Booking.create({
        bookingId,
        customerUid: CUST_UID,
        serviceAreaId: TEST_AREA,
        items: [{ serviceId: "cleaning-basic", serviceName: "Cleaning", taskOptionId: "opt-1", taskOptionName: "T", qty: 1, unitPaise: 100, totalPaise: 100 }],
        address: { label: "Home", flatOrHouse: "1", locality: "A", city: "B", state: "UP", pinCode: "201310", latitude: 28.47, longitude: 77.5 },
        location: { type: "Point", coordinates: [77.5, 28.47] },
        scheduledDate: FUTURE_DATE,
        scheduledWindowStart: "10:00",
        scheduledWindowEnd: "12:00",
        availabilitySlotId: futureSlotId,
        subtotalPaise: 100,
        discountPaise: 100,
        serviceFeePaise: 0,
        totalPaise: 0,
        status: "CONFIRMED",
        paymentStatus: "PASS_COVERED",
        appliedUserPassId: passId,
        isPassRestored: false,
        quoteId: `q-${bookingId}`,
      });

      const outcome = await restorePassVisitOnce(bookingId);
      expect(outcome).toBe("RESTORED");

      const passDoc = await UserPass.findOne({ userPassId: passId }).lean();
      expect(passDoc?.remainingVisits).toBe(1);
      expect(passDoc?.status).toBe("ACTIVE");
    });

    it("7.4 Increments remainingVisits on EXPIRED pass while preserving status EXPIRED", async () => {
      const passId = `PASS-STRICT-04-${Date.now()}`;
      const bookingId = `ZA-PASS-EXPIRED-${Date.now()}`;

      await UserPass.create({
        userPassId: passId,
        customerUid: CUST_UID,
        packId: "pack-clean-5",
        packName: "5-Visit Pass",
        serviceId: "cleaning-basic",
        totalVisits: 5,
        remainingVisits: 0,
        pricePaidPaise: 199900,
        validUntil: new Date(Date.now() - 86400000), // Expired yesterday
        status: "EXPIRED",
        history: [{ bookingId, redeemedAt: new Date(), visitsDeducted: 1 }],
      });

      await Booking.create({
        bookingId,
        customerUid: CUST_UID,
        serviceAreaId: TEST_AREA,
        items: [{ serviceId: "cleaning-basic", serviceName: "Cleaning", taskOptionId: "opt-1", taskOptionName: "T", qty: 1, unitPaise: 100, totalPaise: 100 }],
        address: { label: "Home", flatOrHouse: "1", locality: "A", city: "B", state: "UP", pinCode: "201310", latitude: 28.47, longitude: 77.5 },
        location: { type: "Point", coordinates: [77.5, 28.47] },
        scheduledDate: FUTURE_DATE,
        scheduledWindowStart: "10:00",
        scheduledWindowEnd: "12:00",
        availabilitySlotId: futureSlotId,
        subtotalPaise: 100,
        discountPaise: 100,
        serviceFeePaise: 0,
        totalPaise: 0,
        status: "CONFIRMED",
        paymentStatus: "PASS_COVERED",
        appliedUserPassId: passId,
        isPassRestored: false,
        quoteId: `q-${bookingId}`,
      });

      const outcome = await restorePassVisitOnce(bookingId);
      expect(outcome).toBe("RESTORED");

      const passDoc = await UserPass.findOne({ userPassId: passId }).lean();
      expect(passDoc?.remainingVisits).toBe(1);
      expect(passDoc?.status).toBe("EXPIRED"); // Never revived if past validUntil
    });
  });
});
