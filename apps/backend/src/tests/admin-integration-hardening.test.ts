/**
 * Admin integration hardening (Phase C): authorization floor, lifecycle guards, race safety,
 * data honesty and sensitive-data redaction for the /v1/admin API.
 *
 * Every test here was written to disprove a specific defect found while auditing the admin
 * console against the backend. Fixtures use the HARD- / ptr-hard- prefixes and are cleaned
 * before each test; no other data is touched.
 */
import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import adminRouter from "../routes/admin.js";
import { resolveAdminRoute } from "../routes/admin-route-policy.js";
import { calculatePartnerJobEarnings } from "../routes/partner.js";
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { Assignment } from "../models/Assignment.js";
import { PartnerProfile } from "../models/Other.js";
import { PartnerKyc } from "../models/PartnerKyc.js";
import { PartnerPayout } from "../models/Payout.js";
import { AuditLog } from "../models/AuditLog.js";

const KEY = "zoassist-hardening-suite-admin-key-32chars!!";
const as = (role: string) => ({ "x-admin-key": KEY, "x-admin-role": role });
const SUPER = as("SUPER_ADMIN");

let seq = 0;
function bookingFixture(overrides: Record<string, unknown> = {}): any {
  seq += 1;
  const id = `HARD-${Date.now().toString(36)}-${seq}`;
  return {
    bookingId: id,
    quoteId: `q-${id}`,
    serviceAreaId: "greater-noida",
    customerUid: "usr-hard-01",
    status: "CONFIRMED",
    paymentStatus: "PAID",
    amountPaidPaise: 50000,
    subtotalPaise: 50000,
    serviceFeePaise: 0,
    totalPaise: 50000,
    scheduledDate: "2026-11-25",
    scheduledWindowStart: "10:00",
    scheduledWindowEnd: "11:00",
    availabilitySlotId: "slot-hard",
    items: [{ serviceId: "srv-01", serviceName: "Cooking", taskOptionId: "opt-01", taskOptionName: "Standard", qty: 1, unitPaise: 50000, totalPaise: 50000 }],
    address: { label: "Home", flatOrHouse: "B-101", locality: "Alpha 2", city: "Greater Noida", state: "UP", pinCode: "201310", latitude: 28.47, longitude: 77.5 },
    location: { type: "Point", coordinates: [77.5, 28.47] },
    ...overrides,
  };
}

async function partner(uid: string, overrides: Record<string, unknown> = {}) {
  return PartnerProfile.create({
    uid,
    fullName: `Partner ${uid}`,
    phone: "+919800000001",
    primaryService: "Cooking",
    verificationStatus: "APPROVED",
    isOnline: true,
    ...overrides,
  });
}

describe("Admin integration hardening", () => {
  const originalEnv = { ...process.env };
  const app = createApp();

  beforeAll(async () => {
    process.env["ADMIN_API_KEY"] = KEY;
    process.env["ZOASSIST_TEST_MODE"] = "true";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test", {
        dbName: process.env["MONGODB_DB_NAME"] || "zoassist_test",
      });
    }
  });

  afterAll(() => {
    process.env = { ...originalEnv };
  });

  beforeEach(async () => {
    process.env["ADMIN_API_KEY"] = KEY;
    process.env["ZOASSIST_TEST_MODE"] = "true";
    await Booking.deleteMany({ bookingId: /^HARD-/ });
    await Assignment.deleteMany({ bookingId: /^HARD-/ });
    await Payment.deleteMany({ bookingId: /^HARD-/ });
    await PartnerProfile.deleteMany({ uid: /^ptr-hard-/ });
    await PartnerKyc.deleteMany({ partnerUid: /^ptr-hard-/ });
    await PartnerPayout.deleteMany({ partnerUid: /^ptr-hard-/ });
    await AuditLog.deleteMany({ entityId: /^(HARD-|ptr-hard-)/ });
  });

  // ─── 1. Authorization floor ────────────────────────────────────────────────
  describe("1. Central route policy", () => {
    it("assigns an authorization rule to every registered admin route", () => {
      const routes: { method: string; path: string }[] = [];
      for (const layer of (adminRouter as any).stack) {
        if (!layer.route) continue;
        for (const m of Object.keys(layer.route.methods)) routes.push({ method: m.toUpperCase(), path: layer.route.path });
      }
      expect(routes.length).toBeGreaterThan(60);
      const uncovered = routes.filter((r) => !resolveAdminRoute(r.method, r.path.replace(/:[^/]+/g, "x")));
      expect(uncovered).toEqual([]);
    });

    it.each([
      ["PUT", "/v1/admin/services/any-service", "catalogue:write"],
      ["DELETE", "/v1/admin/service-areas/any-city", "service_areas:write"],
      ["POST", "/v1/admin/sessions/any-session/revoke", "support:write"],
      ["POST", "/v1/admin/bookings/HARD-x/status", "dispatch:write"],
      ["PUT", "/v1/admin/partners/ptr-hard-x/verify", "partners:write"],
      ["POST", "/v1/admin/banners", "promotions:write"],
      ["PUT", "/v1/admin/coupons/abc/toggle-active", "promotions:write"],
      ["PUT", "/v1/admin/bundles/abc", "catalogue:write"],
    ])("refuses READONLY_ANALYST %s %s (needs %s)", async (method, url, perm) => {
      const res = await (request(app) as any)[method.toLowerCase()](url).set(as("READONLY_ANALYST")).send({});
      expect(res.status).toBe(403);
      expect(res.body.requiredPermission).toBe(perm);
    });

    it("still lets read-only roles read", async () => {
      const res = await request(app).get("/v1/admin/bookings?limit=1").set(as("READONLY_ANALYST"));
      expect(res.status).toBe(200);
    });

    it("refuses an unmapped admin route for scoped roles and only lets SUPER_ADMIN reach the 404", async () => {
      const scoped = await request(app).get("/v1/admin/not-a-real-route").set(as("FINANCE"));
      expect(scoped.status).toBe(403);
      expect(scoped.body.code).toBe("ADMIN_ROUTE_NOT_AUTHORIZED");
      const sup = await request(app).get("/v1/admin/not-a-real-route").set(SUPER);
      expect(sup.status).toBe(404);
    });
  });

  // ─── 2. Booking lifecycle guards ───────────────────────────────────────────
  describe("2. Admin status override is constrained server-side", () => {
    it.each([
      ["PENDING_PAYMENT", "CONFIRMED"],
      ["CONFIRMED", "IN_PROGRESS"],
      ["CONFIRMED", "COMPLETED"],
      ["PARTNER_ARRIVED", "IN_PROGRESS"],
      ["IN_PROGRESS", "COMPLETED"],
      ["COMPLETED", "CONFIRMED"],
      ["CANCELLED", "CONFIRMED"],
    ])("rejects %s → %s with 409 and leaves the booking unchanged", async (from, to) => {
      const b = await Booking.create(bookingFixture({ status: from }));
      const res = await request(app).post(`/v1/admin/bookings/${b.bookingId}/status`).set(SUPER).send({ status: to, note: "x" });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("ADMIN_TRANSITION_NOT_ALLOWED");
      expect((await Booking.findOne({ bookingId: b.bookingId }).lean())!.status).toBe(from);
    });

    it("requires a reason to cancel work already under way", async () => {
      const b = await Booking.create(bookingFixture({ status: "IN_PROGRESS" }));
      const res = await request(app).post(`/v1/admin/bookings/${b.bookingId}/status`).set(SUPER).send({ status: "CANCELLED" });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("ADMIN_NOTE_REQUIRED");
    });

    it("applies exactly one of two concurrent cancellations (compare-and-set)", async () => {
      const b = await Booking.create(bookingFixture({ status: "CONFIRMED" }));
      const send = () => request(app).post(`/v1/admin/bookings/${b.bookingId}/status`).set(SUPER).send({ status: "CANCELLED", note: "dup" });
      const results = await Promise.all([send(), send()]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await AuditLog.countDocuments({ entityId: b.bookingId, action: "BOOKING_STATUS_CHANGED" })).toBe(1);
    });

    it("cancelling frees the specialist and closes only live assignments", async () => {
      await partner("ptr-hard-cancel");
      const b = await Booking.create(bookingFixture({ status: "PARTNER_EN_ROUTE", assignedPartner: { partnerUid: "ptr-hard-cancel", name: "P" } }));
      await Assignment.create({ assignmentId: `ASG-${b.bookingId}-old`, bookingId: b.bookingId, partnerUid: "ptr-hard-other", status: "REJECTED" });
      await Assignment.create({ assignmentId: `ASG-${b.bookingId}-live`, bookingId: b.bookingId, partnerUid: "ptr-hard-cancel", status: "EN_ROUTE" });
      await PartnerProfile.updateOne({ uid: "ptr-hard-cancel" }, { activeAssignment: `ASG-${b.bookingId}-live`, dutyState: "BUSY" });

      const res = await request(app).post(`/v1/admin/bookings/${b.bookingId}/status`).set(SUPER).send({ status: "CANCELLED", note: "customer called" });
      expect(res.status).toBe(200);
      expect((await Assignment.findOne({ assignmentId: `ASG-${b.bookingId}-old` }).lean())!.status).toBe("REJECTED");
      expect((await Assignment.findOne({ assignmentId: `ASG-${b.bookingId}-live` }).lean())!.status).toBe("CANCELLED");
      const p = await PartnerProfile.findOne({ uid: "ptr-hard-cancel" }).lean();
      expect(p!.activeAssignment).toBeFalsy();
    });

    it("exposes the server-allowed actions in the booking dossier and never the OTPs", async () => {
      const b = await Booking.create(bookingFixture({ status: "PARTNER_ASSIGNED", startOtp: "1234", endOtp: "5678" }));
      const res = await request(app).get(`/v1/admin/bookings/${b.bookingId}`).set(SUPER);
      expect(res.status).toBe(200);
      expect(res.body.data.allowedActions.statusTransitions).toEqual(["PARTNER_EN_ROUTE", "CANCELLED"]);
      expect(res.body.data.allowedActions.canRelease).toBe(true);
      expect(res.body.data.allowedActions.canAssign).toBe(false);
      expect(JSON.stringify(res.body)).not.toMatch(/"(start|end)Otp"/);
      const list = await request(app).get(`/v1/admin/bookings?search=${b.bookingId}`).set(SUPER);
      expect(JSON.stringify(list.body)).not.toMatch(/"(start|end)Otp"/);
    });
  });

  // ─── 3. Dispatch ───────────────────────────────────────────────────────────
  describe("3. Manual dispatch and release", () => {
    it("ignores client-supplied name/phone/rating and never fabricates a rating or avatar", async () => {
      await partner("ptr-hard-d1", { fullName: "Real Name", phone: "+919811111111" });
      const b = await Booking.create(bookingFixture());
      const res = await request(app)
        .post(`/v1/admin/bookings/${b.bookingId}/assign`)
        .set(SUPER)
        .send({ partnerUid: "ptr-hard-d1", name: "Fake", phone: "+910000000000", rating: 5 });
      expect(res.status).toBe(200);
      const saved = await Booking.findOne({ bookingId: b.bookingId }).lean();
      expect(saved!.assignedPartner!.name).toBe("Real Name");
      expect(saved!.assignedPartner!.phone).toBe("+919811111111");
      expect(saved!.assignedPartner!.rating).toBeNull();
      expect(saved!.assignedPartner!.avatarUrl).toBeNull();
    });

    it.each(["COMPLETED", "CANCELLED", "PENDING_PAYMENT", "IN_PROGRESS", "REFUNDED"])("refuses to dispatch a %s booking", async (status) => {
      await partner("ptr-hard-d2");
      const b = await Booking.create(bookingFixture({ status }));
      const res = await request(app).post(`/v1/admin/bookings/${b.bookingId}/assign`).set(SUPER).send({ partnerUid: "ptr-hard-d2" });
      expect(res.status).toBe(409);
      expect((await Booking.findOne({ bookingId: b.bookingId }).lean())!.status).toBe(status);
    });

    it("refuses to double-book a specialist who is already on another job", async () => {
      await partner("ptr-hard-busy");
      const other = await Booking.create(bookingFixture({ status: "PARTNER_EN_ROUTE" }));
      await Assignment.create({ assignmentId: `ASG-${other.bookingId}`, bookingId: other.bookingId, partnerUid: "ptr-hard-busy", status: "EN_ROUTE" });
      const b = await Booking.create(bookingFixture());
      const res = await request(app).post(`/v1/admin/bookings/${b.bookingId}/assign`).set(SUPER).send({ partnerUid: "ptr-hard-busy" });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("PARTNER_BUSY");
    });

    it("lets only one of two concurrent dispatchers assign the same booking", async () => {
      await partner("ptr-hard-r1");
      await partner("ptr-hard-r2");
      const b = await Booking.create(bookingFixture());
      const [r1, r2] = await Promise.all([
        request(app).post(`/v1/admin/bookings/${b.bookingId}/assign`).set(SUPER).send({ partnerUid: "ptr-hard-r1" }),
        request(app).post(`/v1/admin/bookings/${b.bookingId}/assign`).set(SUPER).send({ partnerUid: "ptr-hard-r2" }),
      ]);
      expect([r1.status, r2.status].sort()).toEqual([200, 409]);
      const winner = r1.status === 200 ? "ptr-hard-r1" : "ptr-hard-r2";
      expect((await Booking.findOne({ bookingId: b.bookingId }).lean())!.assignedPartner!.partnerUid).toBe(winner);
    });

    it("never releases a PENDING_PAYMENT booking into CONFIRMED (payment bypass)", async () => {
      const b = await Booking.create(bookingFixture({ status: "PENDING_PAYMENT", paymentStatus: "PENDING" }));
      const res = await request(app).post(`/v1/admin/bookings/${b.bookingId}/unassign`).set(SUPER).send({});
      expect(res.status).toBe(409);
      expect((await Booking.findOne({ bookingId: b.bookingId }).lean())!.status).toBe("PENDING_PAYMENT");
    });

    it("releasing a specialist returns the booking to the queue and frees the partner", async () => {
      await partner("ptr-hard-rel", { dutyState: "BUSY" });
      const b = await Booking.create(bookingFixture({ status: "PARTNER_ASSIGNED", assignedPartner: { partnerUid: "ptr-hard-rel", name: "P" } }));
      await Assignment.create({ assignmentId: `ASG-${b.bookingId}`, bookingId: b.bookingId, partnerUid: "ptr-hard-rel", status: "ASSIGNED" });
      await PartnerProfile.updateOne({ uid: "ptr-hard-rel" }, { activeAssignment: `ASG-${b.bookingId}` });
      const res = await request(app).post(`/v1/admin/bookings/${b.bookingId}/unassign`).set(SUPER).send({ reason: "worker unwell" });
      expect(res.status).toBe(200);
      const saved = await Booking.findOne({ bookingId: b.bookingId }).lean();
      expect(saved!.status).toBe("CONFIRMED");
      expect(saved!.assignedPartner?.partnerUid ?? null).toBeNull();
      expect((await PartnerProfile.findOne({ uid: "ptr-hard-rel" }).lean())!.activeAssignment).toBeFalsy();
    });
  });

  // ─── 4. Partner verification & KYC data exposure ───────────────────────────
  describe("4. Partner verification and KYC redaction", () => {
    it("binds quick approve/suspend to the KYC state machine and audits it", async () => {
      await partner("ptr-hard-rej", { verificationStatus: "REJECTED" });
      const bad = await request(app).put("/v1/admin/partners/ptr-hard-rej/verify").set(SUPER).send({ verificationStatus: "APPROVED" });
      expect(bad.status).toBe(409);
      expect((await PartnerProfile.findOne({ uid: "ptr-hard-rej" }).lean())!.verificationStatus).toBe("REJECTED");

      await partner("ptr-hard-ok");
      const ok = await request(app).put("/v1/admin/partners/ptr-hard-ok/verify").set(SUPER).send({ verificationStatus: "SUSPENDED" });
      expect(ok.status).toBe(200);
      expect(await AuditLog.countDocuments({ entityId: "ptr-hard-ok", action: "PARTNER_STATUS_CHANGED" })).toBe(1);
    });

    it("onboards new partners into review, never directly APPROVED, and does not rewrite an existing status", async () => {
      const created = await request(app)
        .post("/v1/admin/partners")
        .set(SUPER)
        .send({ uid: "ptr-hard-new", fullName: "New", phone: "+919800000099", primaryService: "Cooking", verificationStatus: "APPROVED" });
      expect(created.status).toBe(201);
      expect(created.body.data.verificationStatus).toBe("UNDER_REVIEW");

      await partner("ptr-hard-susp", { verificationStatus: "SUSPENDED" });
      const upd = await request(app)
        .post("/v1/admin/partners")
        .set(SUPER)
        .send({ uid: "ptr-hard-susp", fullName: "Renamed", phone: "+919800000098", primaryService: "Cooking", verificationStatus: "APPROVED" });
      expect(upd.body.data.verificationStatus).toBe("SUSPENDED");
      expect(upd.body.data.fullName).toBe("Renamed");
    });

    it("never returns a full bank account or identity document number", async () => {
      await partner("ptr-hard-kyc");
      await PartnerKyc.create({
        partnerUid: "ptr-hard-kyc",
        bankAccount: { accountNumber: "998877665544", maskedAccountNumber: "••••••••5544", ifscCode: "HDFC0001234", accountHolderName: "K", bankName: "HDFC", verificationStatus: "PENDING" },
        documents: [{ documentType: "AADHAAR", documentNumber: "123412341234", documentUrl: "https://example.com/a.png", verificationStatus: "PENDING_VERIFICATION" }],
      });
      const res = await request(app).get("/v1/admin/partners/ptr-hard-kyc/kyc").set(as("PARTNER_MANAGER"));
      expect(res.status).toBe(200);
      const body = JSON.stringify(res.body);
      expect(body).not.toContain("998877665544");
      expect(body).not.toContain("123412341234");
      expect(res.body.data.kyc.bankAccount.maskedAccountNumber).toBe("••••••••5544");
      expect(res.body.data.kyc.documents[0].documentNumber).toBe("XXXX1234");
    });

    it("reports measured ratings only — no profile default of 4.9", async () => {
      await partner("ptr-hard-norating");
      const res = await request(app).get("/v1/admin/partners?search=ptr-hard-norating").set(SUPER);
      const p = res.body.data.find((x: any) => x.uid === "ptr-hard-norating");
      expect(p.rating).toBeNull();
      expect(p.reviewCount).toBe(0);
    });
  });

  // ─── 5. Money paths ────────────────────────────────────────────────────────
  describe("5. Refunds, payouts and finance categories", () => {
    async function capturedBooking() {
      const b = await Booking.create(bookingFixture({ status: "CONFIRMED", paymentStatus: "PAID" }));
      await Payment.create({ bookingId: b.bookingId, customerUid: "usr-hard-01", amountPaise: 50000, currency: "INR", status: "CAPTURED", providerOrderId: `order_${b.bookingId}` });
      return b;
    }

    it("refunds exactly once under concurrent requests", async () => {
      const b = await capturedBooking();
      const send = () => request(app).post(`/v1/admin/payments/${b.bookingId}/refund`).set(as("FINANCE")).send({ reason: "dup click" });
      const results = await Promise.all([send(), send(), send()]);
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      expect(results.filter((r) => r.status === 409)).toHaveLength(2);
      expect(await AuditLog.countDocuments({ action: "PAYMENT_REFUNDED", "details.bookingId": b.bookingId })).toBe(1);
      const pay = await Payment.findOne({ bookingId: b.bookingId }).lean();
      expect(pay!.status).toBe("REFUNDED");
      expect(pay!.refundStatus).toBe("COMPLETED");
    });

    it("labels a test-mode refund as simulated rather than gateway-confirmed", async () => {
      const b = await capturedBooking();
      const res = await request(app).post(`/v1/admin/payments/${b.bookingId}/refund`).set(as("FINANCE")).send({ reason: "r" });
      expect(res.status).toBe(200);
      expect(res.body.data.simulated).toBe(true);
      expect(res.body.data.refundId).toMatch(/^rfnd_sim_/);
    });

    it("pays out what the worker app shows, and never pays the same booking twice", async () => {
      await partner("ptr-hard-pay");
      const b = await Booking.create(
        bookingFixture({ status: "COMPLETED", completedAt: new Date(), subtotalPaise: 40000, totalPaise: 42000, assignedPartner: { partnerUid: "ptr-hard-pay", name: "P" } }),
      );
      const expected = calculatePartnerJobEarnings(b.toObject());

      const [g1, g2] = await Promise.all([
        request(app).post("/v1/admin/payouts/generate").set(as("FINANCE")),
        request(app).post("/v1/admin/payouts/generate").set(as("FINANCE")),
      ]);
      expect([g1.status, g2.status].every((s) => [200, 201, 409].includes(s))).toBe(true);
      const again = await request(app).post("/v1/admin/payouts/generate").set(as("FINANCE"));
      expect(again.status).toBeLessThan(300);

      const payouts = await PartnerPayout.find({ bookingIds: b.bookingId }).lean();
      expect(payouts).toHaveLength(1);
      expect(payouts[0]!.netPayoutPaise).toBe(expected.netEarningsPaise);
      expect(payouts[0]!.incentivesPaise).toBe(expected.incentivesPaise);
    });

    it("settles a payout once, accepting the console's settlementRef field", async () => {
      await PartnerPayout.create({
        payoutId: "PO-HARD-SETTLE",
        partnerUid: "ptr-hard-settle",
        periodStart: new Date(),
        periodEnd: new Date(),
        grossEarningsPaise: 1000,
        netPayoutPaise: 990,
        deductionsPaise: 10,
        completedJobsCount: 1,
        bookingIds: ["HARD-settle-1"],
        status: "PENDING",
      });
      const send = (ref: string) => request(app).post("/v1/admin/payouts/PO-HARD-SETTLE/settle").set(as("FINANCE")).send({ settlementRef: ref });
      const results = await Promise.all([send("UTR-A"), send("UTR-B")]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const saved = await PartnerPayout.findOne({ payoutId: "PO-HARD-SETTLE" }).lean();
      expect(saved!.status).toBe("PAID");
      expect(["UTR-A", "UTR-B"]).toContain(saved!.utr);
    });

    it("keeps waived, pending and requested-refund money out of collected and completed figures", async () => {
      const before = (await request(app).get("/v1/admin/finance/summary").set(as("FINANCE"))).body.data.categories;
      await Booking.create(bookingFixture({ status: "COMPLETED", paymentStatus: "WAIVED", waivedAmountPaise: 30000, totalPaise: 30000 }));
      const pend = await Booking.create(bookingFixture({ status: "CONFIRMED", paymentStatus: "PAID" }));
      await Payment.create({ bookingId: pend.bookingId, customerUid: "u", amountPaise: 20000, currency: "INR", status: "CAPTURED", refundStatus: "PROCESSING", providerOrderId: `order_${pend.bookingId}` });
      const after = (await request(app).get("/v1/admin/finance/summary").set(as("FINANCE"))).body.data.categories;

      expect(after.waived.paise - before.waived.paise).toBe(30000);
      expect(after.refundsRequested.paise - before.refundsRequested.paise).toBe(20000);
      expect(after.refundsCompleted.paise).toBe(before.refundsCompleted.paise); // requested ≠ completed
      expect(after.paymentsCaptured.paise - before.paymentsCaptured.paise).toBe(20000);
      // Commission is reported signed, never clamped, so a loss stays visible.
      expect(after.platformCommission.paise).toBe(after.completedServiceValue.paise - after.workerEarnings.paise);
    });

    it("shows a loss when worker earnings exceed a discounted booking's value", async () => {
      await partner("ptr-hard-loss");
      const before = (await request(app).get("/v1/admin/finance/summary").set(as("FINANCE"))).body.data.categories;
      // ₹400 subtotal, ₹300 discount: worker earns 80% of ₹400 + ₹50 incentive − TDS, booking is worth ₹100.
      await Booking.create(bookingFixture({ status: "COMPLETED", subtotalPaise: 40000, discountPaise: 30000, totalPaise: 10000, assignedPartner: { partnerUid: "ptr-hard-loss", name: "P" } }));
      const after = (await request(app).get("/v1/admin/finance/summary").set(as("FINANCE"))).body.data.categories;
      const delta = after.platformCommission.paise - before.platformCommission.paise;
      expect(delta).toBe(10000 - (32000 + 5000 - 320));
      expect(delta).toBeLessThan(0);
    });
  });

  // ─── 6. Environment identity ───────────────────────────────────────────────
  describe("6. System status", () => {
    it("identifies the environment without exposing connection strings or keys", async () => {
      const res = await request(app).get("/v1/admin/system/status").set(as("READONLY_ANALYST"));
      expect(res.status).toBe(200);
      expect(res.body.data.database.name).toBe(mongoose.connection.name);
      expect(["local", "atlas", "remote", "unknown"]).toContain(res.body.data.database.hostClass);
      expect(res.body.data.payments.mode).toMatch(/^(not_configured|test|live|unknown)$/);
      const body = JSON.stringify(res.body);
      expect(body).not.toMatch(/mongodb(\+srv)?:\/\//);
      expect(body).not.toContain(KEY);
    });
  });
});
