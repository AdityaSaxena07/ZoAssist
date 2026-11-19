/**
 * Worker lifecycle integrity: doorstep privacy, cancellation/acceptance races, OTP enforcement.
 *
 * P0 remediation suite (2026-11-19 admin acceptance report). Every test targets one defect:
 *  - Privacy: before arrival a worker must never receive flat/house number, phone, gate
 *    instructions or service instructions from any worker endpoint.
 *  - Races: an acceptance or status update must never revive a cancelled booking; two workers
 *    can never both hold the booking; retries never duplicate an acceptance.
 *  - OTP: start/completion happen only through a correct, not-yet-consumed OTP; a missing OTP
 *    never permits the transition; parallel guesses cannot exceed the attempt limit.
 *
 * Fixtures use the LCI- / ptr-lci- / usr-lci- prefixes and are removed before each test.
 */
import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { Booking } from "../models/Booking.js";
import { Assignment } from "../models/Assignment.js";
import { PartnerProfile } from "../models/Other.js";

const app = createApp();
const KEY = "zoassist-lci-suite-admin-key-0123456789ab";
const A = "ptr-lci-a";
const B = "ptr-lci-b";
const FLAT = "Flat-LCI-9C";
const PHONE = "+919811077770";
const SPECIAL = "LCI gate code 4455 - ring twice"; // booking.specialInstructions (address has no gate field)
const SERVICE_NOTE = "LCI dog is friendly";
const START_OTP = "5813";
const END_OTP = "2469";
const MAX_OTP_ATTEMPTS = 5;

const auth = (uid: string) => `Bearer ${signSessionToken({ uid, role: "PARTNER", phone: "+919800000401" } as any)}`;
const SECRETS = [FLAT, PHONE, SPECIAL, SERVICE_NOTE];
const leaked = (body: unknown) => SECRETS.filter((s) => JSON.stringify(body ?? {}).includes(s));

let seq = 0;
async function booking(over: Record<string, unknown> = {}) {
  seq += 1;
  const bookingId = `LCI-${Date.now().toString(36)}-${seq}`;
  await Booking.create({
    bookingId, quoteId: `q-${bookingId}`, customerUid: "usr-lci-1", serviceAreaId: "greater-noida",
    items: [{ serviceId: "cleaning", serviceName: "Deep Cleaning", taskOptionId: "o", taskOptionName: "1 BHK", qty: 1, unitPaise: 30000, totalPaise: 30000 }],
    address: { label: "Home", flatOrHouse: FLAT, societyOrBuilding: "LCI Towers", locality: "Sector 62", city: "Greater Noida", state: "UP", pinCode: "201309", latitude: 28.47, longitude: 77.5, contactName: "LCI Customer", contactPhone: PHONE, serviceInstructions: SERVICE_NOTE },
    specialInstructions: SPECIAL,
    location: { type: "Point", coordinates: [77.5, 28.47] },
    scheduledDate: "2026-11-29", scheduledWindowStart: "10:00", scheduledWindowEnd: "11:00", availabilitySlotId: "slot-lci",
    subtotalPaise: 30000, serviceFeePaise: 0, discountPaise: 0, totalPaise: 30000, status: "PARTNER_ASSIGNED", paymentStatus: "PAID",
    amountPaidPaise: 30000, startOtp: START_OTP, endOtp: END_OTP,
    assignedPartner: { partnerUid: A, name: "LCI A", phone: "+919800000401" },
    ...over,
  });
  return bookingId;
}
async function assignment(bookingId: string, partnerUid: string, status: string, over: Record<string, unknown> = {}) {
  await (Assignment as any).create({
    assignmentId: `ASG-${bookingId}-${partnerUid}`, bookingId, partnerUid, status,
    offeredAt: new Date(), assignmentExpiresAt: new Date(Date.now() + 45000), ...over,
  });
}
const B_ = (id: string) => Booking.findOne({ bookingId: id }).lean() as any;
const accept = (id: string, uid: string) => request(app).post(`/v1/partner/jobs/${id}/accept`).set("Authorization", auth(uid));
const status = (id: string, uid: string, s: string) => request(app).post(`/v1/partner/jobs/${id}/status`).set("Authorization", auth(uid)).send({ status: s });
const otp = (id: string, uid: string, type: "START" | "END", code: string) => request(app).post(`/v1/partner/jobs/${id}/verify-otp`).set("Authorization", auth(uid)).send({ type, otp: code });

describe("Worker lifecycle integrity (P0)", () => {
  const originalEnv = { ...process.env };
  beforeAll(async () => {
    process.env["ADMIN_API_KEY"] = KEY;
    process.env["ZOASSIST_TEST_MODE"] = "true";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(process.env["MONGODB_URI"]!, { dbName: process.env["MONGODB_DB_NAME"]! });
    }
    // Guard: this suite may only ever run against the isolated acceptance database.
    expect(mongoose.connection.name).toBe("zoassist_e2e");
  });
  afterAll(() => { process.env = { ...originalEnv }; });
  beforeEach(async () => {
    process.env["ADMIN_API_KEY"] = KEY;
    await Booking.deleteMany({ bookingId: /^LCI-/ });
    await Assignment.deleteMany({ bookingId: /^LCI-/ });
    await PartnerProfile.deleteMany({ uid: /^ptr-lci-/ });
    for (const uid of [A, B]) {
      await PartnerProfile.create({ uid, fullName: `LCI ${uid}`, phone: "+919800000401", primaryService: "cleaning", verificationStatus: "APPROVED", isOnline: true, zones: ["greater-noida"] });
    }
  });

  // ─── Privacy ─────────────────────────────────────────────────────────────
  describe("doorstep privacy before arrival", () => {
    const PRE_ARRIVAL: [string, string][] = [
      ["OFFERED", "PARTNER_ASSIGNED"],
      ["ASSIGNED", "PARTNER_ASSIGNED"],
      ["ACCEPTED", "PARTNER_ASSIGNED"],
      ["EN_ROUTE", "PARTNER_EN_ROUTE"],
    ];
    it.each(PRE_ARRIVAL)("assignment %s / booking %s: no worker endpoint reveals flat, phone or instructions", async (asg, bk) => {
      const id = await booking({ status: bk });
      await assignment(id, A, asg);
      const responses = {
        detail: await request(app).get(`/v1/partner/jobs/${id}`).set("Authorization", auth(A)),
        list: await request(app).get("/v1/partner/jobs").set("Authorization", auth(A)),
        dashboard: await request(app).get("/v1/partner/dashboard").set("Authorization", auth(A)),
      };
      expect(responses.detail.status).toBe(200);
      for (const [name, res] of Object.entries(responses)) expect(leaked(res.body), `${name} leaked`).toEqual([]);
      // Locality is permitted before arrival.
      expect(JSON.stringify(responses.detail.body)).toContain("Sector 62");
    });

    it("mutation responses before arrival reveal nothing private", async () => {
      const id = await booking();
      await assignment(id, A, "OFFERED");
      const acc = await accept(id, A);
      expect(acc.status).toBe(200);
      const enr = await status(id, A, "EN_ROUTE");
      expect(enr.status).toBe(200);
      expect(leaked(acc.body)).toEqual([]);
      expect(leaked(enr.body)).toEqual([]);
    });

    it.each([["ARRIVED", "PARTNER_ARRIVED"], ["IN_PROGRESS", "IN_PROGRESS"]])("assignment %s: the job detail reveals the doorstep details the policy allows", async (asg, bk) => {
      const id = await booking({ status: bk });
      await assignment(id, A, asg);
      const res = await request(app).get(`/v1/partner/jobs/${id}`).set("Authorization", auth(A));
      expect(res.status).toBe(200);
      expect(res.body.data.address.flatOrHouse).toBe(FLAT);
      expect(res.body.data.address.serviceInstructions).toBe(SERVICE_NOTE);
      expect(res.body.data.address.contactPhone).toBe(PHONE);
      expect(res.body.data.specialInstructions).toBe(SPECIAL);
    });

    it("a worker without a live assignment cannot read the job at all", async () => {
      const id = await booking();
      await assignment(id, A, "CANCELLED");
      const res = await request(app).get(`/v1/partner/jobs/${id}`).set("Authorization", auth(A));
      expect(res.status).toBe(403);
      expect(leaked(res.body)).toEqual([]);
    });
  });

  // ─── Cancellation / acceptance races ────────────────────────────────────
  describe("acceptance and cancellation", () => {
    it("a cancelled booking cannot be accepted, even while its offer is still open", async () => {
      const id = await booking({ status: "CANCELLED" });
      await assignment(id, A, "OFFERED");
      const res = await accept(id, A);
      expect(res.status).toBe(409);
      expect((await B_(id)).status).toBe("CANCELLED");
      expect(await Assignment.countDocuments({ bookingId: id, status: "ACCEPTED" })).toBe(0);
    });

    it("a withdrawn or expired offer cannot be accepted", async () => {
      const withdrawn = await booking();
      await assignment(withdrawn, A, "CANCELLED");
      expect((await accept(withdrawn, A)).status).toBeGreaterThanOrEqual(400);
      const expired = await booking();
      await assignment(expired, A, "OFFERED", { assignmentExpiresAt: new Date(Date.now() - 1000) });
      expect((await accept(expired, A)).status).toBe(410);
      expect(await Assignment.countDocuments({ bookingId: { $in: [withdrawn, expired] }, status: "ACCEPTED" })).toBe(0);
    });

    it("two workers holding offers cannot both accept the same booking", async () => {
      const id = await booking();
      await assignment(id, A, "OFFERED");
      await assignment(id, B, "OFFERED");
      const [ra, rb] = await Promise.all([accept(id, A), accept(id, B)]);
      expect([ra.status, rb.status].filter((s) => s === 200)).toHaveLength(1);
      expect(await Assignment.countDocuments({ bookingId: id, status: "ACCEPTED" })).toBe(1);
      const winner = (await Assignment.findOne({ bookingId: id, status: "ACCEPTED" }).lean())!.partnerUid;
      expect((await B_(id)).assignedPartner.partnerUid).toBe(winner);
    });

    it("a delayed acceptance cannot overwrite a cancellation under concurrency", async () => {
      for (let round = 0; round < 8; round++) {
        const id = await booking();
        await assignment(id, A, "OFFERED");
        const [cancel] = await Promise.all([
          request(app).post(`/v1/admin/bookings/${id}/status`).set("x-admin-key", KEY).send({ status: "CANCELLED", note: "race" }),
          accept(id, A),
        ]);
        const b = await B_(id);
        const accepted = await Assignment.countDocuments({ bookingId: id, status: "ACCEPTED" });
        if (cancel.status === 200) {
          expect(b.status, `round ${round}`).toBe("CANCELLED");
          expect(accepted, `round ${round}`).toBe(0);
        } else {
          expect(b.status, `round ${round}`).not.toBe("CANCELLED");
        }
      }
    });

    it("retried acceptance never duplicates the assignment", async () => {
      const id = await booking();
      await assignment(id, A, "OFFERED");
      const results = await Promise.all([accept(id, A), accept(id, A), accept(id, A)]);
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      expect(await Assignment.countDocuments({ bookingId: id, partnerUid: A })).toBe(1);
      const asg = await Assignment.findOne({ bookingId: id, partnerUid: A }).lean();
      expect(asg!.statusHistory.filter((h: any) => h.status === "ACCEPTED")).toHaveLength(1);
    });

    it("a worker status update cannot revive a cancelled booking", async () => {
      const id = await booking({ status: "CANCELLED" });
      await assignment(id, A, "ACCEPTED"); // cancellation committed, assignment not yet closed
      const res = await status(id, A, "EN_ROUTE");
      expect(res.status).toBe(409);
      expect((await B_(id)).status).toBe("CANCELLED");
    });
  });

  // ─── OTP enforcement ────────────────────────────────────────────────────
  describe("start and completion require a valid, unconsumed OTP", () => {
    it.each([
      ["IN_PROGRESS", "PARTNER_ARRIVED", "ARRIVED", { startOtp: null }],
      ["COMPLETED", "IN_PROGRESS", "IN_PROGRESS", { endOtp: null }],
      ["IN_PROGRESS", "PARTNER_ARRIVED", "ARRIVED", {}],
      ["COMPLETED", "IN_PROGRESS", "IN_PROGRESS", {}],
    ])("the status endpoint never sets %s (booking %s), with or without a stored OTP", async (target, bk, asg, over) => {
      const id = await booking({ status: bk, ...over });
      await assignment(id, A, asg);
      const res = await status(id, A, target);
      expect(res.status).toBe(400);
      expect((await B_(id)).status).toBe(bk);
    });

    it("a missing stored OTP blocks verification without consuming an attempt", async () => {
      const id = await booking({ status: "PARTNER_ARRIVED", startOtp: null });
      await assignment(id, A, "ARRIVED");
      const res = await otp(id, A, "START", "0000");
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect((await B_(id)).status).toBe("PARTNER_ARRIVED");
    });

    it("an incorrect OTP changes nothing but the attempt counter", async () => {
      const id = await booking({ status: "PARTNER_ARRIVED" });
      await assignment(id, A, "ARRIVED");
      const res = await otp(id, A, "START", "0000");
      expect(res.status).toBe(400);
      const b = await B_(id);
      expect(b.status).toBe("PARTNER_ARRIVED");
      expect(b.startOtpAttempts).toBe(1);
    });

    it("valid OTPs start and complete once; consumed OTPs cannot be replayed", async () => {
      const id = await booking({ status: "PARTNER_ARRIVED" });
      await assignment(id, A, "ARRIVED");
      expect((await otp(id, A, "START", START_OTP)).status).toBe(200);
      expect((await B_(id)).status).toBe("IN_PROGRESS");
      expect((await otp(id, A, "START", START_OTP)).status).toBe(400);
      expect((await otp(id, A, "END", END_OTP)).status).toBe(200);
      expect((await B_(id)).status).toBe("COMPLETED");
      expect((await otp(id, A, "END", END_OTP)).status).toBeGreaterThanOrEqual(400);
      expect((await otp(id, A, "START", START_OTP)).status).toBeGreaterThanOrEqual(400);
    });

    it("concurrent correct START requests transition exactly once", async () => {
      const id = await booking({ status: "PARTNER_ARRIVED" });
      await assignment(id, A, "ARRIVED");
      const results = await Promise.all(Array.from({ length: 5 }, () => otp(id, A, "START", START_OTP)));
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      const asg = await Assignment.findOne({ bookingId: id, partnerUid: A }).lean();
      expect(asg!.statusHistory.filter((h: any) => h.status === "IN_PROGRESS")).toHaveLength(1);
    });

    it("parallel wrong guesses cannot exceed the attempt limit", async () => {
      const id = await booking({ status: "PARTNER_ARRIVED" });
      await assignment(id, A, "ARRIVED");
      const guesses = Array.from({ length: 12 }, (_, i) => String(1000 + i));
      const results = await Promise.all(guesses.map((g) => otp(id, A, "START", g)));
      const compared = results.filter((r) => r.status === 400).length;
      expect(compared).toBeLessThanOrEqual(MAX_OTP_ATTEMPTS);
      expect(results.filter((r) => r.status === 429).length).toBe(12 - compared);
      expect((await B_(id)).startOtpAttempts).toBe(MAX_OTP_ATTEMPTS);
      // Locked: even the correct OTP is refused now.
      expect((await otp(id, A, "START", START_OTP)).status).toBe(429);
    });

    it("a correct END OTP cannot complete a booking cancelled mid-service", async () => {
      const id = await booking({ status: "CANCELLED" });
      await assignment(id, A, "IN_PROGRESS"); // cancellation committed, assignment not yet closed
      const res = await otp(id, A, "END", END_OTP);
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect((await B_(id)).status).toBe("CANCELLED");
    });
  });
});
