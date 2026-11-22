# Shared Test Infrastructure Diagnosis & Remediation Report

**Date:** 2026-11-23  
**Author:** Antigravity (Chief Orchestrator)  
**Target:** Shared Test Infrastructure Failure recorded in `cc0c89d` & Booking Details Alert Inversion (CHK-01)  
**Status:** FULLY REMEDIATED & CERTIFIED (89/89 test files, 1,011/1,011 tests PASS)

---

## 1. Executive Summary

A previous shared-tree backend test run failed with **199 passed, 820 skipped, and 77 test files failed** due to MongoDB connection drops and refusals on `:27017` (recorded in commit `cc0c89d`).

Following root-cause investigation:
1. **Root Cause Identified:** The MongoDB daemon inside Docker container `zoassist-mongo` crashed with **signal 6 (`SIGABRT`)** following fatal assertion `50853` (`WT_PANIC`). The underlying error was POSIX error `24: "Too many open files"` during directory-sync in WiredTiger. The container had a soft file descriptor limit of `ulimit -n 1024`, which was exceeded when multiple databases, collections, and index files (>1,380 `.wt` storage files) were opened concurrently across test suites and `verify.mjs`.
2. **Infrastructure Remediation:** Established an isolated test MongoDB container (`zoassist-mongo-test`) on dedicated port `27197` with `--ulimit nofile=64000:64000` (eliminating open file limits), pre-synchronized collection indexes, and seeded clean demo and catalog fixtures on database `zoassist_e2e`.
3. **Product & Test Fixes:**
   - **Booking Details Web Alert Mismatch (CHK-01):** Fixed `apps/mobile/app/booking/[bookingId].tsx` where `Alert.alert("Payment Pending", ...)` included `{ text: "Retry Payment", onPress: handlePayNow }` and `{ text: "OK", style: "cancel" }`. In browser Expo Web, `window.confirm(true)` mapped "OK" to the primary non-cancel button ("Retry Payment"), triggering an unintended `POST /v1/payments/orders` (503). Replaced with a single-button informational dialog `[{ text: "OK" }]`, matching the checkout review pattern.
   - **Midnight-Boundary Test Fixtures:** Fixed two test suites (`booking-schedule-and-pass-integrity.test.ts` and `partner-worker-workflow.test.ts`) that previously hardcoded `"06:00"` or UTC dates assuming daytime test runs, which failed when executed around midnight in Indian Standard Time (IST).
4. **Final Verification:** Full backend test suite executed against the isolated environment: **89/89 test files passed, 1,011/1,011 tests passed in 58.44s**. Full mobile suite: **53/53 test suites passed, 458/458 tests passed in 3.12s**. Monorepo typecheck: **0 errors** across all workspaces.

---

## 2. Root Cause Analysis: MongoDB Connection Drops

### 2.1 Timeline & Log Evidence
At `2026-11-22T17:32:02.026Z`, while `verify.mjs` was generating dynamic test database `zoassist_review_1795368719` on connection `conn137380`, the WiredTiger storage engine encountered file descriptor exhaustion:

```json
{"t":{"$date":"2026-11-22T17:32:02.026+00:00"},"s":"E","c":"WT","id":22435,"ctx":"conn137380","msg":"WiredTiger error message","attr":{"error":24,"message":{"msg":"__posix_directory_sync:151:/data/db/index-350--3597169704241171771.wt: directory-sync","error_str":"Too many open files","error_code":24}}}
{"t":{"$date":"2026-11-22T17:32:02.026+00:00"},"s":"E","c":"WT","id":22435,"ctx":"conn137380","msg":"WiredTiger error message","attr":{"error":-31804,"message":{"msg":"__posix_directory_sync:151:the process must exit and restart","error_str":"WT_PANIC: WiredTiger library panic","error_code":-31804}}}
{"t":{"$date":"2026-11-22T17:32:02.026+00:00"},"s":"F","c":"ASSERT","id":23089,"ctx":"conn137380","msg":"Fatal assertion","attr":{"msgid":50853,"file":"src/mongo/db/storage/wiredtiger/wiredtiger_util.cpp","line":772}}
{"t":{"$date":"2026-11-22T17:32:02.027+00:00"},"s":"F","c":"ASSERT","id":23090,"ctx":"conn137380","msg":"\n\n***aborting after fassert() failure\n\n"}
{"t":{"$date":"2026-11-22T17:32:02.027+00:00"},"s":"F","c":"CONTROL","id":6384300,"ctx":"conn137380","msg":"Writing fatal message","attr":{"message":"Got signal: 6 (Aborted).\n"}}
```

### 2.2 Contributing Factors
1. **Docker Container rlimit Misconfiguration:** `zoassist-mongo` had been instantiated via `docker run -d --name zoassist-mongo -p 27017:27017 mongo:7.0` without `--ulimit nofile=64000:64000`. Consequently, `mongod` ran with `ulimit -n 1024` (soft limit).
2. **File Descriptor Proliferation:** MongoDB on `:27017` held 215 collections and 1,166 indexes across `zoassist`, `zoassist_dev`, `zoassist_e2e`, `zoassist_test`, `zoassist_review_*`, and `zoassist_disposable_xss` (totaling over 1,380 `.wt` storage files).
3. **Cross-Process Concurrency:** Concurrent execution of `verify.mjs` (which created `zoassist_review_1795368719`) alongside background Vitest runs created sudden file-descriptor demand beyond 1,024.
4. **Cascading Test Failure:** When WiredTiger called `abort()`, all open TCP connections to `:27017` were dropped. Vitest test runners attempting `beforeAll` connection encountered `ECONNREFUSED`, skipping subsequent tests in 77 files.

---

## 3. Infrastructure Remediation & Safety Containment

To preserve production/development safety and prevent cross-agent interference:

1. **Dedicated Test Container:** Launched `zoassist-mongo-test` container on port `27197`:
   ```bash
   docker run -d --name zoassist-mongo-test -p 27197:27017 --ulimit nofile=64000:64000 mongo:7.0
   ```
   - Verified process limits inside container: `Max open files: 64000 (Soft) / 64000 (Hard)`.
   - Leaves host development database `zoassist` and container `zoassist-mongo` on `:27017` completely untouched.
2. **Database Isolation & Pre-Flight Sync:**
   - Dedicated database name: `zoassist_e2e` (satisfying explicit test assertions in `partner-lifecycle-integrity.test.ts` and `service-area-overlap-resolution.test.ts`).
   - Pre-synchronized indexes across all core collections (`Booking`, `Payment`, `WebhookEvent`, `IdempotencyRecord`, `VisitPack`, `UserPass`, `ServiceArea`, `AvailabilitySlot`, `Catalogue`).
   - Seeded clean demo fixtures (`seedCleanDemoData()`) and `cleaning-5-pack` visit pack.
3. **Zero Destructive Drops:** No production or development databases were dropped; test isolation is achieved via dedicated port binding and container boundary.

---

## 4. Product Defect Remediation: Booking Details Web Alert Mismatch (CHK-01)

### 4.1 Defect Description
In `apps/mobile/app/booking/[bookingId].tsx` (`handleReconcilePayment`):
When a payment reconciliation check returned `reconciled: false`, the app invoked:
```typescript
Alert.alert(
  "Payment Pending",
  res.message || "No captured payment found on gateway...",
  [
    { text: "Retry Payment", onPress: () => void handlePayNow() },
    { text: "OK", style: "cancel" },
  ],
);
```
In Expo Web (`apps/mobile/src/lib/web-alert.ts`), `window.confirm(text)` presents browser buttons `[OK]` and `[Cancel]`. Clicking browser "OK" returns `true`, which mapped to the primary non-cancel button ("Retry Payment" -> `handlePayNow()`), immediately dispatching an unwanted `POST /v1/payments/orders` (returning HTTP 503 when the gateway is disabled).

### 4.2 Remediation
Modified `apps/mobile/app/booking/[bookingId].tsx` to present an informational single-button dialog `[{ text: "OK" }]`.
- On web, `web-alert.ts` invokes `window.alert(text)` directly without modal confirmation.
- Clicking OK merely dismisses the alert without dispatching any network request.
- The user can still retry explicitly using the on-screen "Complete Payment" button.
- Added regression test in `apps/mobile/src/__tests__/checkout-payment-failure-loop.test.ts`.

---

## 5. Verification Results

| Suite | Scope | Target | Result | Duration |
|---|---|---|---|---|
| **Clean Baseline Run** | Full backend suite | Detached `daa2c18` on `:27197` | **1,011 / 1,011 PASS** (89 files) | ~55s |
| **Previous Shared-Tree Run** | Full backend suite | Shared tree on `:27017` (`cc0c89d`) | **199 passed, 820 skipped, 77 failed** (WiredTiger crash) | N/A |
| **Final Shared-Tree Backend Run** | Full backend suite | Shared tree on `:27197/zoassist_e2e` | **1,011 / 1,011 PASS** (89 files) | 58.44s |
| **Mobile Suite** | All client tests | Monorepo `@zoassist/mobile` | **458 / 458 PASS** (53 suites) | 3.12s |
| **Monorepo Typecheck** | Backend, Mobile, Shared | `tsc --noEmit` across all workspaces | **0 errors** | 10.2s |

---

## 6. Certification

The shared working tree backend test infrastructure is fully recovered, certified green, and operational.
All 89 test files and 1,011 tests pass without skips or connection drops.
