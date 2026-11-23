import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import { createApp } from "../app.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { connectMongo } from "../lib/mongodb.js";
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { SocietyPass } from "../models/SocietyPass.js";
import { Assignment } from "../models/Assignment.js";
import { PartnerProfile } from "../models/Other.js";
import { Notification } from "../models/Notification.js";
import { createOrUpdateSocietyPass } from "../services/society-pass.js";
import { settleCapturedPayment } from "../services/payment-settlement.js";

const app = createApp();

const CUST_UID = "usr-mkt-lifecycle-fail";
const PTR_UID = "ptr-mkt-lifecycle-fail";
const PTR_PHONE = "+919876500049";

const customerAuth = `Bearer ${signSessionToken({ uid: CUST_UID, role: "CUSTOMER", phone: "+919811100049" } as any)}`;
const partnerAuth = `Bearer ${signSessionToken({ uid: PTR_UID, role: "PARTNER", phone: PTR_PHONE } as any)}`;

function buildBookingPayload(bookingId: string, overrides: Record<string, any> = {}) {
  return {
    bookingId,
    customerUid: CUST_UID,
    serviceAreaId: "greater-noida",
    availabilitySlotId: "slot-fail-test",
    scheduledDate: "2026-11-29",
    scheduledWindowStart: "10:00",
    scheduledWindowEnd: "12:00",
    items: [
      {
        serviceId: "cleaning",
        serviceName: "Home Cleaning",
        taskOptionId: "opt-1",
        taskOptionName: "Standard",
        qty: 1,
        unitPaise: 49900,
        totalPaise: 49900,
      },
    ],
    address: {
      label: "Home",
      flatOrHouse: "Flat 204",
      societyOrBuilding: "Purvanchal Royal City",
      locality: "Chi V",
      city: "Greater Noida",
      state: "UP",
      pinCode: "201310",
      latitude: 28.455,
      longitude: 77.525,
      contactName: "Test Customer",
      contactPhone: "+919811100049",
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

describe("Marketplace Lifecycle Invariants & Concurrency Hardening (TSK-MARKETPLACE-LIFECYCLE-001)", () => {
  beforeAll(async () => {
    await connectMongo();
    await PartnerProfile.findOneAndUpdate(
      { uid: PTR_UID },
      {
        $set: {
          uid: PTR_UID,
          fullName: "Vikas Verma",
          phone: PTR_PHONE,
          verificationStatus: "VERIFIED",
          dutyState: "AVAILABLE",
        },
      },
      { upsert: true },
    );
  });

  afterAll(async () => {
    await Booking.deleteMany({ customerUid: CUST_UID });
    await Payment.deleteMany({ customerUid: CUST_UID });
    await SocietyPass.deleteMany({ customerUid: CUST_UID });
    await Assignment.deleteMany({ partnerUid: PTR_UID });
    await Notification.deleteMany({ recipientUid: CUST_UID });
    await PartnerProfile.deleteMany({ uid: PTR_UID });
  });

  it("1. Atomic cancellation CAS rejects customer cancellation once service is IN_PROGRESS (Tier 4 locked)", async () => {
    const bookingId = `ZA-FAIL-INPROGRESS-${Date.now().toString(36).toUpperCase()}`;

    await Booking.create(
      buildBookingPayload(bookingId, {
        status: "IN_PROGRESS",
        assignedPartner: {
          partnerUid: PTR_UID,
          name: "Vikas Verma",
          phone: PTR_PHONE,
        },
      }),
    );

    // Customer attempts to cancel an in-progress booking
    const res = await request(app)
      .post(`/v1/bookings/${bookingId}/cancel`)
      .set("Authorization", customerAuth);

    expect(res.status).toBe(409);
    expect(res.body.code).toBe("BOOKING_NOT_CANCELLABLE");
    expect(res.body.currentStatus).toBe("IN_PROGRESS");

    // Invariant: Status remained unchanged
    const after = await Booking.findOne({ bookingId }).lean();
    expect(after?.status).toBe("IN_PROGRESS");
  });

  it("2. Concurrent double-cancellation: exactly one succeeds with 200, the second fails with 409", async () => {
    const bookingId = `ZA-FAIL-RACE-${Date.now().toString(36).toUpperCase()}`;

    await Booking.create(
      buildBookingPayload(bookingId, {
        status: "CONFIRMED",
      }),
    );

    // Fire two cancel requests simultaneously
    const [res1, res2] = await Promise.all([
      request(app).post(`/v1/bookings/${bookingId}/cancel`).set("Authorization", customerAuth),
      request(app).post(`/v1/bookings/${bookingId}/cancel`).set("Authorization", customerAuth),
    ]);

    const statuses = [res1.status, res2.status].sort();
    expect(statuses).toEqual([200, 409]);

    const successRes = res1.status === 200 ? res1 : res2;
    const conflictRes = res1.status === 409 ? res1 : res2;

    expect(successRes.body.data.status).toBe("CANCELLED");
    expect(conflictRes.body.code).toBe("BOOKING_NOT_CANCELLABLE");
    expect(conflictRes.body.currentStatus).toBe("CANCELLED");

    const finalBooking = await Booking.findOne({ bookingId }).lean();
    expect(finalBooking?.status).toBe("CANCELLED");
  });

  it("3. Rescheduling is blocked with 409 when specialist has arrived", async () => {
    const bookingId = `ZA-FAIL-RESCHED-${Date.now().toString(36).toUpperCase()}`;

    await Booking.create(
      buildBookingPayload(bookingId, {
        status: "PARTNER_ARRIVED",
        assignedPartner: {
          partnerUid: PTR_UID,
          name: "Vikas Verma",
          phone: PTR_PHONE,
        },
      }),
    );

    const res = await request(app)
      .post(`/v1/bookings/${bookingId}/reschedule`)
      .set("Authorization", customerAuth)
      .send({
        newDate: "2026-11-30",
        newWindowStart: "15:00",
        newWindowEnd: "17:00",
      });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe("PARTNER_ALREADY_ARRIVED");

    // Invariant: Schedule remained untouched
    const after = await Booking.findOne({ bookingId }).lean();
    expect(after?.scheduledDate).toBe("2026-11-29");
  });

  it("4. Rescheduling updates SocietyPass validity window and unassigns specialist cleanly", async () => {
    const bookingId = `ZA-PASS-RESCHED-${Date.now().toString(36).toUpperCase()}`;

    const booking = await Booking.create(
      buildBookingPayload(bookingId, {
        scheduledDate: "2026-11-28",
        scheduledWindowStart: "10:00",
        scheduledWindowEnd: "12:00",
        status: "PARTNER_ASSIGNED",
        assignedPartner: {
          partnerUid: PTR_UID,
          name: "Vikas Verma",
          phone: PTR_PHONE,
        },
      }),
    );

    const pass = await createOrUpdateSocietyPass(booking, {
      partnerUid: PTR_UID,
      name: "Vikas Verma",
      phone: PTR_PHONE,
    });
    expect(pass).not.toBeNull();
    expect(pass?.partnerUid).toBe(PTR_UID);
    expect(new Date(pass!.validFrom).toISOString()).toContain("2026-11-28T10:00:00.000Z");

    // Customer reschedules to Nov 30
    const res = await request(app)
      .post(`/v1/bookings/${bookingId}/reschedule`)
      .set("Authorization", customerAuth)
      .send({
        newDate: "2026-11-30",
        newWindowStart: "14:00",
        newWindowEnd: "16:00",
        reason: "Need later slot",
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.scheduledDate).toBe("2026-11-30");

    // Invariant: SocietyPass validity was synchronized to new schedule and partner cleared
    const syncedPass = await SocietyPass.findOne({ bookingId }).lean();
    expect(syncedPass).not.toBeNull();
    expect(new Date(syncedPass!.validFrom).toISOString()).toContain("2026-11-30T14:00:00.000Z");
    expect(syncedPass?.partnerUid).toBeNull();
    expect(syncedPass?.partnerName).toBeNull();
    expect(syncedPass?.status).toBe("PRE_APPROVED");
  });

  it("5. Gate pass code regeneration rate-limiting rejects rapid requests with HTTP 429", async () => {
    const bookingId = `ZA-PASS-RATELIMIT-${Date.now().toString(36).toUpperCase()}`;

    const booking = await Booking.create(
      buildBookingPayload(bookingId, {
        status: "CONFIRMED",
      }),
    );

    await createOrUpdateSocietyPass(booking);

    // First regeneration: Allowed (200 OK)
    const res1 = await request(app)
      .post(`/v1/bookings/${bookingId}/gate-pass`)
      .set("Authorization", customerAuth)
      .send({ regenerateCode: true });

    expect(res1.status).toBe(200);
    const code1 = res1.body.data.gatePassCode;
    expect(code1).toMatch(/^\d{6}$/);

    // Immediate second regeneration: Rate limited (429)
    const res2 = await request(app)
      .post(`/v1/bookings/${bookingId}/gate-pass`)
      .set("Authorization", customerAuth)
      .send({ regenerateCode: true });

    expect(res2.status).toBe(429);
    expect(res2.body.code).toBe("CODE_REGENERATION_RATE_LIMITED");
    expect(res2.body.retryAfterSeconds).toBeGreaterThan(0);
    expect(res2.body.retryAfterSeconds).toBeLessThanOrEqual(30);

    // Invariant: Gate code was NOT modified by the second rate-limited request
    const currentPass = await SocietyPass.findOne({ bookingId }).lean();
    expect(currentPass?.gatePassCode).toBe(code1);
  });

  it("6. Concurrent payment settlement (client verify vs webhook) settles idempotently without duplicate transitions", async () => {
    const bookingId = `ZA-SETTLE-RACE-${Date.now().toString(36).toUpperCase()}`;
    const providerOrderId = `order_race_${Date.now()}`;
    const providerPaymentId = `pay_race_${Date.now()}`;

    await Booking.create(
      buildBookingPayload(bookingId, {
        status: "PENDING_PAYMENT",
        paymentStatus: "PENDING",
        amountPaidPaise: 0,
        totalPaise: 59900,
        subtotalPaise: 59900,
      }),
    );

    await Payment.create({
      bookingId,
      customerUid: CUST_UID,
      amountPaise: 59900,
      currency: "INR",
      status: "ORDER_CREATED",
      providerOrderId,
    });

    // Fire client verify and webhook settlement simultaneously
    const [resultA, resultB] = await Promise.all([
      settleCapturedPayment({
        providerOrderId,
        providerPaymentId,
        source: "client_verify",
        method: "upi",
      }),
      settleCapturedPayment({
        providerOrderId,
        providerPaymentId,
        source: "webhook",
        gatewayAmountPaise: 59900,
        gatewayCurrency: "INR",
        method: "upi",
      }),
    ]);

    expect(resultA.ok).toBe(true);
    expect(resultB.ok).toBe(true);

    const transitions = [
      resultA.ok && resultA.transitioned,
      resultB.ok && resultB.transitioned,
    ];
    // Exactly one must have transitioned: true, the other transitioned: false
    expect(transitions.filter(Boolean).length).toBe(1);

    const settledBooking = await Booking.findOne({ bookingId }).lean();
    expect(["CONFIRMED", "PARTNER_ASSIGNED"]).toContain(settledBooking?.status);
    expect(settledBooking?.paymentStatus).toBe("PAID");

    const settledPayment = await Payment.findOne({ providerOrderId }).lean();
    expect(settledPayment?.status).toBe("CAPTURED");
    expect(settledPayment?.providerPaymentId).toBe(providerPaymentId);
  });
});
