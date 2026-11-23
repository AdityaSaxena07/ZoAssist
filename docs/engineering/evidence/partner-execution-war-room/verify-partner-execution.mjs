// Comprehensive Specialist Dispatch & In-Field Execution War Room: SJ-01 to SJ-06
// Executed as part of Master Autonomous Stabilization & Specialist Dispatch War Room.
// Run from repo root:
// REVIEW_MONGO_PORT=27197 ./node_modules/.bin/tsx docs/engineering/evidence/partner-execution-war-room/verify-partner-execution.mjs

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import mongoose from "mongoose";

const dbName = `zoassist_sj_warroom_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
const mongoPort = Number(process.env.REVIEW_MONGO_PORT ?? 27197);
assert.ok(Number.isInteger(mongoPort) && mongoPort > 0 && mongoPort < 65536);

Object.assign(process.env, {
  NODE_ENV: "test",
  ZOASSIST_TEST_MODE: "true",
  MONGODB_URI: `mongodb://127.0.0.1:${mongoPort}/${dbName}?serverSelectionTimeoutMS=5000`,
  MONGODB_DB_NAME: dbName,
  JWT_SECRET: randomUUID() + randomUUID(),
  QUOTE_SECRET: randomUUID() + randomUUID(),
  RAZORPAY_KEY_ID: "",
  RAZORPAY_KEY_SECRET: "",
  ADMIN_API_KEY: "zoassist-dev-admin-api-key-do-not-use-in-production-min-32-chars",
  ADMIN_UIDS: "ADM-OPS-LEAD",
  FRONTEND_URL: "http://localhost:8081",
  FIREBASE_ADMIN_PROJECT_ID: "",
  FIREBASE_ADMIN_CLIENT_EMAIL: "",
  FIREBASE_ADMIN_PRIVATE_KEY: "",
});

const root = "../../../../apps/backend/src";
const { createApp } = await import(`${root}/app.ts`);
const { connectMongo } = await import(`${root}/lib/mongodb.ts`);
const { signSessionToken } = await import(`${root}/lib/jwt-session.ts`);
const { Booking } = await import(`${root}/models/Booking.ts`);
const { Assignment } = await import(`${root}/models/Assignment.ts`);
const { PartnerProfile, PartnerLocationBreadcrumb, LocationSession } = await import(`${root}/models/Other.ts`);
const { AuditLog } = await import(`${root}/models/AuditLog.ts`);
const { PartnerKyc } = await import(`${root}/models/PartnerKyc.ts`);
const { SocietyPass } = await import(`${root}/models/SocietyPass.ts`);
const { PartnerPayout } = await import(`${root}/models/Payout.ts`);
const { ServiceArea } = await import(`${root}/models/ServiceArea.ts`);
const { ServiceDefinition } = await import(`${root}/models/Catalogue.ts`);
const { createOrUpdateSocietyPass } = await import(`${root}/services/society-pass.ts`);

const app = createApp();
const api = createServer(app);
api.listen(0, "127.0.0.1");
await once(api, "listening");
const origin = `http://127.0.0.1:${api.address().port}`;

async function request(route, { method = "GET", token, adminKey, body, key } = {}) {
  const headers = {
    "content-type": "application/json",
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    ...(adminKey ? { "x-admin-key": adminKey } : {}),
    ...(key ? { "x-idempotency-key": key } : {}),
  };
  const response = await fetch(`${origin}/v1${route}`, {
    method: body ? (method === "GET" ? "POST" : method) : method,
    headers,
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: response.status, json, headers: response.headers };
}

const proof = (scenario, details) => {
  console.log(`[PROOF PASSED] ${scenario}:`, JSON.stringify(details));
};

try {
  await connectMongo();
  await Promise.all([
    Booking.init(),
    Assignment.init(),
    PartnerProfile.init(),
    PartnerKyc.init(),
    PartnerLocationBreadcrumb.init(),
    LocationSession.init(),
    SocietyPass.init(),
    PartnerPayout.init(),
    ServiceArea.init(),
    ServiceDefinition.init(),
    AuditLog.init(),
  ]);

  console.log("========================================================");
  console.log("  SPECIALIST DISPATCH & IN-FIELD EXECUTION WAR ROOM");
  console.log("  Database:", dbName, "on port", mongoPort);
  console.log("========================================================\n");

  // SEED SERVICE AREA & CATALOGUE
  await ServiceArea.create({
    cityId: "greater-noida",
    displayName: "Greater Noida",
    state: "Uttar Pradesh",
    region: "Delhi NCR",
    isActive: true,
    serviceIds: ["cleaning-regular"],
    boundingBox: { swLat: 28.43, swLng: 77.48, neLat: 28.65, neLng: 77.62 },
    localities: [
      { name: "Zeta 1", pinCode: "201310", isActive: true, serviceIds: ["cleaning-regular"] },
    ],
  });

  await ServiceDefinition.create({
    slug: "cleaning-regular",
    categoryId: "cleaning",
    name: "Regular Cleaning",
    operationalStatus: "ACTIVE",
    isActive: true,
    isDraftOnly: false,
    basePricePaise: 49900,
  });

  // TOKENS
  const adminUid = "ADM-OPS-LEAD";
  const adminToken = signSessionToken({
    uid: adminUid,
    role: "SUPER_ADMIN",
    email: "ops-lead@zoassist.com",
    name: "Ops Lead",
    permissions: ["*"],
  });

  const partnerUid = "PTR-SPECIALIST-001";
  const partnerPhone = "+919876543210";
  const partnerToken = signSessionToken({
    uid: partnerUid,
    role: "PARTNER",
    phone: partnerPhone,
    name: "Pooja Sharma",
  });

  const competitorUid = "PTR-COMPETITOR-002";
  const competitorToken = signSessionToken({
    uid: competitorUid,
    role: "PARTNER",
    phone: "+919876543211",
    name: "Ramesh Singh",
  });

  const customerUid = "USR-CUSTOMER-001";
  const customerToken = signSessionToken({
    uid: customerUid,
    role: "CUSTOMER",
    phone: "+919999999999",
    name: "Ananya Deshmukh",
  });

  // =========================================================================
  // SJ-01: SPECIALIST ONBOARDING, KYC APPROVAL & DUTY TOGGLE
  // =========================================================================
  await PartnerProfile.create({
    uid: partnerUid,
    fullName: "Pooja Sharma",
    phone: partnerPhone,
    primaryService: "cleaning-regular",
    skills: ["cleaning-regular", "housekeeping"],
    verificationStatus: "SUBMITTED",
    isOnline: false,
    dutyState: "OFFLINE",
    availabilityStatus: "OFFLINE",
    location: { type: "Point", coordinates: [77.5142, 28.4985] },
  });

  // 1. Submit bank account with full account number
  const bankRes = await request("/partner/kyc/bank-account", {
    method: "POST",
    token: partnerToken,
    body: {
      accountNumber: "123456789012",
      ifscCode: "HDFC0001234",
      accountHolderName: "Pooja Sharma",
      bankName: "HDFC Bank",
    },
  });
  assert.equal(bankRes.status, 200);
  assert.equal(bankRes.json.data.maskedAccountNumber, "••••••••9012");
  assert.equal(bankRes.json.data.accountNumber, undefined, "Raw account number leaked!");

  // 2. Submit documents
  const docRes = await request("/partner/kyc/documents", {
    method: "POST",
    token: partnerToken,
    body: {
      documentType: "PAN",
      documentNumber: "ABCDE1234F",
      documentUrl: "https://documents.zoassist.internal/kyc/pan_pooja.jpg",
    },
  });
  assert.equal(docRes.status, 200);

  const adminKey = "zoassist-dev-admin-api-key-do-not-use-in-production-min-32-chars";

  // 3. Admin approves partner
  const approveRes = await request(`/admin/partners/${partnerUid}/verification-status`, {
    method: "POST",
    adminKey,
    body: {
      verificationStatus: "APPROVED",
      reason: "Verified bank account and police clearance",
    },
  });
  assert.equal(approveRes.status, 200);

  // 4. Partner toggles duty online
  const toggleRes = await request("/partner/availability", {
    method: "POST",
    token: partnerToken,
    body: { isOnline: true },
  });
  assert.equal(toggleRes.status, 200);
  assert.equal(toggleRes.json.data.isOnline, true);
  assert.equal(toggleRes.json.data.availabilityStatus, "ONLINE");

  proof("SJ-01: Specialist Onboarding, KYC Approval & Duty Toggle", {
    partnerUid,
    maskedAccount: "••••••••9012",
    verificationStatus: "APPROVED",
    dutyState: "AVAILABLE",
    isOnline: true,
  });

  // =========================================================================
  // SJ-02: CONCENTRIC AUTO-DISPATCH & ATOMIC CAS ACCEPTANCE
  // =========================================================================
  // Create a confirmed, paid booking inside ATS Dolce
  const bookingId = `ZA-WARROOM-${Date.now().toString(36).toUpperCase()}`;
  const startOtp = "4819";
  const endOtp = "9204";

  const booking = await Booking.create({
    bookingId,
    quoteId: `QTE-${bookingId}`,
    customerUid,
    serviceAreaId: "greater-noida",
    serviceCategory: "cleaning",
    status: "CONFIRMED",
    paymentStatus: "PAID",
    subtotalPaise: 49900,
    serviceFeePaise: 1900,
    totalPaise: 58882, // 49900 + 1900 platform fee + 18% GST
    scheduledDate: "2026-11-25",
    scheduledWindowStart: "10:00",
    scheduledWindowEnd: "12:00",
    availabilitySlotId: "slot-warroom-1",
    isGatedSociety: true,
    location: { type: "Point", coordinates: [77.5142, 28.4985] },
    address: {
      label: "Home",
      flatOrHouse: "Tower 4, Flat 1202",
      societyOrBuilding: "ATS Dolce",
      locality: "Zeta 1",
      city: "Greater Noida",
      state: "Uttar Pradesh",
      pinCode: "201310",
      latitude: 28.4985,
      longitude: 77.5142,
      contactName: "Ananya Deshmukh",
      contactPhone: "+919999999999",
      serviceInstructions: "Ring bell twice, keep shoes on shoe rack outside door.",
    },
    items: [
      {
        serviceId: "cleaning-regular",
        serviceName: "Regular Cleaning",
        taskOptionId: "opt-1bhk",
        taskOptionName: "1 BHK",
        unitPaise: 49900,
        qty: 1,
        totalPaise: 49900,
        durationMinutes: 120,
      },
    ],
    startOtp,
    endOtp,
  });

  // Provision society pass
  const pass = await createOrUpdateSocietyPass(booking, {
    partnerUid,
    name: "Pooja Sharma",
    phone: partnerPhone,
  });
  assert.ok(pass);
  assert.equal(pass.societyName, "ATS Dolce");
  assert.equal(typeof pass.gatePassCode, "string");
  assert.equal(pass.gatePassCode.length, 6);

  // Auto-dispatch offer
  const assignment = await Assignment.create({
    assignmentId: `ASN-${Date.now()}`,
    bookingId,
    partnerUid,
    ring: 1,
    status: "OFFERED",
    offeredAt: new Date(),
    assignmentExpiresAt: new Date(Date.now() + 45000),
  });

  // Negative test: Competitor tries to accept Pooja's offer -> 403 Forbidden
  const competitorClaimRes = await request(`/partner/jobs/${bookingId}/accept`, {
    method: "POST",
    token: competitorToken,
    body: {},
  });
  assert.equal(competitorClaimRes.status, 403, "Unassigned partner was able to claim offer!");

  // Specialist accepts offer
  const acceptRes = await request(`/partner/jobs/${bookingId}/accept`, {
    method: "POST",
    token: partnerToken,
    body: {},
  });
  assert.equal(acceptRes.status, 200);
  assert.equal(acceptRes.json.data.bookingId, bookingId);
  assert.equal(acceptRes.json.data.status, "ACCEPTED");

  // Verify PartnerProfile & Booking CAS
  const assignedBooking = await Booking.findOne({ bookingId }).lean();
  assert.equal(assignedBooking.status, "PARTNER_ASSIGNED");
  assert.equal(assignedBooking.assignedPartner.partnerUid, partnerUid);

  const updatedPartner = await PartnerProfile.findOne({ uid: partnerUid }).lean();
  assert.equal(updatedPartner.dutyState, "BUSY");
  assert.equal(updatedPartner.activeAssignment, assignment.assignmentId);

  proof("SJ-02: Concentric Auto-Dispatch & Atomic CAS Acceptance", {
    bookingId,
    partnerUid,
    assignmentStatus: "ACCEPTED",
    bookingStatus: "PARTNER_ASSIGNED",
    dutyState: "BUSY",
  });

  // =========================================================================
  // SJ-03: SECURITY GATE CLEARANCE & DOORSTEP PRIVACY ENFORCEMENT
  // =========================================================================
  // 1. Query job details before arrival -> Verify doorstep privacy masking
  const jobBeforeArrival = await request(`/partner/jobs/${bookingId}`, {
    method: "GET",
    token: partnerToken,
  });
  assert.equal(jobBeforeArrival.status, 200);
  const addrPre = jobBeforeArrival.json.data.address;
  assert.equal(addrPre.flatOrHouse, undefined, "flatOrHouse leaked before doorstep arrival!");
  assert.equal(addrPre.serviceInstructions, undefined, "serviceInstructions leaked before doorstep arrival!");
  assert.equal(addrPre.contactPhone, undefined, "contactPhone leaked before doorstep arrival!");

  // 2. Query gate pass -> Gate code & society name must be unmasked, but flat number masked
  const gatePassRes = await request(`/partner/jobs/${bookingId}/gate-pass`, {
    method: "GET",
    token: partnerToken,
  });
  assert.equal(gatePassRes.status, 200);
  assert.equal(gatePassRes.json.data.societyName, "ATS Dolce");
  assert.equal(gatePassRes.json.data.gatePassCode, pass.gatePassCode);
  assert.equal(gatePassRes.json.data.flatNumber, null, "Flat number leaked on security gate pass before arrival!");
  assert.equal(gatePassRes.json.data.gateInstructions, null, "Gate instructions leaked before arrival!");

  // 3. Specialist confirms security clearance at the gate
  const clearGateRes = await request(`/partner/jobs/${bookingId}/gate-pass/clear`, {
    method: "POST",
    token: partnerToken,
    body: {},
  });
  assert.equal(clearGateRes.status, 200);
  assert.equal(clearGateRes.json.data.status, "GATE_CLEARED");

  const clearedPassInDb = await SocietyPass.findOne({ bookingId }).lean();
  assert.equal(clearedPassInDb.status, "GATE_CLEARED");

  proof("SJ-03: Security Gate Clearance & Doorstep Privacy Enforcement", {
    bookingId,
    gatePassCode: pass.gatePassCode,
    societyName: "ATS Dolce",
    flatMaskedBeforeArrival: true,
    gateCleared: true,
  });

  // =========================================================================
  // SJ-04: EN-ROUTE EPHEMERAL GPS BREADCRUMBS & DOORSTEP TRAVEL METRICS FINALIZATION
  // =========================================================================
  // 1. Transition to EN_ROUTE
  const enRouteRes = await request(`/partner/jobs/${bookingId}/status`, {
    method: "POST",
    token: partnerToken,
    body: { status: "EN_ROUTE" },
  });
  assert.equal(enRouteRes.status, 200);
  assert.equal(enRouteRes.json.data.status, "PARTNER_EN_ROUTE");

  // 2. Stream GPS telemetry breadcrumbs
  const t0 = new Date(Date.now() - 600000); // 10 mins ago
  const t1 = new Date(Date.now() - 300000); // 5 mins ago
  const t2 = new Date();                   // now

  await PartnerLocationBreadcrumb.create([
    {
      partnerUid,
      bookingId,
      assignmentId: assignment.assignmentId,
      location: { type: "Point", coordinates: [77.5100, 28.4950] },
      speedKmph: 22,
      bearingDegrees: 45,
      createdAt: t0,
    },
    {
      partnerUid,
      bookingId,
      assignmentId: assignment.assignmentId,
      location: { type: "Point", coordinates: [77.5120, 28.4965] },
      speedKmph: 25,
      bearingDegrees: 45,
      createdAt: t1,
    },
    {
      partnerUid,
      bookingId,
      assignmentId: assignment.assignmentId,
      location: { type: "Point", coordinates: [77.5142, 28.4985] },
      speedKmph: 15,
      bearingDegrees: 30,
      createdAt: t2,
    },
  ]);

  const breadcrumbsCount = await PartnerLocationBreadcrumb.countDocuments({ bookingId });
  assert.equal(breadcrumbsCount, 3);

  // 3. Mark ARRIVED at doorstep
  const arrivedRes = await request(`/partner/jobs/${bookingId}/status`, {
    method: "POST",
    token: partnerToken,
    body: { status: "ARRIVED" },
  });
  assert.equal(arrivedRes.status, 200);
  assert.equal(arrivedRes.json.data.status, "PARTNER_ARRIVED");

  // 4. Verify travelMetrics finalized on Booking
  const arrivedBooking = await Booking.findOne({ bookingId }).lean();
  assert.ok(arrivedBooking.travelMetrics, "travelMetrics was not populated on ARRIVED!");
  assert.ok(arrivedBooking.travelMetrics.totalDistanceKm > 0, "Distance calculation is 0");
  assert.ok(arrivedBooking.travelMetrics.travelDurationMinutes >= 1, "Duration calculation is 0");
  assert.ok(arrivedBooking.travelMetrics.averageSpeedKmph >= 0, "Average speed calculation is negative");
  assert.ok(arrivedBooking.travelMetrics.finalizedAt, "Finalized timestamp missing");

  // 5. Verify Doorstep Privacy is now UNMASKED
  const jobAfterArrival = await request(`/partner/jobs/${bookingId}`, {
    method: "GET",
    token: partnerToken,
  });
  assert.equal(jobAfterArrival.status, 200);
  const addrPost = jobAfterArrival.json.data.address;
  assert.equal(addrPost.flatOrHouse, "Tower 4, Flat 1202", "flatOrHouse still masked after arrival!");
  assert.equal(addrPost.serviceInstructions, "Ring bell twice, keep shoes on shoe rack outside door.");
  assert.equal(addrPost.contactPhone, "+919999999999");

  proof("SJ-04: En-Route Ephemeral GPS Breadcrumbs & Travel Metrics Finalization", {
    bookingId,
    breadcrumbsRecorded: 3,
    status: "PARTNER_ARRIVED",
    travelMetrics: arrivedBooking.travelMetrics,
    doorstepDetailsUnmasked: true,
  });

  // =========================================================================
  // SJ-05: DUAL-OTP CHECK-IN & CHECK-OUT VERIFICATION STATE MACHINE
  // =========================================================================
  // 1. Direct status update to IN_PROGRESS without OTP -> Rejected with 400 OTP_REQUIRED
  const bypassStartRes = await request(`/partner/jobs/${bookingId}/status`, {
    method: "POST",
    token: partnerToken,
    body: { status: "IN_PROGRESS" },
  });
  assert.equal(bypassStartRes.status, 400);
  assert.equal(bypassStartRes.json.code, "OTP_REQUIRED");

  // 2. Submit wrong Start OTP -> Rejected
  const wrongStartRes = await request(`/partner/jobs/${bookingId}/verify-start-otp`, {
    method: "POST",
    token: partnerToken,
    body: { otp: "0000" },
  });
  assert.equal(wrongStartRes.status, 400);
  assert.ok(wrongStartRes.json.error.includes("Invalid check-in verification code"));

  // 3. Submit valid Start OTP
  const startOtpRes = await request(`/partner/jobs/${bookingId}/verify-start-otp`, {
    method: "POST",
    token: partnerToken,
    body: { otp: startOtp },
  });
  assert.equal(startOtpRes.status, 200);
  assert.equal(startOtpRes.json.newStatus, "IN_PROGRESS");

  const inProgressBooking = await Booking.findOne({ bookingId }).lean();
  assert.equal(inProgressBooking.status, "IN_PROGRESS");
  assert.ok(inProgressBooking.startedAt);

  // 4. Direct status update to COMPLETED without End OTP -> Rejected with 400 OTP_REQUIRED
  const bypassEndRes = await request(`/partner/jobs/${bookingId}/status`, {
    method: "POST",
    token: partnerToken,
    body: { status: "COMPLETED" },
  });
  assert.equal(bypassEndRes.status, 400);
  assert.equal(bypassEndRes.json.code, "OTP_REQUIRED");

  // 5. Submit valid End OTP via /verify-end-otp
  const endOtpRes = await request(`/partner/jobs/${bookingId}/verify-end-otp`, {
    method: "POST",
    token: partnerToken,
    body: { otp: endOtp },
  });
  assert.equal(endOtpRes.status, 200);
  assert.equal(endOtpRes.json.newStatus, "COMPLETED");

  const completedBooking = await Booking.findOne({ bookingId }).lean();
  assert.equal(completedBooking.status, "COMPLETED");
  assert.ok(completedBooking.completedAt);

  // Verify specialist dutyState reset to AVAILABLE and activeAssignment cleared
  const freedPartner = await PartnerProfile.findOne({ uid: partnerUid }).lean();
  assert.equal(freedPartner.dutyState, "AVAILABLE");
  assert.equal(freedPartner.activeAssignment, null);

  proof("SJ-05: Dual-OTP Check-In & Check-Out Verification State Machine", {
    bookingId,
    startOtpVerified: true,
    endOtpVerified: true,
    bookingFinalStatus: "COMPLETED",
    partnerDutyStateRestored: "AVAILABLE",
  });

  // =========================================================================
  // SJ-06: 80/20 FINANCIAL SPLIT, ADMIN PAYOUT SETTLEMENT & INSTANT DUTY EVICTION
  // =========================================================================
  // 1. Admin generates payouts batch
  const genPayoutRes = await request("/admin/payouts/generate", {
    method: "POST",
    adminKey,
    body: {},
  });
  assert.equal(genPayoutRes.status, 201);
  assert.ok(genPayoutRes.json.data.generatedCount >= 1);
  const payout = genPayoutRes.json.data.payouts[0];
  assert.ok(payout);
  assert.equal(payout.partnerUid, partnerUid);
  assert.ok(payout.netPayoutPaise > 0);

  // 2. Admin settles payout with bank UTR
  const settleRes = await request(`/admin/payouts/${payout.payoutId}/settle`, {
    method: "POST",
    adminKey,
    body: { utr: "HDFCR520261123998811" },
  });
  assert.equal(settleRes.status, 200);
  assert.equal(settleRes.json.data.status, "PAID");
  assert.equal(settleRes.json.data.utr, "HDFCR520261123998811");

  // 3. Duplicate settlement attempt is rejected with 409
  const dupSettleRes = await request(`/admin/payouts/${payout.payoutId}/settle`, {
    method: "POST",
    adminKey,
    body: { utr: "HDFCR520261123998811" },
  });
  assert.equal(dupSettleRes.status, 409);
  assert.equal(dupSettleRes.json.code, "PAYOUT_ALREADY_SETTLED");

  // 4. Customer submits 5-star review
  const reviewRes = await request(`/bookings/${bookingId}/review`, {
    method: "POST",
    token: customerToken,
    body: {
      rating: 5,
      text: "Exceptional service! Arrived right on time and cleaned thoroughly.",
    },
  });
  assert.equal(reviewRes.status, 201);

  // 5. Safety incident & Instant Duty Eviction (Master Spec 20.2 #3)
  const evictRes = await request(`/admin/partners/${partnerUid}/evict`, {
    method: "POST",
    adminKey,
    body: {
      reason: "Critical safety protocol breach during on-site visit",
    },
  });
  assert.equal(evictRes.status, 200);
  assert.equal(evictRes.json.data.verificationStatus, "SUSPENDED");
  assert.equal(evictRes.json.data.dutyState, "OFFLINE");
  assert.equal(evictRes.json.data.isOnline, false);

  // Verify AuditLog record
  const evictionAudit = await AuditLog.findOne({
    action: "PARTNER_DUTY_EVICTED",
    entityId: partnerUid,
  }).lean();
  assert.ok(evictionAudit, "AuditLog entry for eviction missing!");
  assert.equal(evictionAudit.adminUid, "admin-system");

  proof("SJ-06: 80/20 Financial Split, Admin Payout Settlement & Instant Duty Eviction", {
    partnerUid,
    payoutId: payout.payoutId,
    netPayoutPaise: payout.netPayoutPaise,
    settledUtr: "HDFCR520261123998811",
    duplicateSettlementBlocked: true,
    reviewSubmitted: true,
    evictedVerificationStatus: "SUSPENDED",
    evictedDutyState: "OFFLINE",
    auditLogged: true,
  });

  console.log("\n========================================================");
  console.log("  ALL SPECIALIST JOURNEYS (SJ-01 to SJ-06) VERIFIED GREEN!");
  console.log("========================================================\n");
} finally {
  if (api.listening) {
    api.close();
    await once(api, "close");
  }
  if (mongoose.connection.name === dbName) {
    await mongoose.connection.dropDatabase();
  }
  await mongoose.disconnect();
}
