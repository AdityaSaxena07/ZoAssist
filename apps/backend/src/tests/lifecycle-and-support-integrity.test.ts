import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { connectMongo } from "../lib/mongodb.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { AvailabilitySlot } from "../models/Catalogue.js";
import { ServiceArea } from "../models/ServiceArea.js";
import { PartnerProfile } from "../models/Other.js";
import { WorkerSchedule, WorkerSlotReservation } from "../models/WorkerSlot.js";
import { WorkerDayLedger } from "../models/WorkerDayLedger.js";
import { LifecycleRecoveryTask } from "../models/LifecycleRecoveryTask.js";
import { SupportTicket } from "../models/SupportTicket.js";
import { reconcileOrphanedSlotReservations } from "../services/lifecycle-reconciliation.js";
import { checkPartnerAvailability } from "../routes/bookings.js";

const app = createApp();

const CUST_UID = "usr-integ-test-cust";
const PTR_UID = "ptr-integ-test-specialist";
const SERVICE_AREA_ID = "greater-noida";
const ISOLATED_AREA_ID = "area-resched-capacity-isolated";

function customerAuthHeader(uid = CUST_UID) {
  const token = signSessionToken({ uid, role: "CUSTOMER", phone: "+919811122233" } as any);
  return `Bearer ${token}`;
}

function buildBookingPayload(bookingId: string, overrides: Record<string, any> = {}) {
  return {
    bookingId,
    customerUid: CUST_UID,
    serviceAreaId: SERVICE_AREA_ID,
    availabilitySlotId: "slot-integ-test",
    scheduledDate: "2030-11-29",
    scheduledWindowStart: "10:00",
    scheduledWindowEnd: "12:00",
    items: [
      {
        serviceId: "cleaning",
        serviceName: "Deep Home Cleaning",
        taskOptionId: "opt-1",
        taskOptionName: "Standard",
        qty: 1,
        unitPaise: 49900,
        totalPaise: 49900,
      },
    ],
    address: {
      label: "Home",
      flatOrHouse: "Tower 5 Flat 801",
      societyOrBuilding: "Purvanchal Royal City",
      locality: "Chi V",
      city: "Greater Noida",
      state: "UP",
      pinCode: "201310",
      latitude: 28.455,
      longitude: 77.525,
      contactName: "Integrity Customer",
      contactPhone: "+919811122233",
    },
    location: { type: "Point", coordinates: [77.525, 28.455] },
    subtotalPaise: 49900,
    discountPaise: 0,
    serviceFeePaise: 0,
    totalPaise: 49900,
    quoteId: `quote-${bookingId}`,
    status: "CONFIRMED",
    paymentStatus: "PAID",
    amountPaidPaise: 49900,
    ...overrides,
  } as any;
}

describe("TSK-LIFECYCLE-AND-SUPPORT-INTEGRITY-001: Support Agent CAS, Reschedule Capacity & Reconciliation Protection", () => {
  async function cleanup() {
    await Booking.deleteMany({ customerUid: CUST_UID });
    await Booking.deleteMany({ "assignedPartner.partnerUid": PTR_UID });
    await WorkerSlotReservation.deleteMany({ partnerUid: PTR_UID });
    await WorkerSlotReservation.deleteMany({ serviceAreaId: ISOLATED_AREA_ID });
    await AvailabilitySlot.deleteMany({ serviceAreaId: ISOLATED_AREA_ID });
    await WorkerDayLedger.deleteMany({ partnerUid: PTR_UID });
    await ServiceArea.deleteMany({ cityId: ISOLATED_AREA_ID });
    await ServiceArea.updateOne(
      { cityId: SERVICE_AREA_ID },
      {
        $set: {
          boundingBox: { swLat: 28.43, swLng: 77.48, neLat: 28.65, neLng: 77.62 },
        },
      },
    );
  }

  beforeAll(async () => {
    await connectMongo();
    await cleanup();

    // Ensure default service area exists with canonical bounds
    await ServiceArea.findOneAndUpdate(
      { cityId: SERVICE_AREA_ID },
      {
        $set: {
          cityId: SERVICE_AREA_ID,
          displayName: "Greater Noida",
          state: "Uttar Pradesh",
          region: "NCR",
          isActive: true,
          isPaused: false,
          boundingBox: { swLat: 28.43, swLng: 77.48, neLat: 28.65, neLng: 77.62 },
          serviceIds: ["cleaning"],
        },
      },
      { upsert: true },
    );

    // Ensure isolated test service area exists with disjoint non-NCR bounds
    await ServiceArea.findOneAndUpdate(
      { cityId: ISOLATED_AREA_ID },
      {
        $set: {
          cityId: ISOLATED_AREA_ID,
          displayName: "Isolated Capacity Test Area",
          state: "Karnataka",
          region: "South",
          isActive: true,
          isPaused: false,
          boundingBox: { swLat: 15.0, swLng: 75.0, neLat: 15.5, neLng: 75.5 },
          serviceIds: ["cleaning"],
        },
      },
      { upsert: true },
    );

    // Seed test specialist profile
    await PartnerProfile.findOneAndUpdate(
      { uid: PTR_UID },
      {
        $set: {
          uid: PTR_UID,
          fullName: "Integrity Specialist",
          phone: "+919876543210",
          verificationStatus: "APPROVED",
          dutyState: "AVAILABLE",
          isOnline: true,
          primaryService: "cleaning",
          skills: ["cleaning"],
          serviceAreaId: ISOLATED_AREA_ID,
        },
      },
      { upsert: true },
    );
  });

  beforeEach(async () => {
    await cleanup();
  });

  afterAll(async () => {
    await cleanup();
    vi.restoreAllMocks();
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // 1. Support Agent Cancellation CAS & Gateway Protection (Finding 18)
  // ─────────────────────────────────────────────────────────────────────────────
  describe("Support Agent Cancellation & Refund CAS (Finding 18)", () => {
    it("1.1 Two concurrent support cancellations for a paid booking: atomic CAS ensures exactly 1 refund, 1 marked already in progress", async () => {
      const bookingId = `ZA-SUPP-RACE-${Date.now().toString(36).toUpperCase()}`;

      await Booking.create(buildBookingPayload(bookingId, {
        status: "CONFIRMED",
        paymentStatus: "PAID",
      }));

      await Payment.create({
        bookingId,
        customerUid: CUST_UID,
        amountPaise: 49900,
        currency: "INR",
        status: "CAPTURED",
        refundStatus: "NONE",
        provider: "razorpay",
        providerPaymentId: `pay_supp_race_${bookingId}`,
      });

      // Fire 2 concurrent support agent cancellation requests
      const [res1, res2] = await Promise.all([
        request(app)
          .post("/v1/support/chat")
          .set("Authorization", customerAuthHeader(CUST_UID))
          .send({ message: "Please cancel my booking and refund", bookingId }),
        request(app)
          .post("/v1/support/chat")
          .set("Authorization", customerAuthHeader(CUST_UID))
          .send({ message: "I want to cancel this booking and get a refund", bookingId }),
      ]);

      const responses = [res1, res2];
      expect(responses.every((r) => r.status === 200)).toBe(true);

      const refundDone = responses.filter((r) => r.body.data?.actionTaken === "BOOKING_CANCELLED_AND_REFUNDED");
      const inProgress = responses.filter((r) => r.body.data?.actionTaken === "REFUND_ALREADY_IN_PROGRESS");

      expect(refundDone.length).toBe(1);
      expect(inProgress.length).toBe(1);

      // Verify payment was refunded exactly once
      const finalPayment = await Payment.findOne({ bookingId }).lean();
      expect(finalPayment?.status).toBe("REFUNDED");
      expect(finalPayment?.refundStatus).toBe("COMPLETED");

      // Verify durable outbox recovery tasks were enqueued
      const outboxTasks = await LifecycleRecoveryTask.find({ entityId: bookingId }).lean();
      expect(outboxTasks.some((t) => t.taskType === "SLOT_RELEASE")).toBe(true);
      expect(outboxTasks.some((t) => t.taskType === "SOCIETY_PASS_SYNC")).toBe(true);
    });
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // 2. Lifecycle Reconciliation Protects ASSIGNMENT_FAILED (Finding 19)
  // ─────────────────────────────────────────────────────────────────────────────
  describe("Lifecycle Reconciliation Orphan Sweeper (Finding 19)", () => {
    it("2.1 reconcileOrphanedSlotReservations does NOT release reservations for ASSIGNMENT_FAILED bookings", async () => {
      const failedBookingId = `ZA-FAILED-DISPATCH-${Date.now().toString(36).toUpperCase()}`;
      const cancelledBookingId = `ZA-CANCELLED-DEAD-${Date.now().toString(36).toUpperCase()}`;

      // Booking A: ASSIGNMENT_FAILED (recoverable via reschedule / retry dispatch)
      await Booking.create(buildBookingPayload(failedBookingId, {
        status: "ASSIGNMENT_FAILED",
        paymentStatus: "PAID",
      }));

      await WorkerSlotReservation.create({
        reservationId: `RES-${failedBookingId}`,
        bookingId: failedBookingId,
        partnerUid: PTR_UID,
        serviceAreaId: SERVICE_AREA_ID,
        date: "2030-11-29",
        windowStart: "10:00",
        windowEnd: "12:00",
        startMinutes: 600,
        endMinutes: 720,
        bufferStartMinutes: 585,
        bufferEndMinutes: 735,
        status: "HELD",
      });

      // Booking B: CANCELLED (terminal dead booking)
      await Booking.create(buildBookingPayload(cancelledBookingId, {
        status: "CANCELLED",
        paymentStatus: "REFUNDED",
        scheduledWindowStart: "14:00",
        scheduledWindowEnd: "16:00",
      }));

      await WorkerSlotReservation.create({
        reservationId: `RES-${cancelledBookingId}`,
        bookingId: cancelledBookingId,
        partnerUid: PTR_UID,
        serviceAreaId: SERVICE_AREA_ID,
        date: "2030-11-29",
        windowStart: "14:00",
        windowEnd: "16:00",
        startMinutes: 840,
        endMinutes: 960,
        bufferStartMinutes: 825,
        bufferEndMinutes: 975,
        status: "CONFIRMED",
      });

      // Execute reconciliation
      const released = await reconcileOrphanedSlotReservations();
      expect(released).toBeGreaterThanOrEqual(1);

      // Invariant: The CANCELLED booking's reservation is RELEASED
      const deadRes = await WorkerSlotReservation.findOne({ bookingId: cancelledBookingId }).lean();
      expect(deadRes?.status).toBe("RELEASED");

      // Invariant (Finding 19): The ASSIGNMENT_FAILED booking's reservation is PRESERVED in HELD
      const failedRes = await WorkerSlotReservation.findOne({ bookingId: failedBookingId }).lean();
      expect(failedRes?.status).toBe("HELD");
    });
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // 3. Customer Reschedule Capacity Conflict Guard (Finding 11)
  // ─────────────────────────────────────────────────────────────────────────────
  describe("Customer Reschedule Capacity Guard (Finding 11)", () => {
    it("3.1 Customer reschedule fails with HTTP 409 and rolls back catalog capacity when worker capacity is conflicted", async () => {
      const bookingId = `ZA-RESCHED-CONFLICT-${Date.now().toString(36).toUpperCase()}`;
      const otherBookingId = `ZA-BLOCKER-${Date.now().toString(36).toUpperCase()}`;
      const date = "2030-12-10";

      // Setup specialist schedule for isolated test area on target date
      await WorkerSchedule.findOneAndUpdate(
        { partnerUid: PTR_UID },
        {
          $set: {
            partnerUid: PTR_UID,
            serviceAreaId: ISOLATED_AREA_ID,
            weeklySchedule: [
              {
                dayOfWeek: 2, // Tuesday
                isWorking: true,
                shifts: [{ start: "08:00", end: "20:00" }],
              },
            ],
            bufferMinutes: 15,
            maxDailyBookings: 6,
            isActive: true,
          },
        },
        { upsert: true },
      );

      // Existing booking in ISOLATED_AREA_ID to reschedule
      await Booking.create(buildBookingPayload(bookingId, {
        serviceAreaId: ISOLATED_AREA_ID,
        scheduledDate: "2030-12-09",
        scheduledWindowStart: "10:00",
        scheduledWindowEnd: "12:00",
        status: "CONFIRMED",
        paymentStatus: "PAID",
      }));

      // Conflicting reservation already occupies 14:00 - 16:00 on 2030-12-10
      await WorkerSlotReservation.create({
        reservationId: `RES-BLOCK-${otherBookingId}`,
        bookingId: otherBookingId,
        partnerUid: PTR_UID,
        serviceAreaId: ISOLATED_AREA_ID,
        date,
        windowStart: "14:00",
        windowEnd: "16:00",
        startMinutes: 840,
        endMinutes: 960,
        bufferStartMinutes: 825,
        bufferEndMinutes: 975,
        status: "CONFIRMED",
      });

      // Catalog slot for the new window
      const newSlot: any = await AvailabilitySlot.create({
        serviceAreaId: ISOLATED_AREA_ID,
        date,
        windowStart: "14:00",
        windowEnd: "16:00",
        capacity: 10,
        bookedCount: 0,
        isActive: true,
      });

      // Attempt reschedule to conflicted 14:00 slot
      const res = await request(app)
        .post(`/v1/bookings/${bookingId}/reschedule`)
        .set("Authorization", customerAuthHeader(CUST_UID))
        .send({
          newDate: date,
          newWindowStart: "14:00",
          newWindowEnd: "16:00",
          newSlotId: newSlot._id.toString(),
          reason: "Customer requested afternoon shift",
        });

      // Must be rejected with 409
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("SLOT_CAPACITY_EXHAUSTED");

      // Catalog slot bookedCount must be rolled back to 0
      const freshSlot = await AvailabilitySlot.findById(newSlot._id).lean();
      expect(freshSlot?.bookedCount).toBe(0);

      // Booking date must remain unchanged
      const freshBooking = await Booking.findOne({ bookingId }).lean();
      expect(freshBooking?.scheduledDate).toBe("2030-12-09");
      expect(freshBooking?.rescheduleCount || 0).toBe(0);
    });
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // 4. In-Service Extension Checks Worker Slot Holds (Finding 12)
  // ─────────────────────────────────────────────────────────────────────────────
  describe("In-Service Extension Hold Collision Protection (Finding 12)", () => {
    it("4.1 checkPartnerAvailability detects held worker slot reservations and rejects overrunning extension", async () => {
      const currentBookingId = `ZA-EXT-CURR-${Date.now().toString(36).toUpperCase()}`;
      const heldBookingId = `ZA-EXT-HELD-${Date.now().toString(36).toUpperCase()}`;
      const date = "2030-12-15";

      // Specialist has an active job from 09:00 to 11:00
      await Booking.create(buildBookingPayload(currentBookingId, {
        scheduledDate: date,
        scheduledWindowStart: "09:00",
        scheduledWindowEnd: "11:00",
        status: "IN_PROGRESS",
        assignedPartner: { partnerUid: PTR_UID, fullName: "Integrity Specialist" } as any,
      }));

      // Specialist has a HELD reservation for the next job starting at 11:30
      await WorkerSlotReservation.create({
        reservationId: `RES-HOLD-${heldBookingId}`,
        bookingId: heldBookingId,
        partnerUid: PTR_UID,
        serviceAreaId: SERVICE_AREA_ID,
        date,
        windowStart: "11:30",
        windowEnd: "13:30",
        startMinutes: 690, // 11:30
        endMinutes: 810,   // 13:30
        bufferStartMinutes: 675,
        bufferEndMinutes: 825,
        status: "HELD",
      });

      // Extending current job to 11:15 is allowed (11:15 + 15 min buffer = 11:30)
      const allowed = await checkPartnerAvailability(PTR_UID, currentBookingId, date, "11:15");
      expect(allowed.available).toBe(true);

      // Extending current job to 12:00 overruns the held 11:30 job -> MUST REJECT
      const rejected = await checkPartnerAvailability(PTR_UID, currentBookingId, date, "12:00");
      expect(rejected.available).toBe(false);
      expect(rejected.conflictReason).toContain("scheduled reservation");
    });
  });
});
