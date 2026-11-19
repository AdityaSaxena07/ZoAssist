import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { Assignment } from "../models/Assignment.js";
import { PartnerProfile, SupportTicket } from "../models/Other.js";
import { PartnerKyc } from "../models/PartnerKyc.js";
import { PartnerPayout } from "../models/Payout.js";
import { AuditLog } from "../models/AuditLog.js";

const TEST_ADMIN_API_KEY = "zoassist-test-admin-secret-key-32-chars-long!";

describe("TSK-065: Admin Operations Control Center — Overview, Bookings, Dispatch, Workers & Payouts", () => {
  const originalEnv = { ...process.env };
  const app = createApp();

  const adminHeaders = {
    "x-admin-key": TEST_ADMIN_API_KEY,
    "x-admin-role": "SUPER_ADMIN",
    "x-admin-uid": "adm-super-01",
    "x-admin-email": "admin@zoassist.com",
  };

  const dispatchOperatorHeaders = {
    "x-admin-key": TEST_ADMIN_API_KEY,
    "x-admin-role": "DISPATCH_OPERATOR",
    "x-admin-uid": "adm-disp-01",
    "x-admin-email": "dispatch@zoassist.com",
  };

  const financeHeaders = {
    "x-admin-key": TEST_ADMIN_API_KEY,
    "x-admin-role": "FINANCE",
    "x-admin-uid": "adm-fin-01",
    "x-admin-email": "finance@zoassist.com",
  };

  beforeAll(async () => {
    process.env["ADMIN_API_KEY"] = TEST_ADMIN_API_KEY;
    process.env["ZOASSIST_TEST_MODE"] = "true";
    process.env["IS_TEST_MODE"] = "true";
    const mongoUri = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test";
    const dbName = process.env["MONGODB_DB_NAME"] || "zoassist_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri, { dbName });
    }
  });

  afterAll(async () => {
    process.env = { ...originalEnv };
  });

  beforeEach(async () => {
    process.env["ADMIN_API_KEY"] = TEST_ADMIN_API_KEY;
    process.env["IS_TEST_MODE"] = "true";
    process.env["ZOASSIST_TEST_MODE"] = "true";
    // Clean test data
    await Booking.deleteMany({ bookingId: { $regex: /^BK-ADM-OPS-/ } });
    await Assignment.deleteMany({ bookingId: { $regex: /^BK-ADM-OPS-/ } });
    await Payment.deleteMany({ bookingId: { $regex: /^BK-ADM-OPS-/ } });
    await PartnerProfile.deleteMany({ uid: { $regex: /^ptr-adm-ops-/ } });
    await PartnerKyc.deleteMany({ partnerUid: { $regex: /^ptr-adm-ops-/ } });
    await PartnerPayout.deleteMany({ partnerUid: { $regex: /^ptr-adm-ops-/ } });
    await SupportTicket.deleteMany({ ticketId: { $regex: /^TCK-ADM-OPS-/ } });
    await AuditLog.deleteMany({ adminUid: { $regex: /^adm-/ } });
  });

  it("Test 1: GET /v1/admin/overview calculates authoritative counts and operational telemetry", async () => {
    // Seed 1 unassigned confirmed booking
    await Booking.create({
      bookingId: "BK-ADM-OPS-UNASSIGNED-01",
      quoteId: "q-ops-01",
      serviceAreaId: "greater-noida",
      customerUid: "usr-ops-01",
      status: "CONFIRMED",
      paymentStatus: "PAID",
      amountPaidPaise: 50000,
      subtotalPaise: 50000,
      serviceFeePaise: 0,
      totalPaise: 50000,
      scheduledDate: "2026-11-20",
      scheduledWindowStart: "10:00",
      scheduledWindowEnd: "11:00",
      availabilitySlotId: "slot-01",
      items: [{
        serviceId: "srv-01",
        serviceName: "Kitchen Cleaning",
        taskOptionId: "opt-01",
        taskOptionName: "Standard",
        qty: 1,
        unitPaise: 50000,
        totalPaise: 50000,
      }],
      address: {
        label: "Home",
        flatOrHouse: "101",
        locality: "Alpha 1",
        city: "Greater Noida",
        state: "UP",
        pinCode: "201310",
        latitude: 28.474,
        longitude: 77.503,
      },
      location: { type: "Point", coordinates: [77.503, 28.474] },
    });

    // Seed 1 active specialist and 1 busy specialist
    await PartnerProfile.create({
      uid: "ptr-adm-ops-available",
      fullName: "Kavita Sharma",
      phone: "+919811000001",
      primaryService: "Cleaning",
      verificationStatus: "APPROVED",
      isOnline: true,
      zones: ["greater-noida"],
    });

    await PartnerProfile.create({
      uid: "ptr-adm-ops-busy",
      fullName: "Ramesh Verma",
      phone: "+919811000002",
      primaryService: "Cleaning",
      verificationStatus: "APPROVED",
      isOnline: true,
      zones: ["greater-noida"],
    });

    await Assignment.create({
      assignmentId: "asg-ops-busy",
      bookingId: "BK-ADM-OPS-ACTIVE-01",
      partnerUid: "ptr-adm-ops-busy",
      status: "IN_PROGRESS",
    });

    const res = await request(app)
      .get("/v1/admin/overview")
      .set(adminHeaders);

    expect(res.status).toBe(200);
    expect(res.body.data).toBeDefined();
    expect(res.body.data.unassignedBookingsCount).toBeGreaterThanOrEqual(1);
    expect(res.body.data.availablePartnersCount).toBeGreaterThanOrEqual(1);
    expect(res.body.data.busyPartnersCount).toBeGreaterThanOrEqual(1);
    expect(res.body.data.serviceAreaBreakdown).toBeInstanceOf(Array);
  });

  it("Test 2: GET /v1/admin/bookings supports search, payment status filtering, and pagination", async () => {
    // Seed 2 bookings: 1 PAID, 1 PENDING
    await Booking.create({
      bookingId: "BK-ADM-OPS-SEARCH-01",
      quoteId: "q-ops-s1",
      serviceAreaId: "greater-noida",
      customerUid: "usr-ops-s1",
      status: "CONFIRMED",
      paymentStatus: "PAID",
      amountPaidPaise: 40000,
      subtotalPaise: 40000,
      serviceFeePaise: 0,
      totalPaise: 40000,
      scheduledDate: "2026-11-21",
      scheduledWindowStart: "12:00",
      scheduledWindowEnd: "13:00",
      availabilitySlotId: "slot-s1",
      items: [{
        serviceId: "srv-01",
        serviceName: "Bathroom Cleaning",
        taskOptionId: "opt-01",
        taskOptionName: "Standard",
        qty: 1,
        unitPaise: 40000,
        totalPaise: 40000,
      }],
      address: {
        label: "Home",
        flatOrHouse: "Tower C-502",
        societyOrBuilding: "Eldeco Utopia",
        contactName: "Aman Gupta",
        contactPhone: "+919988776655",
        locality: "Sector 93",
        city: "Noida",
        state: "UP",
        pinCode: "201304",
        latitude: 28.51,
        longitude: 77.38,
      },
      location: { type: "Point", coordinates: [77.38, 28.51] },
    });

    await Booking.create({
      bookingId: "BK-ADM-OPS-SEARCH-02",
      quoteId: "q-ops-s2",
      serviceAreaId: "greater-noida",
      customerUid: "usr-ops-s2",
      status: "PENDING_PAYMENT",
      paymentStatus: "PENDING",
      subtotalPaise: 30000,
      serviceFeePaise: 0,
      totalPaise: 30000,
      scheduledDate: "2026-11-21",
      scheduledWindowStart: "15:00",
      scheduledWindowEnd: "16:00",
      availabilitySlotId: "slot-s2",
      items: [{
        serviceId: "srv-02",
        serviceName: "Dusting",
        taskOptionId: "opt-02",
        taskOptionName: "Standard",
        qty: 1,
        unitPaise: 30000,
        totalPaise: 30000,
      }],
      address: {
        label: "Flat",
        flatOrHouse: "12A",
        contactName: "Pooja Mehta",
        locality: "Indirapuram",
        city: "Ghaziabad",
        state: "UP",
        pinCode: "201014",
        latitude: 28.64,
        longitude: 77.37,
      },
      location: { type: "Point", coordinates: [77.37, 28.64] },
    });

    // 1. Search by customer contact name
    const resSearch = await request(app)
      .get("/v1/admin/bookings?search=Aman")
      .set(adminHeaders);

    expect(resSearch.status).toBe(200);
    expect(resSearch.body.data.length).toBe(1);
    expect(resSearch.body.data[0].bookingId).toBe("BK-ADM-OPS-SEARCH-01");
    expect(resSearch.body.pagination).toBeDefined();
    expect(resSearch.body.pagination.total).toBe(1);

    // 2. Filter by paymentStatus PAID
    const resPaid = await request(app)
      .get("/v1/admin/bookings?paymentStatus=PAID")
      .set(adminHeaders);

    expect(resPaid.status).toBe(200);
    const paidMatches = resPaid.body.data.filter((b: any) => b.bookingId.startsWith("BK-ADM-OPS-SEARCH"));
    expect(paidMatches.length).toBe(1);
    expect(paidMatches[0].bookingId).toBe("BK-ADM-OPS-SEARCH-01");
  });

  it("Test 3: GET /v1/admin/bookings/:bookingId returns 360-degree dossier with payment, assignment, and tickets", async () => {
    const bookingId = "BK-ADM-OPS-DOSSIER-01";

    await Booking.create({
      bookingId,
      quoteId: "q-dossier-01",
      serviceAreaId: "greater-noida",
      customerUid: "usr-dossier-01",
      status: "PARTNER_ASSIGNED",
      paymentStatus: "PAID",
      amountPaidPaise: 45000,
      subtotalPaise: 45000,
      serviceFeePaise: 0,
      totalPaise: 45000,
      scheduledDate: "2026-11-22",
      scheduledWindowStart: "10:00",
      scheduledWindowEnd: "11:00",
      availabilitySlotId: "slot-d1",
      items: [{
        serviceId: "srv-01",
        serviceName: "Deep Cleaning",
        taskOptionId: "opt-01",
        taskOptionName: "Standard",
        qty: 1,
        unitPaise: 45000,
        totalPaise: 45000,
      }],
      address: {
        label: "Home",
        flatOrHouse: "A-204",
        locality: "Delta 1",
        city: "Greater Noida",
        state: "UP",
        pinCode: "201310",
        latitude: 28.48,
        longitude: 77.51,
      },
      location: { type: "Point", coordinates: [77.51, 28.48] },
    });

    await Payment.create({
      bookingId,
      customerUid: "usr-dossier-01",
      amountPaise: 45000,
      status: "CAPTURED",
      method: "upi",
      providerPaymentId: "pay_rzp_dossier_01",
    });

    await Assignment.create({
      assignmentId: "asg-dossier-01",
      bookingId,
      partnerUid: "ptr-adm-ops-available",
      status: "ASSIGNED",
    });

    await SupportTicket.create({
      ticketId: "TCK-ADM-OPS-01",
      bookingId,
      customerUid: "usr-dossier-01",
      category: "SERVICE_QUALITY",
      subject: "Specialist ETA question",
      description: "Asking for ETA",
      status: "OPEN",
    });

    const res = await request(app)
      .get(`/v1/admin/bookings/${bookingId}`)
      .set(adminHeaders);

    expect(res.status).toBe(200);
    expect(res.body.data.booking).toBeDefined();
    expect(res.body.data.assignment).toBeDefined();
    expect(res.body.data.payment).toBeDefined();
    expect(res.body.data.payment.status).toBe("CAPTURED");
    expect(res.body.data.supportTickets.length).toBe(1);
    expect(res.body.data.supportTickets[0].ticketId).toBe("TCK-ADM-OPS-01");
  });

  it("Test 4: Manual dispatch assigns approved specialist; unapproved specialist is rejected (403)", async () => {
    const bookingId = "BK-ADM-OPS-ASSIGN-01";

    await Booking.create({
      bookingId,
      quoteId: "q-assign-01",
      serviceAreaId: "greater-noida",
      customerUid: "usr-assign-01",
      status: "CONFIRMED",
      paymentStatus: "PAID",
      subtotalPaise: 35000,
      serviceFeePaise: 0,
      totalPaise: 35000,
      scheduledDate: "2026-11-22",
      scheduledWindowStart: "14:00",
      scheduledWindowEnd: "15:00",
      availabilitySlotId: "slot-asg",
      items: [{
        serviceId: "srv-01",
        serviceName: "Cleaning",
        taskOptionId: "opt-01",
        taskOptionName: "Standard",
        qty: 1,
        unitPaise: 35000,
        totalPaise: 35000,
      }],
      address: {
        label: "Home",
        flatOrHouse: "B-101",
        locality: "Alpha 2",
        city: "Greater Noida",
        state: "UP",
        pinCode: "201310",
        latitude: 28.47,
        longitude: 77.50,
      },
      location: { type: "Point", coordinates: [77.50, 28.47] },
    });

    await PartnerProfile.create({
      uid: "ptr-adm-ops-unapproved",
      fullName: "Sunil Kumar",
      phone: "+919811000003",
      primaryService: "Cleaning",
      verificationStatus: "UNDER_REVIEW", // Not approved
      isOnline: true,
    });

    await PartnerProfile.create({
      uid: "ptr-adm-ops-approved",
      fullName: "Geeta Rani",
      phone: "+919811000004",
      primaryService: "Cleaning",
      verificationStatus: "APPROVED",
      isOnline: true,
    });

    // 1. Attempt assigning unapproved partner -> 403
    const resReject = await request(app)
      .post(`/v1/admin/bookings/${bookingId}/assign`)
      .set(dispatchOperatorHeaders)
      .send({ partnerUid: "ptr-adm-ops-unapproved" });

    expect(resReject.status).toBe(403);
    expect(resReject.body.code).toBe("PARTNER_NOT_APPROVED");

    // 2. Assign approved partner -> 200
    const resSuccess = await request(app)
      .post(`/v1/admin/bookings/${bookingId}/assign`)
      .set(dispatchOperatorHeaders)
      .send({ partnerUid: "ptr-adm-ops-approved", name: "Geeta Rani" });

    expect(resSuccess.status).toBe(200);
    expect(resSuccess.body.data.booking.status).toBe("PARTNER_ASSIGNED");
    expect(resSuccess.body.data.booking.assignedPartner.partnerUid).toBe("ptr-adm-ops-approved");
  });

  it("Test 5: POST /v1/admin/bookings/:bookingId/unassign releases partner and restores booking to CONFIRMED", async () => {
    const bookingId = "BK-ADM-OPS-UNASSIGN-01";

    await Booking.create({
      bookingId,
      quoteId: "q-unassign-01",
      serviceAreaId: "greater-noida",
      customerUid: "usr-unassign-01",
      status: "PARTNER_ASSIGNED",
      paymentStatus: "PAID",
      subtotalPaise: 30000,
      serviceFeePaise: 0,
      totalPaise: 30000,
      scheduledDate: "2026-11-22",
      scheduledWindowStart: "16:00",
      scheduledWindowEnd: "17:00",
      availabilitySlotId: "slot-unasg",
      assignedPartner: {
        partnerUid: "ptr-adm-ops-approved",
        name: "Geeta Rani",
        phone: "+919811000004",
      },
      items: [{
        serviceId: "srv-01",
        serviceName: "Cleaning",
        taskOptionId: "opt-01",
        taskOptionName: "Standard",
        qty: 1,
        unitPaise: 30000,
        totalPaise: 30000,
      }],
      address: {
        label: "Home",
        flatOrHouse: "B-101",
        locality: "Alpha 2",
        city: "Greater Noida",
        state: "UP",
        pinCode: "201310",
        latitude: 28.47,
        longitude: 77.50,
      },
      location: { type: "Point", coordinates: [77.50, 28.47] },
    });

    await Assignment.create({
      assignmentId: "asg-unasg-01",
      bookingId,
      partnerUid: "ptr-adm-ops-approved",
      status: "ASSIGNED",
    });

    const res = await request(app)
      .post(`/v1/admin/bookings/${bookingId}/unassign`)
      .set(dispatchOperatorHeaders)
      .send({ reason: "Customer requested female specialist" });

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("CONFIRMED");

    // Verify DB state
    const updatedBk = await Booking.findOne({ bookingId });
    expect(updatedBk?.status).toBe("CONFIRMED");
    expect(updatedBk?.assignedPartner?.partnerUid).toBeFalsy();

    const updatedAsg = await Assignment.findOne({ bookingId });
    expect(updatedAsg?.status).toBe("CANCELLED");
  });

  it("Test 6: GET /v1/admin/dispatch/overview returns unassigned bookings and active offers in flight", async () => {
    const res = await request(app)
      .get("/v1/admin/dispatch/overview")
      .set(dispatchOperatorHeaders);

    expect(res.status).toBe(200);
    expect(res.body.data).toBeDefined();
    expect(Array.isArray(res.body.data.unassignedBookings)).toBe(true);
    expect(Array.isArray(res.body.data.pendingOffers)).toBe(true);
    expect(Array.isArray(res.body.data.activeJobs)).toBe(true);
  });

  it("Test 7: GET /v1/admin/partners enriches partner directory with live dutyState, active job, and eligibility", async () => {
    await PartnerProfile.create({
      uid: "ptr-adm-ops-online-idle",
      fullName: "Anil Kumar",
      phone: "+919811000010",
      primaryService: "Plumbing",
      verificationStatus: "APPROVED",
      isOnline: true,
      zones: ["greater-noida"],
    });

    await PartnerProfile.create({
      uid: "ptr-adm-ops-suspended",
      fullName: "Vikram Dev",
      phone: "+919811000011",
      primaryService: "Cleaning",
      verificationStatus: "SUSPENDED",
      isOnline: false,
      zones: ["greater-noida"],
    });

    const res = await request(app)
      .get("/v1/admin/partners")
      .set(adminHeaders);

    expect(res.status).toBe(200);
    const partners = res.body.data;
    const idlePartner = partners.find((p: any) => p.uid === "ptr-adm-ops-online-idle");
    expect(idlePartner).toBeDefined();
    expect(idlePartner.dutyState).toBe("AVAILABLE");
    expect(idlePartner.eligibility.isEligible).toBe(true);

    const suspendedPartner = partners.find((p: any) => p.uid === "ptr-adm-ops-suspended");
    expect(suspendedPartner).toBeDefined();
    expect(suspendedPartner.dutyState).toBe("OFFLINE");
    expect(suspendedPartner.eligibility.isEligible).toBe(false);
    expect(suspendedPartner.eligibility.reason).toBe("KYC_SUSPENDED");
  });

  it("Test 8: Payout lifecycle — POST /v1/admin/payouts/generate and POST /v1/admin/payouts/:payoutId/settle", async () => {
    const partnerUid = "ptr-adm-ops-payout-target";

    await PartnerProfile.create({
      uid: partnerUid,
      fullName: "Sunita Devi",
      phone: "+919811000020",
      primaryService: "Cooking",
      verificationStatus: "APPROVED",
      isOnline: true,
    });

    await PartnerKyc.create({
      partnerUid,
      bankAccount: {
        accountNumber: "123456789012",
        maskedAccountNumber: "••••••••9012",
        ifscCode: "HDFC0001234",
        accountHolderName: "Sunita Devi",
        bankName: "HDFC Bank",
        verificationStatus: "VERIFIED",
      },
    });

    // Seed completed booking
    await Booking.create({
      bookingId: "BK-ADM-OPS-COMPLETED-01",
      quoteId: "q-payout-01",
      serviceAreaId: "greater-noida",
      customerUid: "usr-payout-01",
      status: "COMPLETED",
      completedAt: new Date(),
      paymentStatus: "PAID",
      amountPaidPaise: 50000,
      subtotalPaise: 50000,
      serviceFeePaise: 0,
      totalPaise: 50000, // ₹500
      scheduledDate: "2026-11-20",
      scheduledWindowStart: "10:00",
      scheduledWindowEnd: "11:00",
      availabilitySlotId: "slot-po",
      assignedPartner: {
        partnerUid,
        name: "Sunita Devi",
        phone: "+919811000020",
      },
      items: [{
        serviceId: "srv-01",
        serviceName: "Cooking",
        taskOptionId: "opt-01",
        taskOptionName: "Standard",
        qty: 1,
        unitPaise: 50000,
        totalPaise: 50000,
      }],
      address: {
        label: "Home",
        flatOrHouse: "B-101",
        locality: "Alpha 2",
        city: "Greater Noida",
        state: "UP",
        pinCode: "201310",
        latitude: 28.47,
        longitude: 77.50,
      },
      location: { type: "Point", coordinates: [77.50, 28.47] },
    });

    // 1. Generate Payouts Batch
    const resGen = await request(app)
      .post("/v1/admin/payouts/generate")
      .set(financeHeaders);

    expect(resGen.status).toBe(201);
    expect(resGen.body.data.generatedCount).toBeGreaterThanOrEqual(1);

    const targetPayout = resGen.body.data.payouts.find((p: any) => p.partnerUid === partnerUid);
    expect(targetPayout).toBeDefined();
    expect(targetPayout.status).toBe("PENDING");
    // Worker earnings formula (calculatePartnerJobEarnings): 80% of subtotal 50000 = 40000 base,
    // ₹50 incentive (subtotal >= ₹300) = 5000, 1% TDS on base = 400. Net = 44600 paise — the same
    // amount the worker app shows for this job.
    expect(targetPayout.grossEarningsPaise).toBe(40000);
    expect(targetPayout.deductionsPaise).toBe(400);
    expect(targetPayout.incentivesPaise).toBe(5000);
    expect(targetPayout.netPayoutPaise).toBe(44600);
    expect(targetPayout.bankAccountMasked).toBe("••••••••9012");

    // 2. Query Payouts Ledger
    const resList = await request(app)
      .get(`/v1/admin/payouts?partnerUid=${partnerUid}`)
      .set(financeHeaders);

    expect(resList.status).toBe(200);
    expect(resList.body.data.length).toBe(1);
    expect(resList.body.data[0].payoutId).toBe(targetPayout.payoutId);

    // 3. Settle Payout with UTR
    const resSettle = await request(app)
      .post(`/v1/admin/payouts/${targetPayout.payoutId}/settle`)
      .set(financeHeaders)
      .send({ utr: "UTR-TEST-BANK-123456" });

    expect(resSettle.status).toBe(200);
    expect(resSettle.body.data.status).toBe("PAID");
    expect(resSettle.body.data.utr).toBe("UTR-TEST-BANK-123456");

    // 4. Duplicate settlement rejected with 409
    const resDup = await request(app)
      .post(`/v1/admin/payouts/${targetPayout.payoutId}/settle`)
      .set(financeHeaders)
      .send({ utr: "UTR-ANOTHER-999" });

    expect(resDup.status).toBe(409);
    expect(resDup.body.code).toBe("PAYOUT_ALREADY_SETTLED");
  });
});
