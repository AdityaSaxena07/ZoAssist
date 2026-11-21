import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { signQuote, computeCanonicalItemsHash, newQuoteId, QUOTE_TTL_MS } from "../lib/quote-token.js";
import { Booking } from "../models/Booking.js";
import { Assignment } from "../models/Assignment.js";
import { Payment } from "../models/Payment.js";
import { PartnerProfile } from "../models/Other.js";
import { UserProfile } from "../models/UserProfile.js";
import { DeviceSession } from "../models/DeviceSession.js";
import { Subscription, ServicePlan, ScheduledVisit } from "../models/Subscription.js";
import { UserPass } from "../models/VisitPack.js";
import { SupportTicket } from "../models/SupportTicket.js";
import { Notification } from "../models/Notification.js";
import { SocietyPass } from "../models/SocietyPass.js";
import { ServiceArea } from "../models/ServiceArea.js";
import { ServiceDefinition, TaskOption, AvailabilitySlot } from "../models/Catalogue.js";

describe("TSK-AUTH-IDOR-001 (CDE-003): Systematic Authorization & IDOR Sweep (Customer ↔ Worker ↔ Admin Isolation)", () => {
  const app = createApp();
  const originalEnv = { ...process.env };

  const TEST_ADMIN_API_KEY = "zoassist-super-admin-api-key-test-32chars!";
  const ADMIN_SUPER_UID = "admin-idor-super";
  const ADMIN_ANALYST_UID = "admin-idor-analyst";

  const CUST_A_UID = "cust-idor-a-uid";
  const CUST_A_PHONE = "+919800000001";
  const CUST_B_UID = "cust-idor-b-uid";
  const CUST_B_PHONE = "+919800000002";

  const PTR_1_UID = "ptr-idor-1-uid";
  const PTR_1_PHONE = "+919100000001";
  const PTR_2_UID = "ptr-idor-2-uid";
  const PTR_2_PHONE = "+919100000002";

  const custAToken = signSessionToken({ uid: CUST_A_UID, phone: CUST_A_PHONE, role: "CUSTOMER" } as any);
  const custBToken = signSessionToken({ uid: CUST_B_UID, phone: CUST_B_PHONE, role: "CUSTOMER" } as any);
  const ptr1Token = signSessionToken({ uid: PTR_1_UID, phone: PTR_1_PHONE, role: "PARTNER" } as any);
  const ptr2Token = signSessionToken({ uid: PTR_2_UID, phone: PTR_2_PHONE, role: "PARTNER" } as any);

  const authCustA = `Bearer ${custAToken}`;
  const authCustB = `Bearer ${custBToken}`;
  const authPtr1 = `Bearer ${ptr1Token}`;
  const authPtr2 = `Bearer ${ptr2Token}`;

  const SERVICE_AREA_ID = "noida-sec62";
  const SERVICE_SLUG = "general-housekeeping";

  let testServicePlanId: mongoose.Types.ObjectId;

  beforeAll(async () => {
    const mongoUri = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test";
    const dbName = process.env["MONGODB_DB_NAME"] || "zoassist_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri, { dbName });
    }

    process.env["ADMIN_API_KEY"] = TEST_ADMIN_API_KEY;
    process.env["ADMIN_UIDS"] = `${ADMIN_SUPER_UID},${ADMIN_ANALYST_UID}`;
    process.env["ZOASSIST_TEST_MODE"] = "true";
  });

  afterAll(async () => {
    process.env = originalEnv;
    await Promise.all([
      Booking.deleteMany({ bookingId: /^ZA-IDOR-/ }),
      Assignment.deleteMany({ bookingId: /^ZA-IDOR-/ }),
      Payment.deleteMany({ bookingId: /^ZA-IDOR-/ }),
      SocietyPass.deleteMany({ bookingId: /^ZA-IDOR-/ }),
      UserProfile.deleteMany({ uid: { $in: [CUST_A_UID, CUST_B_UID] } }),
      PartnerProfile.deleteMany({ uid: { $in: [PTR_1_UID, PTR_2_UID] } }),
      DeviceSession.deleteMany({ userId: { $in: [CUST_A_UID, CUST_B_UID] } }),
      Subscription.deleteMany({ userId: { $in: [CUST_A_UID, CUST_B_UID] } }),
      ScheduledVisit.deleteMany({}),
      UserPass.deleteMany({ customerUid: { $in: [CUST_A_UID, CUST_B_UID] } }),
      SupportTicket.deleteMany({ customerUid: { $in: [CUST_A_UID, CUST_B_UID] } }),
      Notification.deleteMany({ recipientUid: { $in: [CUST_A_UID, CUST_B_UID] } }),
      ServiceArea.deleteMany({ cityId: SERVICE_AREA_ID }),
      ServiceDefinition.deleteMany({ slug: SERVICE_SLUG }),
      TaskOption.deleteMany({ serviceId: SERVICE_SLUG }),
      AvailabilitySlot.deleteMany({ serviceAreaId: SERVICE_AREA_ID }),
    ]);
  });

  beforeEach(async () => {
    // Clean test collections
    await Promise.all([
      Booking.deleteMany({ bookingId: /^ZA-IDOR-/ }),
      Assignment.deleteMany({ bookingId: /^ZA-IDOR-/ }),
      Payment.deleteMany({ bookingId: /^ZA-IDOR-/ }),
      SocietyPass.deleteMany({ bookingId: /^ZA-IDOR-/ }),
      UserProfile.deleteMany({ uid: { $in: [CUST_A_UID, CUST_B_UID] } }),
      PartnerProfile.deleteMany({ uid: { $in: [PTR_1_UID, PTR_2_UID] } }),
      DeviceSession.deleteMany({ userId: { $in: [CUST_A_UID, CUST_B_UID] } }),
      Subscription.deleteMany({ userId: { $in: [CUST_A_UID, CUST_B_UID] } }),
      ScheduledVisit.deleteMany({}),
      UserPass.deleteMany({ customerUid: { $in: [CUST_A_UID, CUST_B_UID] } }),
      SupportTicket.deleteMany({ customerUid: { $in: [CUST_A_UID, CUST_B_UID] } }),
      Notification.deleteMany({ recipientUid: { $in: [CUST_A_UID, CUST_B_UID] } }),
      ServiceArea.deleteMany({ cityId: SERVICE_AREA_ID }),
      ServiceDefinition.deleteMany({ slug: SERVICE_SLUG }),
      TaskOption.deleteMany({ serviceId: SERVICE_SLUG }),
      AvailabilitySlot.deleteMany({ serviceAreaId: SERVICE_AREA_ID }),
    ]);

    // Seed basic baseline profiles
    await UserProfile.create([
      {
        uid: CUST_A_UID,
        phone: CUST_A_PHONE,
        displayName: "Customer Alice",
        savedAddresses: [
          {
            id: "addr-alice-home",
            label: "Home",
            flatOrHouse: "Flat 101, Alice Tower",
            societyOrBuilding: "Alice Residency",
            locality: "Sector 62",
            city: "Noida",
            state: "Uttar Pradesh",
            pinCode: "201309",
            latitude: 28.628,
            longitude: 77.3649,
            isDefault: true,
          },
        ],
      },
      {
        uid: CUST_B_UID,
        phone: CUST_B_PHONE,
        displayName: "Customer Bob",
        savedAddresses: [
          {
            id: "addr-bob-home",
            label: "Home",
            flatOrHouse: "Flat 202, Bob Enclave",
            societyOrBuilding: "Bob Enclave",
            locality: "Sector 62",
            city: "Noida",
            state: "Uttar Pradesh",
            pinCode: "201309",
            latitude: 28.628,
            longitude: 77.3649,
            isDefault: true,
          },
        ],
      },
    ]);

    await PartnerProfile.insertMany([
      {
        uid: PTR_1_UID,
        fullName: "Specialist One",
        phone: PTR_1_PHONE,
        primaryService: SERVICE_SLUG,
        verificationStatus: "APPROVED",
        isOnline: true,
        dutyState: "AVAILABLE",
        skills: [SERVICE_SLUG],
        cityId: SERVICE_AREA_ID,
      },
      {
        uid: PTR_2_UID,
        fullName: "Specialist Two",
        phone: PTR_2_PHONE,
        primaryService: SERVICE_SLUG,
        verificationStatus: "APPROVED",
        isOnline: true,
        dutyState: "AVAILABLE",
        skills: [SERVICE_SLUG],
        cityId: SERVICE_AREA_ID,
      },
    ]);

    await ServiceArea.create({
      cityId: SERVICE_AREA_ID,
      displayName: "Noida Sector 62",
      state: "Uttar Pradesh",
      region: "Delhi NCR",
      isActive: true,
      boundingBox: { swLat: 28.62, neLat: 28.64, swLng: 77.35, neLng: 77.38 },
    });

    await ServiceDefinition.create({
      slug: SERVICE_SLUG,
      name: "House Cleaning",
      categoryId: "cleaning",
      isActive: true,
      isDraftOnly: false,
    });

    const opt = await TaskOption.create({
      serviceId: SERVICE_SLUG,
      name: "Standard Cleaning",
      unitPaise: 49900,
      optionType: "quantity",
      isActive: true,
    });

    const plan = await ServicePlan.create({
      serviceId: SERVICE_SLUG,
      name: "Weekly Cleaning Plan",
      description: "Weekly cleaning service plan",
      billingFrequency: "WEEKLY",
      totalVisits: 4,
      visitDurationMinutes: 60,
      pricePaise: 199900,
      isActive: true,
    });
    testServicePlanId = plan._id;
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 1. Customer-to-Customer Resource Isolation (Read IDOR Defense)
  // ──────────────────────────────────────────────────────────────────────────
  describe("1. Customer-to-Customer Resource Isolation (Read IDOR Defense)", () => {
    let aliceBookingId: string;
    let aliceSubscriptionId: string;
    let alicePassId: string;
    let aliceTicketId: string;

    beforeEach(async () => {
      aliceBookingId = "ZA-IDOR-ALICE-01";
      await Booking.create({
        bookingId: aliceBookingId,
        customerUid: CUST_A_UID,
        quoteId: "quote-alice-01",
        serviceAreaId: SERVICE_AREA_ID,
        availabilitySlotId: "slot-alice-01",
        location: {
          type: "Point",
          coordinates: [77.3649, 28.628],
        },
        status: "CONFIRMED",
        paymentStatus: "PAID",
        scheduledDate: "2030-11-28",
        scheduledWindowStart: "09:00",
        scheduledWindowEnd: "11:00",
        originalScheduledWindowEnd: "11:00",
        subtotalPaise: 49900,
        discountPaise: 0,
        serviceFeePaise: 1900,
        totalPaise: 51800,
        currency: "INR",
        address: {
          label: "Home",
          flatOrHouse: "101",
          locality: "Sector 62",
          city: "Noida",
          state: "Uttar Pradesh",
          pinCode: "201309",
          latitude: 28.628,
          longitude: 77.3649,
          contactName: "Alice",
          contactPhone: CUST_A_PHONE,
          bookingFor: "SELF",
        },
        items: [
          {
            serviceId: SERVICE_SLUG,
            serviceName: "House Cleaning",
            taskOptionId: "opt-1",
            taskOptionName: "Standard Cleaning",
            qty: 1,
            unitPaise: 49900,
            totalPaise: 49900,
            addOns: [],
          },
        ],
      });

      await Payment.create({
        bookingId: aliceBookingId,
        customerUid: CUST_A_UID,
        amountPaise: 51800,
        status: "CAPTURED",
        providerOrderId: "order_alice_01",
        providerPaymentId: "pay_alice_01",
      });

      await SocietyPass.create({
        passId: `PASS-${aliceBookingId}`,
        bookingId: aliceBookingId,
        customerUid: CUST_A_UID,
        societyId: "soc-stellar",
        societyName: "Stellar Park",
        gatePassCode: "123456",
        residentName: "Alice",
        status: "PRE_APPROVED",
        flatNumber: "Tower B-402",
        validFrom: new Date(Date.now() - 3600000),
        validUntil: new Date(Date.now() + 3600000),
      });

      const sub = await Subscription.create({
        userId: CUST_A_UID,
        planId: testServicePlanId,
        planName: "Weekly Cleaning Plan",
        serviceId: SERVICE_SLUG,
        status: "ACTIVE",
        serviceAreaId: SERVICE_AREA_ID,
        address: {
          flatOrHouse: "101",
          locality: "Sector 62",
          city: "Noida",
          state: "Uttar Pradesh",
          pinCode: "201309",
        },
        startDate: "2030-11-20",
        endDate: "2030-12-20",
        preferredSlot: "09:00 - 11:00",
        visitsTotal: 4,
        visitsCompleted: 0,
        pricePaise: 199900,
      });
      aliceSubscriptionId = sub._id.toString();

      alicePassId = "PACK-ALICE-01";
      await UserPass.create({
        userPassId: alicePassId,
        customerUid: CUST_A_UID,
        packId: "pack-cleaning-4",
        packName: "4-Visit Cleaning Pass",
        serviceId: SERVICE_SLUG,
        totalVisits: 4,
        remainingVisits: 4,
        status: "ACTIVE",
        pricePaidPaise: 159900,
        validUntil: new Date(Date.now() + 30 * 86400000),
      });

      aliceTicketId = "TKT-ALICE-01";
      await SupportTicket.create({
        ticketId: aliceTicketId,
        customerUid: CUST_A_UID,
        subject: "Cleaning inquiry",
        description: "Inquiry about delicate surface care",
        category: "SERVICE_QUALITY",
        status: "OPEN",
      });
    });

    it("Customer B receives 404 when querying Customer A's booking details (GET /v1/bookings/:bookingId)", async () => {
      const res = await request(app)
        .get(`/v1/bookings/${aliceBookingId}`)
        .set("Authorization", authCustB);

      expect(res.status).toBe(404);
      expect(res.body.error).toMatch(/not found/i);
    });

    it("Customer B receives 404 when querying Customer A's gate pass (GET /v1/bookings/:bookingId/gate-pass)", async () => {
      const res = await request(app)
        .get(`/v1/bookings/${aliceBookingId}/gate-pass`)
        .set("Authorization", authCustB);

      expect(res.status).toBe(404);
      expect(res.body.error).toMatch(/not found/i);
    });

    it("Customer B receives 404 when querying Customer A's live tracking (GET /v1/bookings/:bookingId/tracking)", async () => {
      const res = await request(app)
        .get(`/v1/bookings/${aliceBookingId}/tracking`)
        .set("Authorization", authCustB);

      expect(res.status).toBe(404);
      expect(res.body.error).toMatch(/not found/i);
    });

    it("Customer B receives 404 when querying Customer A's invoice (GET /v1/bookings/:bookingId/invoice)", async () => {
      const res = await request(app)
        .get(`/v1/bookings/${aliceBookingId}/invoice`)
        .set("Authorization", authCustB);

      expect(res.status).toBe(404);
      expect(res.body.error).toMatch(/not found/i);
    });

    it("Customer B receives 404 when querying Customer A's extension options (GET /v1/bookings/:bookingId/extensions/options)", async () => {
      const res = await request(app)
        .get(`/v1/bookings/${aliceBookingId}/extensions/options`)
        .set("Authorization", authCustB);

      expect(res.status).toBe(404);
      expect(res.body.error).toMatch(/not found/i);
    });

    it("Customer B receives 404 when querying Customer A's payment status (GET /v1/payments/:bookingId)", async () => {
      const res = await request(app)
        .get(`/v1/payments/${aliceBookingId}`)
        .set("Authorization", authCustB);

      expect(res.status).toBe(404);
      expect(res.body.error).toMatch(/not found/i);
    });

    it("Customer B receives 403 when querying Customer A's subscription (GET /v1/subscriptions/:id)", async () => {
      const res = await request(app)
        .get(`/v1/subscriptions/${aliceSubscriptionId}`)
        .set("Authorization", authCustB);

      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/forbidden|cannot view/i);
    });

    it("Customer B receives 404 when querying Customer A's visit pass (GET /v1/subscriptions/passes/:userPassId)", async () => {
      const res = await request(app)
        .get(`/v1/subscriptions/passes/${alicePassId}`)
        .set("Authorization", authCustB);

      expect(res.status).toBe(404);
      expect(res.body.error).toMatch(/not found/i);
    });

    it("Customer B receives 404 when querying Customer A's support ticket (GET /v1/support/tickets/:ticketId)", async () => {
      const res = await request(app)
        .get(`/v1/support/tickets/${aliceTicketId}`)
        .set("Authorization", authCustB);

      expect(res.status).toBe(404);
      expect(res.body.error).toMatch(/not found/i);
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 2. Customer-to-Customer Action & Mutation IDOR Defense
  // ──────────────────────────────────────────────────────────────────────────
  describe("2. Customer-to-Customer Action & Mutation IDOR Defense", () => {
    let aliceBookingId: string;
    let aliceSubscriptionId: string;
    let aliceNotificationId: string;
    let aliceSessionId: string;

    beforeEach(async () => {
      aliceBookingId = "ZA-IDOR-MUTATE-01";
      await Booking.create({
        bookingId: aliceBookingId,
        customerUid: CUST_A_UID,
        quoteId: "quote-alice-mutate-01",
        serviceAreaId: SERVICE_AREA_ID,
        availabilitySlotId: "slot-alice-mutate-01",
        location: {
          type: "Point",
          coordinates: [77.3649, 28.628],
        },
        status: "CONFIRMED",
        paymentStatus: "PAID",
        scheduledDate: "2030-11-28",
        scheduledWindowStart: "09:00",
        scheduledWindowEnd: "11:00",
        originalScheduledWindowEnd: "11:00",
        subtotalPaise: 49900,
        discountPaise: 0,
        serviceFeePaise: 1900,
        totalPaise: 51800,
        currency: "INR",
        address: {
          label: "Home",
          flatOrHouse: "101",
          locality: "Sector 62",
          city: "Noida",
          state: "Uttar Pradesh",
          pinCode: "201309",
          latitude: 28.628,
          longitude: 77.3649,
          contactName: "Alice",
          contactPhone: CUST_A_PHONE,
          bookingFor: "SELF",
        },
        items: [
          {
            serviceId: SERVICE_SLUG,
            serviceName: "House Cleaning",
            taskOptionId: "opt-1",
            taskOptionName: "Standard Cleaning",
            qty: 1,
            unitPaise: 49900,
            totalPaise: 49900,
            addOns: [],
          },
        ],
      });

      const sub = await Subscription.create({
        userId: CUST_A_UID,
        planId: testServicePlanId,
        planName: "Weekly Cleaning Plan",
        serviceId: SERVICE_SLUG,
        status: "ACTIVE",
        serviceAreaId: SERVICE_AREA_ID,
        address: {
          flatOrHouse: "101",
          locality: "Sector 62",
          city: "Noida",
          state: "Uttar Pradesh",
          pinCode: "201309",
        },
        startDate: "2030-11-20",
        endDate: "2030-12-20",
        preferredSlot: "09:00 - 11:00",
        visitsTotal: 4,
        visitsCompleted: 0,
        pricePaise: 199900,
      });
      aliceSubscriptionId = sub._id.toString();

      aliceNotificationId = "NOTIF-ALICE-01";
      await Notification.create({
        id: aliceNotificationId,
        recipientUid: CUST_A_UID,
        type: "BOOKING_CONFIRMED",
        title: "Booking Confirmed",
        body: "Your booking has been confirmed",
        read: false,
      });

      aliceSessionId = "sess-alice-device-1";
      await DeviceSession.create({
        sessionId: aliceSessionId,
        userId: CUST_A_UID,
        phone: CUST_A_PHONE,
        deviceId: "device-alice-phone",
        platform: "ios",
        expiresAt: new Date(Date.now() + 86400000),
        isActive: true,
      });
    });

    it("Customer B receives 404 when attempting to cancel Customer A's booking", async () => {
      const res = await request(app)
        .post(`/v1/bookings/${aliceBookingId}/cancel`)
        .set("Authorization", authCustB)
        .send({ reason: "Malicious cancellation attempt" });

      expect(res.status).toBe(404);
      // Ensure Alice's booking remains CONFIRMED
      const fresh = await Booking.findOne({ bookingId: aliceBookingId }).lean();
      expect(fresh?.status).toBe("CONFIRMED");
    });

    it("Customer B receives 404 when attempting to reschedule Customer A's booking", async () => {
      const res = await request(app)
        .post(`/v1/bookings/${aliceBookingId}/reschedule`)
        .set("Authorization", authCustB)
        .send({
          newDate: "2030-11-29",
          newWindowStart: "10:00",
          newWindowEnd: "12:00",
        });

      expect(res.status).toBe(404);
      const fresh = await Booking.findOne({ bookingId: aliceBookingId }).lean();
      expect(fresh?.scheduledDate).toBe("2030-11-28");
    });

    it("Customer B receives 404 when attempting to request extension on Customer A's booking", async () => {
      const res = await request(app)
        .post(`/v1/bookings/${aliceBookingId}/extensions`)
        .set("Authorization", authCustB)
        .send({ durationMinutes: 30 });

      expect(res.status).toBe(404);
    });

    it("Customer B receives 404 when attempting to approve an extension on Customer A's booking", async () => {
      const res = await request(app)
        .post(`/v1/bookings/${aliceBookingId}/extensions/EXT-12345/approve`)
        .set("Authorization", authCustB)
        .send({});

      expect(res.status).toBe(404);
    });

    it("Customer B receives 404 when attempting to decline an extension on Customer A's booking", async () => {
      const res = await request(app)
        .post(`/v1/bookings/${aliceBookingId}/extensions/EXT-12345/decline`)
        .set("Authorization", authCustB)
        .send({});

      expect(res.status).toBe(404);
    });

    it("Customer B receives 404 when attempting to create a payment order for Customer A's booking", async () => {
      const res = await request(app)
        .post("/v1/payments/orders")
        .set("Authorization", authCustB)
        .send({ bookingId: aliceBookingId });

      expect(res.status).toBe(404);
    });

    it("Customer B receives 404 when attempting to verify payment for Customer A's booking", async () => {
      const res = await request(app)
        .post("/v1/payments/verify")
        .set("Authorization", authCustB)
        .send({
          bookingId: aliceBookingId,
          razorpayOrderId: "order_fake",
          razorpayPaymentId: "pay_fake",
          razorpaySignature: "sig_fake",
        });

      expect(res.status).toBe(404);
    });

    it("Customer B receives 403 when attempting to reconcile payment for Customer A's booking", async () => {
      const res = await request(app)
        .post(`/v1/payments/reconcile/${aliceBookingId}`)
        .set("Authorization", authCustB)
        .send({});

      expect(res.status).toBe(403);
    });

    it("Customer B receives 403 when attempting to refund Customer A's booking", async () => {
      const res = await request(app)
        .post(`/v1/payments/${aliceBookingId}/refund`)
        .set("Authorization", authCustB)
        .send({});

      expect(res.status).toBe(403);
    });

    it("Customer B receives 404 when attempting to cancel Customer A's subscription", async () => {
      const res = await request(app)
        .post(`/v1/subscriptions/${aliceSubscriptionId}/cancel`)
        .set("Authorization", authCustB)
        .send({ reason: "Unauthorized cancel" });

      expect(res.status).toBe(404);
      const freshSub = await Subscription.findById(aliceSubscriptionId).lean();
      expect(freshSub?.status).toBe("ACTIVE");
    });

    it("Customer B receives 404 when attempting to pause Customer A's subscription", async () => {
      const res = await request(app)
        .post(`/v1/subscriptions/${aliceSubscriptionId}/pause`)
        .set("Authorization", authCustB)
        .send({});

      expect(res.status).toBe(404);
      const freshSub = await Subscription.findById(aliceSubscriptionId).lean();
      expect(freshSub?.status).toBe("ACTIVE");
    });

    it("Customer B cannot delete Customer A's address and Customer A's address remains intact", async () => {
      const res = await request(app)
        .delete("/v1/user/addresses/addr-alice-home")
        .set("Authorization", authCustB);

      // The endpoint returns success: true filtering Bob's profile, but Alice's address must NOT be touched
      expect(res.status).toBe(200);
      const aliceProfile = await UserProfile.findOne({ uid: CUST_A_UID }).lean();
      expect(aliceProfile?.savedAddresses.some((a) => a.id === "addr-alice-home")).toBe(true);
    });

    it("Customer B receives 404 when attempting to set Customer A's address as default", async () => {
      const res = await request(app)
        .put("/v1/user/addresses/addr-alice-home/default")
        .set("Authorization", authCustB);

      expect(res.status).toBe(404);
    });

    it("Customer B receives 404 when attempting to mark Customer A's notification as read", async () => {
      const res = await request(app)
        .patch(`/v1/user/notifications/${aliceNotificationId}/read`)
        .set("Authorization", authCustB);

      expect(res.status).toBe(404);
      const notif = await Notification.findOne({ id: aliceNotificationId }).lean();
      expect(notif?.read).toBe(false);
    });

    it("Customer B cannot revoke Customer A's device session", async () => {
      await request(app)
        .delete(`/v1/auth/sessions/${aliceSessionId}`)
        .set("Authorization", authCustB);

      const sess = await DeviceSession.findOne({ sessionId: aliceSessionId }).lean();
      expect(sess?.isActive).toBe(true);
    });

    it("Customer B receives 404 when attempting to select profile of Customer A without verified phone ownership", async () => {
      const res = await request(app)
        .post("/v1/auth/profile/select")
        .set("Authorization", authCustB)
        .send({ targetUid: CUST_A_UID });

      expect(res.status).toBe(404);
    });

    it("Customer B receives 403 when attempting to create a booking using Customer A's signed quote token (QTE-03)", async () => {
      const quoteItems = [
        {
          serviceId: SERVICE_SLUG,
          serviceName: "House Cleaning",
          taskOptionId: "opt-1",
          taskOptionName: "Standard",
          qty: 1,
          unitPaise: 49900,
          totalPaise: 49900,
          addOns: [],
        },
      ];
      const itemsHash = computeCanonicalItemsHash(quoteItems);
      const quoteId = newQuoteId();
      const expiresAt = new Date(Date.now() + QUOTE_TTL_MS).toISOString();

      const aliceQuoteToken = signQuote({
        quoteId,
        serviceAreaId: SERVICE_AREA_ID,
        totalPaise: 51800,
        expiresAt,
        customerUid: CUST_A_UID,
        itemsHash,
      });

      const slot = await AvailabilitySlot.create({
        serviceAreaId: SERVICE_AREA_ID,
        date: "2030-11-28",
        windowStart: "09:00",
        windowEnd: "11:00",
        capacity: 5,
        bookedCount: 0,
        isActive: true,
      });

      const res = await request(app)
        .post("/v1/bookings")
        .set("Authorization", authCustB)
        .send({
          serviceAreaId: SERVICE_AREA_ID,
          items: quoteItems,
          address: {
            label: "Home",
            flatOrHouse: "202",
            locality: "Sector 62",
            city: "Noida",
            state: "Uttar Pradesh",
            pinCode: "201309",
            latitude: 28.628,
            longitude: 77.3649,
            contactPhone: CUST_B_PHONE,
          },
          scheduledDate: "2030-11-28",
          availabilitySlotId: slot._id.toString(),
          subtotalPaise: 49900,
          discountPaise: 0,
          serviceFeePaise: 1900,
          totalPaise: 51800,
          quoteId,
          quoteToken: aliceQuoteToken,
          quoteExpiresAt: expiresAt,
        });

      expect([403, 409]).toContain(res.status);
      expect(res.body.error).toMatch(/different customer|tampered|invalid/i);
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 3. Partner-to-Partner Job & Profile IDOR Defense
  // ──────────────────────────────────────────────────────────────────────────
  describe("3. Partner-to-Partner Job & Profile IDOR Defense", () => {
    let ptr1BookingId: string;

    beforeEach(async () => {
      ptr1BookingId = "ZA-IDOR-JOB-01";
      await Booking.create({
        bookingId: ptr1BookingId,
        customerUid: CUST_A_UID,
        quoteId: "quote-ptr1-01",
        serviceAreaId: SERVICE_AREA_ID,
        availabilitySlotId: "slot-ptr1-01",
        location: {
          type: "Point",
          coordinates: [77.3649, 28.628],
        },
        status: "PARTNER_ASSIGNED",
        paymentStatus: "PAID",
        scheduledDate: "2030-11-28",
        scheduledWindowStart: "09:00",
        scheduledWindowEnd: "11:00",
        originalScheduledWindowEnd: "11:00",
        subtotalPaise: 49900,
        discountPaise: 0,
        serviceFeePaise: 1900,
        totalPaise: 51800,
        currency: "INR",
        address: {
          label: "Home",
          flatOrHouse: "101",
          locality: "Sector 62",
          city: "Noida",
          state: "Uttar Pradesh",
          pinCode: "201309",
          latitude: 28.628,
          longitude: 77.3649,
          contactName: "Alice",
          contactPhone: CUST_A_PHONE,
          bookingFor: "SELF",
        },
        items: [
          {
            serviceId: SERVICE_SLUG,
            serviceName: "House Cleaning",
            taskOptionId: "opt-1",
            taskOptionName: "Standard Cleaning",
            qty: 1,
            unitPaise: 49900,
            totalPaise: 49900,
            addOns: [],
          },
        ],
        assignedPartner: {
          partnerUid: PTR_1_UID,
          name: "Specialist One",
          phone: PTR_1_PHONE,
          assignedAt: new Date(),
        },
      });

      await Assignment.create({
        assignmentId: `ASG-${ptr1BookingId}`,
        bookingId: ptr1BookingId,
        partnerUid: PTR_1_UID,
        status: "ASSIGNED",
      });

      await SocietyPass.create({
        passId: `PASS-${ptr1BookingId}`,
        bookingId: ptr1BookingId,
        customerUid: CUST_A_UID,
        societyId: "soc-stellar",
        societyName: "Stellar Park",
        gatePassCode: "654321",
        residentName: "Alice",
        status: "PRE_APPROVED",
        flatNumber: "101",
        validFrom: new Date(Date.now() - 3600000),
        validUntil: new Date(Date.now() + 3600000),
      });
    });

    it("Partner 2 receives 403 Forbidden when requesting details of Partner 1's job (GET /v1/partner/jobs/:bookingId)", async () => {
      const res = await request(app)
        .get(`/v1/partner/jobs/${ptr1BookingId}`)
        .set("Authorization", authPtr2);

      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/not assigned/i);
    });

    it("Partner 2 receives 403 Forbidden when requesting gate pass of Partner 1's job (GET /v1/partner/jobs/:bookingId/gate-pass)", async () => {
      const res = await request(app)
        .get(`/v1/partner/jobs/${ptr1BookingId}/gate-pass`)
        .set("Authorization", authPtr2);

      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/not assigned/i);
    });

    it("Partner 2 receives 403 Forbidden when attempting to clear gate pass of Partner 1's job", async () => {
      const res = await request(app)
        .post(`/v1/partner/jobs/${ptr1BookingId}/gate-pass/clear`)
        .set("Authorization", authPtr2);

      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/not assigned/i);
    });

    it("Partner 2 receives 404 when attempting to reject Partner 1's job", async () => {
      const res = await request(app)
        .post(`/v1/partner/jobs/${ptr1BookingId}/reject`)
        .set("Authorization", authPtr2)
        .send({ reason: "Declining unassigned job" });

      expect(res.status).toBe(404);
      expect(res.body.error).toMatch(/no pending assignment offer|no eligible offer/i);
    });

    it("Partner 2 receives 403 Forbidden when attempting to verify OTP for Partner 1's job", async () => {
      const res = await request(app)
        .post(`/v1/partner/jobs/${ptr1BookingId}/verify-otp`)
        .set("Authorization", authPtr2)
        .send({ type: "START", otp: "1234" });

      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/not assigned/i);
    });

    it("Partner 2 receives 404 when attempting to update status for Partner 1's job", async () => {
      const res = await request(app)
        .post(`/v1/partner/jobs/${ptr1BookingId}/status`)
        .set("Authorization", authPtr2)
        .send({ status: "EN_ROUTE" });

      expect(res.status).toBe(404);
      expect(res.body.error).toMatch(/active assignment not found/i);
    });

    it("Partner 2 receives 403 Forbidden when attempting to request service extension for Partner 1's job", async () => {
      const res = await request(app)
        .post(`/v1/partner/jobs/${ptr1BookingId}/request-extension`)
        .set("Authorization", authPtr2)
        .send({ durationMinutes: 30 });

      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/assigned partner/i);
    });

    it("Partner 2 querying /v1/partner/profile returns strictly Partner 2's profile", async () => {
      const res = await request(app)
        .get("/v1/partner/profile")
        .set("Authorization", authPtr2);

      expect(res.status).toBe(200);
      expect(res.body.data.profile.uid).toBe(PTR_2_UID);
      expect(res.body.data.profile.fullName).toBe("Specialist Two");
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 4. Cross-Role Boundary Defense
  // ──────────────────────────────────────────────────────────────────────────
  describe("4. Cross-Role Boundary Defense", () => {
    it("Customer JWT is rejected with 403 on Partner routes (/v1/partner/*)", async () => {
      const routes = [
        "/v1/partner/jobs",
        "/v1/partner/profile",
        "/v1/partner/earnings",
        "/v1/partner/dashboard",
        "/v1/partner/availability",
        "/v1/partner/schedule",
      ];

      for (const route of routes) {
        const res = await request(app)
          .get(route)
          .set("Authorization", authCustA);

        expect(res.status).toBe(403);
        expect(res.body.error).toMatch(/requires partner role/i);
      }
    });

    it("Customer JWT is rejected with 401 on Admin routes (/v1/admin/*)", async () => {
      const routes = [
        "/v1/admin/overview",
        "/v1/admin/bookings",
        "/v1/admin/audit-logs",
        "/v1/admin/services",
        "/v1/admin/settings",
      ];

      for (const route of routes) {
        const res = await request(app)
          .get(route)
          .set("Authorization", authCustA);

        expect(res.status).toBe(401);
      }
    });

    it("Partner JWT is rejected with 401 on Admin routes (/v1/admin/*)", async () => {
      const res = await request(app)
        .get("/v1/admin/overview")
        .set("Authorization", authPtr1);

      expect(res.status).toBe(401);
    });

    it("Anonymous requests without token are rejected with 401 on protected customer routes", async () => {
      const endpoints = [
        "/v1/bookings",
        "/v1/user/profile",
        "/v1/user/addresses",
        "/v1/user/notifications",
        "/v1/subscriptions/my",
        "/v1/support/tickets",
      ];

      for (const ep of endpoints) {
        const res = await request(app).get(ep);
        expect(res.status).toBe(401);
        expect(res.body.error).toMatch(/unauthorized/i);
      }
    });

    it("Admin with READONLY_ANALYST role is rejected with 403 on mutation routes per ADMIN_ROUTE_RULES", async () => {
      const analystHeaders = {
        "x-admin-key": TEST_ADMIN_API_KEY,
        "x-admin-role": "READONLY_ANALYST",
      };

      // 1. Attempt creating service
      const createServiceRes = await request(app)
        .post("/v1/admin/services")
        .set(analystHeaders)
        .send({ slug: "unauthorized-service", name: "Malicious Service" });

      expect(createServiceRes.status).toBe(403);
      expect(createServiceRes.body.error).toMatch(/forbidden|insufficient/i);

      // 2. Attempt deleting a service area
      const deleteAreaRes = await request(app)
        .delete(`/v1/admin/service-areas/${SERVICE_AREA_ID}`)
        .set(analystHeaders);

      expect(deleteAreaRes.status).toBe(403);
      expect(deleteAreaRes.body.error).toMatch(/forbidden|insufficient/i);

      // 3. Attempt updating platform settings
      const updateSettingsRes = await request(app)
        .put("/v1/admin/settings")
        .set(analystHeaders)
        .send({ settings: { "bookings.instantBookingEnabled": false } });

      expect(updateSettingsRes.status).toBe(403);
      expect(updateSettingsRes.body.error).toMatch(/forbidden|insufficient/i);
    });
  });
});
