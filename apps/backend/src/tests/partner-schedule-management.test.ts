/**
 * TSK-WORKER-SCHEDULE-001: Worker Availability & Shift Management API Test Suite
 *
 * Validates partner schedule endpoints:
 *  - GET /v1/partner/schedule
 *  - PUT /v1/partner/schedule
 *  - POST /v1/partner/schedule/overrides
 *  - DELETE /v1/partner/schedule/overrides/:date
 *  - GET /v1/partner/schedule/reservations
 */
import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { PartnerProfile } from "../models/Other.js";
import { WorkerSchedule, WorkerSlotReservation } from "../models/WorkerSlot.js";
import { connectMongo } from "../lib/mongodb.js";

const app = createApp();
const TEST_PARTNER_UID = "ptr-sched-test-101";
const OTHER_PARTNER_UID = "ptr-sched-test-102";
const SERVICE_AREA = "sched-test-area";

const partnerAuth = (uid: string = TEST_PARTNER_UID) =>
  `Bearer ${signSessionToken({ uid, role: "PARTNER", phone: "+919800000777" } as any)}`;

describe("TSK-WORKER-SCHEDULE-001: Worker Availability & Schedule Management API", () => {
  beforeAll(async () => {
    await connectMongo();
  });

  afterAll(async () => {
    await WorkerSchedule.deleteMany({ partnerUid: { $in: [TEST_PARTNER_UID, OTHER_PARTNER_UID] } });
    await WorkerSlotReservation.deleteMany({ partnerUid: { $in: [TEST_PARTNER_UID, OTHER_PARTNER_UID] } });
    await PartnerProfile.deleteMany({ uid: { $in: [TEST_PARTNER_UID, OTHER_PARTNER_UID] } });
  });

  beforeEach(async () => {
    await WorkerSchedule.deleteMany({ partnerUid: { $in: [TEST_PARTNER_UID, OTHER_PARTNER_UID] } });
    await WorkerSlotReservation.deleteMany({ partnerUid: { $in: [TEST_PARTNER_UID, OTHER_PARTNER_UID] } });
    await PartnerProfile.deleteMany({ uid: { $in: [TEST_PARTNER_UID, OTHER_PARTNER_UID] } });

    await PartnerProfile.create({
      uid: TEST_PARTNER_UID,
      fullName: "Schedule Specialist",
      phone: "+919800000777",
      primaryService: "general-housekeeping",
      skills: ["general-housekeeping"],
      verificationStatus: "APPROVED",
      serviceAreaId: SERVICE_AREA,
      zones: [SERVICE_AREA],
      isOnline: true,
      dutyState: "AVAILABLE",
    });
  });

  describe("1. GET /v1/partner/schedule", () => {
    it("fails with 401 when no token is provided", async () => {
      const res = await request(app).get("/v1/partner/schedule");
      expect(res.status).toBe(401);
    });

    it("returns default schedule initialized for the specialist", async () => {
      const res = await request(app)
        .get("/v1/partner/schedule")
        .set("Authorization", partnerAuth());

      expect(res.status).toBe(200);
      expect(res.body.data).toBeDefined();
      expect(res.body.data.partnerUid).toBe(TEST_PARTNER_UID);
      expect(res.body.data.weeklySchedule).toHaveLength(7);
      expect(res.body.data.bufferMinutes).toBe(15);
      expect(res.body.data.maxDailyBookings).toBe(6);
      expect(res.body.data.isActive).toBe(true);

      // Verify Monday (dayOfWeek = 1) is active with default 09:00 - 19:00
      const monday = res.body.data.weeklySchedule.find((s: any) => s.dayOfWeek === 1);
      expect(monday).toBeDefined();
      expect(monday.isWorking).toBe(true);
      expect(monday.shifts[0]).toEqual({ start: "09:00", end: "19:00" });

      // Verify Sunday (dayOfWeek = 0) is not working by default
      const sunday = res.body.data.weeklySchedule.find((s: any) => s.dayOfWeek === 0);
      expect(sunday.isWorking).toBe(false);
      expect(sunday.shifts).toHaveLength(0);
    });
  });

  describe("2. PUT /v1/partner/schedule", () => {
    it("rejects invalid time formats with 400", async () => {
      const res = await request(app)
        .put("/v1/partner/schedule")
        .set("Authorization", partnerAuth())
        .send({
          weeklySchedule: [
            {
              dayOfWeek: 1,
              isWorking: true,
              shifts: [{ start: "25:00", end: "18:00" }],
            },
          ],
        });

      expect(res.status).toBe(400);
      expect(res.body.error).toContain("Invalid schedule payload");
    });

    it("rejects shifts where end is before or equal to start with 400", async () => {
      const res = await request(app)
        .put("/v1/partner/schedule")
        .set("Authorization", partnerAuth())
        .send({
          weeklySchedule: [
            {
              dayOfWeek: 1,
              isWorking: true,
              shifts: [{ start: "14:00", end: "10:00" }],
            },
          ],
        });

      expect(res.status).toBe(400);
      expect(res.body.error).toContain("Invalid schedule payload");
    });

    it("successfully updates weekly schedule and buffer parameters", async () => {
      const newWeekly = [
        {
          dayOfWeek: 1,
          isWorking: true,
          shifts: [
            { start: "08:00", end: "12:00" },
            { start: "14:00", end: "18:00" },
          ],
        },
        {
          dayOfWeek: 2,
          isWorking: true,
          shifts: [{ start: "10:00", end: "16:00" }],
        },
      ];

      const res = await request(app)
        .put("/v1/partner/schedule")
        .set("Authorization", partnerAuth())
        .send({
          weeklySchedule: newWeekly,
          bufferMinutes: 20,
          maxDailyBookings: 8,
          isActive: true,
        });

      expect(res.status).toBe(200);
      expect(res.body.data.bufferMinutes).toBe(20);
      expect(res.body.data.maxDailyBookings).toBe(8);

      const mon = res.body.data.weeklySchedule.find((s: any) => s.dayOfWeek === 1);
      expect(mon.shifts).toHaveLength(2);
      expect(mon.shifts[0]).toEqual({ start: "08:00", end: "12:00" });
      expect(mon.shifts[1]).toEqual({ start: "14:00", end: "18:00" });
    });
  });

  describe("3. POST & DELETE /v1/partner/schedule/overrides", () => {
    it("rejects invalid date format with 400", async () => {
      const res = await request(app)
        .post("/v1/partner/schedule/overrides")
        .set("Authorization", partnerAuth())
        .send({
          date: "25-12-2026",
          type: "HOLIDAY",
        });

      expect(res.status).toBe(400);
      expect(res.body.error).toContain("Invalid date override payload");
    });

    it("rejects unknown override type with 400", async () => {
      const res = await request(app)
        .post("/v1/partner/schedule/overrides")
        .set("Authorization", partnerAuth())
        .send({
          date: "2026-12-25",
          type: "VACATION_UNKNOWN",
        });

      expect(res.status).toBe(400);
    });

    it("adds a LEAVE override and verifies it in schedule", async () => {
      const res = await request(app)
        .post("/v1/partner/schedule/overrides")
        .set("Authorization", partnerAuth())
        .send({
          date: "2026-12-25",
          type: "LEAVE",
          reason: "Family gathering",
        });

      expect(res.status).toBe(200);
      expect(res.body.data.dateOverrides).toHaveLength(1);
      expect(res.body.data.dateOverrides[0].date).toBe("2026-12-25");
      expect(res.body.data.dateOverrides[0].type).toBe("LEAVE");
      expect(res.body.data.dateOverrides[0].reason).toBe("Family gathering");

      // Verify GET /v1/partner/schedule reflects the override
      const sched = await request(app)
        .get("/v1/partner/schedule")
        .set("Authorization", partnerAuth());
      expect(sched.body.data.dateOverrides).toHaveLength(1);
    });

    it("removes a date override using DELETE /v1/partner/schedule/overrides/:date", async () => {
      // First add the override
      await request(app)
        .post("/v1/partner/schedule/overrides")
        .set("Authorization", partnerAuth())
        .send({
          date: "2026-12-25",
          type: "HOLIDAY",
          reason: "Christmas Day",
        });

      // Now delete it
      const delRes = await request(app)
        .delete("/v1/partner/schedule/overrides/2026-12-25")
        .set("Authorization", partnerAuth());

      expect(delRes.status).toBe(200);
      expect(delRes.body.data.dateOverrides).toHaveLength(0);

      // Verify GET returns empty dateOverrides
      const sched = await request(app)
        .get("/v1/partner/schedule")
        .set("Authorization", partnerAuth());
      expect(sched.body.data.dateOverrides).toHaveLength(0);
    });

    it("rejects DELETE with invalid date format", async () => {
      const res = await request(app)
        .delete("/v1/partner/schedule/overrides/not-a-date")
        .set("Authorization", partnerAuth());

      expect(res.status).toBe(400);
    });
  });

  describe("4. GET /v1/partner/schedule/reservations", () => {
    it("returns empty array when partner has no reservations", async () => {
      const res = await request(app)
        .get("/v1/partner/schedule/reservations")
        .set("Authorization", partnerAuth());

      expect(res.status).toBe(200);
      expect(res.body.data).toEqual([]);
    });

    it("retrieves held and confirmed reservations for partner and isolates other partners", async () => {
      await WorkerSlotReservation.create([
        {
          reservationId: "res-test-01",
          bookingId: "b-test-01",
          partnerUid: TEST_PARTNER_UID,
          serviceAreaId: SERVICE_AREA,
          date: "2026-11-25",
          windowStart: "09:00",
          windowEnd: "11:00",
          startMinutes: 540,
          endMinutes: 660,
          bufferStartMinutes: 525,
          bufferEndMinutes: 675,
          status: "CONFIRMED",
        },
        {
          reservationId: "res-test-02",
          bookingId: "b-test-02",
          partnerUid: TEST_PARTNER_UID,
          serviceAreaId: SERVICE_AREA,
          date: "2026-11-26",
          windowStart: "14:00",
          windowEnd: "16:00",
          startMinutes: 840,
          endMinutes: 960,
          bufferStartMinutes: 825,
          bufferEndMinutes: 975,
          status: "HELD",
          heldUntil: new Date(Date.now() + 600000),
        },
        {
          reservationId: "res-other-01",
          bookingId: "b-other-01",
          partnerUid: OTHER_PARTNER_UID,
          serviceAreaId: SERVICE_AREA,
          date: "2026-11-25",
          windowStart: "09:00",
          windowEnd: "11:00",
          startMinutes: 540,
          endMinutes: 660,
          bufferStartMinutes: 525,
          bufferEndMinutes: 675,
          status: "CONFIRMED",
        },
      ]);

      // Query all reservations for test partner
      const allRes = await request(app)
        .get("/v1/partner/schedule/reservations")
        .set("Authorization", partnerAuth());

      expect(allRes.status).toBe(200);
      expect(allRes.body.data).toHaveLength(2);
      expect(allRes.body.data.map((r: any) => r.reservationId)).toEqual(["res-test-01", "res-test-02"]);

      // Query reservations filtered by specific date
      const dateRes = await request(app)
        .get("/v1/partner/schedule/reservations?date=2026-11-25")
        .set("Authorization", partnerAuth());

      expect(dateRes.status).toBe(200);
      expect(dateRes.body.data).toHaveLength(1);
      expect(dateRes.body.data[0].reservationId).toBe("res-test-01");
    });
  });
});
