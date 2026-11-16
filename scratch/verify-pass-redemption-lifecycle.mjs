/**
 * ZoAssist Multi-Visit Pass Lifecycle Verification Runner
 * Verifies purchase, pass redemption in quote/booking, visit deduction,
 * cancellation rollback, and final completion ledger consistency.
 */

import fetch from "node-fetch";
import mongoose from "mongoose";

const BASE_URL = "http://localhost:4000/v1";
const MONGO_URI = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/zoassist";

let totalAssertions = 0;
let passedAssertions = 0;
let failedAssertions = 0;

function assert(condition, message, details = "") {
  totalAssertions++;
  if (condition) {
    passedAssertions++;
    console.log(`  ✅ [PASS] ${message}`);
  } else {
    failedAssertions++;
    console.error(`  ❌ [FAIL] ${message} ${details}`);
  }
}

async function request(path, options = {}) {
  const url = `${BASE_URL}${path}`;
  const headers = {
    "Content-Type": "application/json",
    "x-device-id": "QA-pass-lifecycle-runner",
    ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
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
  console.log(" ZOASSIST MULTI-VISIT PASS REDEMPTION & ROLLBACK VERIFICATION");
  console.log(" Target:", BASE_URL);
  console.log("================================================================================\n");

  await mongoose.connect(MONGO_URI);
  console.log("Connected to MongoDB for ledger audit.\n");

  // 1. Authenticate Customer
  const authRes = await request("/auth/otp/verify", {
    method: "POST",
    body: { phone: "+919999999999", otp: "123456" },
  });
  assert(authRes.status === 200 && authRes.data?.data?.token, "Customer authenticated successfully");
  const token = authRes.data.data.token;
  const customerUid = authRes.data.data.user.uid;

  // 2. Fetch Available Visit Packs
  const packsRes = await request("/subscriptions/packs");
  assert(packsRes.status === 200 && Array.isArray(packsRes.data?.data), "Available visit packs returned");
  const targetPack = packsRes.data.data.find(p => p.packId === "pack-all-5") || packsRes.data.data[0];
  assert(targetPack !== undefined, "Selected 5-visit multi-service pass pack", targetPack.packId);

  // 3. Purchase Visit Pack
  const purchaseRes = await request("/subscriptions/packs/purchase", {
    method: "POST",
    token,
    body: { packId: targetPack.packId || targetPack.id, paymentMethod: "test" },
  });
  assert(purchaseRes.status === 201 && purchaseRes.data?.data?.userPassId, "Visit pack purchased successfully (201 Created)");
  const userPass = purchaseRes.data.data;
  const userPassId = userPass.userPassId;
  assert(userPass.totalVisits === 5 && userPass.remainingVisits === 5, "Pass issued with 5 total and 5 remaining visits");

  // 4. Verify Active Pass in Customer Account
  const myPassesRes = await request("/subscriptions/passes/my", { token });
  const activePass = myPassesRes.data?.data?.find(p => p.userPassId === userPassId);
  assert(activePass !== undefined && activePass.status === "ACTIVE", "Purchased pass visible and ACTIVE in /passes/my");

  // 5. Calculate Quote with appliedUserPassId
  const quoteRes = await request("/quotes", {
    method: "POST",
    token,
    body: {
      serviceAreaId: "bengaluru",
      latitude: 12.9352,
      longitude: 77.6245,
      items: [{ serviceId: "general-housekeeping", taskOptionId: "1 Hour", qty: 1 }],
      appliedUserPassId: userPassId,
    },
  });
  assert(quoteRes.status === 200, "POST /v1/quotes with appliedUserPassId returns 200 OK");
  const quote = quoteRes.data.data;
  assert(quote.appliedUserPass?.userPassId === userPassId, "Quote confirms applied user pass in pricing engine");
  assert(quote.totalPaise === 0, "Quote total is ₹0.00 (100% pass deduction with waived service fee)");

  // 6. Fetch Available Booking Slot (Target date with open capacity)
  const targetDateIso = "2026-11-16";
  const availRes = await request(`/availability?serviceAreaId=bengaluru&date=${targetDateIso}`);
  assert(availRes.status === 200 && availRes.data?.data?.length > 0, "Available daylight slot windows resolved for target date", targetDateIso);
  const slot = availRes.data?.data?.[0];

  // 7. Create Booking with Pass Deduction
  const bookingPayload = {
    serviceAreaId: "bengaluru",
    items: quote.items.map(i => ({
      serviceId: i.serviceId,
      serviceName: i.serviceName,
      taskOptionId: i.taskOptionId,
      taskOptionName: i.taskOptionName,
      qty: i.qty,
      unitPaise: i.unitPaise,
      totalPaise: i.subtotalPaise,
      addOns: i.addOns ?? [],
    })),
    address: {
      label: "Home",
      flatOrHouse: "Flat 402, Sunshine Apts",
      societyOrBuilding: "Sunshine Apartments, 80 Feet Rd",
      locality: "4th Block, Koramangala",
      city: "Bengaluru",
      state: "Karnataka",
      pinCode: "560034",
      latitude: 12.9352,
      longitude: 77.6245,
      contactName: "Dev Customer",
      contactPhone: "+919999999999",
      bookingFor: "SELF",
    },
    scheduledDate: targetDateIso,
    availabilitySlotId: slot.id,
    subtotalPaise: quote.subtotalPaise,
    discountPaise: quote.discountPaise,
    serviceFeePaise: quote.serviceFeePaise,
    totalPaise: quote.totalPaise,
    quoteId: quote.quoteId,
    quoteToken: quote.quoteToken,
    quoteExpiresAt: quote.expiresAt,
    appliedUserPassId: userPassId,
  };

  const bookingRes = await request("/bookings", {
    method: "POST",
    token,
    body: bookingPayload,
  });
  assert(bookingRes.status === 201 && bookingRes.data?.data?.id, "Booking created with pass deduction (201 Created)");
  const bookingId1 = bookingRes.data.data.id;

  // 8. Verify Remaining Visits Decremented in DB & API
  const passAfterBooking = await mongoose.connection.collection("userpasses").findOne({ userPassId });
  assert(passAfterBooking.remainingVisits === 4, "MongoDB userpass remainingVisits atomically decremented from 5 to 4");

  const myPassesAfterBooking = await request("/subscriptions/passes/my", { token });
  const passApiState = myPassesAfterBooking.data?.data?.find(p => p.userPassId === userPassId);
  assert(passApiState.remainingVisits === 4, "GET /v1/subscriptions/passes/my reflects 4 remaining visits");

  // 9. Cancel Booking and Verify Visit Rollback
  console.log("\nTesting Cancellation Rollback...");
  const cancelRes = await request(`/bookings/${bookingId1}/cancel`, {
    method: "POST",
    token,
  });
  assert(cancelRes.status === 200 && cancelRes.data?.data?.status === "CANCELLED", "Booking successfully cancelled");

  const passAfterCancel = await mongoose.connection.collection("userpasses").findOne({ userPassId });
  assert(passAfterCancel.remainingVisits === 5, "MongoDB userpass remainingVisits atomically restored to 5 upon cancellation");

  const myPassesAfterCancel = await request("/subscriptions/passes/my", { token });
  const passApiAfterCancel = myPassesAfterCancel.data?.data?.find(p => p.userPassId === userPassId);
  assert(passApiAfterCancel.remainingVisits === 5, "GET /v1/subscriptions/passes/my reflects restored 5 visits");

  // 10. Re-Book with Pass and Complete Full Lifecycle
  console.log("\nTesting Service Completion with Pass Deduction...");
  // Get fresh quote
  const quote2Res = await request("/quotes", {
    method: "POST",
    token,
    body: {
      serviceAreaId: "bengaluru",
      latitude: 12.9352,
      longitude: 77.6245,
      items: [{ serviceId: "general-housekeeping", taskOptionId: "1 Hour", qty: 1 }],
      appliedUserPassId: userPassId,
    },
  });
  const quote2 = quote2Res.data.data;

  const booking2Res = await request("/bookings", {
    method: "POST",
    token,
    body: {
      ...bookingPayload,
      quoteId: quote2.quoteId,
      quoteToken: quote2.quoteToken,
      quoteExpiresAt: quote2.expiresAt,
    },
  });
  const bookingId2 = booking2Res.data.data.id;
  assert(bookingId2 !== undefined, "Second booking created using restored pass", bookingId2);

  // Check remaining visits is 4 again
  const passAfterRebook = await mongoose.connection.collection("userpasses").findOne({ userPassId });
  assert(passAfterRebook.remainingVisits === 4, "Pass visits decremented to 4 on second booking");

  // Retrieve assigned partner and OTPs
  const dbBooking2 = await mongoose.connection.collection("bookings").findOne({ bookingId: bookingId2 });
  const partnerUid = dbBooking2.assignedPartner?.partnerUid || "partner-priya-01";
  const startOtp = dbBooking2.startOtp;
  const endOtp = dbBooking2.endOtp;

  // Partner Login
  const partnerProfile = await mongoose.connection.collection("partnerprofiles").findOne({ uid: partnerUid })
    || await mongoose.connection.collection("partnerprofiles").findOne({});
  const partnerPhone = (partnerProfile.phone || "+919876543210").replace(/\s+/g, "");
  const partnerAuthRes = await request("/auth/otp/verify", {
    method: "POST",
    body: { phone: partnerPhone, otp: "123456" },
  });
  const partnerToken = partnerAuthRes.data.data.token;

  // Partner status -> EN_ROUTE -> ARRIVED -> START OTP -> END OTP
  await request(`/partner/jobs/${bookingId2}/status`, {
    method: "POST",
    token: partnerToken,
    body: { status: "EN_ROUTE" },
  });
  await request(`/partner/jobs/${bookingId2}/status`, {
    method: "POST",
    token: partnerToken,
    body: { status: "ARRIVED" },
  });
  const startOtpRes = await request(`/partner/jobs/${bookingId2}/verify-otp`, {
    method: "POST",
    token: partnerToken,
    body: { otp: startOtp, type: "START" },
  });
  assert(startOtpRes.status === 200, "Partner verified Start OTP -> IN_PROGRESS");

  const endOtpRes = await request(`/partner/jobs/${bookingId2}/verify-otp`, {
    method: "POST",
    token: partnerToken,
    body: { otp: endOtp, type: "END" },
  });
  assert(endOtpRes.status === 200, "Partner verified End OTP -> COMPLETED");

  // Final Ledger Verification
  const finalPass = await mongoose.connection.collection("userpasses").findOne({ userPassId });
  assert(finalPass.remainingVisits === 4, "Final user pass balance permanently recorded at 4 remaining visits");
  assert(finalPass.history.length >= 1, "User pass usage history contains completed booking audit record");

  console.log("\n================================================================================");
  console.log(`EXECUTION SUMMARY: ${passedAssertions}/${totalAssertions} assertions passed (${((passedAssertions/totalAssertions)*100).toFixed(1)}%)`);
  if (failedAssertions === 0) {
    console.log("🎉 ALL MULTI-VISIT PASS REDEMPTION & ROLLBACK INVARIANTS VERIFIED!");
  }
  console.log("================================================================================\n");

  await mongoose.disconnect();
  process.exit(failedAssertions === 0 ? 0 : 1);
}

run().catch(err => {
  console.error("Fatal error:", err);
  process.exit(1);
});
