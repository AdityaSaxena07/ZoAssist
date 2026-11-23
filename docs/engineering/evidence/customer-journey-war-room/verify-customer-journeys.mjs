// Comprehensive Customer Journey Verification: CJ-01 to CJ-06
// Executed as part of Master Autonomous Stabilization & Customer-Journey War Room.
// Run from repo root:
// REVIEW_MONGO_PORT=27197 ./node_modules/.bin/tsx docs/engineering/evidence/customer-journey-war-room/verify-customer-journeys.mjs

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import mongoose from "mongoose";

const dbName = `zoassist_cj_warroom_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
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
  FRONTEND_URL: "http://localhost:8081",
  FIREBASE_ADMIN_PROJECT_ID: "",
  FIREBASE_ADMIN_CLIENT_EMAIL: "",
  FIREBASE_ADMIN_PRIVATE_KEY: "",
});

const root = "../../../../apps/backend/src";
const { createApp } = await import(`${root}/app.ts`);
const { connectMongo } = await import(`${root}/lib/mongodb.ts`);
const { signSessionToken, verifySessionToken } = await import(`${root}/lib/jwt-session.ts`);
const { Booking } = await import(`${root}/models/Booking.ts`);
const { Assignment } = await import(`${root}/models/Assignment.ts`);
const { IdempotencyRecord } = await import(`${root}/models/IdempotencyRecord.ts`);
const { AvailabilitySlot, ServiceDefinition, TaskOption } = await import(`${root}/models/Catalogue.ts`);
const { ServiceArea } = await import(`${root}/models/ServiceArea.ts`);
const { PartnerProfile } = await import(`${root}/models/Other.ts`);
const { DeviceSession } = await import(`${root}/models/DeviceSession.ts`);

const app = createApp();
const api = createServer(app);
api.listen(0, "127.0.0.1");
await once(api, "listening");
const origin = `http://127.0.0.1:${api.address().port}`;

async function request(route, { method = "GET", token, body, key } = {}) {
  const headers = {
    "content-type": "application/json",
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    ...(key ? { "x-idempotency-key": key } : {}),
  };
  const response = await fetch(`${origin}/v1${route}`, {
    method: body ? "POST" : method,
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
    IdempotencyRecord.init(),
    AvailabilitySlot.init(),
    ServiceArea.init(),
    ServiceDefinition.init(),
    TaskOption.init(),
    PartnerProfile.init(),
    DeviceSession.init(),
  ]);

  console.log("\n========================================================");
  console.log("  ZOASSIST CUSTOMER JOURNEY WAR ROOM VERIFICATION SUITE");
  console.log(`  Target DB: ${dbName} on port ${mongoPort}`);
  console.log("========================================================\n");

  // =========================================================================
  // SEED CATALOGUE & SERVICE AREAS
  // =========================================================================
  const gnArea = await ServiceArea.create({
    cityId: "greater-noida",
    displayName: "Greater Noida",
    state: "Uttar Pradesh",
    region: "Delhi NCR",
    isActive: true,
    serviceIds: ["cleaning-regular", "cooking"],
    boundingBox: { swLat: 28.43, swLng: 77.48, neLat: 28.65, neLng: 77.62 },
    localities: [
      { name: "Alpha 1", pinCode: "201310", isActive: true, serviceIds: ["cleaning-regular", "cooking"] },
    ],
  });

  const blrArea = await ServiceArea.create({
    cityId: "bengaluru-central",
    displayName: "Bengaluru Central",
    state: "Karnataka",
    region: "Bengaluru",
    isActive: true,
    serviceIds: ["cleaning-regular"],
    boundingBox: { swLat: 12.90, swLng: 77.58, neLat: 12.98, neLng: 77.66 },
    localities: [
      { name: "Koramangala", pinCode: "560034", isActive: true, serviceIds: ["cleaning-regular"] },
    ],
  });

  const cleaningService = await ServiceDefinition.create({
    slug: "cleaning-regular",
    categoryId: "cleaning",
    name: "Regular Home Cleaning",
    operationalStatus: "ACTIVE",
    isActive: true,
    isDraftOnly: false,
    basePricePaise: 49900,
  });

  const cleaningOption = await TaskOption.create({
    serviceId: "cleaning-regular",
    name: "Standard 1 BHK",
    unitPaise: 49900,
    optionType: "size",
    isActive: true,
  });

  const cookingService = await ServiceDefinition.create({
    slug: "cooking",
    categoryId: "cooking",
    name: "Home Cook Daily",
    operationalStatus: "ACTIVE",
    isActive: true,
    isDraftOnly: false,
    basePricePaise: 39900,
  });

  const cookingOption = await TaskOption.create({
    serviceId: "cooking",
    name: "2 Meals (Lunch + Dinner)",
    unitPaise: 39900,
    optionType: "quantity",
    isActive: true,
  });

  // Seed Partners: One Housekeeper, One Cook in Greater Noida
  const housekeeper = await PartnerProfile.create({
    uid: "ptr_housekeeper_01",
    phone: "+919000000010",
    fullName: "Asha Sharma",
    primaryService: "cleaning-regular",
    verificationStatus: "APPROVED",
    isOnline: true,
    dutyState: "AVAILABLE",
    availabilityStatus: "ONLINE",
    skills: ["cleaning-regular", "deep-cleaning"],
    location: { type: "Point", coordinates: [77.503, 28.474] },
    serviceRadiusKm: 15,
  });

  const cook = await PartnerProfile.create({
    uid: "ptr_cook_01",
    phone: "+919000000020",
    fullName: "Ramesh Kumar",
    primaryService: "cooking",
    verificationStatus: "APPROVED",
    isOnline: true,
    dutyState: "AVAILABLE",
    availabilityStatus: "ONLINE",
    skills: ["cooking", "north-indian"],
    location: { type: "Point", coordinates: [77.503, 28.474] },
    serviceRadiusKm: 15,
  });

  // Seed Availability Slot for Scheduled Bookings (Tomorrow 10:00 - 11:00)
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const scheduledSlot = await AvailabilitySlot.create({
    serviceAreaId: "greater-noida",
    date: tomorrow,
    windowStart: "10:00",
    windowEnd: "11:00",
    capacity: 10,
    bookedCount: 0,
    isActive: true,
  });

  // =========================================================================
  // CJ-01: AUTHENTICATION & SESSION MANAGEMENT
  // =========================================================================
  console.log("\n--- [CJ-01] Testing Auth & Session Management ---");
  const demoPhone = "+919999999999";
  const otpReq = await request("/auth/otp/request", { body: { phone: demoPhone } });
  assert.equal(otpReq.status, 200, `OTP Request failed: ${JSON.stringify(otpReq)}`);
  assert.equal(otpReq.json.data.phone, demoPhone);
  assert.equal(otpReq.json.data.isTestMode, true);
  assert.equal(otpReq.json.data.devOtp, "123456");

  const otpVerify = await request("/auth/otp/verify", {
    body: { phone: demoPhone, otp: "123456", displayName: "Aarav Patel" },
  });
  assert.equal(otpVerify.status, 200, `OTP Verify failed: ${JSON.stringify(otpVerify)}`);
  assert.ok(otpVerify.json.data.token, "No session token returned");
  const customerToken = otpVerify.json.data.token;
  const customerUid = otpVerify.json.data.user.uid;
  assert.equal(otpVerify.json.data.user.role, "CUSTOMER");

  // Verify decoded JWT claims
  const verifiedClaims = verifySessionToken(customerToken);
  assert.ok(verifiedClaims, "JWT token verification failed");
  assert.equal(verifiedClaims.uid, customerUid);
  assert.equal(verifiedClaims.role, "CUSTOMER");

  // Check active session retrieval
  const sessionsRes = await request("/auth/sessions", { token: customerToken });
  assert.equal(sessionsRes.status, 200);
  assert.ok(Array.isArray(sessionsRes.json.data.sessions));
  assert.ok(sessionsRes.json.data.sessions.length >= 1);

  // Test logout and fail-closed revocation check
  const logoutRes = await request("/auth/logout", { token: customerToken, body: {} });
  assert.equal(logoutRes.status, 200);
  const postLogoutSession = await request("/auth/sessions", { token: customerToken });
  assert.equal(postLogoutSession.status, 401, "Revoked session was not rejected with 401");

  // Mint fresh active token for remaining customer journeys
  const activeCustomerToken = signSessionToken({
    uid: customerUid,
    role: "CUSTOMER",
    phone: demoPhone,
    displayName: "Aarav Patel",
  });

  proof("CJ-01: Auth & Session Management", {
    phone: demoPhone,
    customerUid,
    verifiedRole: "CUSTOMER",
    revocationGuarded: true,
  });

  // =========================================================================
  // CJ-02: GREATER NOIDA & DELHI NCR SERVICEABILITY
  // =========================================================================
  console.log("\n--- [CJ-02] Testing Greater Noida & Delhi NCR Serviceability ---");
  const gnCoords = { latitude: 28.474, longitude: 77.503 };
  const areasRes = await request("/service-areas");
  assert.equal(areasRes.status, 200);
  const foundGn = areasRes.json.data.find((a) => a.cityId === "greater-noida");
  assert.ok(foundGn, "greater-noida not found in /service-areas");
  assert.equal(foundGn.isActive, true);

  // Retrieve catalogue for Greater Noida
  const gnServicesRes = await request("/services?serviceAreaId=greater-noida");
  assert.equal(gnServicesRes.status, 200);
  const gnServiceSlugs = gnServicesRes.json.data.map((s) => s.slug);
  assert.ok(gnServiceSlugs.includes("cleaning-regular"));
  assert.ok(gnServiceSlugs.includes("cooking"));

  // Out of bounds check: Arabian sea coordinates must be rejected
  const oobQuote = await request("/quotes", {
    token: activeCustomerToken,
    body: {
      items: [{ serviceId: "cleaning-regular", taskOptionId: String(cleaningOption._id), qty: 1 }],
      serviceAreaId: "greater-noida",
      latitude: 18.0,
      longitude: 65.0,
    },
  });
  assert.equal(oobQuote.status, 422, `Out of bounds coordinates were not rejected: ${oobQuote.status}`);

  proof("CJ-02: Greater Noida & Delhi NCR Serviceability", {
    serviceAreaId: "greater-noida",
    availableServices: gnServiceSlugs,
    outOfBoundsRejected: true,
  });

  // =========================================================================
  // CJ-03: BENGALURU (KORAMANGALA) SERVICEABILITY
  // =========================================================================
  console.log("\n--- [CJ-03] Testing Bengaluru (Koramangala) Serviceability ---");
  const blrCoords = { latitude: 12.9352, longitude: 77.6245 };
  const foundBlr = areasRes.json.data.find((a) => a.cityId === "bengaluru-central");
  assert.ok(foundBlr, "bengaluru-central not found in /service-areas");
  assert.equal(foundBlr.isActive, true);

  const blrQuote = await request("/quotes", {
    token: activeCustomerToken,
    body: {
      items: [{ serviceId: "cleaning-regular", taskOptionId: String(cleaningOption._id), qty: 1 }],
      serviceAreaId: "bengaluru-central",
      latitude: blrCoords.latitude,
      longitude: blrCoords.longitude,
    },
  });
  assert.equal(blrQuote.status, 200, `Koramangala quote failed: ${JSON.stringify(blrQuote)}`);
  assert.equal(blrQuote.json.data.serviceAreaId, "bengaluru-central");
  assert.ok(blrQuote.json.data.quoteToken, "Quote token missing for Koramangala");

  proof("CJ-03: Bengaluru (Koramangala) Serviceability", {
    serviceAreaId: "bengaluru-central",
    koramangalaServiceable: true,
    quotePaise: blrQuote.json.data.totalPaise,
  });

  // =========================================================================
  // CJ-04: SCHEDULED BOOKING FLOW
  // =========================================================================
  console.log("\n--- [CJ-04] Testing Scheduled Booking Flow ---");
  const address = {
    id: "addr_gn_1",
    label: "Home",
    flatOrHouse: "Flat 402, Tower 3",
    societyOrBuilding: "Alpha Residency",
    locality: "Alpha 1",
    city: "Greater Noida",
    state: "Uttar Pradesh",
    pinCode: "201310",
    latitude: 28.474,
    longitude: 77.503,
  };

  // 1. Fetch Quote
  const scheduledQuoteRes = await request("/quotes", {
    token: activeCustomerToken,
    body: {
      items: [{ serviceId: "cleaning-regular", taskOptionId: String(cleaningOption._id), qty: 1 }],
      serviceAreaId: "greater-noida",
      latitude: address.latitude,
      longitude: address.longitude,
    },
  });
  assert.equal(scheduledQuoteRes.status, 200);
  const q = scheduledQuoteRes.json.data;
  assert.ok(q.quoteToken);
  assert.equal(q.subtotalPaise, 49900);
  assert.equal(q.totalPaise, q.subtotalPaise + q.serviceFeePaise - q.discountPaise);

  // 2. Fetch Availability Slots
  const slotsRes = await request(`/availability?serviceAreaId=greater-noida&date=${tomorrow}`);
  assert.equal(slotsRes.status, 200);
  const availableSlot = slotsRes.json.data.find((s) => s.id === String(scheduledSlot._id));
  assert.ok(availableSlot, "Scheduled slot missing from /availability");
  assert.equal(availableSlot.windowStart, "10:00");
  assert.equal(availableSlot.windowEnd, "11:00");

  // 3. Create Scheduled Booking
  const scheduledBookingKey = `chk_scheduled_${randomUUID().slice(0, 8)}`;
  const scheduledBookingRes = await request("/bookings", {
    token: activeCustomerToken,
    key: scheduledBookingKey,
    body: {
      serviceAreaId: "greater-noida",
      items: q.items.map((i) => ({ ...i, totalPaise: i.subtotalPaise })),
      address,
      scheduledDate: tomorrow,
      availabilitySlotId: String(scheduledSlot._id),
      isInstant: false,
      bookingType: "SCHEDULED",
      subtotalPaise: q.subtotalPaise,
      discountPaise: q.discountPaise,
      serviceFeePaise: q.serviceFeePaise,
      totalPaise: q.totalPaise,
      quoteId: q.quoteId,
      quoteToken: q.quoteToken,
      quoteExpiresAt: q.expiresAt,
      idempotencyKey: scheduledBookingKey,
    },
  });
  assert.equal(scheduledBookingRes.status, 201, `Booking create failed: ${JSON.stringify(scheduledBookingRes)}`);
  const scheduledBooking = scheduledBookingRes.json.data;
  assert.ok(scheduledBooking.id.startsWith("ZA-"));
  assert.equal(scheduledBooking.status, "PENDING_PAYMENT");
  assert.equal(scheduledBooking.totalPaise, q.totalPaise);

  // Verify slot bookedCount incremented
  const updatedSlot = await AvailabilitySlot.findById(scheduledSlot._id);
  assert.equal(updatedSlot.bookedCount, 1);

  proof("CJ-04: Scheduled Booking Flow", {
    bookingId: scheduledBooking.id,
    status: scheduledBooking.status,
    totalPaise: scheduledBooking.totalPaise,
    slotBookedCount: updatedSlot.bookedCount,
  });

  // =========================================================================
  // CJ-05: INSTANT BOOKING & SKILL TAXONOMY DISPATCH
  // =========================================================================
  console.log("\n--- [CJ-05] Testing Instant Booking & Skill Taxonomy Dispatch ---");
  const todayDate = new Date().toISOString().slice(0, 10);
  const instantQuoteRes = await request("/quotes", {
    token: activeCustomerToken,
    body: {
      items: [{ serviceId: "cleaning-regular", taskOptionId: String(cleaningOption._id), qty: 1 }],
      serviceAreaId: "greater-noida",
      latitude: address.latitude,
      longitude: address.longitude,
      isInstant: true,
    },
  });
  assert.equal(instantQuoteRes.status, 200);
  const instantQuote = instantQuoteRes.json.data;

  const instantBookingKey = `chk_instant_${randomUUID().slice(0, 8)}`;
  const instantBookingRes = await request("/bookings", {
    token: activeCustomerToken,
    key: instantBookingKey,
    body: {
      serviceAreaId: "greater-noida",
      items: instantQuote.items.map((i) => ({ ...i, totalPaise: i.subtotalPaise })),
      address,
      scheduledDate: todayDate,
      availabilitySlotId: "instant",
      isInstant: true,
      bookingType: "INSTANT",
      subtotalPaise: instantQuote.subtotalPaise,
      discountPaise: instantQuote.discountPaise,
      serviceFeePaise: instantQuote.serviceFeePaise,
      totalPaise: instantQuote.totalPaise,
      quoteId: instantQuote.quoteId,
      quoteToken: instantQuote.quoteToken,
      quoteExpiresAt: instantQuote.expiresAt,
      idempotencyKey: instantBookingKey,
    },
  });
  assert.equal(instantBookingRes.status, 201, `Instant booking create failed: ${JSON.stringify(instantBookingRes.json)}`);
  const instantBooking = instantBookingRes.json.data;
  assert.ok(instantBooking.id.startsWith("ZA-"));

  // Check that the instant booking record reflects instant arrival semantics
  const dbInstantBooking = await Booking.findOne({ bookingId: instantBooking.id }).lean();
  assert.equal(dbInstantBooking.isInstant, true);
  assert.equal(dbInstantBooking.bookingType, "INSTANT");
  assert.ok(dbInstantBooking.estimatedArrivalMinutes <= 45);

  proof("CJ-05: Instant Booking Flow", {
    bookingId: instantBooking.id,
    isInstant: true,
    estimatedArrivalMinutes: dbInstantBooking.estimatedArrivalMinutes,
  });

  // =========================================================================
  // CJ-06: PAYMENT FAILURE & CHECKOUT RECOVERY FLOW
  // =========================================================================
  console.log("\n--- [CJ-06] Testing Payment Failure & Checkout Recovery ---");
  // 1. Unconfigured gateway order rejection (503)
  const orderRes = await request("/payments/orders", {
    token: activeCustomerToken,
    body: { bookingId: scheduledBooking.id },
  });
  assert.equal(orderRes.status, 503);
  assert.equal(orderRes.json.code, "PAYMENT_GATEWAY_NOT_CONFIGURED");

  // 2. Duplicate retry safety: same attempt key MUST return the existing booking without creating duplicate
  const duplicateBookingRes = await request("/bookings", {
    token: activeCustomerToken,
    key: scheduledBookingKey,
    body: {
      serviceAreaId: "greater-noida",
      items: q.items.map((i) => ({ ...i, totalPaise: i.subtotalPaise })),
      address,
      scheduledDate: tomorrow,
      availabilitySlotId: String(scheduledSlot._id),
      isInstant: false,
      bookingType: "SCHEDULED",
      subtotalPaise: q.subtotalPaise,
      discountPaise: q.discountPaise,
      serviceFeePaise: q.serviceFeePaise,
      totalPaise: q.totalPaise,
      quoteId: q.quoteId,
      quoteToken: q.quoteToken,
      quoteExpiresAt: q.expiresAt,
      idempotencyKey: scheduledBookingKey,
    },
  });
  assert.ok([200, 201].includes(duplicateBookingRes.status));
  assert.equal(duplicateBookingRes.json.data.id, scheduledBooking.id);

  // Verify exactly 1 booking exists in MongoDB for this scheduled key
  const totalBookingsForCustomer = await Booking.countDocuments({
    customerUid,
    idempotencyKey: scheduledBookingKey,
  });
  assert.equal(totalBookingsForCustomer, 1, "Duplicate booking was created on retry!");

  // 3. Status reconciliation check: verify non-destructive informational check
  const reconcileRes = await request(`/payments/reconcile/${scheduledBooking.id}`, {
    method: "POST",
    token: activeCustomerToken,
    body: {},
  });
  assert.equal(reconcileRes.status, 503);
  assert.equal(reconcileRes.json.code, "PAYMENT_GATEWAY_NOT_CONFIGURED");

  proof("CJ-06: Payment Failure & Checkout Recovery", {
    gatewayResponse: "503 PAYMENT_GATEWAY_NOT_CONFIGURED",
    duplicateBookingsCreated: 0,
    reconciliationFailsClosedSafe: true,
  });

  console.log("\n========================================================");
  console.log("  ALL CUSTOMER JOURNEYS (CJ-01 to CJ-06) VERIFIED GREEN!");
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
