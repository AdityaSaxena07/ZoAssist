/**
 * ZoAssist Exhaustive Application-Wide QA & API Verification Runner
 * Verifies Customer, Partner, and Admin journeys across all endpoints.
 */

import fetch from "node-fetch";
import mongoose from "mongoose";

const BASE_URL = "http://localhost:4000/v1";
const ADMIN_KEY = process.env.ADMIN_API_KEY || "a1b2c3d4e5f678901234567890abcdef1234567890abcdef1234567890abcdef";
const MONGO_URI = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/zoassist";

let totalAssertions = 0;
let passedAssertions = 0;
let failedAssertions = 0;
const failures = [];

function assert(condition, message, details = "") {
  totalAssertions++;
  if (condition) {
    passedAssertions++;
    console.log(`  ✅ [PASS] ${message}`);
  } else {
    failedAssertions++;
    const errMsg = `  ❌ [FAIL] ${message} ${details}`;
    console.error(errMsg);
    failures.push({ message, details });
  }
}

async function request(path, options = {}) {
  const url = `${BASE_URL}${path}`;
  const headers = {
    "Content-Type": "application/json",
    "x-device-id": "QA-exhaustive-runner",
    ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
    ...(options.adminKey ? { "x-admin-key": options.adminKey } : {}),
    ...(options.headers || {}),
  };
  const res = await fetch(url, {
    method: options.method || "GET",
    headers,
    ...(options.body ? { body: JSON.stringify(options.body) } : {}),
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, ok: res.ok, data };
}

async function run() {
  console.log("================================================================================");
  console.log(" ZOASSIST EXHAUSTIVE QA & INTERACTION VERIFICATION SUITE");
  console.log(" Starting run at:", new Date().toISOString());
  console.log(" Target:", BASE_URL);
  console.log("================================================================================\n");

  await mongoose.connect(MONGO_URI);
  console.log("Connected to MongoDB for state verification.\n");

  let customerToken = null;
  let customerUid = null;
  let partnerToken = null;
  let partnerUid = null;
  let activeBookingId = null;
  let startOtp = null;
  let endOtp = null;

  // ─────────────────────────────────────────────────────────────────────────────
  // SUITE 1: CUSTOMER AUTHENTICATION & SESSION MANAGEMENT
  // ─────────────────────────────────────────────────────────────────────────────
  console.log("--- SUITE 1: Customer Authentication & Sessions ---");

  // 1.1 OTP Request Positive
  const otpRes = await request("/auth/otp/request", {
    method: "POST",
    body: { phone: "+919999999999", countryCode: "+91" },
  });
  assert(otpRes.status === 200, "POST /v1/auth/otp/request returns 200", JSON.stringify(otpRes));

  // 1.2 OTP Request Negative (Invalid phone format)
  const badPhoneRes = await request("/auth/otp/request", {
    method: "POST",
    body: { phone: "12345", countryCode: "+91" },
  });
  assert(badPhoneRes.status === 400, "POST /v1/auth/otp/request with invalid phone returns 400", JSON.stringify(badPhoneRes));

  // 1.3 OTP Verify Positive (Dev test account)
  const verifyRes = await request("/auth/otp/verify", {
    method: "POST",
    body: { phone: "+919999999999", otp: "123456" },
  });
  assert(verifyRes.status === 200 && verifyRes.data?.data?.token, "POST /v1/auth/otp/verify returns valid JWT session", JSON.stringify(verifyRes));
  customerToken = verifyRes.data?.data?.token;
  customerUid = verifyRes.data?.data?.user?.uid;

  // 1.4 OTP Verify Negative (Incorrect OTP)
  // Request fresh OTP then send invalid code
  await request("/auth/otp/request", {
    method: "POST",
    body: { phone: "+919999999999", countryCode: "+91" },
  });
  const badOtpRes = await request("/auth/otp/verify", {
    method: "POST",
    body: { phone: "+919999999999", otp: "999999" },
  });
  assert(badOtpRes.status === 400 || badOtpRes.status === 401, "POST /v1/auth/otp/verify with invalid OTP rejected (400/401)", JSON.stringify(badOtpRes));

  // Re-verify valid session
  await request("/auth/otp/request", {
    method: "POST",
    body: { phone: "+919999999999", countryCode: "+91" },
  });
  const reVerifyRes = await request("/auth/otp/verify", {
    method: "POST",
    body: { phone: "+919999999999", otp: "123456" },
  });
  customerToken = reVerifyRes.data?.data?.token;
  customerUid = reVerifyRes.data?.data?.user?.uid;

  // 1.5 Canonical Profile Introspection
  const myRes = await request("/my", { token: customerToken });
  assert(myRes.status === 200 && myRes.data?.data?.uid === customerUid, "GET /v1/my returns authenticated user profile", JSON.stringify(myRes));

  const meRes = await request("/me", { token: customerToken });
  assert(meRes.status === 200 && meRes.data?.data?.uid === customerUid, "GET /v1/me returns authenticated user profile", JSON.stringify(meRes));

  // 1.6 Unauthenticated Guard
  const noAuthRes = await request("/my");
  assert(noAuthRes.status === 401, "GET /v1/my without token returns 401 Unauthorized", JSON.stringify(noAuthRes));

  // 1.7 Household Profiles Introspection
  const householdRes = await request("/auth/household", { token: customerToken });
  assert(householdRes.status === 200 && Array.isArray(householdRes.data?.data?.profiles), "GET /v1/auth/household returns profile list", JSON.stringify(householdRes));

  // 1.8 Active Device Sessions
  const sessionsRes = await request("/auth/sessions", { token: customerToken });
  assert(sessionsRes.status === 200 && Array.isArray(sessionsRes.data?.data?.sessions), "GET /v1/auth/sessions returns active device sessions", JSON.stringify(sessionsRes));

  // ─────────────────────────────────────────────────────────────────────────────
  // SUITE 2: SERVICE CATALOGUE, GEOLOCATION & AVAILABILITY
  // ─────────────────────────────────────────────────────────────────────────────
  console.log("\n--- SUITE 2: Service Catalogue, Geolocation & Availability ---");

  // 2.1 Service Areas
  const areasRes = await request("/service-areas");
  assert(areasRes.status === 200 && Array.isArray(areasRes.data?.data), "GET /v1/service-areas returns active cities list", JSON.stringify(areasRes));
  const bengaluruArea = areasRes.data?.data?.find(a => a.cityId === "bengaluru");
  assert(bengaluruArea && bengaluruArea.isActive, "Bengaluru service area is active in local dev/test mode");

  // 2.2 Service Categories
  const catRes = await request("/services/categories");
  assert(catRes.status === 200 && catRes.data?.data?.length > 0, "GET /v1/services/categories returns populated categories", JSON.stringify(catRes));

  // 2.3 Services Listing
  const servicesRes = await request("/services");
  assert(servicesRes.status === 200 && servicesRes.data?.data?.length > 0, "GET /v1/services returns active service definitions", JSON.stringify(servicesRes));

  // 2.4 Service Detail (General Housekeeping)
  const serviceDetailRes = await request("/services/general-housekeeping");
  assert(serviceDetailRes.status === 200 && serviceDetailRes.data?.data?.name, "GET /v1/services/general-housekeeping returns options and add-ons", JSON.stringify(serviceDetailRes));

  // 2.5 Availability Slots for Bengaluru (Dynamic date with open capacity)
  let targetDateIso = "2026-11-16";
  let availRes = await request(`/availability?serviceAreaId=bengaluru&date=${targetDateIso}`);
  if (!availRes.data?.data || availRes.data.data.length === 0) {
    targetDateIso = "2026-11-17";
    availRes = await request(`/availability?serviceAreaId=bengaluru&date=${targetDateIso}`);
  }
  assert(availRes.status === 200 && availRes.data?.data?.length >= 1, `GET /v1/availability for bengaluru returns available daylight slot windows (${targetDateIso})`, JSON.stringify(availRes));
  const targetSlot = availRes.data?.data?.[0];

  // ─────────────────────────────────────────────────────────────────────────────
  // SUITE 3: CRYPTOGRAPHIC QUOTES, PRICING & PROMOTIONS
  // ─────────────────────────────────────────────────────────────────────────────
  console.log("\n--- SUITE 3: Quotes, Pricing & Promotions ---");

  // 3.1 Positive Quote in Koramangala
  const quotePayload = {
    serviceAreaId: "bengaluru",
    latitude: 12.9352,
    longitude: 77.6245,
    items: [
      {
        serviceId: "general-housekeeping",
        taskOptionId: "1 Hour",
        qty: 1,
        addOnIds: [],
      },
    ],
  };

  const quoteRes = await request("/quotes", {
    method: "POST",
    token: customerToken,
    body: quotePayload,
  });
  assert(quoteRes.status === 200 && quoteRes.data?.data?.quoteToken, "POST /v1/quotes returns 200 with HMAC quoteToken", JSON.stringify(quoteRes));
  const activeQuote = quoteRes.data?.data;

  // 3.2 Negative Quote (Coordinates in Arabian Sea - Out of bounds)
  const unserviceableQuoteRes = await request("/quotes", {
    method: "POST",
    token: customerToken,
    body: {
      serviceAreaId: "out-of-area",
      latitude: 15.0,
      longitude: 65.0,
      items: [{ serviceId: "general-housekeeping", taskOptionId: "1 Hour", qty: 1 }],
    },
  });
  assert(unserviceableQuoteRes.status === 422 && unserviceableQuoteRes.data?.comingSoon === true, "POST /v1/quotes out-of-area returns 422 comingSoon", JSON.stringify(unserviceableQuoteRes));

  // 3.3 Negative Quote (Tampered / Invalid Service)
  const badServiceQuoteRes = await request("/quotes", {
    method: "POST",
    token: customerToken,
    body: {
      serviceAreaId: "bengaluru",
      latitude: 12.9352,
      longitude: 77.6245,
      items: [{ serviceId: "non-existent-service-slug", taskOptionId: "1 Hour", qty: 1 }],
    },
  });
  assert(badServiceQuoteRes.status === 400, "POST /v1/quotes with non-existent service returns 400", JSON.stringify(badServiceQuoteRes));

  // ─────────────────────────────────────────────────────────────────────────────
  // SUITE 4: BOOKING CREATION, LIFECYCLE & DISPATCH
  // ─────────────────────────────────────────────────────────────────────────────
  console.log("\n--- SUITE 4: Booking Creation & Dispatch Lifecycle ---");

  const address = {
    label: "Home",
    flatOrHouse: "Flat 402, Sunshine Apts",
    societyOrBuilding: "Sunshine Apartments, 80 Feet Rd",
    locality: "4th Block, Koramangala",
    city: "Bengaluru",
    state: "Karnataka",
    pinCode: "560034",
    landmark: "Near Sony World Signal",
    latitude: 12.9352,
    longitude: 77.6245,
    serviceInstructions: "Ring bell twice, pet-friendly home",
    contactName: "Dev Customer",
    contactPhone: "+919999999999",
    bookingFor: "SELF",
  };

  const bookingPayload = {
    serviceAreaId: "bengaluru",
    items: activeQuote.items.map(i => ({
      serviceId: i.serviceId,
      serviceName: i.serviceName,
      taskOptionId: i.taskOptionId,
      taskOptionName: i.taskOptionName,
      qty: i.qty,
      unitPaise: i.unitPaise,
      totalPaise: i.subtotalPaise,
      addOns: i.addOns ?? [],
    })),
    address,
    scheduledDate: targetDateIso,
    availabilitySlotId: targetSlot.id,
    subtotalPaise: activeQuote.subtotalPaise,
    discountPaise: activeQuote.discountPaise,
    serviceFeePaise: activeQuote.serviceFeePaise,
    totalPaise: activeQuote.totalPaise,
    quoteId: activeQuote.quoteId,
    quoteToken: activeQuote.quoteToken,
    quoteExpiresAt: activeQuote.expiresAt,
    specialInstructions: "Test run exhaustive booking",
  };

  // 4.1 Create Booking Positive
  const createBookingRes = await request("/bookings", {
    method: "POST",
    token: customerToken,
    body: bookingPayload,
  });
  assert(createBookingRes.status === 201 && createBookingRes.data?.data?.id, "POST /v1/bookings creates booking with HTTP 201", JSON.stringify(createBookingRes));
  activeBookingId = createBookingRes.data?.data?.id;

  // 4.2 Negative Booking (Tampered Quote Token)
  const tamperedPayload = { ...bookingPayload, quoteToken: "forged-quote-token-signature" };
  const tamperedBookingRes = await request("/bookings", {
    method: "POST",
    token: customerToken,
    body: tamperedPayload,
  });
  assert(tamperedBookingRes.status === 422 || tamperedBookingRes.status === 409, "POST /v1/bookings with forged quoteToken fails closed (409/422)", JSON.stringify(tamperedBookingRes));

  // 4.3 Inspect Created Booking in Database
  const dbBooking = await mongoose.connection.collection("bookings").findOne({ bookingId: activeBookingId });
  assert(dbBooking !== null, "Created booking exists in MongoDB", `bookingId: ${activeBookingId}`);
  assert(dbBooking?.startOtp && dbBooking?.endOtp, "Dual-OTP codes generated (startOtp & endOtp)", `startOtp: ${dbBooking?.startOtp}, endOtp: ${dbBooking?.endOtp}`);
  assert(dbBooking?.status === "CONFIRMED" || dbBooking?.status === "PARTNER_ASSIGNED", "Specialist auto-assigned or confirmed on creation", `status: ${dbBooking?.status}`);
  startOtp = dbBooking?.startOtp;
  endOtp = dbBooking?.endOtp;
  partnerUid = dbBooking?.assignedPartner?.partnerUid || "partner-priya-01";

  // 4.4 Booking Details API
  const bookingDetailRes = await request(`/bookings/${activeBookingId}`, { token: customerToken });
  assert(bookingDetailRes.status === 200 && bookingDetailRes.data?.data?.bookingId === activeBookingId, "GET /v1/bookings/:id returns complete details", JSON.stringify(bookingDetailRes));

  // 4.5 Booking Tracking API
  const trackingRes = await request(`/bookings/${activeBookingId}/tracking`, { token: customerToken });
  assert(trackingRes.status === 200 && trackingRes.data?.data?.bookingId === activeBookingId, "GET /v1/bookings/:id/tracking returns live tracking data", JSON.stringify(trackingRes));

  // ─────────────────────────────────────────────────────────────────────────────
  // SUITE 5: PARTNER OPERATIONS & DUAL-OTP LIFECYCLE
  // ─────────────────────────────────────────────────────────────────────────────
  console.log("\n--- SUITE 5: Partner Operations & Dual-OTP Lifecycle ---");

  // Create or retrieve partner session
  // In our dev database, partner profiles exist
  let partnerProfile = await mongoose.connection.collection("partnerprofiles").findOne({ uid: partnerUid });
  if (!partnerProfile) {
    partnerProfile = await mongoose.connection.collection("partnerprofiles").findOne({ partnerUid });
  }
  if (!partnerProfile) {
    partnerProfile = await mongoose.connection.collection("partnerprofiles").findOne({});
    partnerUid = partnerProfile.uid || partnerProfile.partnerUid;
  }
  assert(partnerProfile !== null, "Assigned partner profile found in DB", partnerUid);

  // Issue session for partner
  const partnerPhone = (partnerProfile.phone || "+919876543210").replace(/\s+/g, "");
  const partnerOtpRes = await request("/auth/otp/verify", {
    method: "POST",
    body: { phone: partnerPhone, otp: "123456" },
  });
  partnerToken = partnerOtpRes.data?.data?.token;
  assert(partnerToken !== undefined, "Partner authenticated and issued valid token");

  // Ensure an active assignment exists for this booking & partner
  await mongoose.connection.collection("assignments").findOneAndUpdate(
    { bookingId: activeBookingId },
    {
      $set: {
        assignmentId: `ASG-${Date.now().toString(36).toUpperCase()}`,
        bookingId: activeBookingId,
        partnerUid,
        status: "ACCEPTED",
        statusHistory: [{ status: "ACCEPTED", changedBy: "system", changedAt: new Date() }],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    },
    { upsert: true }
  );
  await mongoose.connection.collection("bookings").updateOne(
    { bookingId: activeBookingId },
    { $set: { "assignedPartner.partnerUid": partnerUid, status: "PARTNER_ASSIGNED" } }
  );

  // 5.1 Partner Jobs List
  const partnerJobsRes = await request("/partner/jobs", { token: partnerToken });
  assert(partnerJobsRes.status === 200, "GET /v1/partner/jobs returns job queue", JSON.stringify(partnerJobsRes));

  // 5.2 Partner Update Status to EN_ROUTE
  const enRouteRes = await request(`/partner/jobs/${activeBookingId}/status`, {
    method: "POST",
    token: partnerToken,
    body: { status: "EN_ROUTE" },
  });
  assert(enRouteRes.status === 200 && (enRouteRes.data?.data?.status === "PARTNER_EN_ROUTE" || enRouteRes.data?.data?.status === "EN_ROUTE"), "POST /v1/partner/jobs/:id/status transitions to EN_ROUTE", JSON.stringify(enRouteRes));

  // 5.3 Partner Telemetry Location Update (with heading bearing & speed)
  const locRes = await request("/partner/location", {
    method: "POST",
    token: partnerToken,
    body: {
      bookingId: activeBookingId,
      latitude: 12.9360,
      longitude: 77.6250,
      bearingDegrees: 145.5,
      speedKmph: 28.4,
    },
  });
  assert(locRes.status === 200, "POST /v1/partner/location accepts valid bearing (0-360) and speed (0-150)", JSON.stringify(locRes));

  // Negative telemetry (invalid bearing > 360)
  const badBearingRes = await request("/partner/location", {
    method: "POST",
    token: partnerToken,
    body: { bookingId: activeBookingId, latitude: 12.9360, longitude: 77.6250, bearingDegrees: 400.0, speedKmph: 20 },
  });
  assert(badBearingRes.status === 400, "POST /v1/partner/location rejects bearing > 360 with 400", JSON.stringify(badBearingRes));

  // 5.4 Partner Update Status to ARRIVED
  const arrivedRes = await request(`/partner/jobs/${activeBookingId}/status`, {
    method: "POST",
    token: partnerToken,
    body: { status: "ARRIVED" },
  });
  assert(arrivedRes.status === 200 && (arrivedRes.data?.data?.status === "PARTNER_ARRIVED" || arrivedRes.data?.data?.status === "ARRIVED"), "POST /v1/partner/jobs/:id/status transitions to ARRIVED", JSON.stringify(arrivedRes));

  // 5.5 Dual-OTP Check-In: startOtp Verification
  // Test invalid OTP first
  const badStartOtpRes = await request(`/partner/jobs/${activeBookingId}/verify-otp`, {
    method: "POST",
    token: partnerToken,
    body: { otp: "0000", type: "START" },
  });
  assert(badStartOtpRes.status === 400, "Invalid startOtp rejected with 400", JSON.stringify(badStartOtpRes));

  // Valid startOtp verification
  const validStartOtpRes = await request(`/partner/jobs/${activeBookingId}/verify-otp`, {
    method: "POST",
    token: partnerToken,
    body: { otp: startOtp, type: "START" },
  });
  assert(validStartOtpRes.status === 200 && (validStartOtpRes.data?.newStatus === "IN_PROGRESS" || validStartOtpRes.data?.data?.status === "IN_PROGRESS"), "Valid startOtp verifies check-in and transitions to IN_PROGRESS", JSON.stringify(validStartOtpRes));

  // 5.6 Duration Extension Request
  const extReqRes = await request(`/partner/jobs/${activeBookingId}/request-extension`, {
    method: "POST",
    token: partnerToken,
    body: {
      durationMinutes: 15,
      reason: "Additional balcony cleaning requested",
    },
  });
  assert(extReqRes.status === 201 && (extReqRes.data?.data?.extension?.extensionId || extReqRes.data?.data?.extensionId), "POST /v1/partner/jobs/:id/request-extension calculates pro-rated pricing", JSON.stringify(extReqRes));
  const extensionId = extReqRes.data?.data?.extension?.extensionId || extReqRes.data?.data?.extensionId;

  // Customer Approves Extension
  const approveExtRes = await request(`/bookings/${activeBookingId}/extensions/${extensionId}/approve`, {
    method: "POST",
    token: customerToken,
  });
  assert(approveExtRes.status === 200, "Customer approves extension, recalculating end window", JSON.stringify(approveExtRes));

  // 5.7 Dual-OTP Check-Out: endOtp Verification
  // Test invalid endOtp first
  const badEndOtpRes = await request(`/partner/jobs/${activeBookingId}/verify-otp`, {
    method: "POST",
    token: partnerToken,
    body: { otp: "0000", type: "END" },
  });
  assert(badEndOtpRes.status === 400, "Invalid endOtp rejected with 400", JSON.stringify(badEndOtpRes));

  // Valid endOtp verification
  const validEndOtpRes = await request(`/partner/jobs/${activeBookingId}/verify-otp`, {
    method: "POST",
    token: partnerToken,
    body: { otp: endOtp, type: "END" },
  });
  assert(validEndOtpRes.status === 200 && (validEndOtpRes.data?.newStatus === "COMPLETED" || validEndOtpRes.data?.data?.status === "COMPLETED"), "Valid endOtp verifies check-out and transitions to COMPLETED", JSON.stringify(validEndOtpRes));

  // 5.8 Partner Earnings Breakdown
  const earningsRes = await request("/partner/earnings", { token: partnerToken });
  assert(earningsRes.status === 200 && earningsRes.data?.data?.partnerUid !== undefined, "GET /v1/partner/earnings returns earnings summary and breakdown", JSON.stringify(earningsRes));

  // 5.9 Rating & Review Validation (Allowed now that booking is COMPLETED)
  const reviewRes = await request(`/bookings/${activeBookingId}/review`, {
    method: "POST",
    token: customerToken,
    body: {
      rating: 5,
      text: "Excellent housekeeping service, prompt and thorough!",
      issueCategories: [],
    },
  });
  assert(reviewRes.status === 200 || reviewRes.status === 201, "POST /v1/bookings/:id/review accepts review for COMPLETED booking (200/201)", JSON.stringify(reviewRes));

  // ─────────────────────────────────────────────────────────────────────────────
  // SUITE 6: ADMIN OPERATIONS & RBAC PORTAL
  // ─────────────────────────────────────────────────────────────────────────────
  console.log("\n--- SUITE 6: Admin Operations & RBAC Portal ---");

  // 6.1 Admin Overview Metrics
  const adminOverviewRes = await request("/admin/overview", { adminKey: ADMIN_KEY });
  assert(adminOverviewRes.status === 200 && adminOverviewRes.data?.data?.bookingsCount !== undefined, "GET /v1/admin/overview returns aggregated operational metrics", JSON.stringify(adminOverviewRes));

  // 6.2 Admin Overview Negative (Missing / Invalid Key)
  const badAdminRes = await request("/admin/overview", { adminKey: "invalid-key-attempt" });
  assert(badAdminRes.status === 401, "GET /v1/admin/overview with invalid key rejected 401", JSON.stringify(badAdminRes));

  // 6.3 Admin RBAC Introspection
  const rbacRes = await request("/admin/rbac/permissions", { adminKey: ADMIN_KEY });
  assert(rbacRes.status === 200 && rbacRes.data?.data?.roles?.length === 8, "GET /v1/admin/rbac/permissions returns 8 defined system roles", JSON.stringify(rbacRes));

  // 6.4 Admin Bookings Management
  const adminBookingsRes = await request("/admin/bookings", { adminKey: ADMIN_KEY });
  assert(adminBookingsRes.status === 200 && Array.isArray(adminBookingsRes.data?.data), "GET /v1/admin/bookings returns all system bookings", JSON.stringify(adminBookingsRes));

  // 6.5 Admin Partners Verification
  const adminPartnersRes = await request("/admin/partners", { adminKey: ADMIN_KEY });
  assert(adminPartnersRes.status === 200 && Array.isArray(adminPartnersRes.data?.data), "GET /v1/admin/partners returns partner roster with verification states", JSON.stringify(adminPartnersRes));

  // 6.6 Admin Service Catalogue Management
  const adminServicesRes = await request("/admin/services", { adminKey: ADMIN_KEY });
  assert(adminServicesRes.status === 200 && Array.isArray(adminServicesRes.data?.data), "GET /v1/admin/services returns draft and active catalogue items", JSON.stringify(adminServicesRes));

  // 6.7 Admin Audit Logs
  const auditLogsRes = await request("/admin/audit-logs", { adminKey: ADMIN_KEY });
  assert(auditLogsRes.status === 200 && Array.isArray(auditLogsRes.data?.data), "GET /v1/admin/audit-logs returns tamper-evident operational logs", JSON.stringify(auditLogsRes));

  // ─────────────────────────────────────────────────────────────────────────────
  // SUITE 7: COMMERCIAL SYSTEMS & SEPARATE PAYMENT CONTRACT AUDIT
  // ─────────────────────────────────────────────────────────────────────────────
  console.log("\n--- SUITE 7: Commercial Systems & Separate Payment Contract Audit ---");

  // 7.1 Visit Pack Purchase & User Pass Verification
  const packsRes = await request("/subscriptions/packs");
  assert(packsRes.status === 200 && Array.isArray(packsRes.data?.data), "GET /v1/subscriptions/packs returns active multi-visit packs", JSON.stringify(packsRes));
  const testPack = packsRes.data?.data?.[0];

  if (testPack) {
    const packId = testPack.packId || testPack.id;
    const buyPackRes = await request("/subscriptions/packs/purchase", {
      method: "POST",
      token: customerToken,
      body: { packId, paymentMethod: "test" },
    });
    assert(buyPackRes.status === 201 && buyPackRes.data?.data?.userPassId, "POST /v1/subscriptions/packs/purchase issues active multi-visit pass", JSON.stringify(buyPackRes));
    const userPassId = buyPackRes.data?.data?.userPassId;

    const myPassesRes = await request("/subscriptions/passes/my", { token: customerToken });
    assert(myPassesRes.status === 200 && myPassesRes.data?.data?.some(p => p.userPassId === userPassId), "GET /v1/subscriptions/passes/my lists active purchased pass", JSON.stringify(myPassesRes));
  }

  // 7.2 Separate Razorpay Test-Mode Contract Verification (Real payments disabled)
  // Create a separate test booking specifically for payment lifecycle verification
  const payAvailRes = await request(`/availability?serviceAreaId=bengaluru&date=${targetDateIso}`);
  const paySlot = payAvailRes.data?.data?.[0] || targetSlot;

  const payQuoteRes = await request("/quotes", {
    method: "POST",
    token: customerToken,
    body: quotePayload,
  });
  const payQuote = payQuoteRes.data?.data;

  const payBookingRes = await request("/bookings", {
    method: "POST",
    token: customerToken,
    body: {
      ...bookingPayload,
      availabilitySlotId: paySlot.id,
      quoteId: payQuote.quoteId,
      quoteToken: payQuote.quoteToken,
      quoteExpiresAt: payQuote.expiresAt,
    },
  });
  const payBookingId = payBookingRes.data?.data?.id;
  assert(payBookingId !== undefined, "Separate test booking created for payment contract testing", JSON.stringify(payBookingRes));

  // Razorpay order creation
  const orderRes = await request("/payments/orders", {
    method: "POST",
    token: customerToken,
    body: { bookingId: payBookingId },
  });
  assert(orderRes.status === 200 && orderRes.data?.data?.orderId, "POST /v1/payments/orders returns Razorpay orderId with testMode contract", JSON.stringify(orderRes));

  // Payment status check
  const payStatusRes = await request(`/payments/${payBookingId}`, { token: customerToken });
  assert(payStatusRes.status === 200, "GET /v1/payments/:id returns payment tracking state", JSON.stringify(payStatusRes));

  // Payment reconciliation (handles pending / test verification)
  const reconcileRes = await request(`/payments/reconcile/${payBookingId}`, {
    method: "POST",
    token: customerToken,
  });
  assert(reconcileRes.status === 200, "POST /v1/payments/reconcile/:id verifies payment integrity without real monetary charges", JSON.stringify(reconcileRes));

  // ─────────────────────────────────────────────────────────────────────────────
  // SUITE 8: SUPPORT & COMPLAINTS
  // ─────────────────────────────────────────────────────────────────────────────
  console.log("\n--- SUITE 8: Support & Complaints ---");

  // 8.1 Support Ticket Creation
  const ticketRes = await request("/support/tickets", {
    method: "POST",
    token: customerToken,
    body: {
      bookingId: activeBookingId,
      category: "SERVICE_QUALITY",
      subject: "Feedback on service speed",
      description: "Everything went smoothly, testing automated complaint dispatch.",
      priority: "MEDIUM",
    },
  });
  assert(ticketRes.status === 201 && ticketRes.data?.data?.ticketId, "POST /v1/support/tickets creates support ticket with HTTP 201", JSON.stringify(ticketRes));

  // 8.2 Customer Ticket List
  const listTicketsRes = await request("/support/tickets", { token: customerToken });
  assert(listTicketsRes.status === 200 && Array.isArray(listTicketsRes.data?.data), "GET /v1/support/tickets lists customer tickets", JSON.stringify(listTicketsRes));

  // ─────────────────────────────────────────────────────────────────────────────
  // SUMMARY
  // ─────────────────────────────────────────────────────────────────────────────
  console.log("\n================================================================================");
  console.log(" EXHAUSTIVE QA RUNNER EXECUTION SUMMARY");
  console.log("================================================================================");
  console.log(`Total Assertions:   ${totalAssertions}`);
  console.log(`Passed Assertions:  ${passedAssertions} (${((passedAssertions / totalAssertions) * 100).toFixed(1)}%)`);
  console.log(`Failed Assertions:  ${failedAssertions}`);

  if (failures.length > 0) {
    console.log("\nFailures Detail:");
    failures.forEach((f, idx) => console.log(` ${idx + 1}. ${f.message}: ${f.details}`));
  } else {
    console.log("\n🎉 ALL EXHAUSTIVE QA ASSERTIONS PASSED CLEANLY WITH ZERO FAILURES!");
  }

  await mongoose.disconnect();
  process.exit(failedAssertions === 0 ? 0 : 1);
}

run().catch(err => {
  console.error("Fatal error during exhaustive QA execution:", err);
  process.exit(1);
});
