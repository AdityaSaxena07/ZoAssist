import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createHmac } from "node:crypto";
import { createApp } from "../app.js";
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { PartnerProfile } from "../models/Other.js";
import { PartnerKyc } from "../models/PartnerKyc.js";
import { Assignment } from "../models/Assignment.js";
import { UserProfile } from "../models/UserProfile.js";
import { UserPass } from "../models/VisitPack.js";
import { ServiceArea } from "../models/ServiceArea.js";
import { ServiceDefinition, TaskOption, AvailabilitySlot } from "../models/Catalogue.js";
import { WorkerSlotReservation } from "../models/WorkerSlot.js";
import { signSessionToken } from "../lib/jwt-session.js";
import {
  autoAssignPartner,
  sweepExpiredOffers,
  sweepExpiredPendingBookings,
} from "../services/partner-assignment.js";

describe("TSK-066: Priority Three — Complete Marketplace Synchronization Workflows", () => {
  const originalEnv = { ...process.env };
  const app = createApp();

  const TEST_ADMIN_KEY = "zoassist-super-admin-api-key-test-32chars!";
  const TEST_QUOTE_SECRET = "zoassist_quote_token_secret_test_key_32chars!";
  const TEST_RAZORPAY_SECRET = "rzp_test_sync_secret_32chars!";

  const SERVICE_AREA_ID = "greater-noida";
  const SERVICE_SLUG = "cleaning-bathroom";
  const TASK_NAME = "Standard Bathroom Deep Clean";
  const SCHEDULED_DATE = "2030-11-28";

  let testSlotId: string;
  let testTaskOptionId: string;

  function generateSignature(orderId: string, paymentId: string, secret = TEST_RAZORPAY_SECRET): string {
    return createHmac("sha256", secret).update(`${orderId}|${paymentId}`).digest("hex");
  }

  function signQuoteToken(
    quoteId: string,
    customerUid: string,
    totalPaise: number,
    expiresAt: string,
    itemsHash: string,
    secret = TEST_QUOTE_SECRET,
  ): string {
    const payload = `${quoteId}|${customerUid}|${totalPaise}|${expiresAt}|${itemsHash}`;
    const sig = createHmac("sha256", secret).update(payload).digest("hex");
    return Buffer.from(JSON.stringify({ quoteId, customerUid, totalPaise, expiresAt, itemsHash, sig })).toString("base64url");
  }

  async function createTestSyncBooking(overrides: Partial<any> = {}) {
    const bookingId = overrides.bookingId || `ZA-SYNC-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const quoteId = overrides.quoteId || `QUOTE-SYNC-${Date.now()}`;
    return Booking.create({
      bookingId,
      customerUid: overrides.customerUid || "usr_sync_cust",
      serviceAreaId: SERVICE_AREA_ID,
      items: [
        {
          serviceId: SERVICE_SLUG,
          serviceName: "Deep Bathroom Cleaning",
          taskOptionId: testTaskOptionId,
          taskOptionName: TASK_NAME,
          qty: 1,
          unitPaise: 49900,
          totalPaise: 49900,
          addOns: [],
        },
      ],
      address: {
        label: "Home",
        flatOrHouse: "Tower B-402",
        societyOrBuilding: "Stellar Park",
        locality: "Sector 62",
        city: "Greater Noida",
        state: "Uttar Pradesh",
        pinCode: "201309",
        latitude: 28.474,
        longitude: 77.503,
        contactName: "Aditya Sharma",
        contactPhone: "+919876543210",
        bookingFor: "SELF",
      },
      location: {
        type: "Point",
        coordinates: [77.503, 28.474],
      },
      scheduledDate: overrides.scheduledDate || SCHEDULED_DATE,
      scheduledWindowStart: overrides.scheduledWindowStart || "10:00",
      scheduledWindowEnd: overrides.scheduledWindowEnd || "11:00",
      availabilitySlotId: overrides.availabilitySlotId || testSlotId,
      subtotalPaise: overrides.subtotalPaise ?? 49900,
      serviceFeePaise: overrides.serviceFeePaise ?? 0,
      totalPaise: overrides.totalPaise ?? 49900,
      discountPaise: 0,
      quoteId,
      status: overrides.status || "CONFIRMED",
      paymentStatus: overrides.paymentStatus || "PAID",
      assignedPartner: overrides.assignedPartner,
      appliedUserPassId: overrides.appliedUserPassId,
      createdAt: overrides.createdAt || new Date(),
    });
  }

  const originalFetch = globalThis.fetch;

  beforeAll(async () => {
    process.env["ADMIN_API_KEY"] = TEST_ADMIN_KEY;
    process.env["QUOTE_SECRET"] = TEST_QUOTE_SECRET;
    process.env["RAZORPAY_KEY_ID"] = "rzp_test_sync_key";
    process.env["RAZORPAY_KEY_SECRET"] = TEST_RAZORPAY_SECRET;
    process.env["JWT_SECRET"] = "zoassist_sync_jwt_secret_32chars_long!";
    process.env["ZOASSIST_TEST_MODE"] = "true";

    // Mock fetch for Razorpay order creation and refunds to eliminate network dependencies
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : (input as Request).url;
      if (url.includes("api.razorpay.com/v1/orders")) {
        const body = init?.body ? JSON.parse(init.body as string) : {};
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: `order_sync_${Date.now()}`,
            amount: body.amount ?? 52800,
            currency: "INR",
            receipt: body.receipt ?? "sync_receipt",
            status: "created",
          }),
        } as any;
      }
      if (url.includes("/refund")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: `rfnd_sync_${Date.now()}`,
            status: "processed",
            amount: 49900,
          }),
        } as any;
      }
      return originalFetch(input, init);
    };

    const mongoUri = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test";
    const dbName = process.env["MONGODB_DB_NAME"] || "zoassist_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri, { dbName });
    }

    // Clean up previous test artifacts and isolate test partner candidates
    await Assignment.deleteMany({ partnerUid: { $regex: /^ptr_sync_/ } });
    await Booking.deleteMany({
      $or: [
        { bookingId: { $regex: /^ZA-SYNC/ } },
        { customerUid: { $regex: /^usr_sync_/ } },
        { "assignedPartner.partnerUid": { $regex: /^ptr_sync_/ } },
      ],
    });
    await WorkerSlotReservation.deleteMany({ partnerUid: { $regex: /^ptr_sync_/ } });
    await PartnerProfile.deleteMany({ uid: { $regex: /^ptr_sync_/ } });
    await PartnerProfile.updateMany({ uid: { $not: { $regex: /^ptr_sync_/ } } }, { $set: { isOnline: false } });

    // Seed ServiceArea (upsert)
    await ServiceArea.findOneAndUpdate(
      { cityId: SERVICE_AREA_ID },
      {
        cityId: SERVICE_AREA_ID,
        displayName: "Greater Noida",
        state: "Uttar Pradesh",
        region: "NCR",
        isActive: true,
        serviceIds: [SERVICE_SLUG, "cleaning", "general-housekeeping", "home-cook-service"],
        boundingBox: {
          swLat: 28.43,
          swLng: 77.48,
          neLat: 28.65,
          neLng: 77.62,
        },
      },
      { upsert: true },
    );

    // Seed Catalogue Service & Task (upsert)
    await ServiceDefinition.findOneAndUpdate(
      { slug: SERVICE_SLUG },
      {
        slug: SERVICE_SLUG,
        categoryId: "cleaning",
        name: "Deep Bathroom Cleaning",
        pricingModel: "FIXED_TASK",
        isActive: true,
      },
      { upsert: true },
    );

    const task = await TaskOption.findOneAndUpdate(
      { serviceId: SERVICE_SLUG, name: TASK_NAME },
      {
        serviceId: SERVICE_SLUG,
        name: TASK_NAME,
        unitPaise: 49900,
        optionType: "quantity",
        isActive: true,
      },
      { upsert: true, returnDocument: "after" },
    );
    testTaskOptionId = (task as any)._id.toString();

    // Seed AvailabilitySlot (upsert)
    const slot = await AvailabilitySlot.findOneAndUpdate(
      { serviceAreaId: SERVICE_AREA_ID, date: SCHEDULED_DATE, windowStart: "10:00" },
      {
        serviceAreaId: SERVICE_AREA_ID,
        date: SCHEDULED_DATE,
        windowStart: "10:00",
        windowEnd: "11:00",
        capacity: 10,
        bookedCount: 0,
      },
      { upsert: true, returnDocument: "after" },
    );
    testSlotId = (slot as any)._id.toString();
  });

  afterAll(async () => {
    globalThis.fetch = originalFetch;
    process.env = originalEnv;
  });

  // ────────────────────────────────────────────────────────────────────────────
  // WORKFLOW 1: Booking to Completed Service (Full Cross-Platform Synchronization)
  // ────────────────────────────────────────────────────────────────────────────
  describe("Workflow 1: Booking to Completed Service (Full Synchronization)", () => {
    const customerUid = "usr_sync_wf1_cust";
    const customerPhone = "+919876543210";
    const partnerUid = "ptr_sync_wf1_worker";
    const partnerPhone = "+919876543211";

    let customerToken: string;
    let partnerToken: string;
    let createdBookingId: string;
    let gatewayOrderId: string;
    let verifiedPaymentId: string;
    let startOtp: string;
    let endOtp: string;

    beforeAll(async () => {
      // Clean up previous runs for this workflow
      await Booking.deleteMany({
        $or: [
          { customerUid },
          { "assignedPartner.partnerUid": partnerUid },
        ],
      });
      await Assignment.deleteMany({ partnerUid });
      await WorkerSlotReservation.deleteMany({ partnerUid });

      // 1. Setup Customer
      customerToken = signSessionToken({ uid: customerUid, role: "CUSTOMER", phone: customerPhone });
      await UserProfile.findOneAndUpdate(
        { uid: customerUid },
        {
          uid: customerUid,
          displayName: "Aditya Sharma",
          phone: customerPhone,
          profileType: "INDIVIDUAL",
          isPrimaryAccount: true,
        },
        { upsert: true },
      );

      // 2. Setup Approved, Online Specialist
      partnerToken = signSessionToken({ uid: partnerUid, role: "PARTNER", phone: partnerPhone });
      await PartnerProfile.findOneAndUpdate(
        { uid: partnerUid },
        {
          uid: partnerUid,
          fullName: "Ramesh Kumar",
          phone: partnerPhone,
          primaryService: SERVICE_SLUG,
          skills: [SERVICE_SLUG, "general-housekeeping"],
          verificationStatus: "APPROVED",
          isOnline: true,
          availabilityStatus: "ONLINE",
          dutyState: "AVAILABLE",
          activeAssignment: null,
          rating: 4.92,
          zones: [SERVICE_AREA_ID],
          location: { type: "Point", coordinates: [77.503, 28.474] },
        },
        { upsert: true },
      );

      await PartnerKyc.findOneAndUpdate(
        { partnerUid },
        {
          partnerUid,
          bankAccount: {
            accountHolderName: "Ramesh Kumar",
            maskedAccountNumber: "••••••••4321",
            ifsc: "HDFC0001234",
            bankName: "HDFC Bank",
            verificationStatus: "VERIFIED",
          },
        },
        { upsert: true },
      );
    });

    it("1.1 Customer creates booking and completes payment -> transitions to CONFIRMED", async () => {
      // 1. Request real signed quote from quote API
      const quoteRes = await request(app)
        .post("/v1/quotes")
        .set("Authorization", `Bearer ${customerToken}`)
        .send({
          serviceAreaId: SERVICE_AREA_ID,
          latitude: 28.475,
          longitude: 77.504,
          items: [
            {
              serviceId: SERVICE_SLUG,
              taskOptionId: testTaskOptionId,
              qty: 1,
              addOnIds: [],
            },
          ],
        });

      expect(quoteRes.status).toBe(200);
      const { quoteId, quoteToken, expiresAt, subtotalPaise, serviceFeePaise, totalPaise } = quoteRes.body.data;

      // Disable test mode so booking stays PENDING_PAYMENT until payment verification
      process.env["ZOASSIST_TEST_MODE"] = "false";

      const bookingRes = await request(app)
        .post("/v1/bookings")
        .set("Authorization", `Bearer ${customerToken}`)
        .send({
          serviceAreaId: SERVICE_AREA_ID,
          items: [
            {
              serviceId: SERVICE_SLUG,
              serviceName: "Deep Bathroom Cleaning",
              taskOptionId: testTaskOptionId,
              taskOptionName: TASK_NAME,
              qty: 1,
              unitPaise: subtotalPaise,
              totalPaise: subtotalPaise,
              addOns: [],
            },
          ],
          address: {
            label: "Home",
            flatOrHouse: "Tower B-402, Stellar Park",
            societyOrBuilding: "Stellar Park",
            locality: "Sector 62",
            city: "Greater Noida",
            state: "Uttar Pradesh",
            pinCode: "201309",
            latitude: 28.475,
            longitude: 77.504,
            serviceInstructions: "Call gate intercom upon arrival",
            contactName: "Aditya Sharma",
            contactPhone: customerPhone,
            bookingFor: "SELF",
          },
          scheduledDate: SCHEDULED_DATE,
          availabilitySlotId: testSlotId,
          subtotalPaise,
          discountPaise: 0,
          serviceFeePaise,
          totalPaise,
          quoteId,
          quoteToken,
          quoteExpiresAt: expiresAt,
          specialInstructions: "Handle fixtures with care",
        });

      expect(bookingRes.status).toBe(201);
      createdBookingId = bookingRes.body.data.bookingId || bookingRes.body.data.id;
      expect(createdBookingId).toBeDefined();
      expect(bookingRes.body.data.status).toBe("PENDING_PAYMENT");

      // Create gateway order (with testMode disabled to generate real orderId)
      const orderRes = await request(app)
        .post("/v1/payments/orders")
        .set("Authorization", `Bearer ${customerToken}`)
        .send({ bookingId: createdBookingId });

      expect(orderRes.status).toBe(200);
      gatewayOrderId = orderRes.body.data.orderId;

      // Verify payment signature
      verifiedPaymentId = `pay_sync_${Date.now()}`;
      const signature = generateSignature(gatewayOrderId, verifiedPaymentId);

      const verifyRes = await request(app)
        .post("/v1/payments/verify")
        .set("Authorization", `Bearer ${customerToken}`)
        .send({
          bookingId: createdBookingId,
          razorpayOrderId: gatewayOrderId,
          razorpayPaymentId: verifiedPaymentId,
          razorpaySignature: signature,
        });

      expect(verifyRes.status).toBe(200);

      const bk = await Booking.findOne({ bookingId: createdBookingId });
      expect(["CONFIRMED", "PARTNER_ASSIGNED"]).toContain(bk?.status);
      expect(bk?.paymentStatus).toBe("PAID");

      // Re-enable test mode for downstream support refund / fast testing
      process.env["ZOASSIST_TEST_MODE"] = "true";
    });

    it("1.2 Dispatch system issues 45s offer -> Worker dashboard reflects offer with countdown", async () => {
      // Trigger dispatch engine
      const assignRes = await autoAssignPartner(createdBookingId);
      expect(assignRes.success).toBe(true);
      expect(assignRes.partner?.partnerUid).toBe(partnerUid);

      // Worker checks dashboard
      const dashRes = await request(app)
        .get("/v1/partner/dashboard")
        .set("Authorization", `Bearer ${partnerToken}`);

      expect(dashRes.status).toBe(200);
      const dash = dashRes.body.data;
      expect(dash.pendingOffer).toBeDefined();

      const offer = dash.pendingOffer;
      expect(offer.bookingId).toBe(createdBookingId);
      expect(offer.remainingSeconds).toBeGreaterThan(0);
      expect(offer.remainingSeconds).toBeLessThanOrEqual(45);
    });

    it("1.3 Worker accepts offer -> Admin console and customer app immediately reflect assigned worker", async () => {
      // Worker accepts offer
      const acceptRes = await request(app)
        .post(`/v1/partner/jobs/${createdBookingId}/accept`)
        .set("Authorization", `Bearer ${partnerToken}`);

      expect(acceptRes.status).toBe(200);
      expect(acceptRes.body.data.status).toBe("ACCEPTED");

      // Admin Booking Dossier immediately reflects assignment
      const adminDossierRes = await request(app)
        .get(`/v1/admin/bookings/${createdBookingId}`)
        .set("x-admin-key", TEST_ADMIN_KEY);

      expect(adminDossierRes.status).toBe(200);
      expect(adminDossierRes.body.data.booking.assignedPartner.partnerUid).toBe(partnerUid);
      expect(adminDossierRes.body.data.booking.assignedPartner.name).toBe("Ramesh Kumar");

      // Customer view immediately reflects specialist info
      const custBookingRes = await request(app)
        .get(`/v1/bookings/${createdBookingId}`)
        .set("Authorization", `Bearer ${customerToken}`);

      expect(custBookingRes.status).toBe(200);
      const custBk = custBookingRes.body.data;
      expect(custBk.assignedPartner?.partnerUid).toBe(partnerUid);
      expect(custBk.assignedPartner?.name).toBe("Ramesh Kumar");
      expect(custBk.assignedPartner?.rating).toBeGreaterThanOrEqual(4.5);
    });

    it("1.4 Worker streams GPS en-route -> Customer tracking radar updates live", async () => {
      // Mark EN_ROUTE
      const enRouteRes = await request(app)
        .post(`/v1/partner/jobs/${createdBookingId}/status`)
        .set("Authorization", `Bearer ${partnerToken}`)
        .send({ status: "EN_ROUTE" });

      expect(enRouteRes.status).toBe(200);

      // Stream GPS coordinates with heading and speed
      const locRes = await request(app)
        .post("/v1/partner/location")
        .set("Authorization", `Bearer ${partnerToken}`)
        .send({
          bookingId: createdBookingId,
          latitude: 28.476,
          longitude: 77.505,
          bearingDegrees: 145,
          speedKmph: 28.5,
        });

      expect(locRes.status).toBe(200);

      // Customer tracking radar endpoint reflects coordinates
      const trackRes = await request(app)
        .get(`/v1/bookings/${createdBookingId}/tracking`)
        .set("Authorization", `Bearer ${customerToken}`);

      expect(trackRes.status).toBe(200);
      const liveLoc = trackRes.body.data.liveTracking?.partnerLocation;
      expect(liveLoc).toBeDefined();
      expect(liveLoc.latitude).toBeCloseTo(28.476, 2);
      expect(liveLoc.longitude).toBeCloseTo(77.505, 2);
      expect(liveLoc.bearing).toBe(145);
      expect(liveLoc.speedKmph).toBe(28.5);
    });

    it("1.5 Worker marks arrival -> Doorstep address unmasks flat number and gate notes", async () => {
      // Mark ARRIVED
      const arrivedRes = await request(app)
        .post(`/v1/partner/jobs/${createdBookingId}/status`)
        .set("Authorization", `Bearer ${partnerToken}`)
        .send({ status: "ARRIVED" });

      expect(arrivedRes.status).toBe(200);

      // Worker job details view unmasks exact flat and society instructions
      const jobRes = await request(app)
        .get(`/v1/partner/jobs/${createdBookingId}`)
        .set("Authorization", `Bearer ${partnerToken}`);

      expect(jobRes.status).toBe(200);
      const job = jobRes.body.data;
      expect(job.address.flatOrHouse).toBe("Tower B-402, Stellar Park");
      expect(job.address.societyOrBuilding).toBe("Stellar Park");
      expect(job.address.serviceInstructions).toBe("Call gate intercom upon arrival");

      // Customer view provides Start OTP for check-in
      const custRes = await request(app)
        .get(`/v1/bookings/${createdBookingId}`)
        .set("Authorization", `Bearer ${customerToken}`);

      startOtp = custRes.body.data.startOtp;
      endOtp = custRes.body.data.endOtp;
      expect(startOtp).toBeDefined();
      expect(endOtp).toBeDefined();
    });

    it("1.6 Start OTP verification -> Booking transitions to IN_PROGRESS and starts job timer", async () => {
      const verifyStartRes = await request(app)
        .post(`/v1/partner/jobs/${createdBookingId}/verify-otp`)
        .set("Authorization", `Bearer ${partnerToken}`)
        .send({ type: "START", otp: startOtp });

      expect(verifyStartRes.status).toBe(200);
      expect(verifyStartRes.body.newStatus).toBe("IN_PROGRESS");

      const bk = await Booking.findOne({ bookingId: createdBookingId });
      expect(bk?.status).toBe("IN_PROGRESS");
      expect((bk as any)?.startedAt || (bk as any)?.serviceStartedAt).toBeDefined();
    });

    it("1.7 End OTP verification -> Booking completes, worker earnings update, admin revenue reflects completed GMV", async () => {
      const verifyEndRes = await request(app)
        .post(`/v1/partner/jobs/${createdBookingId}/verify-otp`)
        .set("Authorization", `Bearer ${partnerToken}`)
        .send({ type: "END", otp: endOtp });

      expect(verifyEndRes.status).toBe(200);
      expect(verifyEndRes.body.newStatus).toBe("COMPLETED");

      // Verify worker earnings updated
      const earningsRes = await request(app)
        .get("/v1/partner/earnings")
        .set("Authorization", `Bearer ${partnerToken}`);

      expect(earningsRes.status).toBe(200);
      const earnings = earningsRes.body.data;
      const completedJobs = earnings.completedJobsCount ?? 0;
      expect(completedJobs).toBeGreaterThanOrEqual(1);

      // Verify Admin overview reflects completed booking count
      const adminOverviewRes = await request(app)
        .get("/v1/admin/overview")
        .set("x-admin-key", TEST_ADMIN_KEY);

      expect(adminOverviewRes.status).toBe(200);
      expect(adminOverviewRes.body.data.completedBookingsCount).toBeGreaterThanOrEqual(1);
    });
  });

  // ────────────────────────────────────────────────────────────────────────────
  // WORKFLOW 2: Offer Rejection, Expiry, and Concentric Reassignment
  // ────────────────────────────────────────────────────────────────────────────
  describe("Workflow 2: Offer Rejection, Expiry, and Reassignment", () => {
    const worker1Uid = "ptr_sync_wf2_worker1";
    const worker2Uid = "ptr_sync_wf2_worker2";
    let worker1Token: string;
    let worker2Token: string;
    let wf2BookingId: string;

    beforeAll(async () => {
      worker1Token = signSessionToken({ uid: worker1Uid, role: "PARTNER", phone: "+919876543221" });
      worker2Token = signSessionToken({ uid: worker2Uid, role: "PARTNER", phone: "+919876543222" });

      // Ensure all other partners are offline and stale assignments are removed
      await PartnerProfile.updateMany({ uid: { $nin: [worker1Uid, worker2Uid] } }, { $set: { isOnline: false } });
      await Assignment.deleteMany({ partnerUid: { $in: [worker1Uid, worker2Uid, "ptr_sync_wf1_worker"] } });

      // Worker 1: Closer (within Ring 1, ~1 km)
      await PartnerProfile.findOneAndUpdate(
        { uid: worker1Uid },
        {
          uid: worker1Uid,
          fullName: "Vikram Singh (Ring 1)",
          phone: "+919876543221",
          primaryService: SERVICE_SLUG,
          skills: [SERVICE_SLUG],
          verificationStatus: "APPROVED",
          isOnline: true,
          availabilityStatus: "ONLINE",
          rating: 4.95,
          zones: [SERVICE_AREA_ID],
          location: { type: "Point", coordinates: [77.505, 28.475] },
        },
        { upsert: true },
      );

      // Worker 2: Further (within Ring 2, ~5 km)
      await PartnerProfile.findOneAndUpdate(
        { uid: worker2Uid },
        {
          uid: worker2Uid,
          fullName: "Anil Sharma (Ring 2)",
          phone: "+919876543222",
          primaryService: SERVICE_SLUG,
          skills: [SERVICE_SLUG],
          verificationStatus: "APPROVED",
          isOnline: true,
          availabilityStatus: "ONLINE",
          rating: 4.88,
          zones: [SERVICE_AREA_ID],
          location: { type: "Point", coordinates: [77.550, 28.510] },
        },
        { upsert: true },
      );
    });

    it("2.1 Worker 1 explicitly rejects offer -> Worker 1 excluded and concentric expansion assigns Worker 2", async () => {
      wf2BookingId = `ZA-SYNC-WF2-${Date.now()}`;
      await createTestSyncBooking({
        bookingId: wf2BookingId,
        customerUid: "usr_sync_wf2_cust",
        status: "CONFIRMED",
        paymentStatus: "PAID",
      });

      // 1. Initial dispatch matches Worker 1 (Ring 1 candidate)
      const assign1 = await autoAssignPartner(wf2BookingId);
      expect(assign1.success).toBe(true);
      expect(assign1.partner?.partnerUid).toBe(worker1Uid);

      // 2. Worker 1 declines offer
      const rejectRes = await request(app)
        .post(`/v1/partner/jobs/${wf2BookingId}/reject`)
        .set("Authorization", `Bearer ${worker1Token}`)
        .send({ reason: "Bike puncture in transit" });

      expect(rejectRes.status).toBe(200);

      // 3. Verify Worker 1's assignment is marked REJECTED
      const asg1 = await Assignment.findOne({ bookingId: wf2BookingId, partnerUid: worker1Uid });
      expect(asg1?.status).toBe("REJECTED");

      // 4. Trigger auto-reassignment with Worker 1 excluded -> matches Worker 2
      const assign2 = await autoAssignPartner(wf2BookingId, [worker1Uid]);
      expect(assign2.success).toBe(true);
      expect(assign2.partner?.partnerUid).toBe(worker2Uid);

      // 5. Worker 2 sees the offer on their dashboard
      const dash2Res = await request(app)
        .get("/v1/partner/dashboard")
        .set("Authorization", `Bearer ${worker2Token}`);

      expect(dash2Res.status).toBe(200);
      const offer2 = dash2Res.body.data.pendingOffer;
      expect(offer2).toBeDefined();
      expect(offer2.bookingId).toBe(wf2BookingId);
    });

    it("2.2 Offer timer expiry -> background sweeper marks EXPIRED and Admin telemetry updates", async () => {
      // Artificially age the assignment expiration
      await Assignment.findOneAndUpdate(
        { bookingId: wf2BookingId, partnerUid: worker2Uid },
        {
          $set: {
            assignmentExpiresAt: new Date(Date.now() - 5000), // 5 seconds in the past
          },
        },
      );

      // Run background sweeper
      const expiredCount = await sweepExpiredOffers();
      expect(expiredCount).toBeGreaterThanOrEqual(1);

      // Verify assignment marked EXPIRED
      const asg2 = await Assignment.findOne({ bookingId: wf2BookingId, partnerUid: worker2Uid });
      expect(asg2?.status).toBe("EXPIRED");

      // Admin telemetry reflects the dispatch overview
      const dispatchOverviewRes = await request(app)
        .get("/v1/admin/dispatch/overview")
        .set("x-admin-key", TEST_ADMIN_KEY);

      expect(dispatchOverviewRes.status).toBe(200);
      expect(dispatchOverviewRes.body.data).toBeDefined();
    });
  });

  // ────────────────────────────────────────────────────────────────────────────
  // WORKFLOW 3: Cancellation & Refund Triage
  // ────────────────────────────────────────────────────────────────────────────
  describe("Workflow 3: Cancellation & Refund Triage", () => {
    const custUid = "usr_sync_wf3_cust";
    let custToken: string;

    beforeAll(async () => {
      custToken = signSessionToken({ uid: custUid, role: "CUSTOMER", phone: "+919876543230" });
      await UserProfile.findOneAndUpdate(
        { uid: custUid },
        {
          uid: custUid,
          displayName: "Neha Verma",
          phone: "+919876543230",
          profileType: "INDIVIDUAL",
          isPrimaryAccount: true,
        },
        { upsert: true },
      );
    });

    it("3.1 Pre-service cancellation of paid booking -> initiates gateway refund and releases assigned specialist", async () => {
      const bookingId = `ZA-SYNC-WF3-PAID-${Date.now()}`;
      const partnerUid = "ptr_sync_wf3_worker";

      await PartnerProfile.findOneAndUpdate(
        { uid: partnerUid },
        {
          uid: partnerUid,
          fullName: "Sunil Joshi",
          phone: "+919876543231",
          primaryService: SERVICE_SLUG,
          verificationStatus: "APPROVED",
          isOnline: true,
          availabilityStatus: "ONLINE",
        },
        { upsert: true },
      );

      await createTestSyncBooking({
        bookingId,
        customerUid: custUid,
        status: "PARTNER_ASSIGNED",
        paymentStatus: "PAID",
        assignedPartner: {
          partnerUid,
          name: "Sunil Joshi",
          phone: "+919876543231",
        },
      });

      await Payment.create({
        bookingId,
        customerUid: custUid,
        amountPaise: 49900,
        status: "CAPTURED",
        provider: "razorpay",
        providerPaymentId: `pay_wf3_${Date.now()}`,
      });

      await Assignment.create({
        assignmentId: `ASG-WF3-${Date.now()}`,
        bookingId,
        partnerUid,
        status: "ACCEPTED",
      });

      // Customer requests cancellation via Support Chat
      const cancelRes = await request(app)
        .post("/v1/support/chat")
        .set("Authorization", `Bearer ${custToken}`)
        .send({
          message: `Please cancel booking #${bookingId} due to emergency travel`,
          bookingId,
        });

      expect(cancelRes.status).toBe(200);
      expect(cancelRes.body.data.actionTaken).toBe("BOOKING_CANCELLED_AND_REFUNDED");

      // Verify Payment marked REFUNDED
      const paymentDoc = await Payment.findOne({ bookingId });
      expect(paymentDoc?.status).toBe("REFUNDED");
      expect(paymentDoc?.refundStatus).toBe("COMPLETED");

      // Verify Assignment cancelled and specialist released
      const asgDoc = await Assignment.findOne({ bookingId, partnerUid });
      expect(asgDoc?.status).toBe("CANCELLED");

      // Verify partner shows as AVAILABLE in admin console (not locked in busy state)
      const adminPartnersRes = await request(app)
        .get("/v1/admin/partners")
        .set("x-admin-key", TEST_ADMIN_KEY);

      expect(adminPartnersRes.status).toBe(200);
      const partnerData = adminPartnersRes.body.data.find((p: any) => p.uid === partnerUid);
      expect(partnerData?.dutyState).toBe("AVAILABLE");
    });

    it("3.2 Pre-service cancellation of pass-covered booking -> restores pass visit credit", async () => {
      const passId = `PASS-SYNC-WF3-${Date.now()}`;
      const passBookingId = `ZA-SYNC-WF3-PASS-${Date.now()}`;
      await UserPass.create({
        userPassId: passId,
        customerUid: custUid,
        packId: "pack_sync_bath_5",
        packName: "5-Visit Bathroom Care Pack",
        pricePaidPaise: 199900,
        serviceId: "all",
        totalVisits: 5,
        remainingVisits: 3,
        status: "ACTIVE",
        validUntil: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        history: [{ bookingId: passBookingId, redeemedAt: new Date(), visitsDeducted: 1 }],
      });

      await createTestSyncBooking({
        bookingId: passBookingId,
        customerUid: custUid,
        status: "CONFIRMED",
        paymentStatus: "PASS_COVERED",
        appliedUserPassId: passId,
        totalPaise: 0,
      });

      // Customer requests cancellation via Support Chat
      const cancelPassRes = await request(app)
        .post("/v1/support/chat")
        .set("Authorization", `Bearer ${custToken}`)
        .send({
          message: `Cancel booking #${passBookingId}`,
          bookingId: passBookingId,
        });

      expect(cancelPassRes.status).toBe(200);
      expect(cancelPassRes.body.data.actionTaken).toBe("BOOKING_CANCELLED_PASS_RESTORED");

      // Verify remaining visits incremented from 3 to 4
      const passDoc = await UserPass.findOne({ userPassId: passId });
      expect(passDoc?.remainingVisits).toBe(4);
    });
  });

  // ────────────────────────────────────────────────────────────────────────────
  // WORKFLOW 4: Payment Retry Deduplication & Slot TTL Invalidation
  // ────────────────────────────────────────────────────────────────────────────
  describe("Workflow 4: Payment Retry Deduplication & Slot TTL Invalidation", () => {
    it("4.1 Stale abandoned checkout (>10 min) is invalidated by background sweeper, reclaiming capacity", async () => {
      // Create availability slot with capacity 5, bookedCount 3
      const ttlSlot = await AvailabilitySlot.create({
        serviceAreaId: SERVICE_AREA_ID,
        date: "2030-11-28",
        windowStart: "16:00",
        windowEnd: "17:00",
        capacity: 5,
        bookedCount: 3,
      });

      const abandonedBookingId = `ZA-SYNC-ABANDONED-${Date.now()}`;
      await createTestSyncBooking({
        bookingId: abandonedBookingId,
        customerUid: "usr_sync_ttl_cust",
        availabilitySlotId: ttlSlot._id.toString(),
        status: "PENDING_PAYMENT",
        paymentStatus: "PENDING",
        createdAt: new Date(Date.now() - 15 * 60 * 1000), // 15 mins ago (> 10m TTL)
      });

      // Run abandoned checkout sweeper (10 min TTL)
      const swept = await sweepExpiredPendingBookings(10 * 60 * 1000);
      expect(swept).toBeGreaterThanOrEqual(1);

      // Verify booking cancelled
      const b = await Booking.findOne({ bookingId: abandonedBookingId });
      expect(b?.status).toBe("CANCELLED");
      expect(b?.paymentStatus).toBe("FAILED");

      // Verify slot capacity restored (bookedCount decremented from 3 to 2)
      const updatedSlot = await AvailabilitySlot.findById(ttlSlot._id);
      expect(updatedSlot?.bookedCount).toBe(2);
    });
  });

  // ────────────────────────────────────────────────────────────────────────────
  // WORKFLOW 5: Worker Shift & Availability Synchronization
  // ────────────────────────────────────────────────────────────────────────────
  describe("Workflow 5: Worker Shift & Availability Synchronization", () => {
    let workerUid: string;
    let workerPhone: string;
    let workerToken: string;

    beforeAll(async () => {
      workerUid = "ptr_sync_wf5_worker";
      workerPhone = "+919876543250";
      workerToken = signSessionToken({ uid: workerUid, role: "PARTNER", phone: workerPhone });

      await Assignment.deleteMany({ partnerUid: workerUid });
      await PartnerProfile.findOneAndUpdate(
        { uid: workerUid },
        {
          uid: workerUid,
          fullName: "Deepak Rawat",
          phone: "+919876543250",
          primaryService: SERVICE_SLUG,
          skills: [SERVICE_SLUG],
          verificationStatus: "UNDER_REVIEW", // Starts non-approved
          isOnline: false,
          availabilityStatus: "OFFLINE",
        },
        { upsert: true },
      );
    });

    it("5.1 Non-approved worker cannot toggle online (HTTP 403 PARTNER_NOT_VERIFIED)", async () => {
      const toggleRes = await request(app)
        .post("/v1/partner/availability")
        .set("Authorization", `Bearer ${workerToken}`)
        .send({ isOnline: true });

      expect(toggleRes.status).toBe(403);
      expect(toggleRes.body.code).toBe("PARTNER_NOT_VERIFIED");
    });

    it("5.2 Approved worker toggles online -> Admin console immediately shows AVAILABLE", async () => {
      // Admin approves worker
      await PartnerProfile.findOneAndUpdate(
        { uid: workerUid },
        { $set: { verificationStatus: "APPROVED" } },
      );

      // Worker toggles online
      const onlineRes = await request(app)
        .post("/v1/partner/availability")
        .set("Authorization", `Bearer ${workerToken}`)
        .send({ isOnline: true });

      expect(onlineRes.status).toBe(200);
      expect(onlineRes.body.data.isOnline).toBe(true);

      // Admin console reflects AVAILABLE duty state
      const adminRes = await request(app)
        .get("/v1/admin/partners")
        .set("x-admin-key", TEST_ADMIN_KEY);

      expect(adminRes.status).toBe(200);
      const partnerData = adminRes.body.data.find((p: any) => p.uid === workerUid);
      expect(partnerData?.dutyState).toBe("AVAILABLE");
    });

    it("5.3 Worker with active job cannot toggle offline (HTTP 409 Conflict) and duty state shows BUSY", async () => {
      const activeBookingId = `ZA-SYNC-ACTIVE-${Date.now()}`;
      await createTestSyncBooking({
        bookingId: activeBookingId,
        customerUid: "usr_sync_wf5_cust",
        status: "IN_PROGRESS",
        paymentStatus: "PAID",
        assignedPartner: {
          partnerUid: workerUid,
          name: "Deepak Rawat",
          phone: "+919876543250",
        },
      });

      await Assignment.create({
        assignmentId: `ASG-ACTIVE-${Date.now()}`,
        bookingId: activeBookingId,
        partnerUid: workerUid,
        status: "IN_PROGRESS",
      });

      // Admin console reflects BUSY duty state
      const adminBusyRes = await request(app)
        .get("/v1/admin/partners")
        .set("x-admin-key", TEST_ADMIN_KEY);

      expect(adminBusyRes.status).toBe(200);
      const partnerData = adminBusyRes.body.data.find((p: any) => p.uid === workerUid);
      expect(partnerData?.dutyState).toBe("BUSY");

      // Worker attempts to go offline while job is IN_PROGRESS -> rejected with 409
      const offlineAttemptRes = await request(app)
        .post("/v1/partner/availability")
        .set("Authorization", `Bearer ${workerToken}`)
        .send({ isOnline: false });

      expect(offlineAttemptRes.status).toBe(409);
      expect(offlineAttemptRes.body.error).toContain("actively in progress");

      // Complete the job
      await Booking.findOneAndUpdate({ bookingId: activeBookingId }, { $set: { status: "COMPLETED" } });
      await Assignment.findOneAndUpdate({ bookingId: activeBookingId, partnerUid: workerUid }, { $set: { status: "COMPLETED" } });

      // Worker can now toggle offline successfully
      const offlineSuccessRes = await request(app)
        .post("/v1/partner/availability")
        .set("Authorization", `Bearer ${workerToken}`)
        .send({ isOnline: false });

      expect(offlineSuccessRes.status).toBe(200);
      expect(offlineSuccessRes.body.data.isOnline).toBe(false);

      // Admin console reflects OFFLINE duty state
      const adminOfflineRes = await request(app)
        .get("/v1/admin/partners")
        .set("x-admin-key", TEST_ADMIN_KEY);

      expect(adminOfflineRes.status).toBe(200);
      const offlineData = adminOfflineRes.body.data.find((p: any) => p.uid === workerUid);
      expect(offlineData?.dutyState).toBe("OFFLINE");
    });
  });
});
