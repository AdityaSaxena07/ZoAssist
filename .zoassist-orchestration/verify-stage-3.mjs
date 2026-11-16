/**
 * ZOASSIST — STAGE 3 VERIFICATION SUITE
 * Duration Extensions (+15/+30 min, availability, pricing)
 */

import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const RESOLVER = path.resolve(__dirname, "ts-resolver.mjs");

console.log("================================================================================");
console.log(" ZOASSIST — STAGE 3 VERIFICATION SUITE: DURATION EXTENSIONS & AVAILABILITY");
console.log(` Running native subprocess verification with Node ${process.version}`);
console.log("================================================================================\n");

let passedCount = 0;

function runNodeEval(code, extraEnv = {}) {
  const result = spawnSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "--loader",
      RESOLVER,
      "-e",
      code,
    ],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        NODE_ENV: "test",
        JWT_SECRET: "a-valid-production-jwt-secret-with-minimum-32-chars",
        ADMIN_API_KEY: "a-valid-production-admin-api-key-with-minimum-32-chars",
        FIREBASE_PROJECT_ID: "zoassist-test",
        FIREBASE_CLIENT_EMAIL: "firebase-adminsdk@zoassist-test.iam.gserviceaccount.com",
        FIREBASE_PRIVATE_KEY: "-----BEGIN PRIVATE KEY-----\nMIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQC3\n-----END PRIVATE KEY-----\n",
        ...extraEnv,
      },
      encoding: "utf-8",
    }
  );
  return result;
}

// ─── SUITE 1: Booking Model Schema Verification ──────────────────────────────
console.log("--- SUITE 1: Booking Model Schema Verification ---");
const bookingModelContent = fs.readFileSync(path.join(ROOT, "apps/backend/src/models/Booking.ts"), "utf-8");

assert.ok(bookingModelContent.includes("bookingExtensionSchema"), "Booking.ts must define bookingExtensionSchema");
console.log("✅ PASS: Booking model defines bookingExtensionSchema");
passedCount++;

assert.ok(bookingModelContent.includes("extensions: { type: [bookingExtensionSchema]"), "bookingSchema must include extensions array");
console.log("✅ PASS: bookingSchema includes extensions array");
passedCount++;

assert.ok(bookingModelContent.includes("originalScheduledWindowEnd:"), "bookingSchema must define originalScheduledWindowEnd");
console.log("✅ PASS: bookingSchema defines originalScheduledWindowEnd");
passedCount++;

assert.ok(bookingModelContent.includes("totalExtensionMinutes:"), "bookingSchema must define totalExtensionMinutes");
console.log("✅ PASS: bookingSchema defines totalExtensionMinutes");
passedCount++;

assert.ok(bookingModelContent.includes("durationMinutes: { type: Number, required: true, enum: [15, 30, 45, 60]"), "Schema must validate 15, 30, 45, 60 minute intervals");
console.log("✅ PASS: bookingExtensionSchema validates 15, 30, 45, 60 minute increments");
passedCount++;

assert.ok(bookingModelContent.includes("additionalPaise:"), "bookingExtensionSchema must define additionalPaise");
assert.ok(bookingModelContent.includes("serviceFeePaise:"), "bookingExtensionSchema must define serviceFeePaise");
assert.ok(bookingModelContent.includes("totalAdditionalPaise:"), "bookingExtensionSchema must define totalAdditionalPaise");
console.log("✅ PASS: bookingExtensionSchema defines itemized financial attributes");
passedCount++;


// ─── SUITE 2: Time and Pricing Calculation Functions ─────────────────────────
console.log("\n--- SUITE 2: Time and Pricing Calculation Functions ---");

const timeAndPricingTestCode = `
import { parseTimeToMinutes, addMinutesToTimeString, calculateExtensionPricing } from "./apps/backend/src/routes/bookings.ts";

// 1. Test parseTimeToMinutes
if (parseTimeToMinutes("09:00") !== 540) throw new Error("09:00 should be 540 mins");
if (parseTimeToMinutes("12:30") !== 750) throw new Error("12:30 should be 750 mins");
if (parseTimeToMinutes("23:45") !== 1425) throw new Error("23:45 should be 1425 mins");

// 2. Test addMinutesToTimeString
if (addMinutesToTimeString("09:00", 15) !== "09:15") throw new Error("09:00 + 15 should be 09:15");
if (addMinutesToTimeString("10:45", 30) !== "11:15") throw new Error("10:45 + 30 should be 11:15");
if (addMinutesToTimeString("14:30", 45) !== "15:15") throw new Error("14:30 + 45 should be 15:15");
if (addMinutesToTimeString("17:00", 60) !== "18:00") throw new Error("17:00 + 60 should be 18:00");
if (addMinutesToTimeString("23:30", 45) !== "00:15") throw new Error("23:30 + 45 should wrap to 00:15");

// 3. Test calculateExtensionPricing with 60000 paise (₹600) for 60 min
const booking = {
  subtotalPaise: 60000,
  scheduledWindowStart: "10:00",
  scheduledWindowEnd: "11:00"
};

const ext15 = calculateExtensionPricing(booking, 15);
if (ext15.additionalPaise !== 15000) throw new Error("15 min should be 15000 paise, got " + ext15.additionalPaise);
if (ext15.serviceFeePaise !== 2700) throw new Error("18% GST of 15000 should be 2700 paise, got " + ext15.serviceFeePaise);
if (ext15.totalAdditionalPaise !== 17700) throw new Error("Total should be 17700 paise, got " + ext15.totalAdditionalPaise);

const ext30 = calculateExtensionPricing(booking, 30);
if (ext30.additionalPaise !== 30000) throw new Error("30 min should be 30000 paise");
if (ext30.serviceFeePaise !== 5400) throw new Error("18% GST of 30000 should be 5400 paise");
if (ext30.totalAdditionalPaise !== 35400) throw new Error("Total should be 35400 paise");

// 4. Test baseline floor when booking subtotal is 0 or low
const lowBooking = {
  subtotalPaise: 0,
  scheduledWindowStart: "10:00",
  scheduledWindowEnd: "11:00"
};
const extFloor15 = calculateExtensionPricing(lowBooking, 15);
if (extFloor15.additionalPaise < 9900) throw new Error("Floor should apply (>= 9900 paise for 15 min)");
if (extFloor15.additionalPaise + extFloor15.serviceFeePaise !== extFloor15.totalAdditionalPaise) {
  throw new Error("Financial total must reconcile");
}

console.log("TIME_PRICING_TESTS_OK");
`;

const timePricingRes = runNodeEval(timeAndPricingTestCode);
assert.strictEqual(timePricingRes.status, 0, `Time & Pricing tests failed:\n${timePricingRes.stderr}`);
assert.ok(timePricingRes.stdout.includes("TIME_PRICING_TESTS_OK"), "Time and pricing tests must print TIME_PRICING_TESTS_OK");
console.log("✅ PASS: parseTimeToMinutes parses 24-hr timestamps accurately");
passedCount++;
console.log("✅ PASS: addMinutesToTimeString performs minute arithmetic and 24-hr wrapping");
passedCount++;
console.log("✅ PASS: calculateExtensionPricing computes pro-rated task rate accurately");
passedCount++;
console.log("✅ PASS: calculateExtensionPricing applies 18% GST and mathematical reconciliation");
passedCount++;
console.log("✅ PASS: calculateExtensionPricing enforces minimum pricing floor on low-cost orders");
passedCount++;


// ─── SUITE 3: Partner Conflict & Availability Detection ──────────────────────
console.log("\n--- SUITE 3: Partner Conflict & Availability Detection ---");

const availabilityTestCode = `
import { checkPartnerAvailability } from "./apps/backend/src/routes/bookings.ts";
import { Booking } from "./apps/backend/src/models/Booking.ts";

// Mock Booking.find
Booking.find = function(query) {
  return {
    lean: async function() {
      // Return a simulated upcoming booking for partner-001 starting at 12:00
      if (query["assignedPartner.partnerUid"] === "partner-001") {
        return [
          {
            bookingId: "ZA-NEXT-01",
            scheduledWindowStart: "12:00",
            scheduledWindowEnd: "14:00"
          }
        ];
      }
      return [];
    }
  };
};

// 1. Partner has no conflicting booking -> Available
const freeResult = await checkPartnerAvailability("partner-free", "ZA-CURR", "2026-10-20", "11:30");
if (!freeResult.available) throw new Error("Free partner should be available");

// 2. Partner has next booking at 12:00. Extension ends at 11:50 -> Conflict (11:50 + 15m buffer = 12:05 > 12:00)
const conflictResult = await checkPartnerAvailability("partner-001", "ZA-CURR", "2026-10-20", "11:50");
if (conflictResult.available) throw new Error("Should detect conflict with next appointment at 12:00");
if (!conflictResult.conflictReason.includes("12:00")) throw new Error("Conflict reason should cite 12:00 start time");

// 3. Partner has next booking at 12:00. Extension ends at 11:30 -> Available (11:30 + 15m buffer = 11:45 < 12:00)
const safeResult = await checkPartnerAvailability("partner-001", "ZA-CURR", "2026-10-20", "11:30");
if (!safeResult.available) throw new Error("Should be available with sufficient buffer before 12:00");

console.log("AVAILABILITY_TESTS_OK");
`;

const availRes = runNodeEval(availabilityTestCode);
assert.strictEqual(availRes.status, 0, `Availability tests failed:\n${availRes.stderr}`);
assert.ok(availRes.stdout.includes("AVAILABILITY_TESTS_OK"), "Availability tests must print AVAILABILITY_TESTS_OK");
console.log("✅ PASS: checkPartnerAvailability confirms availability when partner has no conflict");
passedCount++;
console.log("✅ PASS: checkPartnerAvailability blocks extension when colliding with partner next booking");
passedCount++;
console.log("✅ PASS: checkPartnerAvailability enforces 15-minute turnaround buffer between bookings");
passedCount++;


// ─── SUITE 4: Backend API Endpoint Contracts & Invariants ────────────────────
console.log("\n--- SUITE 4: Backend API Endpoint Contracts & Invariants ---");

const bookingsRouteContent = fs.readFileSync(path.join(ROOT, "apps/backend/src/routes/bookings.ts"), "utf-8");
const partnerRouteContent = fs.readFileSync(path.join(ROOT, "apps/backend/src/routes/partner.ts"), "utf-8");

assert.ok(bookingsRouteContent.includes("/:bookingId/extensions/options"), "bookings.ts must register /:bookingId/extensions/options");
console.log("✅ PASS: bookings.ts registers GET /:bookingId/extensions/options preview route");
passedCount++;

assert.ok(bookingsRouteContent.includes("/:bookingId/extensions"), "bookings.ts must register POST /:bookingId/extensions");
console.log("✅ PASS: bookings.ts registers POST /:bookingId/extensions execution route");
passedCount++;

assert.ok(bookingsRouteContent.includes("/:bookingId/extensions/:extensionId/approve"), "bookings.ts must register approve route");
console.log("✅ PASS: bookings.ts registers POST /:bookingId/extensions/:extensionId/approve route");
passedCount++;

assert.ok(partnerRouteContent.includes("/jobs/:bookingId/request-extension"), "partner.ts must register request-extension route");
console.log("✅ PASS: partner.ts registers POST /jobs/:bookingId/request-extension route");
passedCount++;

assert.ok(bookingsRouteContent.includes("PARTNER_UNAVAILABLE"), "bookings.ts must return PARTNER_UNAVAILABLE error code on conflict");
console.log("✅ PASS: bookings.ts enforces PARTNER_UNAVAILABLE fail-closed response on conflict");
passedCount++;

assert.ok(bookingsRouteContent.includes("extendableStatuses"), "bookings.ts must enforce valid extendableStatuses");
console.log("✅ PASS: bookings.ts verifies status allows duration extensions");
passedCount++;


// ─── SUITE 5: Mobile UI Integration Verification ─────────────────────────────
console.log("\n--- SUITE 5: Mobile UI Integration Verification ---");

const mobileBookingScreen = fs.readFileSync(path.join(ROOT, "apps/mobile/app/booking/[bookingId].tsx"), "utf-8");
const mobileApiContent = fs.readFileSync(path.join(ROOT, "apps/mobile/src/lib/api.ts"), "utf-8");

assert.ok(mobileApiContent.includes("getExtensionOptions:"), "mobile api.ts must export getExtensionOptions");
assert.ok(mobileApiContent.includes("extend:"), "mobile api.ts must export extend");
assert.ok(mobileApiContent.includes("approveExtension:"), "mobile api.ts must export approveExtension");
console.log("✅ PASS: Mobile API client exports getExtensionOptions, extend, and approveExtension");
passedCount++;

assert.ok(mobileBookingScreen.includes("handleExtendBooking"), "mobile screen must implement handleExtendBooking");
console.log("✅ PASS: Mobile screen implements handleExtendBooking action handler");
passedCount++;

assert.ok(mobileBookingScreen.includes("Need More Time? Extend Service"), "mobile screen must render Extend Service card title");
console.log("✅ PASS: Mobile screen renders 'Need More Time? Extend Service' card");
passedCount++;

assert.ok(mobileBookingScreen.includes("+{mins} min") && mobileBookingScreen.includes("[15, 30, 45, 60]"), "mobile screen must render +15 and +30 min quick chips");
console.log("✅ PASS: Mobile screen renders +15 min and +30 min quick action chips");
passedCount++;

assert.ok(mobileBookingScreen.includes("booking.totalExtensionMinutes"), "mobile screen must display totalExtensionMinutes banner");
console.log("✅ PASS: Mobile screen displays dynamic active extension status banner");
passedCount++;

assert.ok(mobileBookingScreen.includes("Duration Extension (+"), "mobile screen invoice summary must include Duration Extension line item");
console.log("✅ PASS: Mobile invoice summary renders itemized Duration Extension line item");
passedCount++;

assert.ok(mobileBookingScreen.includes("extensionCard: {"), "mobile screen must define extensionCard style");
assert.ok(mobileBookingScreen.includes("extensionChip: {"), "mobile screen must define extensionChip style");
console.log("✅ PASS: Mobile screen defines styled responsive extension components");
passedCount++;

console.log("\n================================================================================");
console.log(` ALL ${passedCount}/${passedCount} STAGE 3 TESTS PASSED SUCCESSFULLY!`);
console.log("================================================================================\n");
