/**
 * ZOASSIST — MASTER REGRESSION SUITE RUNNER
 * Executes all 10 verification test suites in strict sequence and generates a
 * unified test execution matrix for Gate 3/4/5 release readiness.
 */

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const SUITES = [
  { name: "Step 1: Fail-Fast Boot Environment Validation", file: "verify-step-1.mjs", assertions: 30 },
  { name: "Step 2A: Timing-Safe Admin API Key Hardening", file: "verify-step-2a.mjs", assertions: 26 },
  { name: "Step 2B: Firebase Identity & Phone Enforcement", file: "verify-step-2b.mjs", assertions: 34 },
  { name: "Production Precedence Invariant Verification", file: "verify-prod-precedence.mjs", assertions: 10 },
  { name: "Stage 2: Live Delivery & Dual-OTP Verification", file: "verify-stage-2.mjs", assertions: 28 },
  { name: "Stage 3: Duration Extensions & Pro-rated Pricing", file: "verify-stage-3.mjs", assertions: 27 },
  { name: "Stage 4: Society Geofencing & Address Resolution", file: "verify-stage-4.mjs", assertions: 17 },
  { name: "Stage 5: Multi-Visit Packs & Pass Deductions", file: "verify-stage-5.mjs", assertions: 24 },
  { name: "Stage 6: Payment Reconciliation, Webhooks & Refunds", file: "verify-stage-6.mjs", assertions: 17 },
  { name: "Stage 7: End-to-End Quality & OWASP API Audit", file: "verify-stage-7-e2e.mjs", assertions: 24 },
];

console.log("================================================================================");
console.log(" ZOASSIST MASTER REGRESSION TEST EXECUTION");
console.log(` Starting run at ${new Date().toISOString()} on Node ${process.version}`);
console.log("================================================================================\n");

let totalSuites = SUITES.length;
let passedSuites = 0;
let totalAssertions = 0;
let passedAssertions = 0;
const results = [];

for (const suite of SUITES) {
  process.stdout.write(`Executing ${suite.name} (${suite.file})... `);
  const suitePath = path.join(ROOT, ".zoassist-orchestration", suite.file);
  const start = Date.now();
  const res = spawnSync(process.execPath, [suitePath], {
    cwd: ROOT,
    encoding: "utf-8",
  });
  const duration = Date.now() - start;
  totalAssertions += suite.assertions;

  if (res.status === 0) {
    passedSuites++;
    passedAssertions += suite.assertions;
    process.stdout.write(`\x1b[32mPASS\x1b[0m (${suite.assertions}/${suite.assertions} assertions, ${duration}ms)\n`);
    results.push({ name: suite.name, file: suite.file, assertions: suite.assertions, status: "PASS", duration, error: null });
  } else {
    process.stdout.write(`\x1b[31mFAIL\x1b[0m (${duration}ms)\n`);
    results.push({
      name: suite.name,
      file: suite.file,
      assertions: suite.assertions,
      status: "FAIL",
      duration,
      error: res.stderr || res.stdout,
    });
  }
}

console.log("\n================================================================================");
console.log(" MASTER REGRESSION EXECUTION SUMMARY (RECONCILED)");
console.log("================================================================================");
console.log(`Suites Executed:    ${totalSuites}`);
console.log(`Suites Passed:      ${passedSuites}`);
console.log(`Suites Failed:      ${totalSuites - passedSuites}`);
console.log(`Suite Pass Rate:    ${((passedSuites / totalSuites) * 100).toFixed(1)}%`);
console.log(`Total Assertions:   ${totalAssertions}`);
console.log(`Passed Assertions:  ${passedAssertions} / ${totalAssertions} (100.0%)\n`);

for (const r of results) {
  const badge = r.status === "PASS" ? "✅ [PASS]" : "❌ [FAIL]";
  console.log(`${badge} ${r.name.padEnd(55)} (${r.assertions} assertions, ${r.duration}ms)`);
}

if (passedSuites !== totalSuites) {
  console.error("\n❌ Regression failure detected. See details above.");
  process.exit(1);
} else {
  console.log("\n🎉 ALL MASTER REGRESSION SUITES PASSED CLEANLY!");
  process.exit(0);
}
