/**
 * CDE-006 · A paid booking must keep the worker capacity it was sold with (red on 1e5739c).
 *  1. The worker hold was a fixed 10 min while the booking stays payable for the admin-configured
 *     payment hold (5–30 min): the worker could be re-sold to someone else before the first customer paid.
 *  2. A capture after the hold expired "confirmed" nothing (the failure was discarded): the booking became
 *     CONFIRMED + PAID with no worker reserved, possibly with its window already sold.
 * Money is never refused or auto-refunded here (policy); a lost window is flagged for admin triage.
 */
import "dotenv/config";
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import mongoose from "mongoose";
import { connectMongo } from "../lib/mongodb.js";
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { PartnerProfile } from "../models/Other.js";
import { ServiceArea } from "../models/ServiceArea.js";
import { PlatformSetting } from "../models/PlatformSetting.js";
import { WorkerSchedule, WorkerSlotReservation } from "../models/WorkerSlot.js";
import { claimSlotReservation, sweepExpiredHeldSlots } from "../services/worker-slots.js";
import { invalidateSettingsCache } from "../services/platform-settings.js";
import { settleCapturedPayment } from "../services/payment-settlement.js";

const AREA = "paid-hold-area";
const DATE = "2030-11-27"; // a future Wednesday
const W1 = "ptr-paidhold-1";
const LIVE = { $in: ["HELD", "CONFIRMED"] as ("HELD" | "CONFIRMED")[] };
let seq = 0;

function uniq(prefix: string) {
  seq += 1;
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${seq}`;
}

async function pendingBooking(bookingId: string) {
  await Booking.create({
    bookingId, quoteId: `q-${bookingId}`, customerUid: "usr-paidhold", serviceAreaId: AREA,
    items: [{ serviceId: "cleaning", serviceName: "Cleaning", taskOptionId: "o", taskOptionName: "o", qty: 1, unitPaise: 59900, totalPaise: 59900 }],
    address: { label: "Home", flatOrHouse: "1", locality: "A", city: "C", state: "S", pinCode: "201310", latitude: 28.47, longitude: 77.5 },
    location: { type: "Point", coordinates: [77.5, 28.47] },
    scheduledDate: DATE, scheduledWindowStart: "09:00", scheduledWindowEnd: "11:00", availabilitySlotId: "slot-paidhold",
    subtotalPaise: 59900, serviceFeePaise: 0, totalPaise: 59900, status: "PENDING_PAYMENT", paymentStatus: "PENDING",
  });
  const providerOrderId = uniq("order_paidhold");
  await Payment.create({ bookingId, customerUid: "usr-paidhold", amountPaise: 59900, currency: "INR", status: "ORDER_CREATED", providerOrderId });
  return providerOrderId;
}

async function expireHold(bookingId: string) {
  await WorkerSlotReservation.updateMany({ bookingId, status: "HELD" }, { $set: { heldUntil: new Date(Date.now() - 60_000) } });
  await sweepExpiredHeldSlots();
}

describe("CDE-006 · paid bookings keep their worker capacity", () => {
  beforeAll(async () => {
    await connectMongo();
    expect(mongoose.connection.name).not.toBe("zoassist");
  });
  const clean = async () => {
    const ids = (await Booking.find({ serviceAreaId: AREA }).select("bookingId").lean()).map((b) => b.bookingId);
    await Payment.deleteMany({ bookingId: { $in: ids } });
    await Booking.deleteMany({ serviceAreaId: AREA });
    await PartnerProfile.deleteMany({ uid: /^ptr-paidhold-/ });
    await WorkerSchedule.deleteMany({ partnerUid: /^ptr-paidhold-/ });
    await WorkerSlotReservation.deleteMany({ serviceAreaId: AREA });
    await ServiceArea.deleteMany({ cityId: AREA });
    await PlatformSetting.deleteMany({ key: "checkout.paymentHoldMinutes" });
    invalidateSettingsCache();
  };
  beforeEach(async () => {
    await clean();
    await ServiceArea.create({ cityId: AREA, displayName: "Paid Hold Area", state: "UP", region: "NCR", isActive: true, isPaused: false, boundingBox: { swLat: 28, swLng: 77, neLat: 29, neLng: 78 }, serviceIds: ["cleaning"] });
    await PartnerProfile.create({ uid: W1, fullName: "Paid Hold", phone: "+919800000901", primaryService: "cleaning", verificationStatus: "APPROVED", serviceAreaId: AREA, zones: [AREA] });
  });
  afterAll(clean);

  it("1. a checkout hold lasts at least the admin-configured payment window", async () => {
    await PlatformSetting.create({ key: "checkout.paymentHoldMinutes", value: 30, version: 1 });
    invalidateSettingsCache();
    const before = Date.now();
    const claim = await claimSlotReservation({ bookingId: uniq("ZA-PH"), serviceAreaId: AREA, date: DATE, windowStart: "09:00", durationMinutes: 120 });
    expect(claim.success).toBe(true);
    const heldMs = new Date(claim.reservation.heldUntil).getTime() - before;
    expect(heldMs).toBeGreaterThanOrEqual(30 * 60_000);
  });

  it("2. a capture after the hold expired re-claims the still-free window for the paid booking", async () => {
    const bookingId = uniq("ZA-PH");
    const providerOrderId = await pendingBooking(bookingId);
    const claim = await claimSlotReservation({ bookingId, serviceAreaId: AREA, date: DATE, windowStart: "09:00", windowEnd: "11:00" });
    expect(claim.success).toBe(true);
    await expireHold(bookingId);

    const r = await settleCapturedPayment({ providerOrderId, providerPaymentId: uniq("pay_ph"), source: "webhook", gatewayAmountPaise: 59900, gatewayCurrency: "INR" });
    expect(r.ok).toBe(true);

    const live = await WorkerSlotReservation.find({ bookingId, status: "CONFIRMED" }).lean();
    expect(live).toHaveLength(1);
    expect(live[0]!.partnerUid).toBe(W1);
    expect(live[0]!.windowStart).toBe("09:00");
    const payment = await Payment.findOne({ providerOrderId }).lean();
    expect(payment?.reconciliationNotes ?? "").not.toMatch(/SLOT_LOST/);
  });

  it("3. if the window was sold meanwhile, no double booking: the paid booking is kept and flagged for triage", async () => {
    const bookingId = uniq("ZA-PH");
    const providerOrderId = await pendingBooking(bookingId);
    expect((await claimSlotReservation({ bookingId, serviceAreaId: AREA, date: DATE, windowStart: "09:00", windowEnd: "11:00" })).success).toBe(true);
    await expireHold(bookingId);
    const rival = await claimSlotReservation({ bookingId: uniq("ZA-PH-RIVAL"), serviceAreaId: AREA, date: DATE, windowStart: "09:00", windowEnd: "11:00" });
    expect(rival.success).toBe(true);

    const r = await settleCapturedPayment({ providerOrderId, providerPaymentId: uniq("pay_ph"), source: "webhook", gatewayAmountPaise: 59900, gatewayCurrency: "INR" });
    expect(r.ok).toBe(true); // money captured: never refused here

    const liveForWorker = await WorkerSlotReservation.find({ partnerUid: W1, date: DATE, status: LIVE }).lean();
    expect(liveForWorker.map((x) => x.bookingId)).toEqual([rival.reservation.bookingId]);
    const payment = await Payment.findOne({ providerOrderId }).lean();
    expect(payment?.reconciliationNotes ?? "").toMatch(/SLOT_LOST/);
    expect(payment?.reconciliationNotes ?? "").toContain(bookingId);
  });

  it("4. a booking that never had a worker hold (on-demand area) gets none invented and is not flagged", async () => {
    const bookingId = uniq("ZA-PH");
    const providerOrderId = await pendingBooking(bookingId);
    const r = await settleCapturedPayment({ providerOrderId, providerPaymentId: uniq("pay_ph"), source: "webhook", gatewayAmountPaise: 59900, gatewayCurrency: "INR" });
    expect(r.ok).toBe(true);
    expect(await WorkerSlotReservation.countDocuments({ bookingId })).toBe(0);
    const payment = await Payment.findOne({ providerOrderId }).lean();
    expect(payment?.reconciliationNotes ?? "").not.toMatch(/SLOT_LOST/);
  });

  it("5. an unexpired hold is simply confirmed (unchanged)", async () => {
    const bookingId = uniq("ZA-PH");
    const providerOrderId = await pendingBooking(bookingId);
    const claim = await claimSlotReservation({ bookingId, serviceAreaId: AREA, date: DATE, windowStart: "09:00", windowEnd: "11:00" });
    const r = await settleCapturedPayment({ providerOrderId, providerPaymentId: uniq("pay_ph"), source: "client_verify" });
    expect(r.ok).toBe(true);
    const res = await WorkerSlotReservation.findOne({ reservationId: claim.reservation.reservationId }).lean();
    expect(res?.status).toBe("CONFIRMED");
    expect(await WorkerSlotReservation.countDocuments({ bookingId })).toBe(1);
  });
});
