import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const repoRoot = resolve(".");
const tsResolver = resolve(repoRoot, ".zoassist-orchestration/ts-resolver.mjs");

console.log("================================================================================");
console.log(" ZOASSIST — PRODUCTION TEST-MODE BYPASS & PRECEDENCE PROOF SUITE");
console.log("================================================================================\n");

function runSubprocess(script, env = {}) {
  const mergedEnv = { ...process.env, ...env };
  // Purge unwanted environment variables from host environment for clean tests
  delete mergedEnv.JWT_SECRET;
  if (env.JWT_SECRET !== undefined) {
    mergedEnv.JWT_SECRET = env.JWT_SECRET;
  }
  return spawnSync(
    process.execPath,
    ["--experimental-strip-types", "--loader", tsResolver, "-e", script],
    {
      cwd: repoRoot,
      env: mergedEnv,
      encoding: "utf-8",
    }
  );
}

const cases = [
  {
    name: "Case 1: NODE_ENV=production with no JWT_SECRET",
    env: { NODE_ENV: "production", JWT_SECRET: "", ZOASSIST_TEST_MODE: "" },
    evalCode: `
      import { validateBootEnvironment } from "./apps/backend/src/lib/env-validator.ts";
      validateBootEnvironment();
    `,
    expectExit: 1,
    expectFatal: "FATAL: JWT_SECRET environment variable is missing or shorter than 32 characters in production."
  },
  {
    name: "Case 2: NODE_ENV=production with short JWT_SECRET",
    env: { NODE_ENV: "production", JWT_SECRET: "short-key-123", ZOASSIST_TEST_MODE: "" },
    evalCode: `
      import { validateBootEnvironment } from "./apps/backend/src/lib/env-validator.ts";
      validateBootEnvironment();
    `,
    expectExit: 1,
    expectFatal: "FATAL: JWT_SECRET environment variable is missing or shorter than 32 characters in production."
  },
  {
    name: "Case 3: NODE_ENV=production with ZOASSIST_TEST_MODE=true and no JWT_SECRET",
    env: { NODE_ENV: "production", JWT_SECRET: "", ZOASSIST_TEST_MODE: "true" },
    evalCode: `
      import { validateBootEnvironment } from "./apps/backend/src/lib/env-validator.ts";
      validateBootEnvironment();
    `,
    expectExit: 1,
    expectFatal: "FATAL: JWT_SECRET environment variable is missing or shorter than 32 characters in production."
  },
  {
    name: "Case 4: NODE_ENV=production with ZOASSIST_TEST_MODE=true and short JWT_SECRET",
    env: { NODE_ENV: "production", JWT_SECRET: "short-key-123", ZOASSIST_TEST_MODE: "true" },
    evalCode: `
      import { validateBootEnvironment } from "./apps/backend/src/lib/env-validator.ts";
      validateBootEnvironment();
    `,
    expectExit: 1,
    expectFatal: "FATAL: JWT_SECRET environment variable is missing or shorter than 32 characters in production."
  },
  {
    name: "Case 5 (jwt-session): NODE_ENV=production with ZOASSIST_TEST_MODE=true and no JWT_SECRET throws in getJwtSecret()",
    env: { NODE_ENV: "production", JWT_SECRET: "", ZOASSIST_TEST_MODE: "true" },
    evalCode: `
      import { getJwtSecret } from "./apps/backend/src/lib/jwt-session.ts";
      try {
        getJwtSecret();
        process.exit(0); // Should not reach here
      } catch (err) {
        console.error(err.message);
        process.exit(1); // Expected throw
      }
    `,
    expectExit: 1,
    expectFatal: "FATAL: JWT_SECRET is missing or shorter than 32 characters in production."
  },
  {
    name: "Case 6: Explicit dev environment (NODE_ENV=development) without JWT_SECRET activates fallback",
    env: { NODE_ENV: "development", JWT_SECRET: "", ZOASSIST_TEST_MODE: "" },
    evalCode: `
      import { validateBootEnvironment } from "./apps/backend/src/lib/env-validator.ts";
      import { getJwtSecret, DEV_FALLBACK_SECRET } from "./apps/backend/src/lib/jwt-session.ts";
      validateBootEnvironment();
      const secret = getJwtSecret();
      if (secret === DEV_FALLBACK_SECRET) {
        console.log("DEV_FALLBACK_ACTIVE");
        process.exit(0);
      } else {
        process.exit(2);
      }
    `,
    expectExit: 0,
    expectOutput: "DEV_FALLBACK_ACTIVE"
  },
  {
    name: "Case 7: Explicit test environment (NODE_ENV=test) without JWT_SECRET activates fallback",
    env: { NODE_ENV: "test", JWT_SECRET: "", ZOASSIST_TEST_MODE: "" },
    evalCode: `
      import { validateBootEnvironment } from "./apps/backend/src/lib/env-validator.ts";
      import { getJwtSecret, DEV_FALLBACK_SECRET } from "./apps/backend/src/lib/jwt-session.ts";
      validateBootEnvironment();
      const secret = getJwtSecret();
      if (secret === DEV_FALLBACK_SECRET) {
        console.log("TEST_FALLBACK_ACTIVE");
        process.exit(0);
      } else {
        process.exit(2);
      }
    `,
    expectExit: 0,
    expectOutput: "TEST_FALLBACK_ACTIVE"
  },
  {
    name: "Case 8: Unrecognized environment (NODE_ENV=staging) without JWT_SECRET CANNOT activate fallback (fails)",
    env: { NODE_ENV: "staging", JWT_SECRET: "", ZOASSIST_TEST_MODE: "" },
    evalCode: `
      import { validateBootEnvironment } from "./apps/backend/src/lib/env-validator.ts";
      validateBootEnvironment();
    `,
    expectExit: 1,
    expectFatal: 'FATAL: Unrecognized NODE_ENV "staging" requires an explicit JWT_SECRET of at least 32 characters.'
  },
  {
    name: "Case 9: Unrecognized environment (NODE_ENV=qa) without JWT_SECRET CANNOT activate fallback (fails)",
    env: { NODE_ENV: "qa", JWT_SECRET: "", ZOASSIST_TEST_MODE: "" },
    evalCode: `
      import { validateBootEnvironment } from "./apps/backend/src/lib/env-validator.ts";
      validateBootEnvironment();
    `,
    expectExit: 1,
    expectFatal: 'FATAL: Unrecognized NODE_ENV "qa" requires an explicit JWT_SECRET of at least 32 characters.'
  },
  {
    name: "Case 10: Empty NODE_ENV without test mode and without JWT_SECRET CANNOT activate fallback (fails)",
    env: { NODE_ENV: "", JWT_SECRET: "", ZOASSIST_TEST_MODE: "" },
    evalCode: `
      import { validateBootEnvironment } from "./apps/backend/src/lib/env-validator.ts";
      validateBootEnvironment();
    `,
    expectExit: 1,
    expectFatal: 'FATAL: Unrecognized NODE_ENV "" requires an explicit JWT_SECRET of at least 32 characters.'
  }
];

let allPassed = true;

for (const c of cases) {
  const res = runSubprocess(c.evalCode, c.env);
  const exitMatch = res.status === c.expectExit;
  const fatalMatch = c.expectFatal ? res.stderr.includes(c.expectFatal) : true;
  const outputMatch = c.expectOutput ? res.stdout.includes(c.expectOutput) : true;

  if (exitMatch && fatalMatch && outputMatch) {
    console.log(`✅ PASS: ${c.name}`);
    console.log(`   Exit Code: ${res.status} (expected ${c.expectExit})`);
    if (c.expectFatal) {
      console.log(`   Verified Stderr: "${c.expectFatal}"`);
    }
  } else {
    allPassed = false;
    console.error(`❌ FAIL: ${c.name}`);
    console.error(`   Exit Code: ${res.status} (expected ${c.expectExit})`);
    console.error(`   Stdout: ${res.stdout}`);
    console.error(`   Stderr: ${res.stderr}`);
  }
  console.log();
}

if (!allPassed) {
  process.exit(1);
}

console.log("================================================================================");
console.log(" ALL 10 PRECEDENCE & BYPASS PROOF TESTS PASSED!");
console.log(" CONCLUSION: Production ALWAYS takes precedence over ZOASSIST_TEST_MODE.");
console.log("================================================================================\n");
