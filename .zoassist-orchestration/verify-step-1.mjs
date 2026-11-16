import { execSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const repoRoot = resolve(".");
const tsResolver = resolve(repoRoot, ".zoassist-orchestration/ts-resolver.mjs");

console.log("===============================================================");
console.log(" ZOASSIST — STEP 1 VERIFICATION SUITE");
console.log(" Running native subprocess verification with Node v" + process.version);
console.log("===============================================================\n");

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
    ["--experimental-strip-types", "--loader", tsResolver, "-e", code],
    {
      cwd: repoRoot,
      env: mergedEnv,
      encoding: "utf-8",
    }
  );
}

// ---------------------------------------------------------------------------
// TEST 1: Fail-fast in Production with missing JWT_SECRET
// ---------------------------------------------------------------------------
console.log("--- TEST 1: Fail-fast in Production with missing JWT_SECRET ---");
{
  const res = runNodeEval(
    `import { validateBootEnvironment } from "./apps/backend/src/lib/env-validator.ts";
     validateBootEnvironment();`,
    { NODE_ENV: "production", JWT_SECRET: "" }
  );
  assert(res.status === 1, "Exited with code 1 in production when JWT_SECRET is missing");
  assert(
    res.stderr.includes("FATAL: JWT_SECRET environment variable is missing or shorter than 32 characters in production."),
    "Stderr contains expected fatal error message"
  );
}

// ---------------------------------------------------------------------------
// TEST 2: Fail-fast in Production with short JWT_SECRET (<32 chars) + No Leak
// ---------------------------------------------------------------------------
console.log("\n--- TEST 2: Fail-fast in Production with short JWT_SECRET (< 32 chars) ---");
{
  const shortSecret = "super-secret-short";
  const res = runNodeEval(
    `import { validateBootEnvironment } from "./apps/backend/src/lib/env-validator.ts";
     validateBootEnvironment();`,
    { NODE_ENV: "production", JWT_SECRET: shortSecret }
  );
  assert(res.status === 1, "Exited with code 1 in production when JWT_SECRET is < 32 characters");
  assert(
    res.stderr.includes("FATAL: JWT_SECRET environment variable is missing or shorter than 32 characters in production."),
    "Stderr contains expected fatal error message"
  );
  assert(
    !res.stderr.includes(shortSecret) && !res.stdout.includes(shortSecret),
    "Short secret value was NOT leaked to stdout or stderr"
  );
}

// ---------------------------------------------------------------------------
// TEST 3: Success in Production with valid JWT_SECRET (>= 32 chars)
// ---------------------------------------------------------------------------
console.log("\n--- TEST 3: Success in Production with valid JWT_SECRET (>= 32 chars) ---");
{
  const validSecret = "production-secret-with-at-least-32-chars-long-123456";
  const res = runNodeEval(
    `import { validateBootEnvironment } from "./apps/backend/src/lib/env-validator.ts";
     const ok = validateBootEnvironment();
     if (!ok) process.exit(2);`,
    { NODE_ENV: "production", JWT_SECRET: validSecret, ADMIN_API_KEY: "admin-secret-with-at-least-32-chars-long-123456" }
  );
  assert(res.status === 0, "Exited with code 0 in production when valid JWT_SECRET provided");
  assert(!res.stderr.includes("FATAL"), "No fatal error in stderr");
}

// ---------------------------------------------------------------------------
// TEST 4: Warning and Fallback in Development with unset JWT_SECRET
// ---------------------------------------------------------------------------
console.log("\n--- TEST 4: Warning and Fallback in Development with unset JWT_SECRET ---");
{
  const res = runNodeEval(
    `import { validateBootEnvironment } from "./apps/backend/src/lib/env-validator.ts";
     import { getJwtSecret, DEV_FALLBACK_SECRET } from "./apps/backend/src/lib/jwt-session.ts";
     validateBootEnvironment();
     const secret = getJwtSecret();
     if (secret !== DEV_FALLBACK_SECRET) process.exit(2);`,
    { NODE_ENV: "development", JWT_SECRET: "" }
  );
  assert(res.status === 0, "Exited with code 0 in development without JWT_SECRET");
  assert(
    res.stderr.includes("[DEV-WARN] JWT_SECRET is not configured or is under 32 characters."),
    "Stderr contains [DEV-WARN] message"
  );
  assert(
    res.stderr.includes("Using insecure development fallback secret. DO NOT USE IN PRODUCTION."),
    "Stderr explicitly warns not to use in production"
  );
}

// ---------------------------------------------------------------------------
// TEST 5: Fail-fast in Unrecognized Environment (e.g. staging) with missing JWT_SECRET
// ---------------------------------------------------------------------------
console.log("\n--- TEST 5: Fail-fast in Unrecognized Environment with missing JWT_SECRET ---");
{
  const res = runNodeEval(
    `import { validateBootEnvironment } from "./apps/backend/src/lib/env-validator.ts";
     validateBootEnvironment();`,
    { NODE_ENV: "staging", JWT_SECRET: "" }
  );
  assert(res.status === 1, "Exited with code 1 in unrecognized environment when JWT_SECRET is missing");
  assert(
    res.stderr.includes('FATAL: Unrecognized NODE_ENV "staging" requires an explicit JWT_SECRET of at least 32 characters.'),
    "Stderr contains unrecognized NODE_ENV error message"
  );
}

// ---------------------------------------------------------------------------
// TEST 6: Success in Unrecognized Environment with valid JWT_SECRET (>= 32 chars)
// ---------------------------------------------------------------------------
console.log("\n--- TEST 6: Success in Unrecognized Environment with valid JWT_SECRET ---");
{
  const validSecret = "staging-secret-with-at-least-32-chars-long-123456";
  const res = runNodeEval(
    `import { validateBootEnvironment } from "./apps/backend/src/lib/env-validator.ts";
     import { getJwtSecret } from "./apps/backend/src/lib/jwt-session.ts";
     const ok = validateBootEnvironment();
     if (!ok || getJwtSecret() !== "${validSecret}") process.exit(2);`,
    { NODE_ENV: "staging", JWT_SECRET: validSecret, ADMIN_API_KEY: "staging-admin-secret-at-least-32-chars-long-123456" }
  );
  assert(res.status === 0, "Exited with code 0 in unrecognized environment when valid JWT_SECRET provided");
}

// ---------------------------------------------------------------------------
// TEST 7: Direct Session Token Signing and Cryptographic Verification (Roundtrip)
// ---------------------------------------------------------------------------
console.log("\n--- TEST 7: Direct Session Token Signing and Verification ---");
{
  const res = runNodeEval(
    `import { signSessionToken, verifySessionToken } from "./apps/backend/src/lib/jwt-session.ts";
     const payload = {
       uid: "usr_test123",
       phone: "+919876543210",
       role: "CUSTOMER",
       displayName: "Test Customer"
     };
     const token = signSessionToken(payload, 3600);
     const verified = verifySessionToken(token);
     if (!verified) process.exit(1);
     if (verified.uid !== payload.uid || verified.phone !== payload.phone || verified.role !== payload.role) {
       process.exit(2);
     }
     console.log("ROUNDTRIP_OK");`,
    { NODE_ENV: "development", JWT_SECRET: "test-secret-with-at-least-32-characters-roundtrip" }
  );
  assert(res.status === 0, "Sign and verify roundtrip succeeded");
  assert(res.stdout.includes("ROUNDTRIP_OK"), "Verified payload data matches original");
}

// ---------------------------------------------------------------------------
// TEST 8: Tampered Token Rejection
// ---------------------------------------------------------------------------
console.log("\n--- TEST 8: Tampered Token Rejection ---");
{
  const res = runNodeEval(
    `import { signSessionToken, verifySessionToken } from "./apps/backend/src/lib/jwt-session.ts";
     const token = signSessionToken({ uid: "usr_original", phone: "+919876543210", role: "CUSTOMER" }, 3600);
     const parts = token.split(".");
     // Tamper with payload (middle part)
     const tamperedPayload = Buffer.from(JSON.stringify({ uid: "usr_attacker", role: "ADMIN" })).toString("base64url");
     const tamperedToken = parts[0] + "." + tamperedPayload + "." + parts[2];
     const verified = verifySessionToken(tamperedToken);
     if (verified !== null) process.exit(1);
     console.log("TAMPER_REJECTED");`,
    { NODE_ENV: "development", JWT_SECRET: "test-secret-with-at-least-32-characters-tamper" }
  );
  assert(res.status === 0, "Tampered payload rejected");
  assert(res.stdout.includes("TAMPER_REJECTED"), "verifySessionToken returned null on tampered payload");
}

// ---------------------------------------------------------------------------
// TEST 9: Invalid Signature Rejection
// ---------------------------------------------------------------------------
console.log("\n--- TEST 9: Invalid Signature Rejection ---");
{
  const res = runNodeEval(
    `import { signSessionToken, verifySessionToken } from "./apps/backend/src/lib/jwt-session.ts";
     const token = signSessionToken({ uid: "usr_original", phone: "+919876543210", role: "CUSTOMER" }, 3600);
     const parts = token.split(".");
     const badSignatureToken = parts[0] + "." + parts[1] + ".invalidSignatureBase64Url";
     const verified = verifySessionToken(badSignatureToken);
     if (verified !== null) process.exit(1);
     console.log("SIG_REJECTED");`,
    { NODE_ENV: "development", JWT_SECRET: "test-secret-with-at-least-32-characters-sig" }
  );
  assert(res.status === 0, "Invalid signature rejected");
  assert(res.stdout.includes("SIG_REJECTED"), "verifySessionToken returned null on invalid signature");
}

// ---------------------------------------------------------------------------
// TEST 10: Expired Token Rejection
// ---------------------------------------------------------------------------
console.log("\n--- TEST 10: Expired Token Rejection ---");
{
  const res = runNodeEval(
    `import { signSessionToken, verifySessionToken } from "./apps/backend/src/lib/jwt-session.ts";
     const expiredToken = signSessionToken({ uid: "usr_expired", phone: "+919876543210", role: "CUSTOMER" }, -60);
     const verified = verifySessionToken(expiredToken);
     if (verified !== null) process.exit(1);
     console.log("EXPIRY_REJECTED");`,
    { NODE_ENV: "development", JWT_SECRET: "test-secret-with-at-least-32-characters-exp" }
  );
  assert(res.status === 0, "Expired token rejected");
  assert(res.stdout.includes("EXPIRY_REJECTED"), "verifySessionToken returned null on expired token");
}

// ---------------------------------------------------------------------------
// TEST 11: Production Throws in signSessionToken() and Returns Null in verifySessionToken()
// ---------------------------------------------------------------------------
console.log("\n--- TEST 11: Production Invariants in sign/verify without JWT_SECRET ---");
{
  const res = runNodeEval(
    `import { signSessionToken, verifySessionToken } from "./apps/backend/src/lib/jwt-session.ts";
     let signThrew = false;
     try {
       signSessionToken({ uid: "usr_fail", phone: "+919876543210", role: "CUSTOMER" });
     } catch (err) {
       signThrew = true;
     }
     if (!signThrew) process.exit(1);
     
     // verifySessionToken should catch error and return null safely
     const resNull = verifySessionToken("some.fake.token");
     if (resNull !== null) process.exit(2);
     console.log("PROD_INVARIANTS_OK");`,
    { NODE_ENV: "production", JWT_SECRET: "" }
  );
  assert(res.status === 0, "Production invariant enforced in jwt-session.ts");
  assert(res.stdout.includes("PROD_INVARIANTS_OK"), "signSessionToken throws and verifySessionToken returns null in production without secret");
}

// ---------------------------------------------------------------------------
// TEST 12: Startup Sequence and Import Order in index.ts
// ---------------------------------------------------------------------------
console.log("\n--- TEST 12: Startup Sequence in apps/backend/src/index.ts ---");
{
  const indexContent = readFileSync(resolve(repoRoot, "apps/backend/src/index.ts"), "utf-8");
  const lines = indexContent.split("\n");
  
  const dotenvLine = lines.findIndex((l) => l.includes('import "dotenv/config";'));
  const validatorImportLine = lines.findIndex((l) => l.includes('import { validateBootEnvironment }'));
  const validatorCallLine = lines.findIndex((l) => l.includes("validateBootEnvironment();"));
  const createAppLine = lines.findIndex((l) => l.includes("const app = createApp();"));

  assert(dotenvLine === 0, 'dotenv/config is imported on line 1');
  assert(validatorImportLine === 1, 'validateBootEnvironment is imported on line 2');
  assert(validatorCallLine !== -1, 'validateBootEnvironment() is explicitly called');
  assert(validatorCallLine < createAppLine, 'validateBootEnvironment() is called BEFORE createApp()');
}

// ---------------------------------------------------------------------------
// TEST 13: vitest.config.ts and .env.example verification
// ---------------------------------------------------------------------------
console.log("\n--- TEST 13: vitest.config.ts and .env.example Verification ---");
{
  const vitestConfig = readFileSync(resolve(repoRoot, "apps/backend/vitest.config.ts"), "utf-8");
  assert(vitestConfig.includes('JWT_SECRET: "test-jwt-secret-minimum-32-characters-configured-for-vitest"'), 'vitest.config.ts defines JWT_SECRET >= 32 chars');

  const envExample = readFileSync(resolve(repoRoot, "apps/backend/.env.example"), "utf-8");
  assert(envExample.includes("JWT_SECRET="), '.env.example includes JWT_SECRET template');
  assert(envExample.includes("min 32 chars"), '.env.example documents minimum 32 character requirement');
}

console.log("\n===============================================================");
console.log(` ALL ${passedTests}/${totalTests} TESTS PASSED SUCCESSFULLY!`);
console.log("===============================================================\n");
