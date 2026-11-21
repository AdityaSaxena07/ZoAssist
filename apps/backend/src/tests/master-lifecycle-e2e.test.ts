import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createHmac } from "node:crypto";
import { createApp } from "../app.js";
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { PartnerProfile, Review, LocationSession } from "../models/Other.js";
import { PartnerKyc } from "../models/PartnerKyc.js";
import { Assignment } from "../models/Assignment.js";
import { DeviceSession } from "../models/DeviceSession.js";
import { UserProfile } from "../models/UserProfile.js";
import { ServiceArea } from "../models/ServiceArea.js";
import { ServiceDefinition, TaskOption, AvailabilitySlot } from "../models/Catalogue.js";
import { AuditLog } from "../models/AuditLog.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { autoAssignPartner } from "../services/partner-assignment.js";

describe("TSK-065: Domain 8 — Master Specification Full-Lifecycle End-to-End Acceptance Test & Production Verification", () => {
  const originalEnv = { ...process.env };
  const app = createApp();

  const TEST_ADMIN_API_KEY = "zoassist-super-admin-api-key-test-32chars!";
  const TEST_QUOTE_SECRET = "zoassist_quote_token_secret_test_key_32chars!";
  const TEST_RAZORPAY_KEY_ID = "rzp_test_e2e_master_key_id";
  const TEST_RAZORPAY_KEY_SECRET = "rzp_test_e2e_master_secret_32chars!";

  const SERVICE_AREA_ID = "greater-noida";
  const SERVICE_SLUG = "cleaning-bathroom";
  const TASK_NAME = "Standard Bathroom Deep Clean";
  const SCHEDULED_DATE = "2026-11-25";

  let testSlotId: string;
  let testTaskOptionId: string;

  // Intercept Razorpay API order creation
  const originalFetch = globalThis.fetch;

  function generateSignature(orderId: string, paymentId: string, secret = TEST_RAZORPAY_KEY_SECRET): string {
    return createHmac("sha256", secret).update(`${orderId}|${paymentId}`).digest("hex");
  }

  async function createNegativeTestBooking(overrides: Partial<any> = {}) {
    const bookingId = overrides.bookingId || `ZA-E2E-NEG-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const quoteId = overrides.quoteId || `quote_dummy_neg_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    return Booking.create({
      bookingId,
      customerUid: overrides.customerUid || "usr_e2e_cust_neg",
      serviceAreaId: SERVICE_AREA_ID,
      availabilitySlotId: testSlotId,
      scheduledDate: SCHEDULED_DATE,
      scheduledWindowStart: "10:00",
      scheduledWindowEnd: "11:00",
      status: overrides.status || "CONFIRMED",
      paymentStatus: overrides.paymentStatus || "PAID",
      subtotalPaise: 49900,
      discountPaise: 0,
      serviceFeePaise: 8982,
      totalPaise: 58882,
      quoteId,
      startOtp: overrides.startOtp || "1234",
      endOtp: overrides.endOtp || "5678",
      startOtpAttempts: overrides.startOtpAttempts || 0,
      endOtpAttempts: overrides.endOtpAttempts || 0,
      address: {
        label: "Home",
        flatOrHouse: "101",
        locality: "Sector 62",
        city: "Noida",
        state: "Uttar Pradesh",
        pinCode: "201309",
        latitude: 28.628,
        longitude: 77.3649,
      },
      location: {
        type: "Point",
        coordinates: [77.3649, 28.628],
      },
      items: [
        {
          serviceId: SERVICE_SLUG,
          serviceName: "Bathroom",
          taskOptionId: testTaskOptionId,
          taskOptionName: TASK_NAME,
          qty: 1,
          unitPaise: 49900,
          totalPaise: 49900,
          addOns: [],
        },
      ],
      ...overrides,
    });
  }

  beforeAll(async () => {
    const mongoUri = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test";
    const dbName = process.env["MONGODB_DB_NAME"] || "zoassist_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri, { dbName });
    }

    process.env["ADMIN_API_KEY"] = TEST_ADMIN_API_KEY;
    process.env["ADMIN_UIDS"] = "admin-test-uid";
    process.env["QUOTE_SECRET"] = TEST_QUOTE_SECRET;
    process.env["RAZORPAY_KEY_ID"] = TEST_RAZORPAY_KEY_ID;
    process.env["RAZORPAY_KEY_SECRET"] = TEST_RAZORPAY_KEY_SECRET;
    process.env["NODE_ENV"] = "development";
    process.env["IS_TEST_MODE"] = "true";
    process.env["ZOASSIST_TEST_MODE"] = "true";

    // Setup fetch mock for Razorpay order creation
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : (input as Request).url;
      if (url.includes("api.razorpay.com/v1/orders")) {
        const body = init?.body ? JSON.parse(init.body as string) : {};
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: `order_e2e_${Date.now()}`,
            amount: body.amount ?? 58882,
            currency: "INR",
            receipt: body.receipt ?? "e2e_receipt",
            status: "created",
          }),
        } as any;
      }
      return originalFetch(input, init);
    };

    // Ensure ServiceArea covers Sector 62, Noida (lat: 28.6280, lng: 77.3649)
    await ServiceArea.updateOne(
      { cityId: SERVICE_AREA_ID },
      {
        $set: {
          cityId: SERVICE_AREA_ID,
          name: "Greater Noida",
          state: "Uttar Pradesh",
          isActive: true,
          isPaused: false,
          serviceIds: [SERVICE_SLUG, "cleaning-regular"],
          boundingBox: {
            swLat: 28.4,
            swLng: 77.3,
            neLat: 28.7,
            neLng: 77.65,
          },
        },
      },
      { upsert: true },
    );

    // Ensure ServiceDefinition exists
    await ServiceDefinition.updateOne(
      { slug: SERVICE_SLUG },
      {
        $set: {
          slug: SERVICE_SLUG,
          name: "Deep Bathroom Cleaning",
          categoryId: "CLEANING",
          isActive: true,
          isDraftOnly: false,
          baseFeePaise: 0,
        },
      },
      { upsert: true },
    );

    // Ensure TaskOption exists
    const taskOpt = await TaskOption.findOneAndUpdate(
      { serviceId: SERVICE_SLUG, name: TASK_NAME },
      {
        $set: {
          serviceId: SERVICE_SLUG,
          name: TASK_NAME,
          unitPaise: 49900,
          durationMinutes: 60,
          minQty: 1,
          maxQty: 10,
          isActive: true,
        },
      },
      { upsert: true, returnDocument: "after" },
    );
    testTaskOptionId = taskOpt!._id.toString();

    // Ensure AvailabilitySlot exists
    const slot = await AvailabilitySlot.findOneAndUpdate(
      { serviceAreaId: SERVICE_AREA_ID, date: SCHEDULED_DATE, windowStart: "10:00" },
      {
        $set: {
          serviceAreaId: SERVICE_AREA_ID,
          date: SCHEDULED_DATE,
          windowStart: "10:00",
          windowEnd: "11:00",
          capacity: 100,
          bookedCount: 0,
          isActive: true,
        },
      },
      { upsert: true, returnDocument: "after" },
    );
    testSlotId = slot!._id.toString();
    // Isolate partner online state so autoAssignPartner during payment verification (Step 4)
    // does not prematurely assign a background seed partner before Step 5-6
    await PartnerProfile.updateMany({}, { $set: { isOnline: false } });
  });

  afterAll(async () => {
    globalThis.fetch = originalFetch;
    process.env = { ...originalEnv };

    // Clean up test data
    await Booking.deleteMany({ bookingId: { $regex: /^ZA-E2E-/ } });
    await Payment.deleteMany({ bookingId: { $regex: /^ZA-E2E-/ } });
    await PartnerProfile.deleteMany({ uid: { $regex: /^ptr_e2e_/ } });
    await PartnerKyc.deleteMany({ partnerUid: { $regex: /^ptr_e2e_/ } });
    await Assignment.deleteMany({ bookingId: { $regex: /^ZA-E2E-/ } });
    await DeviceSession.deleteMany({ userId: { $regex: /^ptr_e2e_|^usr_e2e_/ } });
    await Review.deleteMany({ bookingId: { $regex: /^ZA-E2E-/ } });
    await AuditLog.deleteMany({ "details.bookingId": { $regex: /^ZA-E2E-/ } });
  });

  // ══════════════════════════════════════════════════════════════════════════════
  // PART A: THE 12-STEP MASTER JOURNEY
  // ══════════════════════════════════════════════════════════════════════════════
  describe("Part A: The 12-Step Master Journey (End-to-End Multi-Role Flow)", () => {
    const customerPhone = "+919999999999"; // designated local demo phone
    let customerToken: string;
    let customerUid: string;

    const partnerUid = "ptr_e2e_specialist_01";
    const partnerPhone = "+919876543999";
    const partnerSessionId = "ses_ptr_e2e_01";
    let partnerToken: string;

    let quoteId: string;
    let quoteToken: string;
    let quoteExpiresAt: string;
    let quotedSubtotalPaise: number;
    let quotedServiceFeePaise: number;
    let quotedTotalPaise: number;

    let createdBookingId: string;
    let gatewayOrderId: string;
    let verifiedPaymentId: string;

    let startOtp: string;
    let endOtp: string;

    // ──────────────────────────────────────────────────────────────────────────
    // Step 1: Customer Onboarding & Session
    // ──────────────────────────────────────────────────────────────────────────
    it("Step 1: Customer Onboarding & Session — CSPRNG OTP request, atomic verify, and profile address in Sector 62", async () => {
      process.env["ZOASSIST_TEST_MODE"] = "true";

      // 1a. Request OTP
      const otpReqRes = await request(app)
        .post("/v1/auth/request-otp")
        .send({ phone: customerPhone });

      expect(otpReqRes.status).toBe(200);
      expect(otpReqRes.body.data.phone).toBe(customerPhone);
      expect(otpReqRes.body.data.isTestMode).toBe(true);
      expect(otpReqRes.body.data.devOtp).toBe("123456");

      // 1b. Verify OTP and obtain customer session token
      const otpVerifyRes = await request(app)
        .post("/v1/auth/verify-otp")
        .send({ phone: customerPhone, otp: "123456" });

      expect(otpVerifyRes.status).toBe(200);
      expect(otpVerifyRes.body.data.token).toBeDefined();
      expect(otpVerifyRes.body.data.user).toBeDefined();
      expect(otpVerifyRes.body.data.user.phone).toBe(customerPhone);

      customerToken = otpVerifyRes.body.data.token;
      customerUid = otpVerifyRes.body.data.user.uid;

      // 1c. Setup customer saved address in Sector 62, Noida
      const addrRes = await request(app)
        .post("/v1/user/addresses")
        .set("Authorization", `Bearer ${customerToken}`)
        .send({
          label: "Home",
          flatOrHouse: "Tower B-402, Stellar Park",
          societyOrBuilding: "Stellar Park",
          locality: "Sector 62",
          city: "Noida",
          state: "Uttar Pradesh",
          pinCode: "201309",
          countryCode: "IN",
          landmark: "Near Electronic City Metro",
          latitude: 28.628,
          longitude: 77.3649,
          gateInstructions: "Tell security ZoAssist partner visiting",
          serviceInstructions: "Please call upon arrival",
          contactName: "Aditya Sharma",
          contactPhone: customerPhone,
          bookingFor: "SELF",
          isDefault: true,
        });

      expect(addrRes.status).toBe(201);
      expect(addrRes.body.data.locality).toBe("Sector 62");
      expect(addrRes.body.data.latitude).toBe(28.628);
      expect(addrRes.body.data.longitude).toBe(77.3649);
    });

    // ──────────────────────────────────────────────────────────────────────────
    // Step 2: Catalog, Slot & Cryptographic Quote
    // ──────────────────────────────────────────────────────────────────────────
    it("Step 2: Catalog, Slot & Cryptographic Quote — query catalogue, slots, and generate signed HMAC quote", async () => {
      // 2a. Query catalogue
      const catRes = await request(app).get("/v1/services");
      expect(catRes.status).toBe(200);
      const bathroomSvc = catRes.body.data.find((s: any) => s.slug === SERVICE_SLUG);
      expect(bathroomSvc).toBeDefined();
      expect(bathroomSvc.taskOptions.length).toBeGreaterThanOrEqual(1);

      // 2b. Query availability slots
      const availRes = await request(app)
        .get(`/v1/availability?serviceAreaId=${SERVICE_AREA_ID}&date=${SCHEDULED_DATE}`);
      expect(availRes.status).toBe(200);
      expect(availRes.body.data.length).toBeGreaterThanOrEqual(1);
      const matchingSlot = availRes.body.data.find((s: any) => s.windowStart === "10:00");
      expect(matchingSlot).toBeDefined();

      // 2c. Request server-authoritative cryptographic quote
      const quoteRes = await request(app)
        .post("/v1/quotes")
        .set("Authorization", `Bearer ${customerToken}`)
        .send({
          serviceAreaId: SERVICE_AREA_ID,
          latitude: 28.628,
          longitude: 77.3649,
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
      expect(quoteRes.body.data.quoteToken).toBeDefined();
      expect(typeof quoteRes.body.data.quoteToken).toBe("string");
      expect(quoteRes.body.data.quoteId).toBeDefined();
      expect(quoteRes.body.data.expiresAt).toBeDefined();

      quoteId = quoteRes.body.data.quoteId;
      quoteToken = quoteRes.body.data.quoteToken;
      quoteExpiresAt = quoteRes.body.data.expiresAt;
      quotedSubtotalPaise = quoteRes.body.data.subtotalPaise;
      quotedServiceFeePaise = quoteRes.body.data.serviceFeePaise;
      quotedTotalPaise = quoteRes.body.data.totalPaise;

      expect(quotedSubtotalPaise).toBe(49900);
      expect(quotedTotalPaise).toBe(quotedSubtotalPaise + quotedServiceFeePaise);
    });

    // ──────────────────────────────────────────────────────────────────────────
    // Step 3: Checkout & Order Creation
    // ──────────────────────────────────────────────────────────────────────────
    it("Step 3: Checkout & Order Creation — create booking in PENDING_PAYMENT status and create gateway order", async () => {
      // 3a. Disable test mode so booking requires real payment verification
      process.env["ZOASSIST_TEST_MODE"] = "false";

      // 3b. Create booking with signed quote token
      // 3a. Switch to non-test-mode so booking creates with PENDING_PAYMENT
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
              unitPaise: quotedSubtotalPaise,
              totalPaise: quotedSubtotalPaise,
              addOns: [],
            },
          ],
          address: {
            label: "Home",
            flatOrHouse: "Tower B-402, Stellar Park",
            societyOrBuilding: "Stellar Park",
            locality: "Sector 62",
            city: "Noida",
            state: "Uttar Pradesh",
            pinCode: "201309",
            landmark: "Near Electronic City Metro",
            latitude: 28.628,
            longitude: 77.3649,
            serviceInstructions: "Please call upon arrival",
            contactName: "Aditya Sharma",
            contactPhone: customerPhone,
            bookingFor: "SELF",
          },
          scheduledDate: SCHEDULED_DATE,
          availabilitySlotId: testSlotId,
          subtotalPaise: quotedSubtotalPaise,
          discountPaise: 0,
          serviceFeePaise: quotedServiceFeePaise,
          totalPaise: quotedTotalPaise,
          quoteId,
          quoteToken,
          quoteExpiresAt,
          specialInstructions: "Handle master bath tiles carefully",
        });

      expect(bookingRes.status).toBe(201);
      const booking = bookingRes.body.data;
      createdBookingId = booking.bookingId || booking.id;
      expect(createdBookingId).toBeDefined();
      expect(booking.status).toBe("PENDING_PAYMENT");
      expect(booking.paymentStatus).toBe("PENDING");
      expect(booking.totalPaise).toBe(quotedTotalPaise);

      // 3b. Switch to non-test-mode for payment order and verification flow
      process.env["ZOASSIST_TEST_MODE"] = "false";

      // 3c. Create Razorpay gateway order
      const orderRes = await request(app)
        .post("/v1/payments/orders")
        .set("Authorization", `Bearer ${customerToken}`)
        .send({ bookingId: createdBookingId });

      expect(orderRes.status).toBe(200);
      expect(orderRes.body.data.orderId).toBeDefined();
      gatewayOrderId = orderRes.body.data.orderId;

      // Verify payment order record in DB
      const paymentDoc = await Payment.findOne({ providerOrderId: gatewayOrderId });
      expect(paymentDoc).toBeDefined();
      expect(paymentDoc?.status).toBe("ORDER_CREATED");
      expect(paymentDoc?.amountPaise).toBe(quotedTotalPaise);
      expect(paymentDoc?.bookingId).toBe(createdBookingId);
    });

    // ──────────────────────────────────────────────────────────────────────────
    // Step 4: Payment Verification & State Transition
    // ──────────────────────────────────────────────────────────────────────────
    it("Step 4: Payment Verification & State Transition — verify payment signature and transition booking to CONFIRMED / PAID", async () => {
      verifiedPaymentId = `pay_e2e_${Date.now()}`;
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
      expect(["CONFIRMED", "PARTNER_ASSIGNED"]).toContain(verifyRes.body.data.status);

      // Verify booking in DB
      const updatedBooking = await Booking.findOne({ bookingId: createdBookingId });
      expect(["CONFIRMED", "PARTNER_ASSIGNED"]).toContain(updatedBooking?.status);
      expect(updatedBooking?.paymentStatus).toBe("PAID");
      expect(updatedBooking?.amountPaidPaise).toBe(quotedTotalPaise);

      // Verify Payment record in DB
      const updatedPayment = await Payment.findOne({ providerOrderId: gatewayOrderId });
      expect(updatedPayment?.status).toBe("CAPTURED");
      expect(updatedPayment?.providerPaymentId).toBe(verifiedPaymentId);
    });

    // ──────────────────────────────────────────────────────────────────────────
    // Step 5: Partner Onboarding & KYC Clearance
    // ──────────────────────────────────────────────────────────────────────────
    it("Step 5: Partner Onboarding & KYC Clearance — bank details masking, document upload, and admin KYC approval", async () => {
      // 5a. Clean any previous partner record & register in SUBMITTED status
      await PartnerProfile.deleteMany({ uid: partnerUid });
      await PartnerKyc.deleteMany({ partnerUid });

      await PartnerProfile.create({
        uid: partnerUid,
        fullName: "Ramesh Sharma",
        phone: partnerPhone,
        verificationStatus: "SUBMITTED",
        isOnline: false,
        primaryService: SERVICE_SLUG,
        skills: [SERVICE_SLUG, "general-housekeeping"],
        rating: 4.9,
        zones: [SERVICE_AREA_ID, "sector-62", "Sector 62"],
        location: {
          type: "Point",
          coordinates: [77.3649, 28.628], // Sector 62 coordinates
        },
      });

      // Seed active device session for partner
      await DeviceSession.findOneAndUpdate(
        { sessionId: partnerSessionId },
        {
          $set: {
            sessionId: partnerSessionId,
            userId: partnerUid,
            phone: partnerPhone,
            deviceId: "dev_ptr_e2e_01",
            platform: "android",
            deviceModel: "Pixel 7 Pro",
            appVersion: "2.4.0",
            ipAddress: "127.0.0.1",
            userAgent: "ZoAssistPartner/2.4.0",
            isActive: true,
            lastActiveAt: new Date(),
            expiresAt: new Date(Date.now() + 30 * 24 * 3600 * 1000),
          },
        },
        { upsert: true },
      );

      partnerToken = signSessionToken({
        uid: partnerUid,
        phone: partnerPhone,
        role: "PARTNER",
        sessionId: partnerSessionId,
      });

      // 5b. Partner submits bank account details
      const bankRes = await request(app)
        .post("/v1/partner/kyc/bank-account")
        .set("Authorization", `Bearer ${partnerToken}`)
        .send({
          accountNumber: "12345678901234",
          ifscCode: "HDFC0001234",
          accountHolderName: "Ramesh Sharma",
          bankName: "HDFC Bank",
          branchName: "Sector 62 Noida",
        });

      expect(bankRes.status).toBe(200);
      expect(bankRes.body.data.maskedAccountNumber).toBe("••••••••1234");
      expect(bankRes.body.data.accountNumber).toBeUndefined();

      // 5c. Partner submits identity documents
      const aadhaarRes = await request(app)
        .post("/v1/partner/kyc/documents")
        .set("Authorization", `Bearer ${partnerToken}`)
        .send({
          documentType: "AADHAAR",
          documentNumber: "123456789012",
          documentUrl: "https://docs.zoassist.com/kyc/aadhaar_ramesh.pdf",
        });
      expect(aadhaarRes.status).toBe(200);

      const panRes = await request(app)
        .post("/v1/partner/kyc/documents")
        .set("Authorization", `Bearer ${partnerToken}`)
        .send({
          documentType: "PAN",
          documentNumber: "ABCDE1234F",
          documentUrl: "https://docs.zoassist.com/kyc/pan_ramesh.pdf",
        });
      expect(panRes.status).toBe(200);

      // 5d. Partner submits KYC for review
      const submitRes = await request(app)
        .post("/v1/partner/kyc/submit")
        .set("Authorization", `Bearer ${partnerToken}`)
        .send();

      expect(submitRes.status).toBe(200);
      expect(["SUBMITTED", "UNDER_REVIEW"]).toContain(submitRes.body.data.verificationStatus);
      expect(submitRes.body.data.onboardingStep).toBe("VERIFICATION_IN_PROGRESS");

      // 5e. Admin reviews dossier & approves partner KYC
      const adminApproveRes = await request(app)
        .put(`/v1/admin/partners/${partnerUid}/verification-status`)
        .set("x-admin-key", TEST_ADMIN_API_KEY)
        .send({
          verificationStatus: "APPROVED",
          rejectionReason: null,
        });

      expect(adminApproveRes.status).toBe(200);
      expect(adminApproveRes.body.data.verificationStatus).toBe("APPROVED");

      const partnerInDb = await PartnerProfile.findOne({ uid: partnerUid });
      expect(partnerInDb?.verificationStatus).toBe("APPROVED");
    });

    // ──────────────────────────────────────────────────────────────────────────
    // Step 6: Partner Online & Dispatch Claim
    // ──────────────────────────────────────────────────────────────────────────
    it("Step 6: Partner Online & Dispatch Claim — partner goes online and claims dispatch offer within 45s window", async () => {
      // 6a. Partner goes online
      const onlineRes = await request(app)
        .put("/v1/partner/availability")
        .set("Authorization", `Bearer ${partnerToken}`)
        .send({ isOnline: true });

      expect(onlineRes.status).toBe(200);
      expect(onlineRes.body.data.isOnline).toBe(true);

      // 6b. Dispatch auto-assigns confirmed booking to online partner
      const assignResult = await autoAssignPartner(createdBookingId);
      expect(assignResult.success).toBe(true);
      expect(assignResult.partner?.partnerUid).toBe(partnerUid);

      // 6c. Verify assignment offer exists in DB
      const offer = await Assignment.findOne({
        bookingId: createdBookingId,
        partnerUid,
        status: "OFFERED",
      });
      expect(offer).toBeDefined();

      // 6d. Partner accepts the dispatch offer
      const acceptRes = await request(app)
        .post(`/v1/partner/jobs/${createdBookingId}/accept`)
        .set("Authorization", `Bearer ${partnerToken}`)
        .send();

      expect(acceptRes.status).toBe(200);
      expect(acceptRes.body.data.status).toBe("ACCEPTED");

      // Verify booking updated to PARTNER_ASSIGNED
      const bk = await Booking.findOne({ bookingId: createdBookingId });
      expect(bk?.status).toBe("PARTNER_ASSIGNED");
      expect(bk?.assignedPartner?.partnerUid).toBe(partnerUid);
    });

    // ──────────────────────────────────────────────────────────────────────────
    // Step 7: Partner En Route & Real-Time Tracking
    // ──────────────────────────────────────────────────────────────────────────
    it("Step 7: Partner En Route & Real-Time Tracking — partner marks EN_ROUTE and streams GPS coordinates", async () => {
      // 7a. Partner transitions status to EN_ROUTE
      const enRouteRes = await request(app)
        .post(`/v1/partner/jobs/${createdBookingId}/status`)
        .set("Authorization", `Bearer ${partnerToken}`)
        .send({ status: "EN_ROUTE" });

      expect(enRouteRes.status).toBe(200);
      expect(enRouteRes.body.data.status).toBe("PARTNER_EN_ROUTE");

      // 7b. Partner posts live location coordinates
      const locRes = await request(app)
        .post("/v1/partner/location")
        .set("Authorization", `Bearer ${partnerToken}`)
        .send({
          bookingId: createdBookingId,
          latitude: 28.625,
          longitude: 77.362,
          bearingDegrees: 45,
          speedKmph: 22,
          estimatedArrivalMinutes: 5,
        });

      expect(locRes.status).toBe(200);
      expect(locRes.body.success).toBe(true);

      // 7c. Customer checks live tracking endpoint
      const trackRes = await request(app)
        .get(`/v1/bookings/${createdBookingId}/tracking`)
        .set("Authorization", `Bearer ${customerToken}`);

      expect(trackRes.status).toBe(200);
      expect(trackRes.body.data.status).toBe("PARTNER_EN_ROUTE");
      expect(trackRes.body.data.liveTracking.isActive).toBe(true);
      expect(trackRes.body.data.liveTracking.partnerLocation.latitude).toBe(28.625);
      expect(trackRes.body.data.liveTracking.partnerLocation.longitude).toBe(77.362);
      expect(trackRes.body.data.estimatedArrivalMinutes).toBe(5);
    });

    // ──────────────────────────────────────────────────────────────────────────
    // Step 8: Doorstep Arrival & Address Unmasking
    // ──────────────────────────────────────────────────────────────────────────
    it("Step 8: Doorstep Arrival & Address Unmasking — partner marks ARRIVED, unmasks exact flat address, customer view reveals startOtp", async () => {
      // 8a. Partner marks ARRIVED at doorstep
      const arriveRes = await request(app)
        .post(`/v1/partner/jobs/${createdBookingId}/status`)
        .set("Authorization", `Bearer ${partnerToken}`)
        .send({ status: "ARRIVED" });

      expect(arriveRes.status).toBe(200);
      expect(arriveRes.body.data.status).toBe("PARTNER_ARRIVED");

      // 8b. Partner fetches full job details — full address is unmasked
      const jobRes = await request(app)
        .get(`/v1/partner/jobs/${createdBookingId}`)
        .set("Authorization", `Bearer ${partnerToken}`);

      expect(jobRes.status).toBe(200);
      const jobData = jobRes.body.data;
      expect(jobData.address.flatOrHouse).toBe("Tower B-402, Stellar Park");
      expect(jobData.address.locality).toBe("Sector 62");
      expect(jobData.address.landmark).toBe("Near Electronic City Metro");
      expect(jobData.address.contactPhone).toBe(customerPhone);
      // Security invariant: partner must NOT receive startOtp or endOtp via API
      expect(jobData.startOtp).toBeUndefined();
      expect(jobData.endOtp).toBeUndefined();

      // 8c. Customer checks booking — customer view reveals startOtp
      const custBookingRes = await request(app)
        .get(`/v1/bookings/${createdBookingId}`)
        .set("Authorization", `Bearer ${customerToken}`);

      expect(custBookingRes.status).toBe(200);
      expect(custBookingRes.body.data.startOtp).toBeDefined();
      expect(custBookingRes.body.data.endOtp).toBeDefined();
      startOtp = custBookingRes.body.data.startOtp;
      endOtp = custBookingRes.body.data.endOtp;
      expect(/^\d{4}$/.test(startOtp)).toBe(true);
      expect(/^\d{4}$/.test(endOtp)).toBe(true);
    });

    // ──────────────────────────────────────────────────────────────────────────
    // Step 9: Doorstep Dual-OTP Start Verification
    // ──────────────────────────────────────────────────────────────────────────
    it("Step 9: Doorstep Dual-OTP Start Verification — partner submits startOtp, transitions to IN_PROGRESS, replay fails", async () => {
      // 9a. Partner submits startOtp
      const verifyStartRes = await request(app)
        .post(`/v1/partner/jobs/${createdBookingId}/verify-otp`)
        .set("Authorization", `Bearer ${partnerToken}`)
        .send({
          type: "START",
          otp: startOtp,
        });

      expect(verifyStartRes.status).toBe(200);
      expect(verifyStartRes.body.success).toBe(true);
      expect(verifyStartRes.body.newStatus).toBe("IN_PROGRESS");
      expect(verifyStartRes.body.startedAt).toBeDefined();

      // Invariant: Verify booking is now IN_PROGRESS
      const bk = await Booking.findOne({ bookingId: createdBookingId });
      expect(bk?.status).toBe("IN_PROGRESS");
      expect(bk?.startedAt).toBeDefined();

      // 9b. Replaying start OTP must fail
      const replayRes = await request(app)
        .post(`/v1/partner/jobs/${createdBookingId}/verify-otp`)
        .set("Authorization", `Bearer ${partnerToken}`)
        .send({
          type: "START",
          otp: startOtp,
        });

      expect(replayRes.status).toBe(400);
      expect(replayRes.body.error).toContain("already in progress");
    });

    // ──────────────────────────────────────────────────────────────────────────
    // Step 10: Service Duration Extension & In-Flight Payment
    // ──────────────────────────────────────────────────────────────────────────
    it("Step 10: Service Duration Extension & In-Flight Payment — 15-min extension requested and scheduledWindowEnd extended", async () => {
      const extRes = await request(app)
        .post(`/v1/bookings/${createdBookingId}/extensions`)
        .set("Authorization", `Bearer ${customerToken}`)
        .send({
          durationMinutes: 15,
          reason: "Extra bathroom scrubbing needed",
        });

      expect(extRes.status).toBe(201);
      const extData = extRes.body.data;
      expect(extData.extendedWindowEnd).toBe("11:15");
      expect(extData.totalExtensionMinutes).toBe(15);
      expect(extData.totalPaise).toBeGreaterThan(quotedTotalPaise);
      expect(extData.extension.status).toBe("APPROVED");

      const bk = await Booking.findOne({ bookingId: createdBookingId });
      expect(bk?.scheduledWindowEnd).toBe("11:15");
      expect(bk?.totalExtensionMinutes).toBe(15);
      expect(bk?.extensions?.length).toBe(1);
    });

    // ──────────────────────────────────────────────────────────────────────────
    // Step 11: Job Completion & Doorstep Dual-OTP End Verification
    // ──────────────────────────────────────────────────────────────────────────
    it("Step 11: Job Completion & Doorstep Dual-OTP End Verification — customer reveals endOtp, partner verifies, earnings computed", async () => {
      // 11a. Customer checks booking to read endOtp
      const custBookingRes = await request(app)
        .get(`/v1/bookings/${createdBookingId}`)
        .set("Authorization", `Bearer ${customerToken}`);

      expect(custBookingRes.status).toBe(200);
      expect(custBookingRes.body.data.endOtp).toBe(endOtp);

      // 11b. Partner submits customer's endOtp
      const verifyEndRes = await request(app)
        .post(`/v1/partner/jobs/${createdBookingId}/verify-otp`)
        .set("Authorization", `Bearer ${partnerToken}`)
        .send({
          type: "END",
          otp: endOtp,
        });

      expect(verifyEndRes.status).toBe(200);
      expect(verifyEndRes.body.success).toBe(true);
      expect(verifyEndRes.body.newStatus).toBe("COMPLETED");
      expect(verifyEndRes.body.completedAt).toBeDefined();

      // Verify booking and assignment in DB
      const bk = await Booking.findOne({ bookingId: createdBookingId });
      expect(bk?.status).toBe("COMPLETED");
      expect(bk?.completedAt).toBeDefined();

      const asg = await Assignment.findOne({ bookingId: createdBookingId, partnerUid });
      expect(asg?.status).toBe("COMPLETED");

      // 11c. Partner checks earnings summary
      const earningsRes = await request(app)
        .get("/v1/partner/earnings")
        .set("Authorization", `Bearer ${partnerToken}`);

      expect(earningsRes.status).toBe(200);
      const summary = earningsRes.body.data;
      const completedCount = summary.lifetime?.completedJobsCount ?? summary.today?.completedJobsCount ?? summary.completedJobsCount ?? 0;
      expect(completedCount).toBeGreaterThanOrEqual(1);
      const totalEarned = summary.lifetime?.totalEarningsPaise ?? summary.today?.partnerEarningsPaise ?? summary.totalEarningsPaise ?? 0;
      expect(totalEarned).toBeGreaterThan(0);
      expect((summary.recentJobs || []).length).toBeGreaterThanOrEqual(1);
    });

    // ──────────────────────────────────────────────────────────────────────────
    // Step 12: Customer Review & Admin Platform Audit
    // ──────────────────────────────────────────────────────────────────────────
    it("Step 12: Customer Review & Admin Platform Audit — customer 5-star review, admin overview, finance summary, and audit trail", async () => {
      // 12a. Customer submits 5-star review
      const reviewRes = await request(app)
        .post(`/v1/bookings/${createdBookingId}/review`)
        .set("Authorization", `Bearer ${customerToken}`)
        .send({
          rating: 5,
          text: "Outstanding deep cleaning! Specialist Ramesh was punctual and thorough.",
          issueCategories: [],
        });

      expect(reviewRes.status).toBe(201);
      expect(reviewRes.body.data.rating).toBe(5);
      expect(reviewRes.body.data.isPublished).toBe(true);

      // 12b. Admin overview metrics
      const overviewRes = await request(app)
        .get("/v1/admin/overview")
        .set("x-admin-key", TEST_ADMIN_API_KEY);

      expect(overviewRes.status).toBe(200);
      expect(overviewRes.body.data.bookingsCount).toBeGreaterThanOrEqual(1);
      expect(overviewRes.body.data.completedBookingsCount).toBeGreaterThanOrEqual(1);

      // 12c. Admin finance summary reflects captured GMV
      const finRes = await request(app)
        .get("/v1/admin/finance/summary")
        .set("x-admin-key", TEST_ADMIN_API_KEY);

      expect(finRes.status).toBe(200);
      expect(finRes.body.data.grossCapturedPaise).toBeGreaterThanOrEqual(quotedTotalPaise);
      expect(finRes.body.data.capturedCount).toBeGreaterThanOrEqual(1);

      // 12d. Admin audit trail confirms recorded operational logs
      const auditLogs = await AuditLog.find({
        $or: [
          { "details.bookingId": createdBookingId },
          { entityId: partnerUid },
        ],
      });
      expect(auditLogs.length).toBeGreaterThanOrEqual(1);
    });
  });

  // ══════════════════════════════════════════════════════════════════════════════
  // PART B: INVARIANT & NEGATIVE TESTS
  // ══════════════════════════════════════════════════════════════════════════════
  describe("Part B: Master Invariant & Negative Test Coverage", () => {
    const unapprovedPartnerUid = "ptr_e2e_unapproved_02";
    const unapprovedPartnerPhone = "+919876543888";
    const unapprovedSessionId = "ses_ptr_e2e_unapproved";
    let unapprovedToken: string;

    beforeEach(async () => {
      await PartnerProfile.findOneAndUpdate(
        { uid: unapprovedPartnerUid },
        {
          $set: {
            uid: unapprovedPartnerUid,
            fullName: "Suresh Unapproved",
            phone: unapprovedPartnerPhone,
            verificationStatus: "SUBMITTED",
            isOnline: false,
            primaryService: SERVICE_SLUG,
            skills: [SERVICE_SLUG],
            zones: [SERVICE_AREA_ID],
          },
        },
        { upsert: true },
      );

      await DeviceSession.findOneAndUpdate(
        { sessionId: unapprovedSessionId },
        {
          $set: {
            sessionId: unapprovedSessionId,
            userId: unapprovedPartnerUid,
            phone: unapprovedPartnerPhone,
            deviceId: "dev_ptr_unapproved",
            isActive: true,
            expiresAt: new Date(Date.now() + 86400000),
          },
        },
        { upsert: true },
      );

      unapprovedToken = signSessionToken({
        uid: unapprovedPartnerUid,
        phone: unapprovedPartnerPhone,
        role: "PARTNER",
        sessionId: unapprovedSessionId,
      });
    });

    it("Negative 1: Non-approved partner cannot go online or accept dispatch job", async () => {
      // 1a. Attempt to go online
      const onlineRes = await request(app)
        .put("/v1/partner/availability")
        .set("Authorization", `Bearer ${unapprovedToken}`)
        .send({ isOnline: true });

      expect(onlineRes.status).toBe(403);
      expect(onlineRes.body.code).toBe("PARTNER_NOT_VERIFIED");

      // 1b. Attempt to accept a job
      const acceptRes = await request(app)
        .post("/v1/partner/jobs/ZA-E2E-DUMMY-01/accept")
        .set("Authorization", `Bearer ${unapprovedToken}`)
        .send();

      expect(acceptRes.status).toBe(403);
      expect(acceptRes.body.code).toBe("PARTNER_NOT_VERIFIED");
    });

    it("Negative 2: Start OTP cannot be verified before partner marks ARRIVED", async () => {
      const bookingId = "ZA-E2E-ENROUTE-01";
      const approvedPartnerUid = "ptr_e2e_approved_neg2";
      const approvedSessionId = "ses_ptr_neg2";

      await PartnerProfile.findOneAndUpdate(
        { uid: approvedPartnerUid },
        {
          $set: {
            uid: approvedPartnerUid,
            fullName: "Approved Partner Neg2",
            phone: "+919876543777",
            verificationStatus: "APPROVED",
            isOnline: true,
            primaryService: SERVICE_SLUG,
            zones: [SERVICE_AREA_ID],
          },
        },
        { upsert: true },
      );

      await DeviceSession.findOneAndUpdate(
        { sessionId: approvedSessionId },
        {
          $set: {
            sessionId: approvedSessionId,
            userId: approvedPartnerUid,
            isActive: true,
            expiresAt: new Date(Date.now() + 86400000),
          },
        },
        { upsert: true },
      );

      const approvedToken = signSessionToken({
        uid: approvedPartnerUid,
        phone: "+919876543777",
        role: "PARTNER",
        sessionId: approvedSessionId,
      });

      await createNegativeTestBooking({
        bookingId,
        customerUid: "usr_e2e_cust_neg2",
        status: "PARTNER_EN_ROUTE", // Partner is en route, NOT arrived
        startOtp: "1234",
      });

      await Assignment.create({
        assignmentId: "ASG-E2E-NEG2",
        bookingId,
        partnerUid: approvedPartnerUid,
        status: "EN_ROUTE",
      });

      // Attempt to verify start OTP before ARRIVED
      const res = await request(app)
        .post(`/v1/partner/jobs/${bookingId}/verify-otp`)
        .set("Authorization", `Bearer ${approvedToken}`)
        .send({
          type: "START",
          otp: "1234",
        });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("PARTNER_NOT_ARRIVED");
      expect(res.body.error).toContain("Partner must mark ARRIVED at doorstep");
    });

    it("Negative 3: End OTP cannot be verified before START OTP is verified (booking must be IN_PROGRESS)", async () => {
      const bookingId = "ZA-E2E-ARRIVED-02";
      const approvedPartnerUid = "ptr_e2e_approved_neg3";
      const approvedSessionId = "ses_ptr_neg3";

      await PartnerProfile.findOneAndUpdate(
        { uid: approvedPartnerUid },
        {
          $set: {
            uid: approvedPartnerUid,
            fullName: "Approved Partner Neg3",
            phone: "+919876543666",
            verificationStatus: "APPROVED",
            isOnline: true,
            primaryService: SERVICE_SLUG,
            zones: [SERVICE_AREA_ID],
          },
        },
        { upsert: true },
      );

      await DeviceSession.findOneAndUpdate(
        { sessionId: approvedSessionId },
        {
          $set: {
            sessionId: approvedSessionId,
            userId: approvedPartnerUid,
            isActive: true,
            expiresAt: new Date(Date.now() + 86400000),
          },
        },
        { upsert: true },
      );

      const approvedToken = signSessionToken({
        uid: approvedPartnerUid,
        phone: "+919876543666",
        role: "PARTNER",
        sessionId: approvedSessionId,
      });

      await createNegativeTestBooking({
        bookingId,
        customerUid: "usr_e2e_cust_neg3",
        status: "PARTNER_ARRIVED", // Arrived, but Start OTP NOT verified yet
        endOtp: "5678",
      });

      await Assignment.create({
        assignmentId: "ASG-E2E-NEG3",
        bookingId,
        partnerUid: approvedPartnerUid,
        status: "ARRIVED",
      });

      // Attempt to verify END OTP while service is NOT in progress
      const res = await request(app)
        .post(`/v1/partner/jobs/${bookingId}/verify-otp`)
        .set("Authorization", `Bearer ${approvedToken}`)
        .send({
          type: "END",
          otp: "5678",
        });

      expect(res.status).toBe(400);
      expect(res.body.error).toContain("Service must be in progress before check-out verification");
    });

    it("Negative 4: Wrong OTP increments attempt counter and locks verification on exhaustion", async () => {
      const bookingId = "ZA-E2E-WRONGOTP-03";
      const approvedPartnerUid = "ptr_e2e_approved_neg4";
      const approvedSessionId = "ses_ptr_neg4";

      await PartnerProfile.findOneAndUpdate(
        { uid: approvedPartnerUid },
        {
          $set: {
            uid: approvedPartnerUid,
            fullName: "Approved Partner Neg4",
            phone: "+919876543555",
            verificationStatus: "APPROVED",
            isOnline: true,
            primaryService: SERVICE_SLUG,
            zones: [SERVICE_AREA_ID],
          },
        },
        { upsert: true },
      );

      await DeviceSession.findOneAndUpdate(
        { sessionId: approvedSessionId },
        {
          $set: {
            sessionId: approvedSessionId,
            userId: approvedPartnerUid,
            isActive: true,
            expiresAt: new Date(Date.now() + 86400000),
          },
        },
        { upsert: true },
      );

      const approvedToken = signSessionToken({
        uid: approvedPartnerUid,
        phone: "+919876543555",
        role: "PARTNER",
        sessionId: approvedSessionId,
      });

      await createNegativeTestBooking({
        bookingId,
        customerUid: "usr_e2e_cust_neg4",
        status: "PARTNER_ARRIVED",
        startOtp: "1234",
        startOtpAttempts: 0,
      });

      await Assignment.create({
        assignmentId: "ASG-E2E-NEG4",
        bookingId,
        partnerUid: approvedPartnerUid,
        status: "ARRIVED",
      });

      // 4a. Submit wrong OTP
      const wrongRes = await request(app)
        .post(`/v1/partner/jobs/${bookingId}/verify-otp`)
        .set("Authorization", `Bearer ${approvedToken}`)
        .send({
          type: "START",
          otp: "9999", // Incorrect code
        });

      expect(wrongRes.status).toBe(400);
      expect(wrongRes.body.error).toContain("Invalid check-in verification code");
      expect(wrongRes.body.remainingAttempts).toBe(4);

      const bk = await Booking.findOne({ bookingId });
      expect(bk?.startOtpAttempts).toBe(1);

      // 4b. Simulate exhaustion: set startOtpAttempts = 5
      await Booking.updateOne({ bookingId }, { $set: { startOtpAttempts: 5 } });

      const lockedRes = await request(app)
        .post(`/v1/partner/jobs/${bookingId}/verify-otp`)
        .set("Authorization", `Bearer ${approvedToken}`)
        .send({
          type: "START",
          otp: "1234",
        });

      expect(lockedRes.status).toBe(429);
      expect(lockedRes.body.error).toContain("Too many failed check-in attempts. Verification is locked");
    });

    it("Negative 5: Tampered quote price rejected at booking creation", async () => {
      const custUid = "usr_e2e_tamper_cust";
      const custToken = signSessionToken({
        uid: custUid,
        phone: "+919999900099",
        role: "CUSTOMER",
      });

      // Request authentic quote
      const quoteRes = await request(app)
        .post("/v1/quotes")
        .set("Authorization", `Bearer ${custToken}`)
        .send({
          serviceAreaId: SERVICE_AREA_ID,
          latitude: 28.628,
          longitude: 77.3649,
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
      const { quoteId, quoteToken, expiresAt, subtotalPaise, serviceFeePaise } = quoteRes.body.data;

      // Tamper: Attempt to book with totalPaise = 100 paise (₹1) instead of signed amount
      const tamperedRes = await request(app)
        .post("/v1/bookings")
        .set("Authorization", `Bearer ${custToken}`)
        .send({
          serviceAreaId: SERVICE_AREA_ID,
          items: [
            {
              serviceId: SERVICE_SLUG,
              serviceName: "Bathroom",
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
            flatOrHouse: "101",
            locality: "Sector 62",
            city: "Noida",
            state: "Uttar Pradesh",
            pinCode: "201309",
            latitude: 28.628,
            longitude: 77.3649,
          },
          scheduledDate: SCHEDULED_DATE,
          availabilitySlotId: testSlotId,
          subtotalPaise,
          discountPaise: 0,
          serviceFeePaise,
          totalPaise: 100, // Tampered total!
          quoteId,
          quoteToken,
          quoteExpiresAt: expiresAt,
        });

      // Should be rejected by either cryptographic token verification (409) or component reconciliation (400)
      expect([400, 409]).toContain(tamperedRes.status);
    });
  });
});
