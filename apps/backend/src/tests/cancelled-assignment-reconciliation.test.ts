import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { connectMongo } from "../lib/mongodb.js";
import { Booking } from "../models/Booking.js";
import { Assignment } from "../models/Assignment.js";
import { PartnerProfile } from "../models/Other.js";
import { Payment } from "../models/Payment.js";
import { AvailabilitySlot } from "../models/Catalogue.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { DeviceSession } from "../models/DeviceSession.js";
import { reconcileCancelledBookingAssignments } from "../services/partner-assignment.js";

const app = createApp();

describe("Cancelled Assignment Reconciliation & Worker API Contracts (TSK-068)", () => {
  const TEST_PARTNER_UID = "partner-reconcile-test-01";
  const TEST_CUSTOMER_UID = "cust-reconcile-test-01";
  const ADMIN_KEY = process.env["ADMIN_API_KEY"] || "a1b2c3d4e5f678901234567890abcdef1234567890abcdef1234567890abcdef";

  let partnerToken: string;
  let customerToken: string;

  function createBookingFixture(overrides: Record<string, any> = {}): any {
    const id = overrides["bookingId"] || `ZA-REC-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
    return {
      bookingId: id,
      quoteId: `q-${id}`,
      customerUid: TEST_CUSTOMER_UID,
      serviceAreaId: "bengaluru",
      status: "CONFIRMED",
      paymentStatus: "PAID",
      amountPaidPaise: 14900,
      subtotalPaise: 14900,
      serviceFeePaise: 0,
      totalPaise: 14900,
      scheduledDate: "2026-11-20",
      scheduledWindowStart: "10:00",
      scheduledWindowEnd: "11:00",
      availabilitySlotId: "slot-rec-test",
      items: [
        {
          serviceId: "general-housekeeping",
          serviceName: "Cleaning",
          taskOptionId: "1h",
          taskOptionName: "1 Hour",
          qty: 1,
          unitPaise: 14900,
          totalPaise: 14900,
          addOns: [],
        },
      ],
      address: {
        label: "Home",
        flatOrHouse: "Flat 101",
        societyOrBuilding: "Skyline",
        locality: "Koramangala",
        city: "Bengaluru",
        state: "Karnataka",
        pinCode: "560034",
        contactName: "Test Customer",
        contactPhone: "+919999999999",
        latitude: 12.9352,
        longitude: 77.6245,
      },
      location: { type: "Point", coordinates: [77.6245, 12.9352] },
      ...overrides,
    };
  }

  beforeAll(async () => {
    const mongoUri = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test";
    const dbName = process.env["MONGODB_DB_NAME"] || "zoassist_e2e";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri, { dbName });
    }

    // 1. Create test partner session
    const partnerSessionId = `SES-ptr-${Date.now()}`;
    await DeviceSession.create({
      sessionId: partnerSessionId,
      userId: TEST_PARTNER_UID,
      phone: "+919876543210",
      deviceId: "DEV-partner-test",
      platform: "android",
      deviceModel: "Pixel 9",
      appVersion: "1.0.0",
      ipAddress: "127.0.0.1",
      userAgent: "Jest-Test",
      isActive: true,
      expiresAt: new Date(Date.now() + 86400000),
    });

    partnerToken = signSessionToken({
      uid: TEST_PARTNER_UID,
      phone: "+919876543210",
      role: "PARTNER",
      sessionId: partnerSessionId,
      deviceId: "DEV-partner-test",
    });

    // 2. Create test customer session
    const customerSessionId = `SES-cst-${Date.now()}`;
    await DeviceSession.create({
      sessionId: customerSessionId,
      userId: TEST_CUSTOMER_UID,
      phone: "+919999999999",
      deviceId: "DEV-customer-test",
      platform: "web",
      deviceModel: "Chrome",
      appVersion: "1.0.0",
      ipAddress: "127.0.0.1",
      userAgent: "Jest-Test",
      isActive: true,
      expiresAt: new Date(Date.now() + 86400000),
    });

    customerToken = signSessionToken({
      uid: TEST_CUSTOMER_UID,
      phone: "+919999999999",
      role: "CUSTOMER",
      sessionId: customerSessionId,
      deviceId: "DEV-customer-test",
    });

    // 3. Create test partner profile
    await PartnerProfile.findOneAndUpdate(
      { uid: TEST_PARTNER_UID },
      {
        uid: TEST_PARTNER_UID,
        fullName: "Test Reconcile Specialist",
        phone: "+919876543210",
        verificationStatus: "APPROVED",
        isOnline: true,
        dutyState: "AVAILABLE",
        skills: ["general-housekeeping"],
        primaryService: "general-housekeeping",
      },
      { upsert: true, returnDocument: "after" },
    );
  }, 30000);

  afterAll(async () => {
    await Booking.deleteMany({ bookingId: /^ZA-REC-/ });
    await Assignment.deleteMany({ bookingId: /^ZA-REC-/ });
    await PartnerProfile.deleteOne({ uid: TEST_PARTNER_UID });
    await DeviceSession.deleteMany({ userId: { $in: [TEST_PARTNER_UID, TEST_CUSTOMER_UID] } });
  });

  beforeEach(async () => {
    process.env["ADMIN_API_KEY"] = ADMIN_KEY;
    await Booking.deleteMany({ bookingId: /^ZA-REC-/ });
    await Assignment.deleteMany({ bookingId: /^ZA-REC-/ });
  });

  it("1. Self-heals cancelled booking with accepted assignment on GET /v1/partner/dashboard (ZA-MWHKHVQH scenario)", async () => {
    const bookingId = `ZA-REC-${Date.now()}-1`;
    const assignmentId = `ASG-REC-${Date.now()}-1`;

    // Create cancelled booking
    await Booking.create(
      createBookingFixture({
        bookingId,
        status: "CANCELLED", // Booking is cancelled
        paymentStatus: "FAILED",
      }),
    );

    // Create lingering ACCEPTED assignment
    await Assignment.create({
      assignmentId,
      bookingId,
      partnerUid: TEST_PARTNER_UID,
      status: "ACCEPTED", // Inconsistent: assignment is accepted
      statusHistory: [{ status: "ACCEPTED", changedBy: "system", changedAt: new Date(), note: "Auto-assigned" }],
    });

    // Set partner activeAssignment to this assignment
    await PartnerProfile.updateOne(
      { uid: TEST_PARTNER_UID },
      { activeAssignment: assignmentId, dutyState: "BUSY" },
    );

    // Call GET /v1/partner/dashboard
    const res = await request(app)
      .get("/v1/partner/dashboard")
      .set("Authorization", `Bearer ${partnerToken}`);

    expect(res.status).toBe(200);
    // Active job MUST be null (cancelled booking not shown as active job)
    expect(res.body.data.activeJob).toBeNull();

    // Verify assignment was self-healed to CANCELLED in DB
    const healedAssignment = await Assignment.findOne({ assignmentId });
    expect(healedAssignment?.status).toBe("CANCELLED");

    // Verify partner state was freed
    const updatedPartner = await PartnerProfile.findOne({ uid: TEST_PARTNER_UID });
    expect(updatedPartner?.activeAssignment).toBeNull();
    expect(updatedPartner?.dutyState).toBe("AVAILABLE");
  });

  it("2. reconcileCancelledBookingAssignments sweeper idempotently cleans lingering assignments", async () => {
    const bookingId = `ZA-REC-${Date.now()}-2`;
    const assignmentId = `ASG-REC-${Date.now()}-2`;

    await Booking.create(
      createBookingFixture({
        bookingId,
        status: "REFUNDED",
        paymentStatus: "REFUNDED",
      }),
    );

    await Assignment.create({
      assignmentId,
      bookingId,
      partnerUid: TEST_PARTNER_UID,
      status: "IN_PROGRESS",
    });

    await PartnerProfile.updateOne({ uid: TEST_PARTNER_UID }, { activeAssignment: assignmentId, dutyState: "BUSY" });

    // Run sweeper reconciliation
    const count = await reconcileCancelledBookingAssignments();
    expect(count).toBeGreaterThanOrEqual(1);

    const asg = await Assignment.findOne({ assignmentId });
    expect(asg?.status).toBe("CANCELLED");

    const ptr = await PartnerProfile.findOne({ uid: TEST_PARTNER_UID });
    expect(ptr?.activeAssignment).toBeFalsy();
    expect(ptr?.dutyState).toBe("AVAILABLE");
  });

  it("3. Customer cancellation (POST /v1/bookings/:bookingId/cancel) cancels active assignments and frees partner", async () => {
    const bookingId = `ZA-REC-${Date.now()}-3`;
    const assignmentId = `ASG-REC-${Date.now()}-3`;

    // Create active slot
    const slot: any = await AvailabilitySlot.create({
      serviceAreaId: "bengaluru",
      date: "2026-11-20",
      windowStart: "14:00",
      windowEnd: "16:00",
      capacity: 5,
      bookedCount: 1,
      isActive: true,
    });

    await Booking.create(
      createBookingFixture({
        bookingId,
        availabilitySlotId: slot._id.toString(),
        status: "CONFIRMED",
        paymentStatus: "PAID",
      }),
    );

    await Assignment.create({
      assignmentId,
      bookingId,
      partnerUid: TEST_PARTNER_UID,
      status: "ACCEPTED",
    });

    await PartnerProfile.updateOne({ uid: TEST_PARTNER_UID }, { activeAssignment: assignmentId, dutyState: "BUSY" });

    const cancelRes = await request(app)
      .post(`/v1/bookings/${bookingId}/cancel`)
      .set("Authorization", `Bearer ${customerToken}`);

    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.data.status).toBe("CANCELLED");

    const asg = await Assignment.findOne({ assignmentId });
    expect(asg?.status).toBe("CANCELLED");

    const ptr = await PartnerProfile.findOne({ uid: TEST_PARTNER_UID });
    expect(ptr?.activeAssignment).toBeFalsy();
    expect(ptr?.dutyState).toBe("AVAILABLE");

    await AvailabilitySlot.findByIdAndDelete(slot._id);
  });

  it("4. Admin status override to CANCELLED frees active assignments and partner", async () => {
    const bookingId = `ZA-REC-${Date.now()}-4`;
    const assignmentId = `ASG-REC-${Date.now()}-4`;

    await Booking.create(
      createBookingFixture({
        bookingId,
        status: "CONFIRMED",
        paymentStatus: "PAID",
      }),
    );

    await Assignment.create({
      assignmentId,
      bookingId,
      partnerUid: TEST_PARTNER_UID,
      status: "ACCEPTED",
    });

    await PartnerProfile.updateOne({ uid: TEST_PARTNER_UID }, { activeAssignment: assignmentId, dutyState: "BUSY" });

    const adminRes = await request(app)
      .post(`/v1/admin/bookings/${bookingId}/status`)
      .set("x-admin-key", ADMIN_KEY)
      .send({ status: "CANCELLED", note: "Customer requested cancellation via call" });

    expect(adminRes.status).toBe(200);

    const asg = await Assignment.findOne({ assignmentId });
    expect(asg?.status).toBe("CANCELLED");

    const ptr = await PartnerProfile.findOne({ uid: TEST_PARTNER_UID });
    expect(ptr?.activeAssignment).toBeFalsy();
    expect(ptr?.dutyState).toBe("AVAILABLE");
  });

  it("5. Admin refund frees active assignments and partner", async () => {
    const bookingId = `ZA-REC-${Date.now()}-5`;
    const assignmentId = `ASG-REC-${Date.now()}-5`;

    await Booking.create(
      createBookingFixture({
        bookingId,
        status: "CONFIRMED",
        paymentStatus: "PAID",
      }),
    );

    await Payment.create({
      bookingId,
      customerUid: TEST_CUSTOMER_UID,
      amountPaise: 14900,
      currency: "INR",
      status: "CAPTURED",
      provider: "razorpay",
      providerPaymentId: `pay_rec_${Date.now()}`,
    });

    await Assignment.create({
      assignmentId,
      bookingId,
      partnerUid: TEST_PARTNER_UID,
      status: "ACCEPTED",
    });

    await PartnerProfile.updateOne({ uid: TEST_PARTNER_UID }, { activeAssignment: assignmentId, dutyState: "BUSY" });

    const refundRes = await request(app)
      .post(`/v1/admin/payments/${bookingId}/refund`)
      .set("x-admin-key", ADMIN_KEY)
      .send({ reason: "Duplicate charge refund" });

    expect(refundRes.status).toBe(200);
    expect(refundRes.body.data.status).toBe("REFUNDED");

    const asg = await Assignment.findOne({ assignmentId });
    expect(asg?.status).toBe("CANCELLED");

    const ptr = await PartnerProfile.findOne({ uid: TEST_PARTNER_UID });
    expect(ptr?.activeAssignment).toBeFalsy();
    expect(ptr?.dutyState).toBe("AVAILABLE");
  });

  it("6. Worker API contract: POST /v1/partner/jobs/:bookingId/verify-start-otp returns serverNow", async () => {
    const bookingId = `ZA-REC-${Date.now()}-6`;
    const assignmentId = `ASG-REC-${Date.now()}-6`;

    await Booking.create(
      createBookingFixture({
        bookingId,
        status: "PARTNER_ARRIVED",
        paymentStatus: "PAID",
        startOtp: "1234",
      }),
    );

    await Assignment.create({
      assignmentId,
      bookingId,
      partnerUid: TEST_PARTNER_UID,
      status: "ARRIVED",
    });

    const verifyRes = await request(app)
      .post(`/v1/partner/jobs/${bookingId}/verify-start-otp`)
      .set("Authorization", `Bearer ${partnerToken}`)
      .send({ otp: "1234" });

    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.success).toBe(true);
    expect(verifyRes.body.newStatus).toBe("IN_PROGRESS");
    expect(verifyRes.body.startedAt).toBeDefined();
    expect(verifyRes.body.serverNow).toBeDefined();
    expect(new Date(verifyRes.body.serverNow).getTime()).toBeGreaterThan(0);
  });

  it("7. Worker API contract: GET /v1/partner/jobs/:bookingId masks contactPhone and flatOrHouse before arrival", async () => {
    const bookingId = `ZA-REC-${Date.now()}-7`;
    const assignmentId = `ASG-REC-${Date.now()}-7`;

    await Booking.create(
      createBookingFixture({
        bookingId,
        status: "PARTNER_ASSIGNED",
        paymentStatus: "PAID",
        address: {
          label: "Home",
          flatOrHouse: "Penthouse 902",
          societyOrBuilding: "Palm Meadows",
          locality: "Whitefield",
          city: "Bengaluru",
          state: "Karnataka",
          pinCode: "560066",
          serviceInstructions: "Secret door key under plant pot",
          contactName: "VIP Customer",
          contactPhone: "+919888877777",
          latitude: 12.9698,
          longitude: 77.7499,
        },
      }),
    );

    await Assignment.create({
      assignmentId,
      bookingId,
      partnerUid: TEST_PARTNER_UID,
      status: "ASSIGNED", // NOT ARRIVED
    });

    // 1. Before arrival: contactPhone and flatOrHouse MUST be masked
    const beforeArrivalRes = await request(app)
      .get(`/v1/partner/jobs/${bookingId}`)
      .set("Authorization", `Bearer ${partnerToken}`);

    expect(beforeArrivalRes.status).toBe(200);
    const bBefore = beforeArrivalRes.body.data;
    expect(bBefore.address.locality).toBe("Whitefield");
    expect(bBefore.address.city).toBe("Bengaluru");
    // Masked fields
    expect(bBefore.address.flatOrHouse).toBeUndefined();
    expect(bBefore.address.serviceInstructions).toBeUndefined();
    expect(bBefore.address.contactPhone).toBeUndefined();
    expect(bBefore.contactPhone).toBeUndefined();

    // 2. Transition assignment to ARRIVED
    await Assignment.updateOne({ assignmentId }, { status: "ARRIVED" });
    await Booking.updateOne({ bookingId }, { status: "PARTNER_ARRIVED" });

    // After arrival: doorstep details and contactPhone are unmasked
    const afterArrivalRes = await request(app)
      .get(`/v1/partner/jobs/${bookingId}`)
      .set("Authorization", `Bearer ${partnerToken}`);

    expect(afterArrivalRes.status).toBe(200);
    const bAfter = afterArrivalRes.body.data;
    expect(bAfter.address.flatOrHouse).toBe("Penthouse 902");
    expect(bAfter.address.serviceInstructions).toBe("Secret door key under plant pot");
    expect(bAfter.address.contactPhone).toBe("+919888877777");
  });
});
