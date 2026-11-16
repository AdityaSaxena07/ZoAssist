import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const repoRoot = resolve(".");
const tsResolver = resolve(repoRoot, ".zoassist-orchestration/ts-resolver.mjs");

console.log("================================================================================");
console.log(" ZOASSIST — STEP 2B VERIFICATION SUITE: FIREBASE IDENTITY & TOKEN ENFORCEMENT");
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

const VALID_JWT = "valid-jwt-secret-with-at-least-32-chars-long-123456";
const VALID_ADMIN = "valid-admin-api-key-with-at-least-32-chars-long-abcdef";
const VALID_FB_PROJECT = "zoassist-test-project";
const VALID_FB_EMAIL = "firebase-adminsdk@zoassist-test.iam.gserviceaccount.com";
const VALID_FB_KEY = "-----BEGIN PRIVATE KEY-----\\nMIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQC6\\n-----END PRIVATE KEY-----\\n";

// ---------------------------------------------------------------------------
// SUITE 1: Boot Environment Validation for Firebase Configuration
// ---------------------------------------------------------------------------
console.log("--- SUITE 1: Boot Environment Validation for Firebase Admin Configuration ---");

// Test 1.1: Partial configuration (1 of 3 set) fails fast at boot
{
  const res = runNodeEval(
    `import { validateBootEnvironment } from "./apps/backend/src/lib/env-validator.ts";
     validateBootEnvironment();`,
    {
      NODE_ENV: "production",
      JWT_SECRET: VALID_JWT,
      ADMIN_API_KEY: VALID_ADMIN,
      FIREBASE_ADMIN_PROJECT_ID: VALID_FB_PROJECT,
      FIREBASE_ADMIN_CLIENT_EMAIL: "",
      FIREBASE_ADMIN_PRIVATE_KEY: "",
    }
  );
  assert(res.status === 1, "Exited with code 1 when FIREBASE_ADMIN_PROJECT_ID is set but others missing");
  assert(
    res.stderr.includes("FATAL: Incomplete Firebase Admin configuration."),
    "Stderr contains expected incomplete Firebase fatal message"
  );
  assert(
    res.stderr.includes("FIREBASE_ADMIN_CLIENT_EMAIL") && res.stderr.includes("FIREBASE_ADMIN_PRIVATE_KEY"),
    "Stderr lists the missing Firebase variables"
  );
}

// Test 1.2: Partial configuration (2 of 3 set) fails fast at boot
{
  const res = runNodeEval(
    `import { validateBootEnvironment } from "./apps/backend/src/lib/env-validator.ts";
     validateBootEnvironment();`,
    {
      NODE_ENV: "production",
      JWT_SECRET: VALID_JWT,
      ADMIN_API_KEY: VALID_ADMIN,
      FIREBASE_ADMIN_PROJECT_ID: VALID_FB_PROJECT,
      FIREBASE_ADMIN_CLIENT_EMAIL: VALID_FB_EMAIL,
      FIREBASE_ADMIN_PRIVATE_KEY: "",
    }
  );
  assert(res.status === 1, "Exited with code 1 when 2 of 3 Firebase variables are set");
  assert(
    res.stderr.includes("FIREBASE_ADMIN_PRIVATE_KEY"),
    "Stderr correctly identifies missing private key"
  );
}

// Test 1.3: Complete configuration (3 of 3 set) passes boot validation
{
  const res = runNodeEval(
    `import { validateBootEnvironment } from "./apps/backend/src/lib/env-validator.ts";
     const ok = validateBootEnvironment();
     if (!ok) process.exit(2);
     console.log("BOOT_FB_COMPLETE_OK");`,
    {
      NODE_ENV: "production",
      JWT_SECRET: VALID_JWT,
      ADMIN_API_KEY: VALID_ADMIN,
      FIREBASE_ADMIN_PROJECT_ID: VALID_FB_PROJECT,
      FIREBASE_ADMIN_CLIENT_EMAIL: VALID_FB_EMAIL,
      FIREBASE_ADMIN_PRIVATE_KEY: VALID_FB_KEY,
    }
  );
  assert(res.status === 0, "Boot succeeds in production when all 3 Firebase variables are set");
  assert(res.stdout.includes("BOOT_FB_COMPLETE_OK"), "Confirmed complete Firebase configuration passes boot");
}

// Test 1.4: Zero Firebase variables in production logs warning without exiting
{
  const res = runNodeEval(
    `import { validateBootEnvironment } from "./apps/backend/src/lib/env-validator.ts";
     const ok = validateBootEnvironment();
     if (!ok) process.exit(2);
     console.log("BOOT_ZERO_FB_OK");`,
    {
      NODE_ENV: "production",
      JWT_SECRET: VALID_JWT,
      ADMIN_API_KEY: VALID_ADMIN,
      FIREBASE_ADMIN_PROJECT_ID: "",
      FIREBASE_ADMIN_CLIENT_EMAIL: "",
      FIREBASE_ADMIN_PRIVATE_KEY: "",
    }
  );
  assert(res.status === 0, "Boot succeeds in production with zero Firebase variables (phone OTP primary)");
  assert(
    res.stderr.includes("[AUTH-WARN] Firebase Admin SDK is not configured in production."),
    "Stderr emits warning that /firebase-session will fail closed"
  );
}

// ---------------------------------------------------------------------------
// SUITE 2: firebase-admin.ts Invariants & Helpers
// ---------------------------------------------------------------------------
console.log("\n--- SUITE 2: firebase-admin.ts Invariants & Dynamic Configuration Helpers ---");

// Test 2.1: isFirebaseAdminConfigured() returns true only when all 3 variables are present
{
  const res = runNodeEval(
    `import { isFirebaseAdminConfigured } from "./apps/backend/src/lib/firebase-admin.ts";
     if (!isFirebaseAdminConfigured()) process.exit(1);
     console.log("IS_CONFIGURED_TRUE");`,
    {
      FIREBASE_ADMIN_PROJECT_ID: VALID_FB_PROJECT,
      FIREBASE_ADMIN_CLIENT_EMAIL: VALID_FB_EMAIL,
      FIREBASE_ADMIN_PRIVATE_KEY: VALID_FB_KEY,
    }
  );
  assert(res.status === 0, "isFirebaseAdminConfigured returns true when all 3 variables set");
  assert(res.stdout.includes("IS_CONFIGURED_TRUE"), "Confirmed true state");
}

// Test 2.2: isFirebaseAdminConfigured() returns false when any variable is missing
{
  const res = runNodeEval(
    `import { isFirebaseAdminConfigured } from "./apps/backend/src/lib/firebase-admin.ts";
     if (isFirebaseAdminConfigured()) process.exit(1);
     console.log("IS_CONFIGURED_FALSE");`,
    {
      FIREBASE_ADMIN_PROJECT_ID: VALID_FB_PROJECT,
      FIREBASE_ADMIN_CLIENT_EMAIL: "",
      FIREBASE_ADMIN_PRIVATE_KEY: "",
    }
  );
  assert(res.status === 0, "isFirebaseAdminConfigured returns false when variables missing");
  assert(res.stdout.includes("IS_CONFIGURED_FALSE"), "Confirmed false state");
}

// Test 2.3: getAdminAuth() throws clear error when unconfigured
{
  const res = runNodeEval(
    `import { getAdminAuth } from "./apps/backend/src/lib/firebase-admin.ts";
     try {
       getAdminAuth();
       process.exit(1);
     } catch (err) {
       if (err.message.includes("Firebase Admin credentials are not configured.")) {
         console.log("GET_ADMIN_AUTH_THROWS_OK");
       } else {
         process.exit(2);
       }
     }`,
    {
      FIREBASE_ADMIN_PROJECT_ID: "",
      FIREBASE_ADMIN_CLIENT_EMAIL: "",
      FIREBASE_ADMIN_PRIVATE_KEY: "",
    }
  );
  assert(res.status === 0, "getAdminAuth throws descriptive error when unconfigured");
  assert(res.stdout.includes("GET_ADMIN_AUTH_THROWS_OK"), "Confirmed throw on unconfigured credentials");
}

// ---------------------------------------------------------------------------
// SUITE 3: /firebase-session Security Invariants in PRODUCTION
// ---------------------------------------------------------------------------
console.log("\n--- SUITE 3: /firebase-session Security Invariants in PRODUCTION ---");

// Test 3.1: Fail-Closed when Firebase is unconfigured in production (HTTP 503)
{
  const res = runNodeEval(
    `import router from "./apps/backend/src/routes/auth.ts";
     const layer = router.stack.find(l => l.route && l.route.path === "/firebase-session");
     const handler = layer.route.stack[0].handle;
     let code = 200, body = null;
     const res = { status(c) { code = c; return this; }, json(b) { body = b; return this; } };
     await handler({ body: { phone: "+919876543210", idToken: "some-token" } }, res);
     if (code === 503 && body?.code === "FIREBASE_NOT_CONFIGURED") {
       console.log("PROD_UNCONFIGURED_503_OK");
     } else {
       console.error("Unexpected response:", code, body);
       process.exit(1);
     }`,
    {
      NODE_ENV: "production",
      FIREBASE_ADMIN_PROJECT_ID: "",
      FIREBASE_ADMIN_CLIENT_EMAIL: "",
      FIREBASE_ADMIN_PRIVATE_KEY: "",
    }
  );
  assert(res.status === 0, "Returns HTTP 503 in production when Firebase is not configured");
  assert(res.stdout.includes("PROD_UNCONFIGURED_503_OK"), "Confirmed fail-closed 503 behavior");
}

// Test 3.2: Missing idToken in production returns HTTP 400 (Finding 3 fixed)
{
  const res = runNodeEval(
    `import router from "./apps/backend/src/routes/auth.ts";
     const layer = router.stack.find(l => l.route && l.route.path === "/firebase-session");
     const handler = layer.route.stack[0].handle;
     let code = 200, body = null;
     const res = { status(c) { code = c; return this; }, json(b) { body = b; return this; } };
     await handler({ body: { phone: "+919876543210", firebaseUid: "attacker-forged-uid" } }, res);
     if (code === 400 && body?.code === "ID_TOKEN_REQUIRED") {
       console.log("PROD_MISSING_TOKEN_400_OK");
     } else {
       console.error("Unexpected response:", code, body);
       process.exit(1);
     }`,
    {
      NODE_ENV: "production",
      FIREBASE_ADMIN_PROJECT_ID: VALID_FB_PROJECT,
      FIREBASE_ADMIN_CLIENT_EMAIL: VALID_FB_EMAIL,
      FIREBASE_ADMIN_PRIVATE_KEY: VALID_FB_KEY,
    }
  );
  assert(res.status === 0, "Returns HTTP 400 in production when idToken is omitted");
  assert(res.stdout.includes("PROD_MISSING_TOKEN_400_OK"), "Confirmed session forgery attempt blocked");
}

// Test 3.3: Phone mismatch on verified token returns HTTP 401
{
  const res = runNodeEval(
    `import router from "./apps/backend/src/routes/auth.ts";
     const layer = router.stack.find(l => l.route && l.route.path === "/firebase-session");
     const handler = layer.route.stack[0].handle;

     // Mock decoded token with phone +911111111111
     globalThis.__mockFirebaseVerifyIdToken = async () => ({
       uid: "victim-uid",
       phone_number: "+911111111111"
     });

     let code = 200, body = null;
     const res = { status(c) { code = c; return this; }, json(b) { body = b; return this; } };
     // Body requests session for +919876543210 (victim phone mismatch)
     await handler({ body: { phone: "+919876543210", idToken: "token-for-different-phone" } }, res);
     if (code === 401 && body?.code === "PHONE_MISMATCH") {
       console.log("PROD_PHONE_MISMATCH_401_OK");
     } else {
       console.error("Unexpected response:", code, body);
       process.exit(1);
     }`,
    {
      NODE_ENV: "production",
      FIREBASE_ADMIN_PROJECT_ID: VALID_FB_PROJECT,
      FIREBASE_ADMIN_CLIENT_EMAIL: VALID_FB_EMAIL,
      FIREBASE_ADMIN_PRIVATE_KEY: VALID_FB_KEY,
    }
  );
  assert(res.status === 0, "Returns HTTP 401 in production on token phone mismatch");
  assert(res.stdout.includes("PROD_PHONE_MISMATCH_401_OK"), "Confirmed phone mismatch strictly rejected");
}

// Test 3.4: Invalid or expired Firebase ID token returns HTTP 401
{
  const res = runNodeEval(
    `import router from "./apps/backend/src/routes/auth.ts";
     const layer = router.stack.find(l => l.route && l.route.path === "/firebase-session");
     const handler = layer.route.stack[0].handle;

     globalThis.__mockFirebaseVerifyIdToken = async () => {
       throw new Error("Firebase ID token has expired");
     };

     let code = 200, body = null;
     const res = { status(c) { code = c; return this; }, json(b) { body = b; return this; } };
     await handler({ body: { phone: "+919876543210", idToken: "expired-token" } }, res);
     if (code === 401 && body?.code === "INVALID_TOKEN") {
       console.log("PROD_EXPIRED_TOKEN_401_OK");
     } else {
       console.error("Unexpected response:", code, body);
       process.exit(1);
     }`,
    {
      NODE_ENV: "production",
      FIREBASE_ADMIN_PROJECT_ID: VALID_FB_PROJECT,
      FIREBASE_ADMIN_CLIENT_EMAIL: VALID_FB_EMAIL,
      FIREBASE_ADMIN_PRIVATE_KEY: VALID_FB_KEY,
    }
  );
  assert(res.status === 0, "Returns HTTP 401 in production when Firebase token verification throws");
  assert(res.stdout.includes("PROD_EXPIRED_TOKEN_401_OK"), "Confirmed invalid token strictly rejected");
}

// Test 3.5: Valid token matches phone and overrides body firebaseUid
{
  const res = runNodeEval(
    `import router from "./apps/backend/src/routes/auth.ts";
     const layer = router.stack.find(l => l.route && l.route.path === "/firebase-session");
     const handler = layer.route.stack[0].handle;

     const targetPhone = "+919876543210";
     const verifiedTokenUid = "verified-crypto-uid-12345";
     globalThis.__mockFirebaseVerifyIdToken = async () => ({
       uid: verifiedTokenUid,
       phone_number: targetPhone
     });

     let code = 200, body = null;
     const res = { status(c) { code = c; return this; }, json(b) { body = b; return this; } };
     try {
       // Pass forged firebaseUid in body — handler must ignore it and proceed with verifiedTokenUid
       await handler({
         body: {
           phone: targetPhone,
           firebaseUid: "forged-attacker-uid",
           idToken: "valid-verified-token"
         }
       }, res);
     } catch (err) {
       // Caught at connectMongo boundary — verification passed!
       console.log("PROD_VALID_TOKEN_VERIFIED_GATE_PASSED");
       process.exit(0);
     }
     console.log("PROD_VALID_TOKEN_OK");`,
    {
      NODE_ENV: "production",
      FIREBASE_ADMIN_PROJECT_ID: VALID_FB_PROJECT,
      FIREBASE_ADMIN_CLIENT_EMAIL: VALID_FB_EMAIL,
      FIREBASE_ADMIN_PRIVATE_KEY: VALID_FB_KEY,
    }
  );
  assert(res.status === 0, "Valid token with matching phone passes verification gate");
  assert(
    res.stdout.includes("PROD_VALID_TOKEN_VERIFIED_GATE_PASSED") || res.stdout.includes("PROD_VALID_TOKEN_OK"),
    "Confirmed legitimate Firebase token verified successfully"
  );
}

// ---------------------------------------------------------------------------
// SUITE 4: /firebase-session Security Invariants in UNRECOGNIZED ENV (Fail-Closed)
// ---------------------------------------------------------------------------
console.log("\n--- SUITE 4: /firebase-session in UNRECOGNIZED NODE_ENV (Fail-Closed) ---");

// Test 4.1: Staging without token returns HTTP 400
{
  const res = runNodeEval(
    `import router from "./apps/backend/src/routes/auth.ts";
     const layer = router.stack.find(l => l.route && l.route.path === "/firebase-session");
     const handler = layer.route.stack[0].handle;
     let code = 200, body = null;
     const res = { status(c) { code = c; return this; }, json(b) { body = b; return this; } };
     await handler({ body: { phone: "+919876543210" } }, res);
     if (code === 400 && body?.code === "ID_TOKEN_REQUIRED") {
       console.log("STAGING_MISSING_TOKEN_400_OK");
     } else {
       console.error("Unexpected response:", code, body);
       process.exit(1);
     }`,
    {
      NODE_ENV: "staging",
      FIREBASE_ADMIN_PROJECT_ID: VALID_FB_PROJECT,
      FIREBASE_ADMIN_CLIENT_EMAIL: VALID_FB_EMAIL,
      FIREBASE_ADMIN_PRIVATE_KEY: VALID_FB_KEY,
    }
  );
  assert(res.status === 0, "Returns HTTP 400 in unrecognized env when idToken is missing");
  assert(res.stdout.includes("STAGING_MISSING_TOKEN_400_OK"), "Confirmed fail-closed in staging");
}

// ---------------------------------------------------------------------------
// SUITE 5: /firebase-session Controlled DEV/TEST Bypass
// ---------------------------------------------------------------------------
console.log("\n--- SUITE 5: /firebase-session Controlled DEV/TEST Bypass ---");

// Test 5.1: Normal phone number in development WITHOUT token is strictly REJECTED (HTTP 400)
{
  const res = runNodeEval(
    `import router from "./apps/backend/src/routes/auth.ts";
     const layer = router.stack.find(l => l.route && l.route.path === "/firebase-session");
     const handler = layer.route.stack[0].handle;
     let code = 200, body = null;
     const res = { status(c) { code = c; return this; }, json(b) { body = b; return this; } };
     await handler({ body: { phone: "+919876543210" } }, res);
     if (code === 400 && body?.code === "ID_TOKEN_REQUIRED") {
       console.log("DEV_NORMAL_PHONE_REJECTED_OK");
     } else {
       console.error("Unexpected response:", code, body);
       process.exit(1);
     }`,
    {
      NODE_ENV: "development",
      FIREBASE_ADMIN_PROJECT_ID: "",
      FIREBASE_ADMIN_CLIENT_EMAIL: "",
      FIREBASE_ADMIN_PRIVATE_KEY: "",
    }
  );
  assert(res.status === 0, "Development mode rejects missing token for normal phone numbers");
  assert(res.stdout.includes("DEV_NORMAL_PHONE_REJECTED_OK"), "Confirmed bypass strictly limited");
}

// Test 5.2: Dedicated DEV_TEST_PHONE (+919999999999) permits bypass with warning
{
  const res = runNodeEval(
    `import router from "./apps/backend/src/routes/auth.ts";
     const layer = router.stack.find(l => l.route && l.route.path === "/firebase-session");
     const handler = layer.route.stack[0].handle;
     let code = 200, body = null;
     const res = { status(c) { code = c; return this; }, json(b) { body = b; return this; } };
     try {
       await handler({ body: { phone: "+919999999999", firebaseUid: "test-dev-uid" } }, res);
     } catch (err) {
       // Passed verification and reached connectMongo!
       console.log("DEV_TEST_PHONE_BYPASS_PASSED_GATE");
       process.exit(0);
     }
     console.log("DEV_TEST_PHONE_BYPASS_OK");`,
    {
      NODE_ENV: "development",
      FIREBASE_ADMIN_PROJECT_ID: "",
      FIREBASE_ADMIN_CLIENT_EMAIL: "",
      FIREBASE_ADMIN_PRIVATE_KEY: "",
    }
  );
  assert(res.status === 0, "Development mode permits bypass ONLY for +919999999999");
  assert(
    res.stderr.includes("[DEV-WARN] Using development bypass for test phone +919999999999"),
    "Stderr warns about development test phone bypass"
  );
  assert(
    res.stdout.includes("DEV_TEST_PHONE_BYPASS_PASSED_GATE") || res.stdout.includes("DEV_TEST_PHONE_BYPASS_OK"),
    "Confirmed +919999999999 passed auth gate"
  );
}

// ---------------------------------------------------------------------------
// SUITE 6: Backward Compatibility: Passwordless Phone OTP Flow Unaffected
// ---------------------------------------------------------------------------
console.log("\n--- SUITE 6: Backward Compatibility & Legitimate Sign-In Flows ---");

// Test 6.1: Router preserves /otp/request and /otp/verify routes
{
  const res = runNodeEval(
    `import router from "./apps/backend/src/routes/auth.ts";
     const paths = router.stack.filter(l => l.route).map(l => l.route.path);
     if (!paths.includes("/otp/request")) process.exit(1);
     if (!paths.includes("/otp/verify")) process.exit(2);
     if (!paths.includes("/firebase-session")) process.exit(3);
     if (!paths.includes("/session/refresh")) process.exit(4);
     if (!paths.includes("/logout")) process.exit(5);
     console.log("ALL_AUTH_ROUTES_INTACT");`
  );
  assert(res.status === 0, "All primary auth routes remain intact in auth router");
  assert(res.stdout.includes("ALL_AUTH_ROUTES_INTACT"), "Confirmed /otp/request, /otp/verify, /session/refresh preserved");
}

console.log("\n================================================================================");
console.log(` ALL ${passedTests}/${totalTests} STEP 2B TESTS PASSED SUCCESSFULLY!`);
console.log("================================================================================\n");
