/**
 * TSK-ASSIGNMENT-FAILED-REFUND-CAPACITY-001 (Finding 15)
 *
 * Validates:
 *  - Refunding an ASSIGNMENT_FAILED booking via POST /v1/payments/:bookingId/refund
 *    releases the catalogue seat (AvailabilitySlot.bookedCount) and releases
 *    the worker slot reservation (WorkerSlotReservation.status -> RELEASED).
 *  - Receiving an asynchronous payment.refund.processed webhook for an ASSIGNMENT_FAILED
 *    booking also releases both catalogue seat and worker slot reservation.
 */
import "dotenv/config";
import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createHmac, randomBytes } from "node:crypto";
import { createApp } from "../app.js";
import { connectMongo } from "../lib/mongodb.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { AvailabilitySlot } from "../models/Catalogue.js";
import { WorkerSlotReservation } from "../models/WorkerSlot.js";
import { RAZORPAY_WEBHOOK_EVENT } from "../lib/razorpay.js";

const app = createApp();
const CUST = "cust-afr-001";
const WEBHOOK_SECRET = "test_webhook_secret_afr_32chars!";
const auth = `Bearer ${signSessionToken({ uid: CUST, role: "CUSTOMER", phone: "+919800000888" } as any)}`;
let seq = 0;

let provider: Map<string, any[]> = new Map();
const originalFetch = globalThis.fetch;
const originalEnv = { ...process.env };

function installFakeGateway() {
  process.env["RAZORPAY_KEY_ID"] = "rzp_test_afr_key";
  process.env["RAZORPAY_KEY_SECRET"] = "test_razorpay_secret_afr_32chars!";
  process.env["RAZORPAY_WEBHOOK_SECRET"] = WEBHOOK_SECRET;

  globalThis.fetch = (async (input: any, init: any = {}) => {
    const url = String(input);
    const m = url.match(/\/v1\/payments\/([^/]+)\/(refund|refunds)$/);
    if (!m) return originalFetch(input, init);
    const pid = m[1]!;
    const list = provider.get(pid) ?? [];
    if (m[2] === "refunds" && (init.method ?? "GET") === "GET") {
      return new Response(JSON.stringify({ entity: "collection", count: list.length, items: list }), { status: 200 });
    }
    const body = JSON.parse(init.body || "{}");
    const refund = {
      id: `rfnd_${pid}_${list.length + 1}`,
      payment_id: pid,
      amount: body.amount,
      currency: "INR",
      status: "processed",
    };
    provider.set(pid, [...list, refund]);
    return new Response(JSON.stringify(refund), { status: 200 });
  }) as any;
}

function signWebhook(rawBody: string, secret = WEBHOOK_SECRET): string {
  return createHmac("sha256", secret).update(rawBody).digest("hex");
}

describe("TSK-ASSIGNMENT-FAILED-REFUND-CAPACITY-001 (Finding 15)", () => {
  beforeAll(async () => {
    await connectMongo();
    installFakeGateway();
  });

  afterAll(async () => {
    globalThis.fetch = originalFetch;
    process.env = originalEnv;
  });

  beforeEach(async () => {
    seq += 1;
    provider.clear();
  });

  it("releases catalogue seat and worker slot reservation on synchronous customer refund for ASSIGNMENT_FAILED booking", async () => {
    const runTag = `${Date.now()}_${randomBytes(3).toString("hex")}`;
    const bookingId = `ZA-AFR-${runTag}-SYNC`;
    const pid = `pay_afr_${runTag}_sync`;
    const orderId = `order_${runTag}_sync`;

    // 1. Create Catalogue slot with capacity 5 and bookedCount 1
    const slot = await AvailabilitySlot.create({
      serviceAreaId: "greater-noida",
      date: "2030-11-20",
      windowStart: "10:00",
      windowEnd: "12:00",
      capacity: 5,
      bookedCount: 1,
      isActive: true,
    });

    // 2. Create held WorkerSlotReservation
    const reservation: any = await WorkerSlotReservation.create({
      reservationId: `res-${Date.now()}-${randomBytes(4).toString("hex")}`,
      bookingId,
      partnerUid: "partner-afr-1",
      date: "2030-11-20",
      windowStart: "10:00",
      windowEnd: "12:00",
      startMinutes: 600,
      endMinutes: 720,
      bufferStartMinutes: 585,
      bufferEndMinutes: 735,
      status: "CONFIRMED",
      serviceAreaId: "greater-noida",
      heldUntil: new Date(Date.now() + 86400000),
    });

    // 3. Create ASSIGNMENT_FAILED Booking
    await Booking.create({
      bookingId,
      quoteId: `q-${bookingId}`,
      customerUid: CUST,
      serviceAreaId: "greater-noida",
      items: [{ serviceId: "cleaning", serviceName: "Cleaning", taskOptionId: "o", taskOptionName: "o", qty: 1, unitPaise: 49900, totalPaise: 49900 }],
      address: { label: "Home", flatOrHouse: "101", locality: "Alpha 1", city: "Greater Noida", state: "UP", pinCode: "201310", latitude: 28.5, longitude: 77.4 },
      location: { type: "Point", coordinates: [77.4, 28.5] },
      status: "ASSIGNMENT_FAILED",
      paymentStatus: "PAID",
      scheduledDate: "2030-11-20",
      scheduledWindowStart: "10:00",
      scheduledWindowEnd: "12:00",
      subtotalPaise: 49900,
      serviceFeePaise: 0,
      totalPaise: 49900,
      availabilitySlotId: String(slot._id),
    });

    // 4. Create captured Payment
    await Payment.create({
      bookingId,
      customerUid: CUST,
      providerOrderId: orderId,
      providerPaymentId: pid,
      gatewayPaymentId: pid,
      amountPaise: 49900,
      currency: "INR",
      status: "CAPTURED",
      refundStatus: "NONE",
      eventIds: [],
    });

    // Act: Request refund
    const res = await request(app)
      .post(`/v1/payments/${bookingId}/refund`)
      .set("Authorization", auth);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.refundStatus).toBe("COMPLETED");

    // Assert: Catalogue slot bookedCount decremented from 1 to 0
    const updatedSlot = await AvailabilitySlot.findById(slot._id);
    expect(updatedSlot?.bookedCount).toBe(0);

    // Assert: WorkerSlotReservation released
    const updatedReservation = await WorkerSlotReservation.findById(reservation._id);
    expect(updatedReservation?.status).toBe("RELEASED");
    expect(updatedReservation?.releaseReason).toBe("BOOKING_REFUNDED");
  });

  it("releases catalogue seat and worker slot reservation on asynchronous payment.refund.processed webhook for ASSIGNMENT_FAILED booking", async () => {
    const runTag = `${Date.now()}_${randomBytes(3).toString("hex")}`;
    const bookingId = `ZA-AFR-${runTag}-WH`;
    const pid = `pay_afr_${runTag}_wh`;
    const orderId = `order_${runTag}_wh`;
    const refundId = `rfnd_afr_${runTag}_wh`;

    // 1. Create Catalogue slot with capacity 5 and bookedCount 1
    const slot = await AvailabilitySlot.create({
      serviceAreaId: "greater-noida",
      date: "2030-11-21",
      windowStart: "14:00",
      windowEnd: "16:00",
      capacity: 5,
      bookedCount: 1,
      isActive: true,
    });

    // 2. Create held WorkerSlotReservation
    const reservation: any = await WorkerSlotReservation.create({
      reservationId: `res-${Date.now()}-${randomBytes(4).toString("hex")}`,
      bookingId,
      partnerUid: "partner-afr-2",
      date: "2030-11-21",
      windowStart: "14:00",
      windowEnd: "16:00",
      startMinutes: 840,
      endMinutes: 960,
      bufferStartMinutes: 825,
      bufferEndMinutes: 975,
      status: "CONFIRMED",
      serviceAreaId: "greater-noida",
      heldUntil: new Date(Date.now() + 86400000),
    });

    // 3. Create ASSIGNMENT_FAILED Booking
    await Booking.create({
      bookingId,
      quoteId: `q-${bookingId}`,
      customerUid: CUST,
      serviceAreaId: "greater-noida",
      items: [{ serviceId: "cleaning", serviceName: "Cleaning", taskOptionId: "o", taskOptionName: "o", qty: 1, unitPaise: 79900, totalPaise: 79900 }],
      address: { label: "Home", flatOrHouse: "202", locality: "Beta 1", city: "Greater Noida", state: "UP", pinCode: "201310", latitude: 28.5, longitude: 77.4 },
      location: { type: "Point", coordinates: [77.4, 28.5] },
      status: "ASSIGNMENT_FAILED",
      paymentStatus: "PAID",
      scheduledDate: "2030-11-21",
      scheduledWindowStart: "14:00",
      scheduledWindowEnd: "16:00",
      subtotalPaise: 79900,
      serviceFeePaise: 0,
      totalPaise: 79900,
      availabilitySlotId: String(slot._id),
    });

    // 4. Create captured Payment
    await Payment.create({
      bookingId,
      customerUid: CUST,
      providerOrderId: orderId,
      providerPaymentId: pid,
      gatewayPaymentId: pid,
      amountPaise: 79900,
      currency: "INR",
      status: "CAPTURED",
      refundStatus: "NONE",
      eventIds: [],
    });

    // Act: Deliver payment.refund.processed webhook
    const payload = JSON.stringify({
      event: RAZORPAY_WEBHOOK_EVENT.REFUND_PROCESSED,
      payload: {
        payment: { entity: { id: pid, order_id: orderId, amount: 79900 } },
        refund: { entity: { id: refundId, payment_id: pid, amount: 79900, status: "processed" } },
      },
    });

    const res = await request(app)
      .post("/v1/payments/webhook")
      .set("x-razorpay-signature", signWebhook(payload))
      .set("Content-Type", "application/json")
      .send(payload);

    expect(res.status).toBe(200);
    expect(res.body.received).toBe(true);

    // Assert: Catalogue slot bookedCount decremented from 1 to 0
    const updatedSlot = await AvailabilitySlot.findById(slot._id);
    expect(updatedSlot?.bookedCount).toBe(0);

    // Assert: WorkerSlotReservation released
    const updatedReservation = await WorkerSlotReservation.findById(reservation._id);
    expect(updatedReservation?.status).toBe("RELEASED");
    expect(updatedReservation?.releaseReason).toBe("BOOKING_REFUNDED");
  });
});
