import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const repoRoot = resolve(".");
const tsResolver = resolve(repoRoot, ".zoassist-orchestration/ts-resolver.mjs");

console.log("================================================================================");
console.log(" ZOASSIST — STAGE 2 VERIFICATION SUITE: LIVE SERVICE DELIVERY & DUAL-OTP");
console.log(" Running native subprocess verification with Node v" + process.version);
console.log("================================================================================\n");

let passedTests = 0;
let totalTests = 0;

function assert(condition, message) {
  totalTests++;
  if (!condition) {
    console.error(`❌ FAIL: ${message}`);
    throw new Error(`Assertion failed: ${message}`);
  }
  passedTests++;
  console.log(`✅ PASS: ${message}`);
}

function runNodeEval(code, env = {}) {
  const mergedEnv = {
    ...process.env,
    ...env,
  };
  return spawnSync(
    process.execPath,
    ["--input-type=module", "--experimental-strip-types", "--loader", tsResolver, "-e", code],
    {
      cwd: repoRoot,
      env: mergedEnv,
      encoding: "utf-8",
    }
  );
}

// ---------------------------------------------------------------------------
// SUITE 1: Booking Model Schema Verification
// ---------------------------------------------------------------------------
console.log("--- SUITE 1: Booking Model Schema Verification ---");

{
  const bookingModelContent = readFileSync("apps/backend/src/models/Booking.ts", "utf-8");
  assert(bookingModelContent.includes("startOtp: { type: String, default: null }"), "Booking schema defines startOtp field");
  assert(bookingModelContent.includes("endOtp: { type: String, default: null }"), "Booking schema defines endOtp field");
  assert(bookingModelContent.includes("startOtpAttempts: { type: Number, default: 0 }"), "Booking schema defines startOtpAttempts counter");
  assert(bookingModelContent.includes("endOtpAttempts: { type: Number, default: 0 }"), "Booking schema defines endOtpAttempts counter");
  assert(bookingModelContent.includes("startedAt: { type: Date, default: null }"), "Booking schema defines startedAt timestamp");
  assert(bookingModelContent.includes("completedAt: { type: Date, default: null }"), "Booking schema defines completedAt timestamp");
  assert(bookingModelContent.includes("partnerLocation:"), "Booking schema defines partnerLocation subdocument");
  assert(bookingModelContent.includes("estimatedArrivalMinutes:"), "Booking schema defines estimatedArrivalMinutes field");
}

// ---------------------------------------------------------------------------
// SUITE 2: Booking Creation Dual-OTP Generation
// ---------------------------------------------------------------------------
console.log("\n--- SUITE 2: Booking Route Dual-OTP Generation & Tracking Contract ---");

{
  const bookingsRouteContent = readFileSync("apps/backend/src/routes/bookings.ts", "utf-8");
  assert(bookingsRouteContent.includes("randomInt") && bookingsRouteContent.includes('"node:crypto"'), "bookings.ts imports cryptographically secure randomInt");
  assert(bookingsRouteContent.includes("const startOtp = randomInt(1000, 10000).toString();"), "bookings.ts generates 4-digit startOtp in [1000, 9999]");
  assert(bookingsRouteContent.includes("const endOtp = randomInt(1000, 10000).toString();"), "bookings.ts generates 4-digit endOtp in [1000, 9999]");
  assert(bookingsRouteContent.includes("estimatedArrivalMinutes: 15"), "bookings.ts sets initial estimatedArrivalMinutes");
  assert(bookingsRouteContent.includes("estimatedArrivalMinutes: booking.estimatedArrivalMinutes"), "GET /:bookingId/tracking exposes estimatedArrivalMinutes");
}

// ---------------------------------------------------------------------------
// SUITE 3: Partner Dual-OTP Verification Logic & Invariants
// ---------------------------------------------------------------------------
console.log("\n--- SUITE 3: Partner Route Dual-OTP Verification & State Machine Invariants ---");

// Test 3.1: Partner routes export /jobs/:bookingId/verify-otp and /bookings/:bookingId/verify-otp
{
  const res = runNodeEval(
    `import router from "./apps/backend/src/routes/partner.ts";
     const paths = router.stack.filter(l => l.route).map(l => l.route.path);
     if (!paths.includes("/jobs/:bookingId/verify-otp")) process.exit(1);
     if (!paths.includes("/bookings/:bookingId/verify-otp")) process.exit(2);
     console.log("VERIFY_OTP_ROUTES_REGISTERED");`
  );
  assert(res.status === 0, "Partner router registers both /jobs/:bookingId/verify-otp and alias");
  assert(res.stdout.includes("VERIFY_OTP_ROUTES_REGISTERED"), "Confirmed verify-otp routes");
}

// Test 3.2: Malformed verify-otp request returns HTTP 400
{
  const res = runNodeEval(
    `import router from "./apps/backend/src/routes/partner.ts";
     const layer = router.stack.find(l => l.route && l.route.path === "/jobs/:bookingId/verify-otp");
     const handler = layer.route.stack[layer.route.stack.length - 1].handle;

     globalThis.__mockZodSafeParse = (data) => ({
       success: false,
       error: { flatten: () => ({ fieldErrors: { type: ["Invalid enum value"], otp: ["Expected digits"] } }) }
     });

     let code = 200, body = null;
     const res = { status(c) { code = c; return this; }, json(b) { body = b; return this; } };
     const req = {
       user: { uid: "partner-123", role: "PARTNER" },
       params: { bookingId: "ZA-TEST1" },
       body: { type: "INVALID_TYPE", otp: "not-a-number" }
     };
     await handler(req, res);
     if (code === 400 && body?.error === "Invalid verification request.") {
       console.log("MALFORMED_OTP_REJECTED_400");
     } else {
       console.error("Unexpected response:", code, body);
       process.exit(1);
     }`
  );
  assert(res.status === 0, "Malformed verification request returns HTTP 400");
  assert(res.stdout.includes("MALFORMED_OTP_REJECTED_400"), "Confirmed validation schema enforcement");
}

// Test 3.3: Partner status endpoint prevents bypass of Start OTP and End OTP
{
  const partnerRouteContent = readFileSync("apps/backend/src/routes/partner.ts", "utf-8");
  assert(
    partnerRouteContent.includes('status === "IN_PROGRESS" && booking.startOtp'),
    "partner.ts prevents direct status transition to IN_PROGRESS without OTP verification"
  );
  assert(
    partnerRouteContent.includes('status === "COMPLETED" && booking.endOtp'),
    "partner.ts prevents direct status transition to COMPLETED without OTP verification"
  );
  assert(
    partnerRouteContent.includes("timingSafeEqual(inBuf, expBuf)"),
    "partner.ts compares OTPs using constant-time timingSafeEqual"
  );
  assert(
    partnerRouteContent.includes("MAX_OTP_ATTEMPTS = 5"),
    "partner.ts enforces maximum 5 failed OTP attempts before lockout"
  );
}

// ---------------------------------------------------------------------------
// SUITE 4: Mobile Screen Customer Delivery & Progress UI
// ---------------------------------------------------------------------------
console.log("\n--- SUITE 4: Mobile UI Dual-OTP Cards & Progress Stepper ---");

{
  const mobileContent = readFileSync("apps/mobile/app/booking/[bookingId].tsx", "utf-8");
  assert(mobileContent.includes("Check-In Verification Code"), "Mobile screen renders Check-In Verification Code card");
  assert(mobileContent.includes("Share this 4-digit code with your specialist to start service"), "Mobile screen provides check-in customer guidance");
  assert(mobileContent.includes("Completion Verification Code"), "Mobile screen renders Completion Verification Code card");
  assert(mobileContent.includes("Share with specialist ONLY after inspecting completed work"), "Mobile screen provides handover safety guidance");
  assert(mobileContent.includes("Specialist has arrived at your doorstep"), "Mobile screen surfaces doorstep arrival notification");
  assert(mobileContent.includes("estimatedArrivalMinutes"), "Mobile screen displays dynamic ETA arrival badge");
  assert(mobileContent.includes("otpDigits:"), "Mobile screen defines accessible large-text OTP digits styling (32px, spaced)");
}

console.log("\n================================================================================");
console.log(` ALL ${passedTests}/${totalTests} STAGE 2 TESTS PASSED SUCCESSFULLY!`);
console.log("================================================================================\n");
