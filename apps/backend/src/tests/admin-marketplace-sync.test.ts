/**
 * Cross-application synchronization from the admin console's point of view.
 *
 * One canonical booking ID is followed through dispatch, acceptance, travel, arrival, OTP start
 * and completion, earnings and payout, and through cancellation + refund. At every step the admin
 * API, the worker API and the customer API must report the same server state.
 *
 * Fixtures use the SYNCADM- / ptr-syncadm- / usr-syncadm- prefixes and are cleaned per test.
 */
import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { calculatePartnerJobEarnings } from "../routes/partner.js";
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { Assignment } from "../models/Assignment.js";
import { PartnerProfile } from "../models/Other.js";
import { PartnerKyc } from "../models/PartnerKyc.js";
import { PartnerPayout } from "../models/Payout.js";
import { UserProfile } from "../models/UserProfile.js";
import { AuditLog } from "../models/AuditLog.js";

const KEY = "zoassist-syncadm-suite-admin-key-32chars!!";
const ADMIN = { "x-admin-key": KEY };
const CUSTOMER = "usr-syncadm-cust";
const WORKER_A = "ptr-syncadm-a";
const WORKER_B = "ptr-syncadm-b";
const START_OTP = "4821";
const END_OTP = "7314";

const customerAuth = () => `Bearer ${signSessionToken({ uid: CUSTOMER, role: "CUSTOMER", phone: "+919800000301" } as any)}`;
const workerAuth = (uid: string) => `Bearer ${signSessionToken({ uid, role: "PARTNER", phone: "+919800000302" } as any)}`;

async function seedWorker(uid: string, name: string) {
  await PartnerProfile.create({
    uid, fullName: name, phone: "+919800000302", primaryService: "cleaning", verificationStatus: "APPROVED",
    isOnline: true, availabilityStatus: "ONLINE", zones: ["greater-noida"], location: { type: "Point", coordinates: [77.5, 28.47] },
  });
  await PartnerKyc.create({ partnerUid: uid, bankAccount: { maskedAccountNumber: "••••••••4321", ifscCode: "HDFC0001234", accountHolderName: name, bankName: "HDFC", verificationStatus: "VERIFIED" } });
}

async function seedPaidBooking(): Promise<string> {
  const bookingId = `SYNCADM-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4)}`;
  await Booking.create({
    bookingId, quoteId: `q-${bookingId}`, customerUid: CUSTOMER, serviceAreaId: "greater-noida",
    items: [{ serviceId: "cleaning", serviceName: "Deep Cleaning", taskOptionId: "opt", taskOptionName: "2 BHK", qty: 1, unitPaise: 40000, totalPaise: 40000 }],
    address: { label: "Home", flatOrHouse: "Tower C-1204", societyOrBuilding: "Stellar Park", locality: "Sector 62", city: "Greater Noida", state: "UP", pinCode: "201309", latitude: 28.474, longitude: 77.503, contactName: "Sync Customer", contactPhone: "+919800000301", serviceInstructions: "Ring twice" },
    location: { type: "Point", coordinates: [77.503, 28.474] },
    scheduledDate: "2026-11-27", scheduledWindowStart: "10:00", scheduledWindowEnd: "12:00", availabilitySlotId: "slot-syncadm",
    subtotalPaise: 40000, serviceFeePaise: 4900, discountPaise: 0, totalPaise: 44900,
    status: "CONFIRMED", paymentStatus: "PAID", amountPaidPaise: 44900, startOtp: START_OTP, endOtp: END_OTP,
  });
  await Payment.create({ bookingId, customerUid: CUSTOMER, amountPaise: 44900, currency: "INR", status: "CAPTURED", providerOrderId: `order_${bookingId}`, providerPaymentId: `pay_${bookingId}` });
  return bookingId;
}

/** Mirrors autoAssignPartner()'s writes for a single, chosen candidate (avoids touching other test partners). */
async function offerTo(bookingId: string, partnerUid: string, name: string) {
  await Booking.updateOne({ bookingId }, { $set: { status: "PARTNER_ASSIGNED", assignedPartner: { partnerUid, name, phone: "+919800000302", rating: null, verificationStatus: "APPROVED" } } });
  await Assignment.create({ assignmentId: `ASG-${bookingId}-${partnerUid}`, bookingId, partnerUid, status: "OFFERED", offeredAt: new Date(), assignmentExpiresAt: new Date(Date.now() + 45000) });
}

const adminBooking = async (id: string) => (await request(app).get(`/v1/admin/bookings/${id}`).set(ADMIN)).body.data;
const customerBooking = async (id: string) => (await request(app).get(`/v1/bookings/${id}`).set("Authorization", customerAuth())).body.data;
const dispatch = async () => (await request(app).get("/v1/admin/dispatch/overview").set(ADMIN)).body.data;
const workerDash = async (uid: string) => (await request(app).get("/v1/partner/dashboard").set("Authorization", workerAuth(uid))).body.data;

const app = createApp();

describe("Admin ↔ worker ↔ customer synchronization (canonical booking IDs)", () => {
  const originalEnv = { ...process.env };

  beforeAll(async () => {
    process.env["ADMIN_API_KEY"] = KEY;
    process.env["ZOASSIST_TEST_MODE"] = "true";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test", { dbName: process.env["MONGODB_DB_NAME"] || "zoassist_test" });
    }
  });
  afterAll(() => { process.env = { ...originalEnv }; });

  beforeEach(async () => {
    process.env["ADMIN_API_KEY"] = KEY;
    process.env["ZOASSIST_TEST_MODE"] = "true";
    await Booking.deleteMany({ bookingId: /^SYNCADM-/ });
    await Payment.deleteMany({ bookingId: /^SYNCADM-/ });
    await Assignment.deleteMany({ bookingId: /^SYNCADM-/ });
    await PartnerProfile.deleteMany({ uid: /^ptr-syncadm-/ });
    await PartnerKyc.deleteMany({ partnerUid: /^ptr-syncadm-/ });
    await PartnerPayout.deleteMany({ partnerUid: /^ptr-syncadm-/ });
    await AuditLog.deleteMany({ entityId: /^SYNCADM-/ });
    await UserProfile.findOneAndUpdate({ uid: CUSTOMER }, { uid: CUSTOMER, displayName: "Sync Customer", phone: "+919800000301", profileType: "INDIVIDUAL", isPrimaryAccount: true }, { upsert: true });
    await seedWorker(WORKER_A, "Asha Worker");
    await seedWorker(WORKER_B, "Bharat Worker");
  });

  it("follows one booking from offer to payout with every view agreeing", async () => {
    const id = await seedPaidBooking();

    // Paid & confirmed: admin queue, customer app and dossier agree.
    expect((await dispatch()).unassignedBookings.map((b: any) => b.bookingId)).toContain(id);
    expect((await customerBooking(id)).status).toBe("CONFIRMED");

    // Offer: worker A sees it; the admin board lists it as an offer, not as accepted work.
    await offerTo(id, WORKER_A, "Asha Worker");
    expect((await workerDash(WORKER_A)).pendingOffer?.bookingId).toBe(id);
    const d1 = await dispatch();
    expect(d1.pendingOffers.map((o: any) => o.bookingId)).toContain(id);
    expect(d1.unassignedBookings.map((b: any) => b.bookingId)).not.toContain(id);
    expect((await adminBooking(id)).assignment.status).toBe("OFFERED");

    // Competing worker without an offer cannot take it; A accepts once; a second accept fails.
    const bAccept = await request(app).post(`/v1/partner/jobs/${id}/accept`).set("Authorization", workerAuth(WORKER_B));
    expect(bAccept.status).toBeGreaterThanOrEqual(400);
    const aAccept = await request(app).post(`/v1/partner/jobs/${id}/accept`).set("Authorization", workerAuth(WORKER_A));
    expect(aAccept.status).toBe(200);
    const again = await request(app).post(`/v1/partner/jobs/${id}/accept`).set("Authorization", workerAuth(WORKER_A));
    expect(again.status).toBe(409);
    const afterAccept = await adminBooking(id);
    expect(afterAccept.booking.assignedPartner.partnerUid).toBe(WORKER_A);
    expect(afterAccept.assignment.status).toBe("ACCEPTED");
    expect((await customerBooking(id)).assignedPartner.partnerUid).toBe(WORKER_A);
    expect((await dispatch()).pendingOffers.map((o: any) => o.bookingId)).not.toContain(id);

    // En route with GPS: admin and customer see the same timestamped position.
    expect((await request(app).post(`/v1/partner/jobs/${id}/status`).set("Authorization", workerAuth(WORKER_A)).send({ status: "EN_ROUTE" })).status).toBe(200);
    expect((await request(app).post("/v1/partner/location").set("Authorization", workerAuth(WORKER_A)).send({ bookingId: id, latitude: 28.4761, longitude: 77.5042, heading: 90, speed: 6 })).status).toBe(200);
    const enRoute = await adminBooking(id);
    expect(enRoute.booking.status).toBe("PARTNER_EN_ROUTE");
    expect(enRoute.booking.partnerLocation.latitude).toBeCloseTo(28.4761, 4);
    expect(enRoute.booking.partnerLocation.updatedAt).toBeTruthy();
    expect((await customerBooking(id)).status).toBe("PARTNER_EN_ROUTE");
    expect((await dispatch()).activeJobs.find((b: any) => b.bookingId === id)?.status).toBe("PARTNER_EN_ROUTE");

    // Before arrival the worker sees no flat number; after arrival it is revealed.
    const preArrival = await request(app).get(`/v1/partner/jobs/${id}`).set("Authorization", workerAuth(WORKER_A));
    expect(JSON.stringify(preArrival.body)).not.toContain("Tower C-1204");
    expect((await request(app).post(`/v1/partner/jobs/${id}/status`).set("Authorization", workerAuth(WORKER_A)).send({ status: "ARRIVED" })).status).toBe(200);
    expect((await adminBooking(id)).booking.status).toBe("PARTNER_ARRIVED");
    expect((await customerBooking(id)).status).toBe("PARTNER_ARRIVED");

    // Start and completion require the customer's OTPs; a wrong OTP changes nothing.
    const wrong = await request(app).post(`/v1/partner/jobs/${id}/verify-otp`).set("Authorization", workerAuth(WORKER_A)).send({ type: "START", otp: "0000" });
    expect(wrong.status).toBeGreaterThanOrEqual(400);
    expect((await adminBooking(id)).booking.status).toBe("PARTNER_ARRIVED");
    expect((await request(app).post(`/v1/partner/jobs/${id}/status`).set("Authorization", workerAuth(WORKER_A)).send({ status: "COMPLETED" })).status).toBe(400);
    expect((await request(app).post(`/v1/partner/jobs/${id}/verify-otp`).set("Authorization", workerAuth(WORKER_A)).send({ type: "START", otp: START_OTP })).status).toBe(200);
    expect((await adminBooking(id)).booking.status).toBe("IN_PROGRESS");
    expect((await request(app).post(`/v1/partner/jobs/${id}/verify-otp`).set("Authorization", workerAuth(WORKER_A)).send({ type: "END", otp: END_OTP })).status).toBe(200);

    const done = await adminBooking(id);
    expect(done.booking.status).toBe("COMPLETED");
    expect((await customerBooking(id)).status).toBe("COMPLETED");
    expect((await dispatch()).activeJobs.map((b: any) => b.bookingId)).not.toContain(id);
    expect(done.allowedActions.statusTransitions).toEqual([]);

    // Money: worker app earnings == admin payout for the same job.
    const expected = calculatePartnerJobEarnings(await Booking.findOne({ bookingId: id }).lean());
    const earnings = (await request(app).get("/v1/partner/earnings").set("Authorization", workerAuth(WORKER_A))).body.data;
    expect(earnings.totalEarningsPaise).toBe(expected.netEarningsPaise);
    const gen = await request(app).post("/v1/admin/payouts/generate").set(ADMIN);
    expect(gen.status).toBeLessThan(300);
    const payout = await PartnerPayout.findOne({ partnerUid: WORKER_A }).lean();
    expect(payout!.bookingIds).toEqual([id]);
    expect(payout!.netPayoutPaise).toBe(earnings.totalEarningsPaise);
  });

  it("an admin cancellation removes the job from the worker, the customer and the live board", async () => {
    const id = await seedPaidBooking();
    await offerTo(id, WORKER_A, "Asha Worker");
    expect((await request(app).post(`/v1/partner/jobs/${id}/accept`).set("Authorization", workerAuth(WORKER_A))).status).toBe(200);
    expect((await request(app).post(`/v1/partner/jobs/${id}/status`).set("Authorization", workerAuth(WORKER_A)).send({ status: "EN_ROUTE" })).status).toBe(200);
    expect((await workerDash(WORKER_A)).activeJob?.bookingId).toBe(id);

    const cancel = await request(app).post(`/v1/admin/bookings/${id}/status`).set(ADMIN).send({ status: "CANCELLED", note: "Customer called to cancel" });
    expect(cancel.status).toBe(200);

    expect((await customerBooking(id)).status).toBe("CANCELLED");
    expect((await workerDash(WORKER_A)).activeJob?.bookingId ?? null).not.toBe(id);
    expect((await dispatch()).activeJobs.map((b: any) => b.bookingId)).not.toContain(id);
    const asg = await Assignment.findOne({ bookingId: id, partnerUid: WORKER_A }).lean();
    expect(asg!.status).toBe("CANCELLED");
    // The worker can no longer advance it.
    expect((await request(app).post(`/v1/partner/jobs/${id}/status`).set("Authorization", workerAuth(WORKER_A)).send({ status: "ARRIVED" })).status).toBe(404);

    // Cancelling does not refund by itself; the refund is a separate, explicit action that all views then agree on.
    const dossier = await adminBooking(id);
    expect(dossier.payment.status).toBe("CAPTURED");
    expect(dossier.allowedActions.canRefund).toBe(true);
    const refund = await request(app).post(`/v1/admin/payments/${id}/refund`).set(ADMIN).send({ reason: "Cancelled before service" });
    expect(refund.status).toBe(200);
    expect(refund.body.data.simulated).toBe(true);
    const cust = await customerBooking(id);
    expect(cust.paymentStatus).toBe("REFUNDED");
    const pay = await Payment.findOne({ bookingId: id }).lean();
    expect(pay!.status).toBe("REFUNDED");
    expect((await adminBooking(id)).allowedActions.canRefund).toBe(false);
  });

  it("an expired offer cannot be accepted and leaves the booking for re-dispatch", async () => {
    const id = await seedPaidBooking();
    await offerTo(id, WORKER_A, "Asha Worker");
    await Assignment.updateOne({ bookingId: id, partnerUid: WORKER_A }, { $set: { assignmentExpiresAt: new Date(Date.now() - 1000) } });
    const res = await request(app).post(`/v1/partner/jobs/${id}/accept`).set("Authorization", workerAuth(WORKER_A));
    expect(res.status).toBe(410);
    expect((await adminBooking(id)).assignment.status).toBe("OFFERED");
    expect((await Overview()).staleOfferCount).toBeGreaterThanOrEqual(1);
  });

  // KNOWN DEFECT (handoff, routes/partner.ts — not in this ownership transfer): acceptance updates the
  // booking without a status guard. If a cancellation lands between the booking update and the
  // assignment update, a late acceptance revives the cancelled booking. `it.fails` pins the current
  // behaviour; it turns red when the accept handler is fixed, and should then become a normal `it`.
  it.fails("a late acceptance must not revive a cancelled booking (KNOWN DEFECT — handoff)", async () => {
    const id = await seedPaidBooking();
    await offerTo(id, WORKER_A, "Asha Worker");
    await Booking.updateOne({ bookingId: id }, { $set: { status: "CANCELLED" } }); // cancellation committed, offer not yet closed
    await request(app).post(`/v1/partner/jobs/${id}/accept`).set("Authorization", workerAuth(WORKER_A));
    expect((await Booking.findOne({ bookingId: id }).lean())!.status).toBe("CANCELLED");
  });
});

async function Overview() {
  return (await request(app).get("/v1/admin/overview").set(ADMIN)).body.data;
}
