import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { PartnerProfile } from "../models/Other.js";
import { PartnerKyc, maskAccountNumber } from "../models/PartnerKyc.js";
import { Assignment } from "../models/Assignment.js";
import { Booking } from "../models/Booking.js";
import { DeviceSession } from "../models/DeviceSession.js";
import { AuditLog } from "../models/AuditLog.js";
import { signSessionToken } from "../lib/jwt-session.js";

describe("TSK-063: Domain 2 — Partner Onboarding, KYC, Bank Verification & Lifecycle State Machine", () => {
  const originalEnv = { ...process.env };
  const app = createApp();

  const TEST_ADMIN_API_KEY = "zoassist-super-admin-api-key-test-32chars!";
  const TEST_PARTNER_UID = "ptr-kyc-test-001";
  const TEST_PARTNER_PHONE = "+919876543001";
  const TEST_SESSION_ID = "ses-kyc-test-001";

  const partnerToken = signSessionToken({
    uid: TEST_PARTNER_UID,
    phone: TEST_PARTNER_PHONE,
    role: "PARTNER",
    sessionId: TEST_SESSION_ID,
  });

  beforeAll(async () => {
    const mongoUri = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test";
    const dbName = process.env["MONGODB_DB_NAME"] || "zoassist_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri, { dbName });
    }

    process.env["ADMIN_API_KEY"] = TEST_ADMIN_API_KEY;
    process.env["ADMIN_UIDS"] = "admin-test-uid";
  });

  afterAll(async () => {
    process.env = { ...originalEnv };
  });

  beforeEach(async () => {
    process.env["ADMIN_API_KEY"] = TEST_ADMIN_API_KEY;

    // Clean up test collections for isolation
    await PartnerProfile.deleteMany({ uid: { $regex: /^ptr-kyc-test/ } });
    await PartnerKyc.deleteMany({ partnerUid: { $regex: /^ptr-kyc-test/ } });
    await Assignment.deleteMany({ partnerUid: { $regex: /^ptr-kyc-test/ } });
    await Booking.deleteMany({ bookingId: { $regex: /^bk-kyc-test/ } });
    await DeviceSession.deleteMany({ sessionId: { $regex: /^ses-kyc-test/ } });
    await AuditLog.deleteMany({ entityId: { $regex: /^ptr-kyc-test/ } });

    // Seed test partner device session
    await DeviceSession.create({
      sessionId: TEST_SESSION_ID,
      userId: TEST_PARTNER_UID,
      phone: TEST_PARTNER_PHONE,
      deviceId: "DEV-KYC-001",
      platform: "android",
      isActive: true,
      expiresAt: new Date(Date.now() + 86400000),
    });

    // Seed test partner profile in DRAFT
    await PartnerProfile.create({
      uid: TEST_PARTNER_UID,
      fullName: "Vikram Malhotra",
      phone: TEST_PARTNER_PHONE,
      primaryService: "CAR_WASH",
      gender: "MALE",
      zones: ["greater-noida"],
      verificationStatus: "DRAFT",
      isOnline: false,
      availabilityStatus: "OFFLINE",
    });
  });

  it("Test 1: Partner profile retrieval returns masked bank account and KYC status", async () => {
    // Seed PartnerKyc with a bank account
    await PartnerKyc.create({
      partnerUid: TEST_PARTNER_UID,
      bankAccount: {
        accountNumber: "987654321012345",
        maskedAccountNumber: maskAccountNumber("987654321012345"),
        ifscCode: "HDFC0001234",
        accountHolderName: "Vikram Malhotra",
        bankName: "HDFC Bank",
        verificationStatus: "PENDING",
      },
      documents: [],
      onboardingStep: "DOCUMENTS_PENDING",
      auditTrail: [],
    });

    const res = await request(app)
      .get("/v1/partner/profile")
      .set("Authorization", `Bearer ${partnerToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data).toBeDefined();
    expect(res.body.data.profile.uid).toBe(TEST_PARTNER_UID);
    expect(res.body.data.kyc).toBeDefined();

    const bankAccount = res.body.data.kyc.bankAccount;
    expect(bankAccount.maskedAccountNumber).toBe("••••••••2345");
    // Invariant: Plaintext account number must NEVER be exposed
    expect(bankAccount.accountNumber).toBeUndefined();
    expect(bankAccount.verificationStatus).toBe("PENDING");
    expect(res.body.data.kyc.onboardingStep).toBe("DOCUMENTS_PENDING");
  });

  it("Test 2: Bank account validation rejects invalid IFSC and invalid account numbers", async () => {
    // Invalid IFSC format
    const resInvalidIfsc = await request(app)
      .post("/v1/partner/kyc/bank-account")
      .set("Authorization", `Bearer ${partnerToken}`)
      .send({
        accountNumber: "123456789012",
        ifscCode: "INVALID123", // Does not match ^[A-Z]{4}0[A-Z0-9]{6}$
        accountHolderName: "Vikram Malhotra",
        bankName: "State Bank of India",
      });

    expect(resInvalidIfsc.status).toBe(400);

    // Account number too short (<9 digits)
    const resShortAccount = await request(app)
      .post("/v1/partner/kyc/bank-account")
      .set("Authorization", `Bearer ${partnerToken}`)
      .send({
        accountNumber: "12345",
        ifscCode: "SBIN0001234",
        accountHolderName: "Vikram Malhotra",
        bankName: "State Bank of India",
      });

    expect(resShortAccount.status).toBe(400);

    // Account number contains letters
    const resAlphaAccount = await request(app)
      .post("/v1/partner/kyc/bank-account")
      .set("Authorization", `Bearer ${partnerToken}`)
      .send({
        accountNumber: "123456789ABC",
        ifscCode: "SBIN0001234",
        accountHolderName: "Vikram Malhotra",
        bankName: "State Bank of India",
      });

    expect(resAlphaAccount.status).toBe(400);
  });

  it("Test 3: Valid bank account submission stores masked account number and sets status PENDING", async () => {
    const rawAccountNumber = "50100234567890";
    const res = await request(app)
      .post("/v1/partner/kyc/bank-account")
      .set("Authorization", `Bearer ${partnerToken}`)
      .send({
        accountNumber: rawAccountNumber,
        ifscCode: "HDFC0000128",
        accountHolderName: "Vikram Malhotra",
        bankName: "HDFC Bank Ltd",
        branchName: "Alpha 1 Greater Noida",
      });

    expect(res.status).toBe(200);
    expect(res.body.data.maskedAccountNumber).toBe("••••••••7890");
    expect(res.body.data.verificationStatus).toBe("PENDING");

    // Invariant: Verify database record
    const kyc = await PartnerKyc.findOne({ partnerUid: TEST_PARTNER_UID }).lean();
    expect(kyc).toBeDefined();
    expect(kyc?.bankAccount?.accountNumber).toBe(rawAccountNumber);
    expect(kyc?.bankAccount?.maskedAccountNumber).toBe("••••••••7890");
    expect(kyc?.bankAccount?.verificationStatus).toBe("PENDING");

    const auditEntry = kyc?.auditTrail?.find((a) => a.action === "BANK_ACCOUNT_SUBMITTED");
    expect(auditEntry).toBeDefined();
    expect(auditEntry?.actorRole).toBe("PARTNER");
  });

  it("Test 4: Document validation rejects invalid PAN format and invalid Aadhaar length", async () => {
    // Invalid PAN format (must be 5 letters, 4 digits, 1 letter)
    const resInvalidPan = await request(app)
      .post("/v1/partner/kyc/documents")
      .set("Authorization", `Bearer ${partnerToken}`)
      .send({
        documentType: "PAN",
        documentNumber: "INVALIDPAN1",
        documentUrl: "https://storage.zoassist.com/docs/pan.jpg",
      });

    expect(resInvalidPan.status).toBe(400);

    // Invalid Aadhaar length (must be exactly 12 digits)
    const resInvalidAadhaar = await request(app)
      .post("/v1/partner/kyc/documents")
      .set("Authorization", `Bearer ${partnerToken}`)
      .send({
        documentType: "AADHAAR",
        documentNumber: "123456789", // 9 digits instead of 12
        documentUrl: "https://storage.zoassist.com/docs/aadhaar.jpg",
      });

    expect(resInvalidAadhaar.status).toBe(400);
  });

  it("Test 5: Valid document submission succeeds with status PENDING_VERIFICATION", async () => {
    const res = await request(app)
      .post("/v1/partner/kyc/documents")
      .set("Authorization", `Bearer ${partnerToken}`)
      .send({
        documentType: "AADHAAR",
        documentNumber: "987654321098",
        documentUrl: "https://storage.zoassist.com/docs/aadhaar_front.jpg",
      });

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);

    const doc = res.body.data.find((d: any) => d.documentType === "AADHAAR");
    expect(doc).toBeDefined();
    expect(doc.verificationStatus).toBe("PENDING_VERIFICATION");

    // Invariant: Verify database record
    const kyc = await PartnerKyc.findOne({ partnerUid: TEST_PARTNER_UID }).lean();
    expect(kyc).toBeDefined();
    expect(kyc?.documents.length).toBe(1);
    expect(kyc?.documents[0]?.verificationStatus).toBe("PENDING_VERIFICATION");

    const auditEntry = kyc?.auditTrail?.find((a) => a.action === "DOCUMENT_SUBMITTED");
    expect(auditEntry).toBeDefined();
  });

  it("Test 6: Partner KYC submission transitions from DRAFT to SUBMITTED; rejects submission if required fields are missing", async () => {
    // 1. Attempt submit with no KYC details recorded
    const resIncomplete = await request(app)
      .post("/v1/partner/kyc/submit")
      .set("Authorization", `Bearer ${partnerToken}`);

    expect(resIncomplete.status).toBe(400);
    expect(resIncomplete.body.code).toBe("KYC_INCOMPLETE");

    // 2. Add bank account and document
    await request(app)
      .post("/v1/partner/kyc/bank-account")
      .set("Authorization", `Bearer ${partnerToken}`)
      .send({
        accountNumber: "987654321012",
        ifscCode: "HDFC0001234",
        accountHolderName: "Vikram Malhotra",
        bankName: "HDFC Bank",
      });

    await request(app)
      .post("/v1/partner/kyc/documents")
      .set("Authorization", `Bearer ${partnerToken}`)
      .send({
        documentType: "PAN",
        documentNumber: "ABCDE1234F",
        documentUrl: "https://storage.zoassist.com/docs/pan.jpg",
      });

    // 3. Now submit KYC application
    const resSubmit = await request(app)
      .post("/v1/partner/kyc/submit")
      .set("Authorization", `Bearer ${partnerToken}`);

    expect(resSubmit.status).toBe(200);
    expect(resSubmit.body.data.verificationStatus).toBe("SUBMITTED");
    expect(resSubmit.body.data.onboardingStep).toBe("VERIFICATION_IN_PROGRESS");

    // Check partner profile in DB
    const partner = await PartnerProfile.findOne({ uid: TEST_PARTNER_UID }).lean();
    expect(partner?.verificationStatus).toBe("SUBMITTED");

    // Check KYC audit trail
    const kyc = await PartnerKyc.findOne({ partnerUid: TEST_PARTNER_UID }).lean();
    const submitAudit = kyc?.auditTrail?.find((a) => a.action === "KYC_APPLICATION_SUBMITTED");
    expect(submitAudit).toBeDefined();
    expect(submitAudit?.fromStatus).toBe("DRAFT");
    expect(submitAudit?.toStatus).toBe("SUBMITTED");
  });

  it("Test 7: Non-approved partner CANNOT toggle availability to ONLINE (returns 403 PARTNER_NOT_VERIFIED)", async () => {
    // Partner is in DRAFT or SUBMITTED
    const res = await request(app)
      .post("/v1/partner/availability")
      .set("Authorization", `Bearer ${partnerToken}`)
      .send({ isOnline: true });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe("PARTNER_NOT_VERIFIED");
    expect(res.body.error).toContain("Partner account is not approved for active duty");
  });

  it("Test 8: Non-approved partner CANNOT accept dispatch offer (returns 403 PARTNER_NOT_VERIFIED)", async () => {
    const bookingId = "bk-kyc-test-001";
    await Assignment.create({
      assignmentId: `asg-kyc-test-001`,
      bookingId,
      partnerUid: TEST_PARTNER_UID,
      status: "OFFERED",
      assignmentExpiresAt: new Date(Date.now() + 45000),
      offeredAt: new Date(),
    });

    const res = await request(app)
      .post(`/v1/partner/jobs/${bookingId}/accept`)
      .set("Authorization", `Bearer ${partnerToken}`);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe("PARTNER_NOT_VERIFIED");
    expect(res.body.error).toContain("Partner account is not approved for active duty");
  });

  it("Test 9: Admin can inspect partner KYC dossier, verify documents, and verify bank details", async () => {
    // Populate full KYC dossier
    await request(app)
      .post("/v1/partner/kyc/bank-account")
      .set("Authorization", `Bearer ${partnerToken}`)
      .send({
        accountNumber: "50100987654321",
        ifscCode: "HDFC0001234",
        accountHolderName: "Vikram Malhotra",
        bankName: "HDFC Bank",
      });

    await request(app)
      .post("/v1/partner/kyc/documents")
      .set("Authorization", `Bearer ${partnerToken}`)
      .send({
        documentType: "AADHAAR",
        documentNumber: "999988887777",
        documentUrl: "https://storage.zoassist.com/docs/aadhaar.jpg",
      });

    // 1. Admin GET KYC dossier
    const resKyc = await request(app)
      .get(`/v1/admin/partners/${TEST_PARTNER_UID}/kyc`)
      .set("x-admin-key", TEST_ADMIN_API_KEY);

    expect(resKyc.status).toBe(200);
    expect(resKyc.body.data.documents.length).toBe(1);
    expect(resKyc.body.data.bankAccount.ifscCode).toBe("HDFC0001234");

    // 2. Admin verify document
    const resVerifyDoc = await request(app)
      .post(`/v1/admin/partners/${TEST_PARTNER_UID}/kyc/verify-document`)
      .set("x-admin-key", TEST_ADMIN_API_KEY)
      .send({
        documentType: "AADHAAR",
        status: "VERIFIED",
        notes: "Aadhaar verified via UIDAI portal",
      });

    expect(resVerifyDoc.status).toBe(200);
    expect(resVerifyDoc.body.data.document.verificationStatus).toBe("VERIFIED");

    // 3. Admin verify bank account
    const resVerifyBank = await request(app)
      .post(`/v1/admin/partners/${TEST_PARTNER_UID}/kyc/verify-bank`)
      .set("x-admin-key", TEST_ADMIN_API_KEY)
      .send({
        status: "VERIFIED",
        notes: "Penny drop verified via ICICI Bank gateway",
      });

    expect(resVerifyBank.status).toBe(200);
    expect(resVerifyBank.body.data.bankAccount.verificationStatus).toBe("VERIFIED");

    // 4. Admin record background check
    const resBg = await request(app)
      .post(`/v1/admin/partners/${TEST_PARTNER_UID}/kyc/background-check`)
      .set("x-admin-key", TEST_ADMIN_API_KEY)
      .send({
        status: "CLEARED",
        policeVerificationStatus: "CLEARED",
        agencyName: "FirstAdvantage India",
        reportUrl: "https://storage.zoassist.com/bg/report-001.pdf",
        notes: "Zero criminal record, police verification certificate verified.",
      });

    expect(resBg.status).toBe(200);
    expect(resBg.body.data.backgroundCheck.status).toBe("CLEARED");
    expect(resBg.body.data.backgroundCheck.policeVerificationStatus).toBe("CLEARED");
  });

  it("Test 10: Admin approves partner -> Partner can now go ONLINE successfully", async () => {
    // Move partner to SUBMITTED first
    await PartnerProfile.updateOne({ uid: TEST_PARTNER_UID }, { verificationStatus: "SUBMITTED" });

    // Admin transitions status to APPROVED
    const resApprove = await request(app)
      .post(`/v1/admin/partners/${TEST_PARTNER_UID}/verification-status`)
      .set("x-admin-key", TEST_ADMIN_API_KEY)
      .send({
        status: "APPROVED",
        notes: "All KYC, bank, and background checks cleared. Approved for duty.",
      });

    expect(resApprove.status).toBe(200);
    expect(resApprove.body.data.verificationStatus).toBe("APPROVED");

    // Check PartnerProfile in DB
    const partner = await PartnerProfile.findOne({ uid: TEST_PARTNER_UID }).lean();
    expect(partner?.verificationStatus).toBe("APPROVED");

    // Partner toggles ONLINE
    const resOnline = await request(app)
      .post("/v1/partner/availability")
      .set("Authorization", `Bearer ${partnerToken}`)
      .send({ isOnline: true });

    expect(resOnline.status).toBe(200);
    expect(resOnline.body.data.isOnline).toBe(true);
    expect(resOnline.body.data.availabilityStatus).toBe("ONLINE");

    const partnerOnline = await PartnerProfile.findOne({ uid: TEST_PARTNER_UID }).lean();
    expect(partnerOnline?.isOnline).toBe(true);
  });

  it("Test 11: Admin suspends partner -> Partner is automatically taken OFFLINE and cannot go ONLINE", async () => {
    // Setup approved and online partner
    await PartnerProfile.updateOne(
      { uid: TEST_PARTNER_UID },
      { verificationStatus: "APPROVED", isOnline: true, availabilityStatus: "ONLINE" }
    );

    // Admin suspends partner
    const resSuspend = await request(app)
      .post(`/v1/admin/partners/${TEST_PARTNER_UID}/verification-status`)
      .set("x-admin-key", TEST_ADMIN_API_KEY)
      .send({
        status: "SUSPENDED",
        reason: "Customer complaint under investigation.",
      });

    expect(resSuspend.status).toBe(200);
    expect(resSuspend.body.data.verificationStatus).toBe("SUSPENDED");

    // Invariant: Partner is automatically set to OFFLINE
    const partnerSuspended = await PartnerProfile.findOne({ uid: TEST_PARTNER_UID }).lean();
    expect(partnerSuspended?.verificationStatus).toBe("SUSPENDED");
    expect(partnerSuspended?.isOnline).toBe(false);
    expect(partnerSuspended?.availabilityStatus).toBe("OFFLINE");

    // Partner attempts to toggle online -> rejected with 403
    const resOnlineAttempt = await request(app)
      .post("/v1/partner/availability")
      .set("Authorization", `Bearer ${partnerToken}`)
      .send({ isOnline: true });

    expect(resOnlineAttempt.status).toBe(403);
    expect(resOnlineAttempt.body.code).toBe("PARTNER_NOT_VERIFIED");
    expect(resOnlineAttempt.body.error).toContain("Current status: SUSPENDED");

    // Verify AuditLog record
    const audit = await AuditLog.findOne({
      entityId: TEST_PARTNER_UID,
      action: "PARTNER_STATUS_CHANGED",
    }).lean();
    expect(audit).toBeDefined();
    expect(audit?.after?.verificationStatus).toBe("SUSPENDED");
  });

  it("Bonus: State machine rejects invalid transitions (e.g. DRAFT -> APPROVED, or SUSPENDED -> REJECTED)", async () => {
    // Current status is DRAFT
    const resInvalid = await request(app)
      .post(`/v1/admin/partners/${TEST_PARTNER_UID}/verification-status`)
      .set("x-admin-key", TEST_ADMIN_API_KEY)
      .send({
        status: "APPROVED", // DRAFT cannot jump directly to APPROVED
      });

    expect(resInvalid.status).toBe(422);
    expect(resInvalid.body.code).toBe("INVALID_STATE_TRANSITION");
  });
});
