/**
 * Stage 47 · Subscription/pass integrity: visit restoration on cancellation.
 *
 * Defects reproduced (all on cedcd5a):
 *  1. Cancelling an INSTANT booking that used a pass threw a 500 (availabilitySlotId "instant"
 *     cast to ObjectId) BEFORE the pass restore ran: the visit was lost.
 *  2. A partly covered booking (pass + priority fee → PENDING/PAID) never got its visit back.
 *  3. Restoration was not idempotent and force-set status ACTIVE, reviving EXPIRED passes.
 *  4. An abandoned checkout that redeemed a visit never restored it.
 */
import "dotenv/config";
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { connectMongo } from "../lib/mongodb.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { Booking } from "../models/Booking.js";
import { UserPass } from "../models/VisitPack.js";
import { sweepExpiredPendingBookings } from "../services/partner-assignment.js";
import { restorePassVisitOnce } from "../services/pass-restoration.js";

const app = createApp();
const CUST = "cust-pri-001";
const auth = () => `Bearer ${signSessionToken({ uid: CUST, role: "CUSTOMER", phone: "+919800000601" } as any)}`;
let seq = 0;

async function pass(over: Record<string, unknown> = {}) {
  seq += 1;
  const userPassId = `PASS-PRI-${Date.now().toString(36)}-${seq}`;
  await UserPass.create({
    userPassId, customerUid: CUST, packId: "cleaning-5-pack", packName: "Cleaning 5-Pack", serviceId: "all",
    totalVisits: 5, remainingVisits: 4, pricePaidPaise: 49900, purchasedAt: new Date(),
    validUntil: new Date(Date.now() + 30 * 86400000), status: "ACTIVE", paymentId: `pay_pri_${seq}`,
    history: [{ bookingId: `ZA-PRI-PRIOR-${seq}`, redeemedAt: new Date(), visitsDeducted: 1 }], ...over,
  } as any);
  return userPassId;
}
async function bookingWithRedemption(userPassId: string, over: Record<string, unknown> = {}, redeemed = true) {
  seq += 1;
  const bookingId = `ZA-PRI-${Date.now().toString(36)}-${seq}`;
  await Booking.create({
    bookingId, quoteId: `q-${bookingId}`, customerUid: CUST, serviceAreaId: "greater-noida",
    items: [{ serviceId: "cleaning-regular", serviceName: "Cleaning", taskOptionId: "o", taskOptionName: "o", qty: 1, unitPaise: 14900, totalPaise: 14900 }],
    address: { label: "Home", flatOrHouse: "1", locality: "Alpha", city: "Greater Noida", state: "UP", pinCode: "201310", latitude: 28.47, longitude: 77.5 },
    location: { type: "Point", coordinates: [77.5, 28.47] },
    scheduledDate: "2026-12-01", scheduledWindowStart: "10:00", scheduledWindowEnd: "11:00",
    availabilitySlotId: "instant", isInstant: true, bookingType: "INSTANT",
    subtotalPaise: 14900, discountPaise: 14900, serviceFeePaise: 0, totalPaise: 0,
    status: "CONFIRMED", paymentStatus: "PASS_COVERED", appliedUserPassId: userPassId, isPassRestored: false, ...over,
  } as any);
  if (redeemed) {
    await UserPass.updateOne({ userPassId }, { $push: { history: { bookingId, redeemedAt: new Date(), visitsDeducted: 1 } } });
  }
  return bookingId;
}
const visits = async (userPassId: string) => (await UserPass.findOne({ userPassId }).lean()) as any;

describe("Stage 47 · visit pass restoration integrity", () => {
  beforeAll(async () => {
    await connectMongo();
    expect(mongoose.connection.name).not.toBe("zoassist");
  });
  const clean = async () => {
    await Booking.deleteMany({ customerUid: CUST });
    await UserPass.deleteMany({ customerUid: CUST });
  };
  beforeEach(clean);
  afterAll(clean);

  it("cancelling an instant pass booking succeeds and restores the visit (used to 500 and lose it)", async () => {
    const p = await pass();
    const id = await bookingWithRedemption(p);
    const res = await request(app).post(`/v1/bookings/${id}/cancel`).set("Authorization", auth());
    expect(res.status).toBe(200);
    const after = await visits(p);
    expect(after.remainingVisits).toBe(5);
    expect(after.history.find((h: any) => h.bookingId === id)).toBeUndefined();
    expect((await Booking.findOne({ bookingId: id }).lean() as any).isPassRestored).toBe(true);
  });

  it("a partly covered booking (pass + fee, payment pending) gets its visit back", async () => {
    const p = await pass();
    const id = await bookingWithRedemption(p, { status: "PENDING_PAYMENT", paymentStatus: "PENDING", totalPaise: 9900, serviceFeePaise: 9900 });
    const res = await request(app).post(`/v1/bookings/${id}/cancel`).set("Authorization", auth());
    expect(res.status).toBe(200);
    expect((await visits(p)).remainingVisits).toBe(5);
  });

  it("two concurrent cancellations restore the visit exactly once", async () => {
    const p = await pass();
    const id = await bookingWithRedemption(p);
    await Promise.all([
      request(app).post(`/v1/bookings/${id}/cancel`).set("Authorization", auth()),
      request(app).post(`/v1/bookings/${id}/cancel`).set("Authorization", auth()),
      restorePassVisitOnce(id),
    ]);
    expect((await visits(p)).remainingVisits).toBe(5);
  });

  it("restoring never revives an expired pass; an exhausted but valid pass becomes active again", async () => {
    const expired = await pass({ status: "EXPIRED", remainingVisits: 0, validUntil: new Date(Date.now() - 86400000) });
    const id1 = await bookingWithRedemption(expired);
    expect(await restorePassVisitOnce(id1)).toBe("RESTORED");
    expect((await visits(expired)).status).toBe("EXPIRED");

    const exhausted = await pass({ status: "EXHAUSTED", remainingVisits: 0 });
    const id2 = await bookingWithRedemption(exhausted);
    await restorePassVisitOnce(id2);
    expect(await visits(exhausted)).toMatchObject({ status: "ACTIVE", remainingVisits: 1 });
  });

  it("a booking that never redeemed from the pass restores nothing", async () => {
    const p = await pass();
    const id = await bookingWithRedemption(p, {}, false);
    expect(await restorePassVisitOnce(id)).toBe("NOT_REDEEMED");
    expect((await visits(p)).remainingVisits).toBe(4);
  });

  it("an abandoned checkout that redeemed a visit gets it back when the hold expires", async () => {
    const p = await pass();
    const id = await bookingWithRedemption(p, { status: "PENDING_PAYMENT", paymentStatus: "PENDING", totalPaise: 9900 });
    await Booking.collection.updateOne({ bookingId: id }, { $set: { createdAt: new Date(Date.now() - 60 * 60 * 1000) } });
    await sweepExpiredPendingBookings(60 * 1000);
    expect((await Booking.findOne({ bookingId: id }).lean())?.status).toBe("CANCELLED");
    expect((await visits(p)).remainingVisits).toBe(5);
  });
});
