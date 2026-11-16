import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const repoRoot = resolve(".");
const tsResolver = resolve(repoRoot, ".zoassist-orchestration/ts-resolver.mjs");

console.log("================================================================================");
console.log(" ZOASSIST — STEP 2A VERIFICATION SUITE: ADMIN API-KEY HARDENING");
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
    ["--experimental-strip-types", "--loader", tsResolver, "-e", code],
    {
      cwd: repoRoot,
      env: mergedEnv,
      encoding: "utf-8",
    }
  );
}

const VALID_JWT = "valid-jwt-secret-with-at-least-32-chars-long-123456";
const VALID_ADMIN = "valid-admin-api-key-with-at-least-32-chars-long-abcdef";

// ---------------------------------------------------------------------------
// SUITE 1: Boot Environment Validation for ADMIN_API_KEY
// ---------------------------------------------------------------------------
console.log("--- SUITE 1: Boot Environment Validation for ADMIN_API_KEY ---");

// Test 1.1: Production fails if ADMIN_API_KEY is missing
{
  const res = runNodeEval(
    `import { validateBootEnvironment } from "./apps/backend/src/lib/env-validator.ts";
     validateBootEnvironment();`,
    { NODE_ENV: "production", JWT_SECRET: VALID_JWT, ADMIN_API_KEY: "" }
  );
  assert(res.status === 1, "Exited with code 1 in production when ADMIN_API_KEY is missing");
  assert(
    res.stderr.includes("FATAL: ADMIN_API_KEY environment variable is missing or shorter than 32 characters in production."),
    "Stderr contains expected fatal error message"
  );
}

// Test 1.2: Production fails if ADMIN_API_KEY is < 32 chars and does NOT leak key
{
  const shortKey = "short-admin-key-12345";
  const res = runNodeEval(
    `import { validateBootEnvironment } from "./apps/backend/src/lib/env-validator.ts";
     validateBootEnvironment();`,
    { NODE_ENV: "production", JWT_SECRET: VALID_JWT, ADMIN_API_KEY: shortKey }
  );
  assert(res.status === 1, "Exited with code 1 in production when ADMIN_API_KEY is < 32 characters");
  assert(
    res.stderr.includes("FATAL: ADMIN_API_KEY environment variable is missing or shorter than 32 characters in production."),
    "Stderr contains expected fatal error message"
  );
  assert(
    !res.stderr.includes(shortKey) && !res.stdout.includes(shortKey),
    "Short admin key was NOT leaked to stdout or stderr"
  );
}

// Test 1.3: Production succeeds when both JWT_SECRET and ADMIN_API_KEY >= 32 chars
{
  const res = runNodeEval(
    `import { validateBootEnvironment } from "./apps/backend/src/lib/env-validator.ts";
     const ok = validateBootEnvironment();
     if (!ok) process.exit(2);`,
    { NODE_ENV: "production", JWT_SECRET: VALID_JWT, ADMIN_API_KEY: VALID_ADMIN }
  );
  assert(res.status === 0, "Exited with code 0 in production when valid ADMIN_API_KEY provided");
  assert(!res.stderr.includes("FATAL"), "No fatal error in stderr");
}

// Test 1.4: Unrecognized environment fails if ADMIN_API_KEY is missing
{
  const res = runNodeEval(
    `import { validateBootEnvironment } from "./apps/backend/src/lib/env-validator.ts";
     validateBootEnvironment();`,
    { NODE_ENV: "staging", JWT_SECRET: VALID_JWT, ADMIN_API_KEY: "" }
  );
  assert(res.status === 1, "Exited with code 1 in staging when ADMIN_API_KEY is missing");
  assert(
    res.stderr.includes('FATAL: Unrecognized NODE_ENV "staging" requires an explicit ADMIN_API_KEY of at least 32 characters.'),
    "Stderr contains expected staging fatal error message"
  );
}

// Test 1.5: Development environment emits warning and permits dev fallback
{
  const res = runNodeEval(
    `import { validateBootEnvironment } from "./apps/backend/src/lib/env-validator.ts";
     validateBootEnvironment();`,
    { NODE_ENV: "development", JWT_SECRET: VALID_JWT, ADMIN_API_KEY: "" }
  );
  assert(res.status === 0, "Exited with code 0 in development when ADMIN_API_KEY is unset");
  assert(
    res.stderr.includes("[DEV-WARN] ADMIN_API_KEY is not configured or is under 32 characters."),
    "Stderr contains [DEV-WARN] for ADMIN_API_KEY"
  );
}

// ---------------------------------------------------------------------------
// SUITE 2: verifyAdminApiKey() Security & Timing-Safe Verification
// ---------------------------------------------------------------------------
console.log("\n--- SUITE 2: verifyAdminApiKey() Security & Timing-Safe Verification ---");

// Test 2.1: Production with unset ADMIN_API_KEY fails closed
{
  const res = runNodeEval(
    `import { verifyAdminApiKey, DEV_ADMIN_API_KEY_FALLBACK } from "./apps/backend/src/routes/admin.ts";
     // In production without ADMIN_API_KEY, everything must be rejected
     if (verifyAdminApiKey("zoassist-admin-secret")) process.exit(1);
     if (verifyAdminApiKey(DEV_ADMIN_API_KEY_FALLBACK)) process.exit(2);
     if (verifyAdminApiKey("any-random-key-attempt")) process.exit(3);
     console.log("PROD_UNSET_FAIL_CLOSED_OK");`,
    { NODE_ENV: "production", ADMIN_API_KEY: "" }
  );
  assert(res.status === 0, "verifyAdminApiKey fails closed in production when key is unset");
  assert(res.stdout.includes("PROD_UNSET_FAIL_CLOSED_OK"), "Confirmed all keys rejected in unconfigured production");
}

// Test 2.2: Production with ZOASSIST_TEST_MODE=true still fails closed (Production precedence)
{
  const res = runNodeEval(
    `import { verifyAdminApiKey, DEV_ADMIN_API_KEY_FALLBACK } from "./apps/backend/src/routes/admin.ts";
     if (verifyAdminApiKey("zoassist-admin-secret")) process.exit(1);
     if (verifyAdminApiKey(DEV_ADMIN_API_KEY_FALLBACK)) process.exit(2);
     console.log("PROD_PRECEDENCE_OK");`,
    { NODE_ENV: "production", ZOASSIST_TEST_MODE: "true", ADMIN_API_KEY: "" }
  );
  assert(res.status === 0, "ZOASSIST_TEST_MODE cannot bypass missing ADMIN_API_KEY in production");
  assert(res.stdout.includes("PROD_PRECEDENCE_OK"), "Confirmed production takes precedence over test mode");
}

// Test 2.3: Production with valid key accepts exact key, rejects old default, rejects wrong key
{
  const res = runNodeEval(
    `import { verifyAdminApiKey } from "./apps/backend/src/routes/admin.ts";
     const key = "${VALID_ADMIN}";
     if (!verifyAdminApiKey(key)) process.exit(1); // Exact match must succeed
     if (verifyAdminApiKey("zoassist-admin-secret")) process.exit(2); // Old default must fail
     if (verifyAdminApiKey(key + "x")) process.exit(3); // Different length must fail
     if (verifyAdminApiKey(key.slice(0, -1) + "z")) process.exit(4); // Same length, 1 diff char must fail
     console.log("PROD_KEY_VERIFICATION_OK");`,
    { NODE_ENV: "production", ADMIN_API_KEY: VALID_ADMIN }
  );
  assert(res.status === 0, "verifyAdminApiKey accepts only exact key in production");
  assert(res.stdout.includes("PROD_KEY_VERIFICATION_OK"), "Verified exact match, old default rejected, mismatch rejected");
}

// Test 2.4: Development environment with unset key accepts DEV_ADMIN_API_KEY_FALLBACK, rejects old default
{
  const res = runNodeEval(
    `import { verifyAdminApiKey, DEV_ADMIN_API_KEY_FALLBACK } from "./apps/backend/src/routes/admin.ts";
     if (!verifyAdminApiKey(DEV_ADMIN_API_KEY_FALLBACK)) process.exit(1); // Dev fallback must work
     if (verifyAdminApiKey("zoassist-admin-secret")) process.exit(2); // Old insecure default must be dead
     console.log("DEV_FALLBACK_OK");`,
    { NODE_ENV: "development", ADMIN_API_KEY: "" }
  );
  assert(res.status === 0, "Development environment uses DEV_ADMIN_API_KEY_FALLBACK and rejects old secret");
  assert(res.stdout.includes("DEV_FALLBACK_OK"), "Confirmed dev fallback operational and old secret eliminated");
}

// Test 2.5: Unrecognized environment (staging) without key fails closed
{
  const res = runNodeEval(
    `import { verifyAdminApiKey, DEV_ADMIN_API_KEY_FALLBACK } from "./apps/backend/src/routes/admin.ts";
     if (verifyAdminApiKey(DEV_ADMIN_API_KEY_FALLBACK)) process.exit(1);
     if (verifyAdminApiKey("zoassist-admin-secret")) process.exit(2);
     console.log("STAGING_FAIL_CLOSED_OK");`,
    { NODE_ENV: "staging", ADMIN_API_KEY: "" }
  );
  assert(res.status === 0, "Unrecognized environment fails closed without ADMIN_API_KEY");
  assert(res.stdout.includes("STAGING_FAIL_CLOSED_OK"), "Confirmed staging cannot activate dev fallback");
}

// Test 2.6: Defensive typing (undefined, non-string, array)
{
  const res = runNodeEval(
    `import { verifyAdminApiKey } from "./apps/backend/src/routes/admin.ts";
     if (verifyAdminApiKey(undefined)) process.exit(1);
     if (verifyAdminApiKey("")) process.exit(2);
     if (verifyAdminApiKey(["key1", "key2"])) process.exit(3);
     if (verifyAdminApiKey(12345)) process.exit(4);
     console.log("TYPE_SAFETY_OK");`,
    { NODE_ENV: "production", ADMIN_API_KEY: VALID_ADMIN }
  );
  assert(res.status === 0, "verifyAdminApiKey handles undefined and non-string inputs safely");
  assert(res.stdout.includes("TYPE_SAFETY_OK"), "Confirmed type guard safety");
}

// ---------------------------------------------------------------------------
// SUITE 3: Config & Documentation Integrity
// ---------------------------------------------------------------------------
console.log("\n--- SUITE 3: Config & Documentation Integrity ---");

// Test 3.1: vitest.config.ts includes ADMIN_API_KEY >= 32 chars
{
  const vitestConfig = readFileSync(resolve(repoRoot, "apps/backend/vitest.config.ts"), "utf-8");
  assert(
    vitestConfig.includes('ADMIN_API_KEY: "test-admin-api-key-minimum-32-characters-configured-for-vitest"'),
    "vitest.config.ts contains ADMIN_API_KEY >= 32 chars"
  );
}

// Test 3.2: .env.example documents ADMIN_API_KEY
{
  const envExample = readFileSync(resolve(repoRoot, "apps/backend/.env.example"), "utf-8");
  assert(envExample.includes("ADMIN_API_KEY="), ".env.example contains ADMIN_API_KEY=");
  assert(envExample.includes("min 32 chars"), ".env.example documents minimum 32 character requirement for ADMIN_API_KEY");
}

console.log("\n================================================================================");
console.log(` ALL ${passedTests}/${totalTests} TESTS PASSED SUCCESSFULLY!`);
console.log("================================================================================\n");
