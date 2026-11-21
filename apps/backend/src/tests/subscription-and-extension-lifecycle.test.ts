import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { connectMongo } from "../lib/mongodb.js";
import { Booking } from "../models/Booking.js";
import { Assignment } from "../models/Assignment.js";
import { PartnerProfile } from "../models/Other.js";
import { AuditLog } from "../models/AuditLog.js";
import { ServicePlan, Subscription, ScheduledVisit } from "../models/Subscription.js";
import { istDateKeyForVisits } from "../services/subscription-lifecycle.js";

/**
 * TSK-SUBSCRIPTION-EXTENSION-LIFECYCLE-001 (Stage 50)
 * Subscription cancel / pause / resume (customer + admin) and partner-requested
 * in-service extension approve / decline with the single-pending invariant.
 */

const app = createApp();

const CUSTOMER_UID = "usr-stage50-cust";
const OTHER_CUSTOMER_UID = "usr-stage50-other";
const PARTNER_UID = "ptr-stage50-specialist";
const ADMIN_UID = "adm-stage50-ops";
/** Ids of every subscription this suite creates (API-key admins audit as "admin-system"). */
const createdSubscriptionIds: string[] = [];
const TEST_ADMIN_API_KEY = "zoassist-test-admin-secret-key-32-chars-long!";
const BOOKING_PREFIX = "ZA-S50-";

const customerAuth = `Bearer ${signSessionToken({ uid: CUSTOMER_UID, role: "CUSTOMER", phone: "+919800000501" } as any)}`;
const otherCustomerAuth = `Bearer ${signSessionToken({ uid: OTHER_CUSTOMER_UID, role: "CUSTOMER", phone: "+919800000502" } as any)}`;
const partnerAuth = `Bearer ${signSessionToken({ uid: PARTNER_UID, role: "PARTNER", phone: "+919800000503" } as any)}`;

const adminHeaders = (role = "SUPER_ADMIN") => ({
  "x-admin-key": TEST_ADMIN_API_KEY,
  "x-admin-role": role,
  "x-admin-uid": ADMIN_UID,
  "x-admin-email": "ops-stage50@zoassist.com",
});

function shiftDate(days: number): string {
  const today = istDateKeyForVisits();
  const d = new Date(`${today}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

let planId: mongoose.Types.ObjectId;

async function seedSubscription(
  status: "ACTIVE" | "PAUSED" | "PENDING" | "CANCELLED" | "COMPLETED" = "ACTIVE",
  userId = CUSTOMER_UID,
) {
  const sub = await Subscription.create({
    userId,
    planId,
    planName: "Stage 50 Weekly Housekeeping",
    serviceId: "general-housekeeping",
    address: {
      flatOrHouse: "B-502",
      locality: "Alpha 1",
      city: "Greater Noida",
      state: "Uttar Pradesh",
      pinCode: "201310",
    },
    serviceAreaId: "greater-noida",
    status,
    startDate: shiftDate(-7),
    endDate: shiftDate(21),
    preferredSlot: "09:00 AM",
    visitsTotal: 5,
    visitsCompleted: 1,
    pricePaise: 199900,
    paymentStatus: "PAID",
    assignedPartner: { partnerUid: PARTNER_UID, name: "Sunita Devi", rating: 4.8 },
  });
  createdSubscriptionIds.push(String(sub._id));
  // Visit 1 done last week, visit 2 assigned for yesterday (missed), 3 assigned today, 4–5 scheduled ahead.
  await ScheduledVisit.insertMany([
    { subscriptionId: sub._id, userId, visitNumber: 1, date: shiftDate(-7), timeWindow: "09:00 AM", status: "COMPLETED" },
    { subscriptionId: sub._id, userId, visitNumber: 2, date: shiftDate(-1), timeWindow: "09:00 AM", status: "SCHEDULED" },
    { subscriptionId: sub._id, userId, visitNumber: 3, date: shiftDate(0), timeWindow: "09:00 AM", status: "ASSIGNED" },
    { subscriptionId: sub._id, userId, visitNumber: 4, date: shiftDate(7), timeWindow: "09:00 AM", status: "SCHEDULED" },
    { subscriptionId: sub._id, userId, visitNumber: 5, date: shiftDate(14), timeWindow: "09:00 AM", status: "SCHEDULED" },
  ]);
  return sub;
}

async function visitStatuses(subscriptionId: mongoose.Types.ObjectId): Promise<string[]> {
  const visits = await ScheduledVisit.find({ subscriptionId }).sort({ visitNumber: 1 }).lean();
  return visits.map((v) => v.status);
}

async function seedInProgressBooking(suffix: string, status = "IN_PROGRESS") {
  const bookingId = `${BOOKING_PREFIX}${suffix}-${Date.now().toString(36).toUpperCase()}`;
  // A partner executes one job at a time (unique active-assignment index): close earlier test jobs.
  await Assignment.updateMany({ partnerUid: PARTNER_UID, status: "IN_PROGRESS" }, { $set: { status: "COMPLETED" } });
  await Booking.updateMany({ bookingId: { $regex: `^${BOOKING_PREFIX}` }, status: "IN_PROGRESS" }, { $set: { status: "COMPLETED" } });
  await Booking.create({
    bookingId,
    customerUid: CUSTOMER_UID,
    serviceAreaId: "greater-noida",
    availabilitySlotId: `slot-${bookingId}`,
    scheduledDate: shiftDate(0),
    scheduledWindowStart: "10:00",
    scheduledWindowEnd: "12:00",
    items: [
      {
        serviceId: "general-housekeeping",
        serviceName: "Housekeeping",
        taskOptionId: "opt-2h",
        taskOptionName: "2 hours",
        qty: 1,
        unitPaise: 49900,
        totalPaise: 49900,
      },
    ],
    address: {
      label: "Home",
      flatOrHouse: "B-502",
      societyOrBuilding: "",
      locality: "Alpha 1",
      city: "Greater Noida",
      state: "Uttar Pradesh",
      pinCode: "201310",
      latitude: 28.47,
      longitude: 77.5,
    },
    location: { type: "Point", coordinates: [77.5, 28.47] },
    subtotalPaise: 49900,
    discountPaise: 0,
    serviceFeePaise: 0,
    totalPaise: 49900,
    quoteId: `quote-${bookingId}`,
    status: status as any,
    paymentStatus: "PAID",
    amountPaidPaise: 49900,
    assignedPartner: { partnerUid: PARTNER_UID, name: "Sunita Devi", phone: "+919800000503" },
  });
  await Assignment.create({
    assignmentId: `ASG-${bookingId}`,
    bookingId,
    partnerUid: PARTNER_UID,
    status: "IN_PROGRESS",
    assignedAt: new Date(),
  } as any);
  return bookingId;
}

async function partnerRequestsExtension(bookingId: string, durationMinutes = 30, reason = "Kitchen needs deep degreasing") {
  return request(app)
    .post(`/v1/partner/jobs/${bookingId}/request-extension`)
    .set("Authorization", partnerAuth)
    .send({ durationMinutes, reason });
}

describe("Stage 50 — Subscription lifecycle & in-service extension approval (TSK-SUBSCRIPTION-EXTENSION-LIFECYCLE-001)", () => {
  const originalAdminKey = process.env["ADMIN_API_KEY"];

  beforeAll(async () => {
    await connectMongo();
    expect(mongoose.connection.name).not.toBe("zoassist");
    process.env["ADMIN_API_KEY"] = TEST_ADMIN_API_KEY;
    const plan = await ServicePlan.findOneAndUpdate(
      { name: "Stage 50 Test Plan" },
      {
        $set: {
          serviceId: "general-housekeeping",
          name: "Stage 50 Test Plan",
          description: "Test-only plan",
          billingFrequency: "WEEKLY",
          totalVisits: 5,
          pricePaise: 199900,
          isActive: false,
        },
      },
      { upsert: true, returnDocument: "after" },
    );
    planId = plan!._id as mongoose.Types.ObjectId;
    await PartnerProfile.findOneAndUpdate(
      { uid: PARTNER_UID },
      { $set: { uid: PARTNER_UID, fullName: "Sunita Devi", phone: "+919800000503", verificationStatus: "APPROVED", dutyState: "AVAILABLE" } },
      { upsert: true },
    );
  });

  beforeEach(async () => {
    process.env["ADMIN_API_KEY"] = TEST_ADMIN_API_KEY;
    const subs = await Subscription.find({ userId: { $in: [CUSTOMER_UID, OTHER_CUSTOMER_UID] } }).select("_id").lean();
    await ScheduledVisit.deleteMany({ subscriptionId: { $in: subs.map((s) => s._id) } });
    await Subscription.deleteMany({ userId: { $in: [CUSTOMER_UID, OTHER_CUSTOMER_UID] } });
    await Booking.deleteMany({ bookingId: { $regex: `^${BOOKING_PREFIX}` } });
    await Assignment.deleteMany({ partnerUid: PARTNER_UID });
    await AuditLog.deleteMany({ entityType: "SUBSCRIPTION", entityId: { $in: createdSubscriptionIds } });
  });

  afterAll(async () => {
    const subs = await Subscription.find({ userId: { $in: [CUSTOMER_UID, OTHER_CUSTOMER_UID] } }).select("_id").lean();
    await ScheduledVisit.deleteMany({ subscriptionId: { $in: subs.map((s) => s._id) } });
    await Subscription.deleteMany({ userId: { $in: [CUSTOMER_UID, OTHER_CUSTOMER_UID] } });
    await Booking.deleteMany({ bookingId: { $regex: `^${BOOKING_PREFIX}` } });
    await Assignment.deleteMany({ partnerUid: PARTNER_UID });
    await AuditLog.deleteMany({ entityType: "SUBSCRIPTION", entityId: { $in: createdSubscriptionIds } });
    await PartnerProfile.deleteMany({ uid: PARTNER_UID });
    await ServicePlan.deleteMany({ name: "Stage 50 Test Plan" });
    process.env["ADMIN_API_KEY"] = originalAdminKey;
  });

  // ─── Customer subscription lifecycle ──────────────────────────────────────

  describe("customer subscription cancel", () => {
    it("cancels the subscription, records reason/time and cascades to every open visit", async () => {
      const sub = await seedSubscription("ACTIVE");
      const res = await request(app)
        .post(`/v1/subscriptions/${sub._id}/cancel`)
        .set("Authorization", customerAuth)
        .send({ reason: "Moving to another city" });

      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe("CANCELLED");
      expect(res.body.data.cancellationReason).toBe("Moving to another city");
      expect(res.body.cancelledVisitsCount).toBe(4);

      const stored = await Subscription.findById(sub._id).lean();
      expect(stored!.status).toBe("CANCELLED");
      expect(stored!.cancelledAt).toBeInstanceOf(Date);
      // Completed history is preserved; nothing open is left behind.
      expect(await visitStatuses(sub._id)).toEqual(["COMPLETED", "CANCELLED", "CANCELLED", "CANCELLED", "CANCELLED"]);
    });

    it("defaults the reason and also cancels a paused subscription's held visits", async () => {
      const sub = await seedSubscription("ACTIVE");
      await request(app).post(`/v1/subscriptions/${sub._id}/pause`).set("Authorization", customerAuth).send({}).expect(200);
      const res = await request(app).post(`/v1/subscriptions/${sub._id}/cancel`).set("Authorization", customerAuth).send({});
      expect(res.status).toBe(200);
      expect(res.body.data.cancellationReason).toBe("Customer requested cancellation");
      expect(await visitStatuses(sub._id)).toEqual(["COMPLETED", "CANCELLED", "CANCELLED", "CANCELLED", "CANCELLED"]);
    });

    it("rejects cancelling a terminal subscription with 409 SUBSCRIPTION_ALREADY_TERMINAL", async () => {
      const sub = await seedSubscription("ACTIVE");
      await request(app).post(`/v1/subscriptions/${sub._id}/cancel`).set("Authorization", customerAuth).send({}).expect(200);
      const again = await request(app).post(`/v1/subscriptions/${sub._id}/cancel`).set("Authorization", customerAuth).send({});
      expect(again.status).toBe(409);
      expect(again.body.code).toBe("SUBSCRIPTION_ALREADY_TERMINAL");

      const completed = await seedSubscription("COMPLETED");
      const res = await request(app).post(`/v1/subscriptions/${completed._id}/cancel`).set("Authorization", customerAuth).send({});
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("SUBSCRIPTION_ALREADY_TERMINAL");
      expect((await Subscription.findById(completed._id).lean())!.status).toBe("COMPLETED");
    });

    it("exactly one of several concurrent cancels wins; visits are cancelled once", async () => {
      const sub = await seedSubscription("ACTIVE");
      const results = await Promise.all(
        Array.from({ length: 5 }, () =>
          request(app).post(`/v1/subscriptions/${sub._id}/cancel`).set("Authorization", customerAuth).send({}),
        ),
      );
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      expect(results.filter((r) => r.status === 409)).toHaveLength(4);
      expect(await visitStatuses(sub._id)).toEqual(["COMPLETED", "CANCELLED", "CANCELLED", "CANCELLED", "CANCELLED"]);
    });

    it("self-heals visits left open by an interrupted cancel when the cancel is retried", async () => {
      const sub = await seedSubscription("ACTIVE");
      // Simulate a crash between the subscription CAS and the visit cascade.
      await Subscription.updateOne({ _id: sub._id }, { $set: { status: "CANCELLED" } });
      const res = await request(app).post(`/v1/subscriptions/${sub._id}/cancel`).set("Authorization", customerAuth).send({});
      expect(res.status).toBe(409);
      expect(await visitStatuses(sub._id)).toEqual(["COMPLETED", "CANCELLED", "CANCELLED", "CANCELLED", "CANCELLED"]);
    });

    it("does not let another customer cancel, pause or resume someone else's subscription", async () => {
      const sub = await seedSubscription("ACTIVE");
      for (const action of ["cancel", "pause", "resume"]) {
        const res = await request(app).post(`/v1/subscriptions/${sub._id}/${action}`).set("Authorization", otherCustomerAuth).send({});
        expect(res.status).toBe(404);
      }
      expect((await Subscription.findById(sub._id).lean())!.status).toBe("ACTIVE");
      expect(await visitStatuses(sub._id)).toEqual(["COMPLETED", "SCHEDULED", "ASSIGNED", "SCHEDULED", "SCHEDULED"]);
    });

    it("requires authentication and returns 404 for malformed ids", async () => {
      const sub = await seedSubscription("ACTIVE");
      const unauth = await request(app).post(`/v1/subscriptions/${sub._id}/cancel`).send({});
      expect(unauth.status).toBe(401);
      const bad = await request(app).post(`/v1/subscriptions/not-an-id/cancel`).set("Authorization", customerAuth).send({});
      expect(bad.status).toBe(404);
      const badGet = await request(app).get(`/v1/subscriptions/not-an-id`).set("Authorization", customerAuth);
      expect(badGet.status).toBe(404);
    });
  });

  describe("customer subscription pause & resume", () => {
    it("pause holds upcoming visits; resume restores them with their prior status", async () => {
      const sub = await seedSubscription("ACTIVE");
      const paused = await request(app).post(`/v1/subscriptions/${sub._id}/pause`).set("Authorization", customerAuth).send({});
      expect(paused.status).toBe(200);
      expect(paused.body.data.status).toBe("PAUSED");
      expect(paused.body.pausedVisitsCount).toBe(3);
      // Past (yesterday) visit is not touched by pause; today + future are held.
      expect(await visitStatuses(sub._id)).toEqual(["COMPLETED", "SCHEDULED", "PAUSED", "PAUSED", "PAUSED"]);

      const resumed = await request(app).post(`/v1/subscriptions/${sub._id}/resume`).set("Authorization", customerAuth).send({});
      expect(resumed.status).toBe(200);
      expect(resumed.body.data.status).toBe("ACTIVE");
      expect(resumed.body.resumedVisitsCount).toBe(3);
      expect(resumed.body.skippedVisitsCount).toBe(0);
      expect(await visitStatuses(sub._id)).toEqual(["COMPLETED", "SCHEDULED", "ASSIGNED", "SCHEDULED", "SCHEDULED"]);
      const visits = await ScheduledVisit.find({ subscriptionId: sub._id }).lean();
      expect(visits.every((v: any) => !v.pausedFromStatus)).toBe(true);
    });

    it("on resume, held visits whose date passed during the pause become SKIPPED", async () => {
      const sub = await seedSubscription("ACTIVE");
      await request(app).post(`/v1/subscriptions/${sub._id}/pause`).set("Authorization", customerAuth).send({}).expect(200);
      // Time passes: today's held visit is now in the past.
      await ScheduledVisit.updateOne({ subscriptionId: sub._id, visitNumber: 3 }, { $set: { date: shiftDate(-2) } });
      const resumed = await request(app).post(`/v1/subscriptions/${sub._id}/resume`).set("Authorization", customerAuth).send({});
      expect(resumed.status).toBe(200);
      expect(resumed.body.skippedVisitsCount).toBe(1);
      expect(await visitStatuses(sub._id)).toEqual(["COMPLETED", "SCHEDULED", "SKIPPED", "SCHEDULED", "SCHEDULED"]);
    });

    it("pause requires ACTIVE; resume requires PAUSED; terminal subscriptions are protected", async () => {
      const active = await seedSubscription("ACTIVE");
      const resumeActive = await request(app).post(`/v1/subscriptions/${active._id}/resume`).set("Authorization", customerAuth).send({});
      expect(resumeActive.status).toBe(409);
      expect(resumeActive.body.code).toBe("SUBSCRIPTION_NOT_PAUSED");

      const pending = await seedSubscription("PENDING");
      const pausePending = await request(app).post(`/v1/subscriptions/${pending._id}/pause`).set("Authorization", customerAuth).send({});
      expect(pausePending.status).toBe(409);
      expect(pausePending.body.code).toBe("SUBSCRIPTION_NOT_ACTIVE");

      const paused = await seedSubscription("PAUSED");
      const pauseAgain = await request(app).post(`/v1/subscriptions/${paused._id}/pause`).set("Authorization", customerAuth).send({});
      expect(pauseAgain.status).toBe(409);
      expect(pauseAgain.body.code).toBe("SUBSCRIPTION_NOT_ACTIVE");

      const cancelled = await seedSubscription("CANCELLED");
      for (const action of ["pause", "resume"]) {
        const res = await request(app).post(`/v1/subscriptions/${cancelled._id}/${action}`).set("Authorization", customerAuth).send({});
        expect(res.status).toBe(409);
        expect(res.body.code).toBe("SUBSCRIPTION_ALREADY_TERMINAL");
      }
      expect((await Subscription.findById(cancelled._id).lean())!.status).toBe("CANCELLED");
    });

    it("GET /v1/subscriptions/my lists only the caller's subscriptions with the plan's billing cadence", async () => {
      const mine = await seedSubscription("ACTIVE");
      await seedSubscription("ACTIVE", OTHER_CUSTOMER_UID);
      const res = await request(app).get("/v1/subscriptions/my").set("Authorization", customerAuth);
      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0]._id).toBe(String(mine._id));
      expect(res.body.data[0].billingFrequency).toBe("WEEKLY");
    });

    it("GET /v1/subscriptions/:id returns the subscription with its visits", async () => {
      const sub = await seedSubscription("ACTIVE");
      const res = await request(app).get(`/v1/subscriptions/${sub._id}`).set("Authorization", customerAuth);
      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe("ACTIVE");
      expect(res.body.data.visits.map((v: any) => v.visitNumber)).toEqual([1, 2, 3, 4, 5]);
      const forbidden = await request(app).get(`/v1/subscriptions/${sub._id}`).set("Authorization", otherCustomerAuth);
      expect(forbidden.status).toBe(403);
    });
  });

  // ─── Admin subscription controls ──────────────────────────────────────────

  describe("admin subscription controls", () => {
    it("admin pause → resume → cancel, each audited with before/after status", async () => {
      const sub = await seedSubscription("ACTIVE");
      const id = String(sub._id);

      const paused = await request(app).post(`/v1/admin/subscriptions/${id}/pause`).set(adminHeaders()).send({});
      expect(paused.status).toBe(200);
      expect(paused.body.data.status).toBe("PAUSED");
      expect(await visitStatuses(sub._id)).toEqual(["COMPLETED", "SCHEDULED", "PAUSED", "PAUSED", "PAUSED"]);

      const resumed = await request(app).post(`/v1/admin/subscriptions/${id}/resume`).set(adminHeaders()).send({});
      expect(resumed.status).toBe(200);
      expect(resumed.body.data.status).toBe("ACTIVE");

      const cancelled = await request(app)
        .post(`/v1/admin/subscriptions/${id}/cancel`)
        .set(adminHeaders())
        .send({ reason: "Fraudulent payment chargeback" });
      expect(cancelled.status).toBe(200);
      expect(cancelled.body.data.status).toBe("CANCELLED");
      expect(cancelled.body.data.cancellationReason).toBe("Fraudulent payment chargeback");
      expect(cancelled.body.affectedVisitsCount).toBe(4);

      const logs = await AuditLog.find({ entityType: "SUBSCRIPTION", entityId: id }).sort({ createdAt: 1 }).lean();
      expect(logs.map((l) => l.action)).toEqual(["SUBSCRIPTION_PAUSED", "SUBSCRIPTION_RESUMED", "SUBSCRIPTION_CANCELLED"]);
      expect(logs.every((l) => l.entityType === "SUBSCRIPTION")).toBe(true);
      expect(logs[0]!.before).toEqual({ status: "ACTIVE" });
      expect(logs[0]!.after).toEqual({ status: "PAUSED" });
      expect((logs[2]!.details as any).reason).toBe("Fraudulent payment chargeback");
      expect((logs[2]!.details as any).customerUid).toBe(CUSTOMER_UID);
    });

    it("admin transitions respect the same guards and do not audit rejected attempts", async () => {
      const sub = await seedSubscription("CANCELLED");
      const res = await request(app).post(`/v1/admin/subscriptions/${sub._id}/pause`).set(adminHeaders()).send({});
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("SUBSCRIPTION_ALREADY_TERMINAL");
      const missing = await request(app).post(`/v1/admin/subscriptions/${new mongoose.Types.ObjectId()}/cancel`).set(adminHeaders()).send({});
      expect(missing.status).toBe(404);
      expect(await AuditLog.countDocuments({ entityType: "SUBSCRIPTION", entityId: { $in: createdSubscriptionIds } })).toBe(0);
    });

    it("requires subscriptions:write — read-only and dispatch roles are refused", async () => {
      const sub = await seedSubscription("ACTIVE");
      for (const role of ["READONLY_ANALYST", "DISPATCH_OPERATOR", "FINANCE"]) {
        const res = await request(app).post(`/v1/admin/subscriptions/${sub._id}/cancel`).set(adminHeaders(role)).send({});
        expect(res.status).toBe(403);
      }
      const allowed = await request(app).post(`/v1/admin/subscriptions/${sub._id}/pause`).set(adminHeaders("CATALOGUE_MANAGER")).send({});
      expect(allowed.status).toBe(200);
      const noKey = await request(app).post(`/v1/admin/subscriptions/${sub._id}/resume`).send({});
      expect([401, 403]).toContain(noKey.status);
      expect((await Subscription.findById(sub._id).lean())!.status).toBe("PAUSED");
    });
  });

  // ─── In-service extensions ────────────────────────────────────────────────

  describe("partner-requested extension approval", () => {
    it("approve applies window and totals exactly once (atomic CAS) and is idempotent on duplicate", async () => {
      const bookingId = await seedInProgressBooking("APPROVE");
      const reqRes = await partnerRequestsExtension(bookingId, 30);
      expect(reqRes.status).toBe(201);
      const ext = reqRes.body.data.extension;
      expect(ext.status).toBe("PENDING");

      const results = await Promise.all(
        Array.from({ length: 4 }, () =>
          request(app).post(`/v1/bookings/${bookingId}/extensions/${ext.extensionId}/approve`).set("Authorization", customerAuth).send({}),
        ),
      );
      expect(results.every((r) => r.status === 200)).toBe(true);
      expect(results.filter((r) => r.body.data.idempotent === true)).toHaveLength(3);

      const booking = await Booking.findOne({ bookingId }).lean();
      expect(booking!.scheduledWindowEnd).toBe("12:30");
      expect(booking!.originalScheduledWindowEnd).toBe("12:00");
      expect(booking!.totalExtensionMinutes).toBe(30);
      expect(booking!.subtotalPaise).toBe(49900 + ext.additionalPaise);
      expect(booking!.serviceFeePaise).toBe(ext.serviceFeePaise);
      expect(booking!.totalPaise).toBe(49900 + ext.additionalPaise + ext.serviceFeePaise);
      const stored = (booking as any).extensions.find((e: any) => e.extensionId === ext.extensionId);
      expect(stored.status).toBe("APPROVED");
      expect(stored.approvedAt).toBeInstanceOf(Date);
    });

    it("approve is refused with 409 unless the service is IN_PROGRESS", async () => {
      const bookingId = await seedInProgressBooking("NOTIP");
      const ext = (await partnerRequestsExtension(bookingId, 15)).body.data.extension;
      await Booking.updateOne({ bookingId }, { $set: { status: "COMPLETED" } });

      const res = await request(app).post(`/v1/bookings/${bookingId}/extensions/${ext.extensionId}/approve`).set("Authorization", customerAuth).send({});
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("BOOKING_NOT_IN_PROGRESS");
      const booking = await Booking.findOne({ bookingId }).lean();
      expect(booking!.scheduledWindowEnd).toBe("12:00");
      expect(booking!.totalPaise).toBe(49900);
      expect((booking as any).extensions[0].status).toBe("PENDING");
    });

    it("approve is scoped to the booking's customer and to existing extensions", async () => {
      const bookingId = await seedInProgressBooking("SCOPE");
      const ext = (await partnerRequestsExtension(bookingId, 15)).body.data.extension;
      const other = await request(app).post(`/v1/bookings/${bookingId}/extensions/${ext.extensionId}/approve`).set("Authorization", otherCustomerAuth).send({});
      expect(other.status).toBe(404);
      const missing = await request(app).post(`/v1/bookings/${bookingId}/extensions/EXT-NOPE/approve`).set("Authorization", customerAuth).send({});
      expect(missing.status).toBe(404);
      expect((await Booking.findOne({ bookingId }).lean())!.totalPaise).toBe(49900);
    });

    it("decline marks the extension REJECTED with reason and leaves window and totals untouched", async () => {
      const bookingId = await seedInProgressBooking("DECLINE");
      const ext = (await partnerRequestsExtension(bookingId, 45)).body.data.extension;

      const res = await request(app)
        .post(`/v1/bookings/${bookingId}/extensions/${ext.extensionId}/decline`)
        .set("Authorization", customerAuth)
        .send({ reason: "Need to leave for work" });
      expect(res.status).toBe(200);
      expect(res.body.data.message).toBe("Extension request declined.");
      expect(res.body.data.extension.status).toBe("REJECTED");
      expect(res.body.data.extension.rejectionReason).toBe("Need to leave for work");

      const booking = await Booking.findOne({ bookingId }).lean();
      expect(booking!.scheduledWindowEnd).toBe("12:00");
      expect(booking!.totalExtensionMinutes).toBe(0);
      expect(booking!.subtotalPaise).toBe(49900);
      expect(booking!.serviceFeePaise).toBe(0);
      expect(booking!.totalPaise).toBe(49900);
      const stored = (booking as any).extensions[0];
      expect(stored.status).toBe("REJECTED");
      expect(stored.rejectedAt).toBeInstanceOf(Date);

      // Duplicate decline is idempotent; approving a declined extension is a conflict.
      const again = await request(app).post(`/v1/bookings/${bookingId}/extensions/${ext.extensionId}/decline`).set("Authorization", customerAuth).send({});
      expect(again.status).toBe(200);
      expect(again.body.data.idempotent).toBe(true);
      const approveAfter = await request(app).post(`/v1/bookings/${bookingId}/extensions/${ext.extensionId}/approve`).set("Authorization", customerAuth).send({});
      expect(approveAfter.status).toBe(409);
      expect(approveAfter.body.code).toBe("EXTENSION_NOT_PENDING");
      expect((await Booking.findOne({ bookingId }).lean())!.totalPaise).toBe(49900);
    });

    it("decline uses a default reason, and cannot undo an approved extension", async () => {
      const bookingId = await seedInProgressBooking("DECLDEF");
      const ext = (await partnerRequestsExtension(bookingId, 15)).body.data.extension;
      await request(app).post(`/v1/bookings/${bookingId}/extensions/${ext.extensionId}/approve`).set("Authorization", customerAuth).send({}).expect(200);
      const res = await request(app).post(`/v1/bookings/${bookingId}/extensions/${ext.extensionId}/decline`).set("Authorization", customerAuth).send({});
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("EXTENSION_NOT_PENDING");

      const b2 = await seedInProgressBooking("DECLDEF2");
      const e2 = (await partnerRequestsExtension(b2, 15)).body.data.extension;
      const ok = await request(app).post(`/v1/bookings/${b2}/extensions/${e2.extensionId}/decline`).set("Authorization", customerAuth).send({});
      expect(ok.status).toBe(200);
      expect(ok.body.data.extension.rejectionReason).toBe("Customer declined extension");
    });
  });

  describe("single-pending extension invariant", () => {
    it("rejects a second pending request with 409 EXTENSION_ALREADY_PENDING; allows a new one once answered", async () => {
      const bookingId = await seedInProgressBooking("SINGLE");
      const first = await partnerRequestsExtension(bookingId, 30);
      expect(first.status).toBe(201);

      const second = await partnerRequestsExtension(bookingId, 15);
      expect(second.status).toBe(409);
      expect(second.body.code).toBe("EXTENSION_ALREADY_PENDING");
      expect(second.body.error).toBe("An extension request is already pending customer approval.");

      await request(app)
        .post(`/v1/bookings/${bookingId}/extensions/${first.body.data.extension.extensionId}/decline`)
        .set("Authorization", customerAuth)
        .send({})
        .expect(200);
      const third = await partnerRequestsExtension(bookingId, 15);
      expect(third.status).toBe(201);
    });

    it("concurrent partner requests create exactly one pending extension", async () => {
      const bookingId = await seedInProgressBooking("RACE");
      const results = await Promise.all(Array.from({ length: 5 }, () => partnerRequestsExtension(bookingId, 15)));
      expect(results.filter((r) => r.status === 201)).toHaveLength(1);
      expect(results.filter((r) => r.status === 409)).toHaveLength(4);
      const booking = await Booking.findOne({ bookingId }).lean();
      expect((booking as any).extensions.filter((e: any) => e.status === "PENDING")).toHaveLength(1);
    });
  });
});
