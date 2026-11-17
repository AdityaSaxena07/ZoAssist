import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { Payment } from "../models/Payment.js";
import { Booking } from "../models/Booking.js";
import { PartnerProfile } from "../models/Other.js";
import { PartnerKyc, maskAccountNumber } from "../models/PartnerKyc.js";
import { AuditLog } from "../models/AuditLog.js";
import { DeviceSession } from "../models/DeviceSession.js";

describe("TSK-064: Domain 4 & 6 — Admin Marketplace Operations, Finance/Refund Management & Partner KYC Console", () => {
  const originalEnv = { ...process.env };
  const app = createApp();

  const TEST_ADMIN_API_KEY = "zoassist-super-admin-api-key-test-32chars!";

  beforeAll(async () => {
    const mongoUri = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test";
    const dbName = process.env["MONGODB_DB_NAME"] || "zoassist_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri, { dbName });
    }

    process.env["ADMIN_API_KEY"] = TEST_ADMIN_API_KEY;
    process.env["IS_TEST_MODE"] = "true";
  });

  afterAll(async () => {
    process.env = { ...originalEnv };
  });

  beforeEach(async () => {
    process.env["ADMIN_API_KEY"] = TEST_ADMIN_API_KEY;
    process.env["IS_TEST_MODE"] = "true";

    // Clean up test data for isolation
    await Payment.deleteMany({ bookingId: { $regex: /^bk-fin/ } });
    await Booking.deleteMany({ bookingId: { $regex: /^bk-fin/ } });
    await PartnerProfile.deleteMany({ uid: { $regex: /^ptr-kyc-console/ } });
    await PartnerKyc.deleteMany({ partnerUid: { $regex: /^ptr-kyc-console/ } });
    await AuditLog.deleteMany({
      $or: [
        { "details.bookingId": { $regex: /^bk-fin/ } },
        { entityId: { $regex: /^ptr-kyc-console/ } },
      ],
    });
  });

  async function createTestBooking(overrides: Partial<any> = {}) {
    const bookingId = overrides.bookingId || `bk-fin-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    return Booking.create({
      bookingId,
      customerUid: overrides.customerUid || "cust-fin-test",
      serviceAreaId: "greater-noida",
      availabilitySlotId: "slot-001",
      scheduledDate: "2026-11-29",
      scheduledWindowStart: "10:00",
      scheduledWindowEnd: "11:00",
      address: {
        label: "Home",
        flatOrHouse: "101",
        locality: "Alpha 1",
        city: "Greater Noida",
        state: "Uttar Pradesh",
        pinCode: "201308",
        latitude: 28.4744,
        longitude: 77.504,
      },
      location: {
        type: "Point",
        coordinates: [77.504, 28.4744],
      },
      items: [
        {
          serviceId: "svc-wash",
          serviceName: "Car Wash",
          taskOptionId: "opt-wash",
          taskOptionName: "Standard Wash",
          qty: 1,
          unitPaise: overrides.totalPaise || 120000,
          totalPaise: overrides.totalPaise || 120000,
        },
      ],
      subtotalPaise: overrides.totalPaise || 120000,
      discountPaise: 0,
      serviceFeePaise: 4900,
      totalPaise: overrides.totalPaise || 120000,
      status: overrides.status || "CONFIRMED",
      paymentStatus: overrides.paymentStatus || "PAID",
      quoteId: `quote_${bookingId}`,
      ...overrides,
    });
  }

  it("Test 1: Admin can query payments list with status filter. Low-privilege admin without finance:read is rejected (HTTP 403)", async () => {
    // Seed 3 payments
    await Payment.create([
      {
        bookingId: "bk-fin-001",
        customerUid: "cust-fin-001",
        amountPaise: 150000,
        status: "CAPTURED",
        provider: "razorpay",
        providerPaymentId: "pay_fin_001",
        method: "upi",
      },
      {
        bookingId: "bk-fin-002",
        customerUid: "cust-fin-002",
        amountPaise: 80000,
        status: "REFUNDED",
        provider: "razorpay",
        providerPaymentId: "pay_fin_002",
        refundAmountPaise: 80000,
        refundId: "rfnd_fin_002",
        method: "card",
      },
      {
        bookingId: "bk-fin-003",
        customerUid: "cust-fin-003",
        amountPaise: 50000,
        status: "ORDER_CREATED",
        provider: "razorpay",
        providerOrderId: "order_fin_003",
      },
    ]);

    // 1. Successful query by admin with finance:read (FINANCE role)
    const resFinance = await request(app)
      .get("/v1/admin/payments")
      .set("x-admin-key", TEST_ADMIN_API_KEY)
      .set("x-admin-role", "FINANCE");

    expect(resFinance.status).toBe(200);
    expect(resFinance.body.data).toBeDefined();
    expect(resFinance.body.data.length).toBeGreaterThanOrEqual(3);
    expect(resFinance.body.total).toBeGreaterThanOrEqual(3);

    // 2. Filter by status: CAPTURED
    const resFiltered = await request(app)
      .get("/v1/admin/payments?status=CAPTURED")
      .set("x-admin-key", TEST_ADMIN_API_KEY)
      .set("x-admin-role", "FINANCE");

    expect(resFiltered.status).toBe(200);
    const hasCaptured = resFiltered.body.data.some((p: any) => p.bookingId === "bk-fin-001");
    expect(hasCaptured).toBe(true);
    const hasRefunded = resFiltered.body.data.some((p: any) => p.bookingId === "bk-fin-002");
    expect(hasRefunded).toBe(false);

    // 3. Filter by bookingId
    const resBookingFilter = await request(app)
      .get("/v1/admin/payments?bookingId=bk-fin-002")
      .set("x-admin-key", TEST_ADMIN_API_KEY)
      .set("x-admin-role", "FINANCE");

    expect(resBookingFilter.status).toBe(200);
    expect(resBookingFilter.body.data.length).toBe(1);
    expect(resBookingFilter.body.data[0].bookingId).toBe("bk-fin-002");

    // 4. Low-privilege admin without finance:read (e.g. DISPATCH_OPERATOR) is rejected
    const resForbidden = await request(app)
      .get("/v1/admin/payments")
      .set("x-admin-key", TEST_ADMIN_API_KEY)
      .set("x-admin-role", "DISPATCH_OPERATOR");

    expect(resForbidden.status).toBe(403);
    expect(resForbidden.body.code).toBe("INSUFFICIENT_ADMIN_PERMISSIONS");
  });

  it("Test 2: Admin can fetch finance summary KPIs", async () => {
    // Get baseline summary to be resilient against pre-existing test DB records
    const baselineRes = await request(app)
      .get("/v1/admin/finance/summary")
      .set("x-admin-key", TEST_ADMIN_API_KEY)
      .set("x-admin-role", "FINANCE");
    const baseline = baselineRes.body.data || {
      grossCapturedPaise: 0,
      capturedCount: 0,
      refundedPaise: 0,
      refundedCount: 0,
      netRevenuePaise: 0,
    };

    // Seed captured and refunded payments
    await Payment.create([
      {
        bookingId: "bk-fin-001",
        customerUid: "cust-fin-001",
        amountPaise: 150000,
        status: "CAPTURED",
        provider: "razorpay",
        providerPaymentId: "pay_fin_001",
      },
      {
        bookingId: "bk-fin-002",
        customerUid: "cust-fin-002",
        amountPaise: 80000,
        status: "REFUNDED",
        refundAmountPaise: 80000,
        provider: "razorpay",
        providerPaymentId: "pay_fin_002",
      },
      {
        bookingId: "bk-fin-003",
        customerUid: "cust-fin-003",
        amountPaise: 50000,
        status: "ORDER_CREATED", // Not captured yet
        provider: "razorpay",
      },
    ]);

    const res = await request(app)
      .get("/v1/admin/finance/summary")
      .set("x-admin-key", TEST_ADMIN_API_KEY)
      .set("x-admin-role", "FINANCE");

    expect(res.status).toBe(200);
    expect(res.body.data).toBeDefined();

    const summary = res.body.data;
    // grossCapturedPaise increases by 150000 + 80000 = 230000
    expect(summary.grossCapturedPaise).toBe(baseline.grossCapturedPaise + 230000);
    expect(summary.capturedCount).toBe(baseline.capturedCount + 2);
    // refundedPaise increases by 80000
    expect(summary.refundedPaise).toBe(baseline.refundedPaise + 80000);
    expect(summary.refundedCount).toBe(baseline.refundedCount + 1);
    // netRevenuePaise increases by 150000 (230000 - 80000)
    expect(summary.netRevenuePaise).toBe(baseline.netRevenuePaise + 150000);
  });

  it("Test 3: Admin with finance:refund can issue full refund for a captured booking, updating payment and booking status to REFUNDED", async () => {
    const bookingId = "bk-fin-refund-001";
    await createTestBooking({
      bookingId,
      customerUid: "cust-fin-test",
      totalPaise: 120000,
      status: "CONFIRMED",
      paymentStatus: "PAID",
    });

    await Payment.create({
      bookingId,
      customerUid: "cust-fin-test",
      amountPaise: 120000,
      status: "CAPTURED",
      provider: "razorpay",
      providerPaymentId: "pay_test_refund_120",
    });

    const res = await request(app)
      .post(`/v1/admin/payments/${bookingId}/refund`)
      .set("x-admin-key", TEST_ADMIN_API_KEY)
      .set("x-admin-role", "FINANCE")
      .send({ reason: "Customer requested cancellation via call center" });

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("REFUNDED");
    expect(res.body.data.amountPaise).toBe(120000);
    expect(res.body.data.refundId).toBeDefined();

    // Verify Payment document in DB
    const updatedPayment = await Payment.findOne({ bookingId }).lean();
    expect(updatedPayment?.status).toBe("REFUNDED");
    expect(updatedPayment?.refundStatus).toBe("COMPLETED");
    expect(updatedPayment?.refundAmountPaise).toBe(120000);
    expect(updatedPayment?.refundReason).toBe("Customer requested cancellation via call center");
    expect(updatedPayment?.refundedAt).toBeDefined();

    // Verify Booking document in DB
    const updatedBooking = await Booking.findOne({ bookingId }).lean();
    expect(updatedBooking?.status).toBe("REFUNDED");
    expect(updatedBooking?.paymentStatus).toBe("REFUNDED");
  });

  it("Test 4: Refund attempt without finance:refund permission is rejected (HTTP 403)", async () => {
    const bookingId = "bk-fin-unauth-001";
    await createTestBooking({
      bookingId,
      customerUid: "cust-fin-unauth",
      totalPaise: 90000,
      status: "CONFIRMED",
      paymentStatus: "PAID",
    });

    await Payment.create({
      bookingId,
      customerUid: "cust-fin-unauth",
      amountPaise: 90000,
      status: "CAPTURED",
      provider: "razorpay",
      providerPaymentId: "pay_unauth_001",
    });

    // READONLY_ANALYST has finance:read but NOT finance:refund
    const res = await request(app)
      .post(`/v1/admin/payments/${bookingId}/refund`)
      .set("x-admin-key", TEST_ADMIN_API_KEY)
      .set("x-admin-role", "READONLY_ANALYST")
      .send({ reason: "Unauthorized attempt" });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe("INSUFFICIENT_ADMIN_PERMISSIONS");

    // Ensure payment document was NOT mutated
    const payment = await Payment.findOne({ bookingId }).lean();
    expect(payment?.status).toBe("CAPTURED");
  });

  it("Test 5: Refund attempt on an already refunded or uncaptured booking fails with 409 status", async () => {
    // 1. Already refunded booking
    const bookingIdRefunded = "bk-fin-already-refunded";
    await createTestBooking({
      bookingId: bookingIdRefunded,
      customerUid: "cust-fin-005",
      totalPaise: 50000,
      status: "REFUNDED",
      paymentStatus: "REFUNDED",
    });
    await Payment.create({
      bookingId: bookingIdRefunded,
      customerUid: "cust-fin-005",
      amountPaise: 50000,
      status: "REFUNDED",
      provider: "razorpay",
      refundStatus: "COMPLETED",
    });

    const resAlreadyRefunded = await request(app)
      .post(`/v1/admin/payments/${bookingIdRefunded}/refund`)
      .set("x-admin-key", TEST_ADMIN_API_KEY)
      .set("x-admin-role", "FINANCE")
      .send({ reason: "Duplicate refund attempt" });

    expect(resAlreadyRefunded.status).toBe(409);
    expect(resAlreadyRefunded.body.code).toBe("NO_CAPTURED_PAYMENT");

    // 2. Uncaptured booking (ORDER_CREATED)
    const bookingIdPending = "bk-fin-pending-payment";
    await createTestBooking({
      bookingId: bookingIdPending,
      customerUid: "cust-fin-006",
      totalPaise: 50000,
      status: "PENDING_PAYMENT",
      paymentStatus: "PENDING",
    });
    await Payment.create({
      bookingId: bookingIdPending,
      customerUid: "cust-fin-006",
      amountPaise: 50000,
      status: "ORDER_CREATED",
      provider: "razorpay",
    });

    const resPending = await request(app)
      .post(`/v1/admin/payments/${bookingIdPending}/refund`)
      .set("x-admin-key", TEST_ADMIN_API_KEY)
      .set("x-admin-role", "FINANCE")
      .send({ reason: "Refund uncaptured payment" });

    expect(resPending.status).toBe(409);
    expect(resPending.body.code).toBe("NO_CAPTURED_PAYMENT");
  });

  it("Test 6: Refund writes an audit log entry in AuditLog with action: PAYMENT_REFUNDED", async () => {
    const bookingId = "bk-fin-audit-001";
    await createTestBooking({
      bookingId,
      customerUid: "cust-fin-audit",
      totalPaise: 249900,
      status: "CONFIRMED",
      paymentStatus: "PAID",
    });

    await Payment.create({
      bookingId,
      customerUid: "cust-fin-audit",
      amountPaise: 249900,
      status: "CAPTURED",
      provider: "razorpay",
      providerPaymentId: "pay_fin_audit_001",
    });

    const res = await request(app)
      .post(`/v1/admin/payments/${bookingId}/refund`)
      .set("x-admin-key", TEST_ADMIN_API_KEY)
      .set("x-admin-role", "SUPER_ADMIN")
      .send({ reason: "Partner failed to arrive on site" });

    expect(res.status).toBe(200);

    // Verify AuditLog entry in DB
    const auditLog = await AuditLog.findOne({
      action: "PAYMENT_REFUNDED",
      "details.bookingId": bookingId,
    }).lean();

    expect(auditLog).toBeDefined();
    expect(auditLog?.entityType).toBe("PAYMENT");
    expect(auditLog?.action).toBe("PAYMENT_REFUNDED");
    expect(auditLog?.details.amountPaise).toBe(249900);
    expect(auditLog?.details.reason).toBe("Partner failed to arrive on site");
    expect(auditLog?.details.refundId).toBeDefined();
  });

  it("Test 7: Admin partner KYC endpoint integration and multi-document status verification", async () => {
    const partnerUid = "ptr-kyc-console-001";

    // Seed partner and KYC with PAN and AADHAAR
    await PartnerProfile.create({
      uid: partnerUid,
      fullName: "Dharmendra Yadav",
      phone: "+919876543111",
      primaryService: "PLUMBING",
      verificationStatus: "SUBMITTED",
      isOnline: false,
      availabilityStatus: "OFFLINE",
    });

    await PartnerKyc.create({
      partnerUid,
      bankAccount: {
        accountNumber: "50100998877665",
        maskedAccountNumber: maskAccountNumber("50100998877665"),
        ifscCode: "HDFC0000456",
        accountHolderName: "Dharmendra Yadav",
        bankName: "HDFC Bank",
        verificationStatus: "PENDING",
      },
      documents: [
        {
          documentType: "PAN",
          documentNumber: "ABCDE1234F",
          documentUrl: "https://storage.zoassist.com/docs/pan-001.jpg",
          verificationStatus: "PENDING_VERIFICATION",
          submittedAt: new Date(),
        },
        {
          documentType: "AADHAAR",
          documentNumber: "123456789012",
          documentUrl: "https://storage.zoassist.com/docs/aadhaar-001.jpg",
          verificationStatus: "PENDING_VERIFICATION",
          submittedAt: new Date(),
        },
      ],
      backgroundCheck: {
        status: "NOT_SUBMITTED",
        policeVerificationStatus: "NOT_SUBMITTED",
      },
      onboardingStep: "VERIFICATION_IN_PROGRESS",
    });

    // 1. Admin gets dossier
    const resGetKyc = await request(app)
      .get(`/v1/admin/partners/${partnerUid}/kyc`)
      .set("x-admin-key", TEST_ADMIN_API_KEY)
      .set("x-admin-role", "PARTNER_MANAGER");

    expect(resGetKyc.status).toBe(200);
    expect(resGetKyc.body.data.documents.length).toBe(2);

    // 2. Admin verifies PAN
    const resVerifyPan = await request(app)
      .post(`/v1/admin/partners/${partnerUid}/kyc/verify-document`)
      .set("x-admin-key", TEST_ADMIN_API_KEY)
      .set("x-admin-role", "PARTNER_MANAGER")
      .send({
        documentType: "PAN",
        status: "VERIFIED",
        notes: "PAN verified on NSDL portal",
      });

    expect(resVerifyPan.status).toBe(200);
    expect(resVerifyPan.body.data.document.verificationStatus).toBe("VERIFIED");

    // 3. Admin rejects AADHAAR with rejection reason
    const resRejectAadhaar = await request(app)
      .post(`/v1/admin/partners/${partnerUid}/kyc/verify-document`)
      .set("x-admin-key", TEST_ADMIN_API_KEY)
      .set("x-admin-role", "PARTNER_MANAGER")
      .send({
        documentType: "AADHAAR",
        status: "REJECTED",
        rejectionReason: "Blurry image",
        notes: "Document not readable; re-upload requested.",
      });

    expect(resRejectAadhaar.status).toBe(200);
    expect(resRejectAadhaar.body.data.document.verificationStatus).toBe("REJECTED");
    expect(resRejectAadhaar.body.data.document.rejectionReason).toBe("Blurry image");

    // 4. Admin verifies Bank Account
    const resVerifyBank = await request(app)
      .post(`/v1/admin/partners/${partnerUid}/kyc/verify-bank`)
      .set("x-admin-key", TEST_ADMIN_API_KEY)
      .set("x-admin-role", "PARTNER_MANAGER")
      .send({
        status: "VERIFIED",
        notes: "Penny drop verified via NPCI gateway",
      });

    expect(resVerifyBank.status).toBe(200);
    expect(resVerifyBank.body.data.bankAccount.verificationStatus).toBe("VERIFIED");

    // 5. Inspect database to confirm persistence and audit trail
    const kycInDb = await PartnerKyc.findOne({ partnerUid }).lean();
    expect(kycInDb).toBeDefined();

    const panDoc = kycInDb?.documents.find((d) => d.documentType === "PAN");
    expect(panDoc?.verificationStatus).toBe("VERIFIED");

    const aadhaarDoc = kycInDb?.documents.find((d) => d.documentType === "AADHAAR");
    expect(aadhaarDoc?.verificationStatus).toBe("REJECTED");
    expect(aadhaarDoc?.rejectionReason).toBe("Blurry image");

    expect(kycInDb?.bankAccount?.verificationStatus).toBe("VERIFIED");
    expect(kycInDb?.auditTrail.length).toBeGreaterThanOrEqual(3);
  });
});
