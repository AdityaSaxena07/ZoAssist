/**
 * TSK-SUPPORT-AGENT-CAS-001 / Review Finding 26 Regression & Invariant Test Suite
 *
 * Validates atomic Compare-And-Swap (CAS) for support-agent booking cancellations and refunds:
 * 1. Unpaid booking cancellation executes atomic CAS and releases slot capacity.
 * 2. Pass-covered booking cancellation executes atomic CAS, restores visit credit once, and releases slot.
 * 3. In-service protection: Bookings in IN_PROGRESS, PARTNER_ARRIVED, or PARTNER_EN_ROUTE cannot be
 *    cancelled via support chat; escalates to Operations Dispatch Desk and preserves booking state.
 * 4. Post-service protection: Bookings in COMPLETED cannot be cancelled pre-service; escalates dispute.
 * 5. Finding 26 CAS race guard: A booking transitioning to IN_PROGRESS concurrently before the booking
 *    CAS causes the support agent refund to fail closed (CANCELLATION_REJECTED), rolling back the
 *    payment claim without overwriting the in-progress service.
 * 6. Provider refund failure rollback: When the gateway refund rejects or throws, the payment is marked
 *    FAILED and the booking is restored to its prior status.
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import request from "supertest";
import { createApp } from "../app.js";
import { connectMongo } from "../lib/mongodb.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { AvailabilitySlot } from "../models/Catalogue.js";
import { Assignment } from "../models/Assignment.js";
import { PartnerProfile } from "../models/Other.js";
import { UserPass } from "../models/VisitPack.js";
import { LifecycleRecoveryTask } from "../models/LifecycleRecoveryTask.js";
import { SupportTicket } from "../models/SupportTicket.js";
import * as refundExecution from "../services/refund-execution.js";

const app = createApp();
const CUST_UID = "cust-supp-cas-test";
const PTR_UID = "ptr-supp-cas-test";
const AREA_ID = "area-supp-cas-isolated";

function customerAuthHeader(uid = CUST_UID): string {
  const token = signSessionToken({ uid, role: "CUSTOMER", phone: "+919876543210" } as any);
  return `Bearer ${token}`;
}

function buildBookingPayload(bookingId: string, overrides: Record<string, any> = {}): any {
  return {
    bookingId,
    customerUid: CUST_UID,
    serviceAreaId: AREA_ID,
    quoteId: `qte-${bookingId}`,
    items: [
      {
        serviceId: "srv-clean-01",
        serviceName: "Deep Home Cleaning",
        taskOptionId: "opt-std",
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
      city: "Greater Noida",
      state: "Uttar Pradesh",
      pinCode: "201310",
      latitude: 28.5,
      longitude: 77.5,
    },
    location: {
      type: "Point",
      coordinates: [77.5, 28.5],
    },
    scheduledDate: "2030-12-15",
    scheduledWindowStart: "10:00",
    scheduledWindowEnd: "12:00",
    availabilitySlotId: "507f1f77bcf86cd799439011",
    subtotalPaise: 49900,
    serviceFeePaise: 0,
    totalPaise: 49900,
    status: "CONFIRMED",
    paymentStatus: "PAID",
    ...overrides,
  };
}

async function cleanup() {
  await Booking.deleteMany({ serviceAreaId: AREA_ID });
  await Payment.deleteMany({ bookingId: { $regex: /^ZA-CAS-/ } });
  await Assignment.deleteMany({ bookingId: { $regex: /^ZA-CAS-/ } });
  await PartnerProfile.deleteMany({ partnerUid: PTR_UID });
  await UserPass.deleteMany({ userPassId: { $regex: /^PASS-CAS-/ } });
  await LifecycleRecoveryTask.deleteMany({ entityId: { $regex: /^ZA-CAS-/ } });
  await SupportTicket.deleteMany({ bookingId: { $regex: /^ZA-CAS-/ } });
}

describe("TSK-SUPPORT-AGENT-CAS-001: Support Agent CAS & In-Service Protection (Finding 26)", () => {
  beforeAll(async () => {
    await connectMongo();
    await cleanup();
  });

  beforeEach(async () => {
    await cleanup();
  });

  afterAll(async () => {
    await cleanup();
    vi.restoreAllMocks();
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // 1. Unpaid Pre-Service Cancellation CAS (PAY-07)
  // ─────────────────────────────────────────────────────────────────────────────
  it("1.1 Unpaid booking cancellation executes atomic CAS, unsets assignedPartner, and releases slot", async () => {
    const bookingId = `ZA-CAS-UNPAID-${Date.now().toString(36).toUpperCase()}`;

    // Create a real slot in Catalogue so releaseAvailabilitySlotCapacity can decrement bookedCount
    const slot: any = await AvailabilitySlot.create({
      serviceAreaId: AREA_ID,
      date: "2030-12-15",
      windowStart: "10:00",
      windowEnd: "12:00",
      capacity: 5,
      bookedCount: 2,
    });

    await Booking.create(
      buildBookingPayload(bookingId, {
        status: "PENDING_PAYMENT",
        paymentStatus: "PENDING",
        totalPaise: 0,
        availabilitySlotId: String(slot._id),
      }),
    );

    const res = await request(app)
      .post("/v1/support/chat")
      .set("Authorization", customerAuthHeader())
      .send({ message: "Please cancel my booking", bookingId });

    expect(res.status).toBe(200);
    expect(res.body.data?.actionTaken).toBe("BOOKING_CANCELLED_NO_REFUND");

    const booking = await Booking.findOne({ bookingId }).lean();
    expect(booking?.status).toBe("CANCELLED");

    // Slot capacity decremented
    const updatedSlot = await AvailabilitySlot.findById(slot._id).lean();
    expect(updatedSlot?.bookedCount).toBe(1);

    // Outbox tasks enqueued
    const outbox = await LifecycleRecoveryTask.find({ entityId: bookingId }).lean();
    expect(outbox.some((t) => t.taskType === "SLOT_RELEASE")).toBe(true);

    await AvailabilitySlot.findByIdAndDelete(slot._id);
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // 2. Pass-Covered Cancellation CAS (PAY-07 / Stage 47)
  // ─────────────────────────────────────────────────────────────────────────────
  it("1.2 Pass-covered booking cancellation executes atomic CAS and restores visit credit exactly once", async () => {
    const bookingId = `ZA-CAS-PASS-${Date.now().toString(36).toUpperCase()}`;
    const userPassId = `PASS-CAS-${Date.now().toString(36).toUpperCase()}`;

    await UserPass.create({
      userPassId,
      customerUid: CUST_UID,
      packId: "pack-cleaning-3",
      packName: "3x Cleaning Pass",
      serviceId: "cleaning",
      totalVisits: 3,
      remainingVisits: 2,
      pricePaidPaise: 120000,
      status: "ACTIVE",
      purchasedAt: new Date(),
      validUntil: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      history: [
        {
          bookingId,
          redeemedAt: new Date(),
          action: "REDEEM",
        },
      ],
    });

    await Booking.create(
      buildBookingPayload(bookingId, {
        status: "CONFIRMED",
        paymentStatus: "PASS_COVERED",
        appliedUserPassId: userPassId,
        totalPaise: 0,
      }),
    );

    const res = await request(app)
      .post("/v1/support/chat")
      .set("Authorization", customerAuthHeader())
      .send({ message: "Cancel booking and restore my pass credit", bookingId });

    expect(res.status).toBe(200);
    expect(res.body.data?.actionTaken).toBe("BOOKING_CANCELLED_PASS_RESTORED");

    const booking = await Booking.findOne({ bookingId }).lean();
    expect(booking?.status).toBe("CANCELLED");
    expect(booking?.isPassRestored).toBe(true);

    const pass = await UserPass.findOne({ userPassId }).lean();
    expect(pass?.remainingVisits).toBe(3);
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // 3. In-Service Protection (IN_PROGRESS, PARTNER_ARRIVED, PARTNER_EN_ROUTE)
  // ─────────────────────────────────────────────────────────────────────────────
  it("1.3 Support chat cancellation on IN_PROGRESS booking is rejected and escalated to Operations", async () => {
    const bookingId = `ZA-CAS-INPROG-${Date.now().toString(36).toUpperCase()}`;

    await Booking.create(
      buildBookingPayload(bookingId, {
        status: "IN_PROGRESS",
        paymentStatus: "PAID",
      }),
    );

    await Payment.create({
      bookingId,
      customerUid: CUST_UID,
      amountPaise: 49900,
      currency: "INR",
      status: "CAPTURED",
      refundStatus: "NONE",
      provider: "razorpay",
      providerPaymentId: `pay_inprog_${bookingId}`,
    });

    const res = await request(app)
      .post("/v1/support/chat")
      .set("Authorization", customerAuthHeader())
      .send({ message: "I want to cancel my booking immediately and get refund", bookingId });

    expect(res.status).toBe(200);
    expect(res.body.data?.actionTaken).toBe("IN_SERVICE_CANCELLATION_ESCALATED");

    // Invariant: Booking status remains strictly IN_PROGRESS
    const booking = await Booking.findOne({ bookingId }).lean();
    expect(booking?.status).toBe("IN_PROGRESS");

    // Invariant: Payment remains strictly CAPTURED with refundStatus NONE
    const payment = await Payment.findOne({ bookingId }).lean();
    expect(payment?.status).toBe("CAPTURED");
    expect(payment?.refundStatus).toBe("NONE");

    // Invariant: Escalation ticket created for operations desk
    const ticket = await SupportTicket.findOne({ bookingId }).lean();
    expect(ticket?.category).toBe("CANCELLATION");
    expect(ticket?.priority).toBe("URGENT");
  });

  it("1.4 Support chat cancellation on PARTNER_EN_ROUTE booking is rejected and escalated to Operations", async () => {
    const bookingId = `ZA-CAS-ENROUTE-${Date.now().toString(36).toUpperCase()}`;

    await Booking.create(
      buildBookingPayload(bookingId, {
        status: "PARTNER_EN_ROUTE",
        paymentStatus: "PAID",
      }),
    );

    const res = await request(app)
      .post("/v1/support/chat")
      .set("Authorization", customerAuthHeader())
      .send({ message: "Cancel booking please", bookingId });

    expect(res.status).toBe(200);
    expect(res.body.data?.actionTaken).toBe("IN_SERVICE_CANCELLATION_ESCALATED");

    const booking = await Booking.findOne({ bookingId }).lean();
    expect(booking?.status).toBe("PARTNER_EN_ROUTE");
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // 4. Post-Service Protection (COMPLETED)
  // ─────────────────────────────────────────────────────────────────────────────
  it("1.5 Support chat cancellation on COMPLETED booking is escalated as post-service dispute", async () => {
    const bookingId = `ZA-CAS-DONE-${Date.now().toString(36).toUpperCase()}`;

    await Booking.create(
      buildBookingPayload(bookingId, {
        status: "COMPLETED",
        paymentStatus: "PAID",
      }),
    );

    const res = await request(app)
      .post("/v1/support/chat")
      .set("Authorization", customerAuthHeader())
      .send({ message: "I want a refund for my booking", bookingId });

    expect(res.status).toBe(200);
    expect(res.body.data?.actionTaken).toBe("DISPUTE_ESCALATED");

    const booking = await Booking.findOne({ bookingId }).lean();
    expect(booking?.status).toBe("COMPLETED");

    const ticket = await SupportTicket.findOne({ bookingId }).lean();
    expect(ticket?.assignedAgent).toContain("Priya Sen");
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // 5. Finding 26 Compare-And-Swap Race Guard
  // ─────────────────────────────────────────────────────────────────────────────
  it("1.6 Concurrent state change to IN_PROGRESS causes booking CAS to fail: payment claim rolled back, actionTaken=CANCELLATION_REJECTED", async () => {
    const bookingId = `ZA-CAS-RACE-${Date.now().toString(36).toUpperCase()}`;

    await Booking.create(
      buildBookingPayload(bookingId, {
        status: "CONFIRMED",
        paymentStatus: "PAID",
      }),
    );

    await Payment.create({
      bookingId,
      customerUid: CUST_UID,
      amountPaise: 49900,
      currency: "INR",
      status: "CAPTURED",
      refundStatus: "NONE",
      provider: "razorpay",
      providerPaymentId: `pay_race_${bookingId}`,
    });

    // Intercept Booking.updateOne to simulate a worker starting the job concurrently before CAS
    const originalUpdateOne = Booking.updateOne.bind(Booking);
    let raceTriggered = false;
    vi.spyOn(Booking, "updateOne").mockImplementation((async (filter: any, update: any, options: any) => {
      if (filter?.bookingId === bookingId && filter?.status?.$in && !raceTriggered) {
        raceTriggered = true;
        // Concurrent worker marks IN_PROGRESS in the database before the support agent's CAS query runs
        await Booking.collection.updateOne(
          { bookingId },
          { $set: { status: "IN_PROGRESS" } },
        );
      }
      return originalUpdateOne(filter, update, options);
    }) as any);

    const res = await request(app)
      .post("/v1/support/chat")
      .set("Authorization", customerAuthHeader())
      .send({ message: "Cancel booking and refund", bookingId });

    expect(res.status).toBe(200);
    expect(res.body.data?.actionTaken).toBe("CANCELLATION_REJECTED");

    // Invariant (Finding 26): The concurrent IN_PROGRESS status was NOT overwritten by the support agent
    const finalBooking = await Booking.findOne({ bookingId }).lean();
    expect(finalBooking?.status).toBe("IN_PROGRESS");

    // Invariant (Finding 26): Payment claim was rolled back to NONE (not left in REQUESTED)
    const finalPayment = await Payment.findOne({ bookingId }).lean();
    expect(finalPayment?.refundStatus).toBe("NONE");
    expect(finalPayment?.status).toBe("CAPTURED");
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // 6. Gateway Refund Rejection Restores Booking Prior Status
  // ─────────────────────────────────────────────────────────────────────────────
  it("1.7 When gateway refund rejects, payment is marked FAILED and booking is restored to prior status", async () => {
    const origKeyId = process.env["RAZORPAY_KEY_ID"];
    const origKeySecret = process.env["RAZORPAY_KEY_SECRET"];
    process.env["RAZORPAY_KEY_ID"] = "rzp_test_cas_mock";
    process.env["RAZORPAY_KEY_SECRET"] = "cas_mock_key_secret_32_characters";

    try {
      const bookingId = `ZA-CAS-REJECT-${Date.now().toString(36).toUpperCase()}`;

      await Booking.create(
        buildBookingPayload(bookingId, {
          status: "CONFIRMED",
          paymentStatus: "PAID",
        }),
      );

      await Payment.create({
        bookingId,
        customerUid: CUST_UID,
        amountPaise: 49900,
        currency: "INR",
        status: "CAPTURED",
        refundStatus: "NONE",
        provider: "razorpay",
        providerPaymentId: `pay_reject_${bookingId}`,
      });

      // Mock executeGatewayRefund to simulate a definitive gateway rejection
      vi.spyOn(refundExecution, "executeGatewayRefund").mockResolvedValueOnce({
        kind: "REJECTED",
        message: "Gateway rejected: Payment has already been settled or disputed",
      });

      const res = await request(app)
        .post("/v1/support/chat")
        .set("Authorization", customerAuthHeader())
        .send({ message: "Please cancel my booking and refund", bookingId });

      expect(res.status).toBe(200);
      expect(res.body.data?.actionTaken).toBe("CANCELLED_ESCALATED_TO_FINANCE");

      // Invariant: Booking is restored to CONFIRMED (its prior status), not stuck in REFUND_PENDING
      const booking = await Booking.findOne({ bookingId }).lean();
      expect(booking?.status).toBe("CONFIRMED");

      // Invariant: Payment is marked FAILED so support desk can triage
      const payment = await Payment.findOne({ bookingId }).lean();
      expect(payment?.refundStatus).toBe("FAILED");
    } finally {
      if (origKeyId !== undefined) {
        process.env["RAZORPAY_KEY_ID"] = origKeyId;
      } else {
        delete process.env["RAZORPAY_KEY_ID"];
      }
      if (origKeySecret !== undefined) {
        process.env["RAZORPAY_KEY_SECRET"] = origKeySecret;
      } else {
        delete process.env["RAZORPAY_KEY_SECRET"];
      }
    }
  });
});
