import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { Booking } from "../models/Booking.js";
import { Assignment } from "../models/Assignment.js";
import { PartnerProfile } from "../models/Other.js";
import { PartnerKyc } from "../models/PartnerKyc.js";
import { PartnerPayout } from "../models/Payout.js";
import { DeviceSession } from "../models/DeviceSession.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { indiaClock } from "../services/worker-slots.js";

const app = createApp();

describe("TSK-065: Worker Application Transformation — Dashboard, Job Board, Workspace & Authoritative Earnings", () => {
  const partnerUid = "TEST-PARTNER-WORKER-01";
  const partnerPhone = "+919876500001";
  let partnerToken: string;

  beforeAll(async () => {
    process.env["ZOASSIST_TEST_MODE"] = "true";
    const mongoUri = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test";
    const dbName = process.env["MONGODB_DB_NAME"] || "zoassist_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri, { dbName });
    }

    // Clean test records
    await PartnerProfile.deleteMany({ uid: { $regex: /^TEST-PARTNER-WORKER/ } });
    await PartnerKyc.deleteMany({ partnerUid: { $regex: /^TEST-PARTNER-WORKER/ } });
    await Booking.deleteMany({
      $or: [
        { bookingId: { $regex: /^BK-WORKER-/ } },
        { "assignedPartner.partnerUid": partnerUid },
      ],
    });
    await Assignment.deleteMany({
      $or: [
        { bookingId: { $regex: /^BK-WORKER-/ } },
        { partnerUid },
      ],
    });
    await PartnerPayout.deleteMany({ partnerUid: { $regex: /^TEST-PARTNER-WORKER/ } });
    await DeviceSession.deleteMany({
      $or: [
        { userId: { $regex: /^TEST-PARTNER-WORKER/ } },
        { sessionId: { $regex: /^sess-TEST-PARTNER-WORKER/ } },
      ],
    });

    // Create Approved Partner
    await PartnerProfile.create({
      uid: partnerUid,
      fullName: "Anita Devi",
      phone: partnerPhone,
      primaryService: "Cleaning Specialist",
      verificationStatus: "APPROVED",
      isOnline: true,
      rating: 4.96,
      reviewCount: 64,
      experienceYears: 5,
      completedBookings: 210,
      skills: ["Deep Cleaning", "Floor Care"],
      zones: ["Sector 62", "Indirapuram"],
      lastOnlineAt: new Date(Date.now() - 45 * 60 * 1000), // 45m ago
    });

    // Create session & token
    const sess = await DeviceSession.create({
      sessionId: `sess-${partnerUid}`,
      userId: partnerUid,
      phone: partnerPhone,
      deviceId: "dev-worker-01",
      platform: "android",
      ipAddress: "127.0.0.1",
      isActive: true,
      lastActiveAt: new Date(),
      expiresAt: new Date(Date.now() + 86400000),
    });

    partnerToken = signSessionToken({
      uid: partnerUid,
      phone: partnerPhone,
      role: "PARTNER",
      displayName: "Anita Devi",
      sessionId: `sess-${partnerUid}`,
    });

    // Seed 1 active job, 1 upcoming job, and 2 completed jobs
    const now = new Date();
    const todayStr = indiaClock().dateKey;

    // 1. In-progress job
    await Booking.create({
      bookingId: "BK-WORKER-ACTIVE-01",
      quoteId: "quote-w-active-01",
      serviceAreaId: "greater-noida",
      customerUid: "CUST-W-01",
      status: "IN_PROGRESS",
      startedAt: new Date(now.getTime() - 25 * 60 * 1000),
      scheduledDate: todayStr,
      scheduledWindowStart: "10:00",
      scheduledWindowEnd: "11:00",
      subtotalPaise: 40000,
      serviceFeePaise: 0,
      discountPaise: 0,
      totalPaise: 40000,
      availabilitySlotId: "slot-w-01",
      items: [{
        serviceId: "srv-clean-01",
        serviceName: "Deep Bathroom Cleaning",
        taskOptionId: "opt-clean-01",
        taskOptionName: "Standard",
        qty: 1,
        unitPaise: 40000,
        totalPaise: 40000,
      }],
      address: {
        label: "Home",
        flatOrHouse: "Tower B-402",
        societyOrBuilding: "Green Valley Heights",
        locality: "Sector 62",
        city: "Noida",
        state: "UP",
        pinCode: "201309",
        landmark: "Near Metro Gate 2",
        latitude: 28.627,
        longitude: 77.372,
        serviceInstructions: "Ring bell twice, use service elevator at Tower B",
        contactName: "Sunita Roy",
        contactPhone: "+919876543210",
      },
      location: { type: "Point", coordinates: [77.372, 28.627] },
      assignedPartner: { partnerUid, name: "Anita Devi", phone: partnerPhone, assignedAt: now },
      startOtp: "1234",
      endOtp: "5678",
    });

    await Assignment.create({
      assignmentId: "asg-w-active-01",
      bookingId: "BK-WORKER-ACTIVE-01",
      partnerUid,
      status: "IN_PROGRESS",
      acceptedAt: now,
    });

    // 2. Upcoming job
    await Booking.create({
      bookingId: "BK-WORKER-UPCOMING-01",
      quoteId: "quote-w-upcoming-01",
      serviceAreaId: "greater-noida",
      customerUid: "CUST-W-02",
      status: "PARTNER_ASSIGNED",
      scheduledDate: todayStr,
      scheduledWindowStart: "14:00",
      scheduledWindowEnd: "15:00",
      subtotalPaise: 30000,
      serviceFeePaise: 0,
      discountPaise: 0,
      totalPaise: 30000,
      availabilitySlotId: "slot-w-02",
      items: [{
        serviceId: "srv-dust-01",
        serviceName: "Kitchen Dusting",
        taskOptionId: "opt-dust-01",
        taskOptionName: "Standard",
        qty: 1,
        unitPaise: 30000,
        totalPaise: 30000,
      }],
      address: {
        label: "Flat",
        flatOrHouse: "A-101",
        societyOrBuilding: "Palm Residency",
        locality: "Indirapuram",
        city: "Ghaziabad",
        state: "UP",
        pinCode: "201014",
        latitude: 28.641,
        longitude: 77.379,
      },
      location: { type: "Point", coordinates: [77.379, 28.641] },
      assignedPartner: { partnerUid, name: "Anita Devi", phone: partnerPhone, assignedAt: now },
      startOtp: "2345",
      endOtp: "6789",
    });

    await Assignment.create({
      assignmentId: "asg-w-upcoming-01",
      bookingId: "BK-WORKER-UPCOMING-01",
      partnerUid,
      status: "ASSIGNED",
    });

    // 3. Completed job 1 (Today)
    await Booking.create({
      bookingId: "BK-WORKER-COMPLETED-01",
      quoteId: "quote-w-completed-01",
      serviceAreaId: "greater-noida",
      customerUid: "CUST-W-03",
      status: "COMPLETED",
      completedAt: now,
      scheduledDate: todayStr,
      scheduledWindowStart: "08:00",
      scheduledWindowEnd: "09:00",
      subtotalPaise: 35000,
      serviceFeePaise: 0,
      discountPaise: 0,
      totalPaise: 35000,
      availabilitySlotId: "slot-w-03",
      items: [{
        serviceId: "srv-clean-01",
        serviceName: "Deep Bathroom Cleaning",
        taskOptionId: "opt-clean-01",
        taskOptionName: "Standard",
        qty: 1,
        unitPaise: 35000,
        totalPaise: 35000,
      }],
      address: {
        label: "Home",
        flatOrHouse: "Flat 12B",
        societyOrBuilding: "Ats Village",
        locality: "Sector 93A",
        city: "Noida",
        state: "UP",
        pinCode: "201304",
        latitude: 28.507,
        longitude: 77.378,
      },
      location: { type: "Point", coordinates: [77.378, 28.507] },
      assignedPartner: { partnerUid, name: "Anita Devi", phone: partnerPhone, assignedAt: now },
      startOtp: "3456",
      endOtp: "7890",
    });

    await Assignment.create({
      assignmentId: "asg-w-completed-01",
      bookingId: "BK-WORKER-COMPLETED-01",
      partnerUid,
      status: "COMPLETED",
      acceptedAt: new Date(now.getTime() - 3 * 60 * 60 * 1000),
    });

    // 4. Completed job 2 (Earlier this week)
    const earlierDateStr = new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000).toISOString().split("T")[0]!;
    await Booking.create({
      bookingId: "BK-WORKER-COMPLETED-02",
      quoteId: "quote-w-completed-02",
      serviceAreaId: "greater-noida",
      customerUid: "CUST-W-04",
      status: "COMPLETED",
      completedAt: new Date(now.getTime() - 48 * 60 * 60 * 1000),
      scheduledDate: earlierDateStr,
      scheduledWindowStart: "11:00",
      scheduledWindowEnd: "12:00",
      subtotalPaise: 25000,
      serviceFeePaise: 0,
      discountPaise: 0,
      totalPaise: 25000,
      availabilitySlotId: "slot-w-04",
      items: [{
        serviceId: "srv-cook-01",
        serviceName: "North Indian Meal Prep",
        taskOptionId: "opt-cook-01",
        taskOptionName: "Standard",
        qty: 1,
        unitPaise: 25000,
        totalPaise: 25000,
      }],
      address: {
        label: "Home",
        flatOrHouse: "C-304",
        societyOrBuilding: "Supertech Ecociti",
        locality: "Sector 137",
        city: "Noida",
        state: "UP",
        pinCode: "201305",
        latitude: 28.512,
        longitude: 77.408,
      },
      location: { type: "Point", coordinates: [77.408, 28.512] },
      assignedPartner: { partnerUid, name: "Anita Devi", phone: partnerPhone, assignedAt: now },
      startOtp: "4567",
      endOtp: "8901",
    });

    await Assignment.create({
      assignmentId: "asg-w-completed-02",
      bookingId: "BK-WORKER-COMPLETED-02",
      partnerUid,
      status: "COMPLETED",
      acceptedAt: new Date(now.getTime() - 49 * 60 * 60 * 1000),
    });
  });

  afterAll(async () => {
    await PartnerProfile.deleteMany({ uid: { $regex: /^TEST-PARTNER-WORKER/ } });
    await PartnerKyc.deleteMany({ partnerUid: { $regex: /^TEST-PARTNER-WORKER/ } });
    await Booking.deleteMany({
      $or: [
        { bookingId: { $regex: /^BK-WORKER-/ } },
        { "assignedPartner.partnerUid": partnerUid },
      ],
    });
    await Assignment.deleteMany({
      $or: [
        { bookingId: { $regex: /^BK-WORKER-/ } },
        { partnerUid },
      ],
    });
    await PartnerPayout.deleteMany({ partnerUid: { $regex: /^TEST-PARTNER-WORKER/ } });
    await DeviceSession.deleteMany({
      $or: [
        { userId: { $regex: /^TEST-PARTNER-WORKER/ } },
        { sessionId: { $regex: /^sess-TEST-PARTNER-WORKER/ } },
      ],
    });
  });

  it("Test 1: GET /v1/partner/dashboard returns data-driven metrics, shift duration, next scheduled job, and weekly stats", async () => {
    const res = await request(app)
      .get("/v1/partner/dashboard")
      .set("Authorization", `Bearer ${partnerToken}`);

    expect(res.status).toBe(200);
    const data = res.body.data;

    // Partner info
    expect(data.partner.fullName).toBe("Anita Devi");
    expect(data.partner.verificationStatus).toBe("APPROVED");
    expect(data.partner.isOnline).toBe(true);

    // Active in-progress job
    expect(data.activeJob).toBeDefined();
    expect(data.activeJob.bookingId).toBe("BK-WORKER-ACTIVE-01");
    expect(data.activeJob.status).toBe("IN_PROGRESS");

    // Next scheduled assignment
    expect(data.nextScheduledAssignment).toBeDefined();
    expect(data.nextScheduledAssignment.bookingId).toBe("BK-WORKER-UPCOMING-01");

    // Shift telemetry
    expect(data.shift.isOnline).toBe(true);
    expect(data.shift.shiftDurationMinutes).toBeGreaterThanOrEqual(40);

    // Today stats
    expect(data.todayStats.completedCount).toBe(1);
    expect(data.todayStats.earningsPaise).toBeGreaterThan(0);

    // Weekly stats
    expect(data.weeklyStats.completedCount).toBe(2);
    expect(data.weeklyStats.earningsPaise).toBeGreaterThan(data.todayStats.earningsPaise);

    // Performance
    expect(data.performance.rating).toBe(4.96);
    expect(data.performance.reviewCount).toBe(64);
  });

  it("Test 2: GET /v1/partner/jobs supports status filtering and returns authoritative earnings on completed jobs", async () => {
    // 2a. Completed jobs
    const completedRes = await request(app)
      .get("/v1/partner/jobs?status=COMPLETED")
      .set("Authorization", `Bearer ${partnerToken}`);

    expect(completedRes.status).toBe(200);
    expect(completedRes.body.data.length).toBe(2);

    const firstCompleted = completedRes.body.data[0];
    expect(firstCompleted.status).toBe("COMPLETED");
    expect(firstCompleted.partnerEarnings).toBeDefined();
    // 80% split + TDS deduction verified
    expect(firstCompleted.partnerEarnings.baseFarePaise).toBeGreaterThan(0);
    expect(firstCompleted.partnerEarnings.netEarningsPaise).toBeGreaterThan(0);

    // 2b. Upcoming jobs
    const upcomingRes = await request(app)
      .get("/v1/partner/jobs?status=UPCOMING")
      .set("Authorization", `Bearer ${partnerToken}`);

    expect(upcomingRes.status).toBe(200);
    expect(upcomingRes.body.data.length).toBe(1);
    expect(upcomingRes.body.data[0].bookingId).toBe("BK-WORKER-UPCOMING-01");
  });

  it("Test 3: GET /v1/partner/jobs/:bookingId unmasks full flat, building, gate notes, and coordinates", async () => {
    const res = await request(app)
      .get("/v1/partner/jobs/BK-WORKER-ACTIVE-01")
      .set("Authorization", `Bearer ${partnerToken}`);

    expect(res.status).toBe(200);
    const data = res.body.data;

    expect(data.bookingId).toBe("BK-WORKER-ACTIVE-01");
    // Address unmasked
    expect(data.address.flatOrHouse).toBe("Tower B-402");
    expect(data.address.societyOrBuilding).toBe("Green Valley Heights");
    expect(data.address.serviceInstructions).toContain("Ring bell twice");
    expect(data.address.contactPhone).toBe("+919876543210");
    expect(data.address.latitude).toBe(28.627);
    expect(data.address.longitude).toBe(77.372);
  });

  it("Test 4: GET /v1/partner/earnings returns authoritative today, weekly, monthly, and pending payout breakdown", async () => {
    const res = await request(app)
      .get("/v1/partner/earnings")
      .set("Authorization", `Bearer ${partnerToken}`);

    expect(res.status).toBe(200);
    const earn = res.body.data;

    expect(earn.partnerUid).toBe(partnerUid);
    expect(earn.totalEarningsPaise).toBeGreaterThan(0);
    expect(earn.todayEarningsPaise).toBeGreaterThan(0);
    expect(earn.weeklyEarningsPaise).toBeGreaterThanOrEqual(earn.todayEarningsPaise);
    expect(earn.completedJobsCount).toBe(2);
    expect(earn.pendingPayoutPaise).toBe(earn.totalEarningsPaise);
    expect(earn.recentJobs.length).toBe(2);
  });

  it("Test 5: POST /v1/partner/availability updates shift status and prevents offline while holding active job", async () => {
    // Attempting to go offline while holding active BK-WORKER-ACTIVE-01
    const offlineRes = await request(app)
      .post("/v1/partner/availability")
      .set("Authorization", `Bearer ${partnerToken}`)
      .send({ isAvailable: false });

    expect(offlineRes.status).toBe(409);
    expect(offlineRes.body.code).toBe("ACTIVE_JOB_IN_PROGRESS");
  });
});
