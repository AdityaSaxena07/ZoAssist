import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { connectMongo } from "../lib/mongodb.js";
import { UserProfile } from "../models/UserProfile.js";
import { DeviceSession } from "../models/DeviceSession.js";
import { Booking } from "../models/Booking.js";
import { UserPass } from "../models/VisitPack.js";
import { SupportTicket } from "../models/SupportTicket.js";
import { AuditLog } from "../models/AuditLog.js";
import { PartnerProfile } from "../models/Other.js";
import { signSessionToken } from "../lib/jwt-session.js";

const TEST_DB_URI = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test";

describe("DPDPA 2023 Privacy & Customer Household Profiles (ZA-PRI-005 & ZA-CUS-017)", () => {
  const TEST_PHONE = "+919876543299";
  const OTHER_PHONE = "+919123456789";

  const PRIMARY_UID = `USR-TEST-PRI-${Date.now()}`;
  const OTHER_USER_UID = `USR-TEST-OTH-${Date.now()}`;
  const HOUSEHOLD_ID = `HSD-TEST-${Date.now()}`;

  let app: any;
  let primaryToken: string;
  let primarySessionId: string;
  let otherToken: string;
  let otherSessionId: string;

  beforeAll(async () => {
    process.env["NODE_ENV"] = "test";
    process.env["ZOASSIST_TEST_MODE"] = "true";
    process.env["ADMIN_API_KEY"] = "zoassist-operations-admin-key-32chars!!";
    app = createApp();

    if (mongoose.connection.readyState !== 1) {
      await mongoose.connect(TEST_DB_URI);
    }
  });

  afterAll(async () => {
    await UserProfile.deleteMany({ phone: { $in: [TEST_PHONE, OTHER_PHONE] } });
    await DeviceSession.deleteMany({ userId: { $in: [PRIMARY_UID, OTHER_USER_UID] } });
    await Booking.deleteMany({ customerUid: { $in: [PRIMARY_UID, OTHER_USER_UID] } });
    await SupportTicket.deleteMany({ customerUid: { $in: [PRIMARY_UID, OTHER_USER_UID] } });
    await AuditLog.deleteMany({ entityId: { $in: [PRIMARY_UID, OTHER_USER_UID] } });
  });

  beforeEach(async () => {
    // Clean up test records
    await UserProfile.deleteMany({ phone: { $in: [TEST_PHONE, OTHER_PHONE] } });
    await DeviceSession.deleteMany({ userId: { $in: [PRIMARY_UID, OTHER_USER_UID] } });
    await Booking.deleteMany({ customerUid: { $in: [PRIMARY_UID, OTHER_USER_UID] } });
    await SupportTicket.deleteMany({ customerUid: { $in: [PRIMARY_UID, OTHER_USER_UID] } });
    await AuditLog.deleteMany({ entityId: { $in: [PRIMARY_UID, OTHER_USER_UID] } });

    // Seed primary user
    await UserProfile.create({
      uid: PRIMARY_UID,
      phone: TEST_PHONE,
      displayName: "Vikram Sharma",
      email: "vikram@example.com",
      householdId: HOUSEHOLD_ID,
      isPrimaryAccount: true,
      profileType: "INDIVIDUAL",
      savedAddresses: [
        {
          id: "ADDR-1",
          label: "Home",
          flatOrHouse: "Flat 402, Tower B",
          societyOrBuilding: "Palm Meadows",
          locality: "Koramangala",
          city: "Bengaluru",
          state: "Karnataka",
          pinCode: "560034",
          isDefault: true,
          latitude: 12.935,
          longitude: 77.624,
        },
      ],
    });

    primarySessionId = `SES-PRI-${Date.now()}`;
    await DeviceSession.create({
      sessionId: primarySessionId,
      userId: PRIMARY_UID,
      phone: TEST_PHONE,
      deviceId: "DEV-IOS-01",
      platform: "ios",
      isActive: true,
      lastActiveAt: new Date(),
      expiresAt: new Date(Date.now() + 30 * 86400 * 1000),
    });

    primaryToken = signSessionToken({
      uid: PRIMARY_UID,
      phone: TEST_PHONE,
      role: "CUSTOMER",
      sessionId: primarySessionId,
    });

    // Seed other independent user
    await UserProfile.create({
      uid: OTHER_USER_UID,
      phone: OTHER_PHONE,
      displayName: "Ananya Iyer",
      email: "ananya@example.com",
      householdId: `HSD-OTHER-${Date.now()}`,
      isPrimaryAccount: true,
      profileType: "INDIVIDUAL",
      savedAddresses: [],
    });

    otherSessionId = `SES-OTH-${Date.now()}`;
    await DeviceSession.create({
      sessionId: otherSessionId,
      userId: OTHER_USER_UID,
      phone: OTHER_PHONE,
      deviceId: "DEV-AND-01",
      platform: "android",
      isActive: true,
      lastActiveAt: new Date(),
      expiresAt: new Date(Date.now() + 30 * 86400 * 1000),
    });

    otherToken = signSessionToken({
      uid: OTHER_USER_UID,
      phone: OTHER_PHONE,
      role: "CUSTOMER",
      sessionId: otherSessionId,
    });
  });

  function createTestBooking(overrides: Record<string, unknown> = {}): any {
    const id = `ZA-BK-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    return {
      bookingId: id,
      quoteId: `QTE-${id}`,
      customerUid: PRIMARY_UID,
      customerPhone: TEST_PHONE,
      customerName: "Vikram Sharma",
      serviceId: "srv-clean-deep",
      serviceName: "Deep Cleaning",
      serviceAreaId: "blr-koramangala",
      scheduledDate: "2026-11-20",
      scheduledWindowStart: "10:00",
      scheduledWindowEnd: "12:00",
      availabilitySlotId: "SLOT-01",
      items: [
        {
          serviceId: "srv-clean-deep",
          serviceName: "Deep Cleaning",
          taskOptionId: "opt-01",
          taskOptionName: "Standard",
          qty: 1,
          unitPaise: 149900,
          totalPaise: 149900,
        },
      ],
      address: {
        label: "Home",
        flatOrHouse: "Flat 402, Tower B",
        locality: "Koramangala",
        city: "Bengaluru",
        state: "Karnataka",
        pinCode: "560034",
        latitude: 12.935,
        longitude: 77.624,
      },
      location: { type: "Point", coordinates: [77.624, 12.935] },
      subtotalPaise: 149900,
      serviceFeePaise: 4900,
      totalPaise: 154800,
      status: "COMPLETED",
      paymentStatus: "PAID",
      ...overrides,
    };
  }

  describe("1. Household & Multi-Profile Management (ZA-CUS-017)", () => {
    it("lists household profiles with accurate isCurrentProfile flag", async () => {
      const res = await request(app)
        .get("/v1/auth/household")
        .set("Authorization", `Bearer ${primaryToken}`);

      expect(res.status).toBe(200);
      expect(res.body.data.profiles).toBeDefined();
      expect(res.body.data.profiles.length).toBe(1);
      expect(res.body.data.profiles[0].uid).toBe(PRIMARY_UID);
      expect(res.body.data.profiles[0].displayName).toBe("Vikram Sharma");
      expect(res.body.data.profiles[0].isCurrentProfile).toBe(true);
      expect(res.body.data.profiles[0].isPrimaryAccount).toBe(true);
    });

    it("rejects family profile creation with missing or whitespace-only displayName", async () => {
      const res = await request(app)
        .post("/v1/auth/profile/create")
        .set("Authorization", `Bearer ${primaryToken}`)
        .send({ displayName: "   " });

      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/Display name is required/i);
    });

    it("creates a new family member profile, linking householdId and issuing token", async () => {
      const createRes = await request(app)
        .post("/v1/auth/profile/create")
        .set("Authorization", `Bearer ${primaryToken}`)
        .send({ displayName: "Priya Sharma" });

      expect(createRes.status).toBe(201);
      const newMember = createRes.body.data.user;
      expect(newMember.displayName).toBe("Priya Sharma");
      expect(newMember.phone).toBe(TEST_PHONE);
      expect(newMember.householdId).toBe(HOUSEHOLD_ID);
      expect(newMember.isPrimaryAccount).toBe(false);
      expect(createRes.body.data.token).toBeDefined();

      const memberToken = createRes.body.data.token;

      // Verify household list from member session
      const listRes = await request(app)
        .get("/v1/auth/household")
        .set("Authorization", `Bearer ${memberToken}`);

      expect(listRes.status).toBe(200);
      expect(listRes.body.data.profiles.length).toBe(2);

      const priProfile = listRes.body.data.profiles.find((p: any) => p.uid === PRIMARY_UID);
      const memProfile = listRes.body.data.profiles.find((p: any) => p.uid === newMember.uid);

      expect(priProfile.isCurrentProfile).toBe(false);
      expect(memProfile.isCurrentProfile).toBe(true);
    });

    it("allows switching back to primary profile via /v1/auth/profile/select", async () => {
      // First create family member
      const createRes = await request(app)
        .post("/v1/auth/profile/create")
        .set("Authorization", `Bearer ${primaryToken}`)
        .send({ displayName: "Rohan Sharma" });

      const memberToken = createRes.body.data.token;

      // Now switch back to primary profile
      const selectRes = await request(app)
        .post("/v1/auth/profile/select")
        .set("Authorization", `Bearer ${memberToken}`)
        .send({ targetUid: PRIMARY_UID });

      expect(selectRes.status).toBe(200);
      expect(selectRes.body.data.user.uid).toBe(PRIMARY_UID);
      expect(selectRes.body.data.user.displayName).toBe("Vikram Sharma");
      expect(selectRes.body.data.token).toBeDefined();
    });

    it("prevents profile selection across different phone accounts (isolation boundary)", async () => {
      const res = await request(app)
        .post("/v1/auth/profile/select")
        .set("Authorization", `Bearer ${primaryToken}`)
        .send({ targetUid: OTHER_USER_UID });

      expect(res.status).toBe(404);
      expect(res.body.error).toMatch(/Profile not found or does not belong to this verified phone/i);
    });
  });

  describe("2. DPDPA 2023 Customer Data Access Export (ZA-PRI-005)", () => {
    it("fails with 401 when unauthenticated", async () => {
      const res = await request(app).get("/v1/auth/account/export");
      expect(res.status).toBe(401);
    });

    it("exports customer profile, household profiles, bookings, passes, and support tickets", async () => {
      // Seed a historical completed booking
      await Booking.create(
        createTestBooking({
          bookingId: "ZA-TEST-BK-001",
          status: "COMPLETED",
          paymentStatus: "PAID",
        }),
      );

      // Seed a support ticket
      await SupportTicket.create({
        ticketId: "TKT-TEST-001",
        customerUid: PRIMARY_UID,
        category: "PAYMENT_REFUND",
        subject: "Invoice query",
        description: "Need GST invoice copy",
        status: "RESOLVED",
        priority: "LOW",
      });

      const res = await request(app)
        .get("/v1/auth/account/export")
        .set("Authorization", `Bearer ${primaryToken}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toBeDefined();
      expect(res.body.data.complianceStandard).toBe("DPDPA_2023_RIGHT_TO_DATA_ACCESS");
      expect(res.body.data.exportedAt).toBeDefined();

      // Profile validation
      expect(res.body.data.profile.uid).toBe(PRIMARY_UID);
      expect(res.body.data.profile.displayName).toBe("Vikram Sharma");
      expect(res.body.data.profile.phone).toBe(TEST_PHONE);

      // Bookings validation
      expect(res.body.data.bookings.length).toBe(1);
      expect(res.body.data.bookings[0].bookingId).toBe("ZA-TEST-BK-001");
      expect(res.body.data.bookings[0].items[0].serviceName).toBe("Deep Cleaning");

      // Support tickets validation
      expect(res.body.data.supportTickets.length).toBe(1);
      expect(res.body.data.supportTickets[0].ticketId).toBe("TKT-TEST-001");
    });
  });

  describe("3. DPDPA 2023 Right to Erasure / Account Deletion (ZA-PRI-005)", () => {
    it("fails with 401 when unauthenticated", async () => {
      const res = await request(app).post("/v1/auth/account/delete");
      expect(res.status).toBe(401);
    });

    it("rejects deletion with 409 Conflict if active booking is in-flight", async () => {
      // Seed an active in-flight booking
      await Booking.create(
        createTestBooking({
          bookingId: "ZA-ACTIVE-FLIGHT-01",
          status: "PARTNER_EN_ROUTE",
          paymentStatus: "PAID",
        }),
      );

      const res = await request(app)
        .post("/v1/auth/account/delete")
        .set("Authorization", `Bearer ${primaryToken}`);

      expect(res.status).toBe(409);
      expect(res.body.error).toBe("ACTIVE_BOOKINGS_IN_FLIGHT");
      expect(res.body.activeBookingId).toBe("ZA-ACTIVE-FLIGHT-01");

      // Profile and session must still exist
      const profile = await UserProfile.findOne({ uid: PRIMARY_UID });
      expect(profile).not.toBeNull();
      const session = await DeviceSession.findOne({ sessionId: primarySessionId });
      expect(session).not.toBeNull();
    });

    it("successfully erases account, invalidates sessions, redacts historical PII, and records AuditLog", async () => {
      // Seed historical completed booking
      await Booking.create(
        createTestBooking({
          bookingId: "ZA-COMPLETED-HIST-01",
          status: "COMPLETED",
          paymentStatus: "PAID",
          doorstepAddress: {
            flatOrHouse: "Flat 402, Tower B",
            contactPhone: TEST_PHONE,
            societyOrBuilding: "Palm Meadows",
            locality: "Koramangala",
            city: "Bengaluru",
            state: "Karnataka",
            pinCode: "560034",
          },
        }),
      );

      // Request account deletion
      const res = await request(app)
        .post("/v1/auth/account/delete")
        .set("Authorization", `Bearer ${primaryToken}`);

      expect(res.status).toBe(200);
      expect(res.body.data.success).toBe(true);
      expect(res.body.data.message).toMatch(/erased in compliance with DPDPA 2023/i);

      // 1. UserProfile deleted
      const profile = await UserProfile.findOne({ uid: PRIMARY_UID });
      expect(profile).toBeNull();

      // 2. DeviceSessions wiped
      const sessions = await DeviceSession.find({ userId: PRIMARY_UID });
      expect(sessions.length).toBe(0);

      // 3. Historical booking PII redacted for compliance
      const updatedBooking = await Booking.findOne({ bookingId: "ZA-COMPLETED-HIST-01" });
      expect((updatedBooking?.address as any)?.contactName).toBe("[REDACTED_DELETED_USER]");
      expect((updatedBooking?.address as any)?.contactPhone).toBe("[REDACTED]");
      expect((updatedBooking?.address as any)?.flatOrHouse).toBe("[REDACTED]");

      // 4. AuditLog recorded
      const audit = await AuditLog.findOne({
        action: "USER_ACCOUNT_DELETED",
        entityId: PRIMARY_UID,
      });
      expect(audit).not.toBeNull();
      expect(audit?.details.compliance).toBe("DPDPA_2023_RIGHT_TO_ERASURE");

      // 5. Subsequent request with previous token is rejected 401
      const subsequentRes = await request(app)
        .get("/v1/auth/household")
        .set("Authorization", `Bearer ${primaryToken}`);

      expect(subsequentRes.status).toBe(401);
    });
  });
});
