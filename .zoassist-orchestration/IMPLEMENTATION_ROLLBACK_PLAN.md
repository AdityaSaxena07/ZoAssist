# ZOASSIST — STEP 1 FINAL READINESS & IMPLEMENTATION PROPOSAL
**Document Reference:** `ZO-IMP-001`  
**Version:** 1.2.0  
**Author:** Chief Orchestrator (Agent 1)  
**Status:** **FINAL STEP 1 PROPOSAL — AWAITING EXPLICIT USER AUTHORIZATION**  
**Date:** 2026-11-14

---

## 1. Actual Pre-Change Test Baseline & Environment State

Prior to modifying any source code, an empirical audit of the execution environment in `apps/backend/` was performed:

- **Node.js Runtime:** `v24.13.0` (Active)
- **npm CLI:** `11.6.2` (Active)
- **Node Modules Audit:** 
  `find . -maxdepth 3 -name "node_modules"` confirms that `node_modules` exists **only** in `./rea-main 2/node_modules`. Neither `apps/backend/` nor the root repository has `node_modules` installed.
- **Vitest Executable Check:**
  `ls apps/backend/node_modules/.bin` -> `No such file or directory`.
- **Command Output from `npm test` in `apps/backend/`:**
  ```text
  > @zoassist/backend@0.0.1 test
  > vitest run

  sh: vitest: command not found
  npm error Lifecycle script `test` failed with error:
  npm error code 127
  ```
- **Exit Code:** `127`
- **Tests Executed:** `0`
- **Baseline Limitation Finding:**
  The existing Vitest-based unit tests (`apps/backend/src/tests/auth.test.ts`) **cannot execute in the current environment** because project dependencies have never been installed. In accordance with user instructions, no dependencies were installed to force tests to pass.
- **Native Verification Strategy:**
  To guarantee deterministic verification without unapproved npm installations or binary downloads, Step 1 verification utilizes **Node 24 native subprocess testing** (`node:child_process` and `node:test`), which executes 100% offline with zero dependencies.

---

## 2. Step 1 Implementation Scope & Target Files

Step 1 modifies and adds **strictly 5 files** within `apps/backend/` (zero changes to `apps/mobile/` or `packages/shared/`):

| # | File Path | Action | Exact Modification |
|---|---|---|---|
| **1** | `apps/backend/src/lib/env-validator.ts` | **NEW FILE** | Implements `validateBootEnvironment()`, `isProduction()`, and `isExplicitDevOrTest()`. |
| **2** | `apps/backend/src/lib/jwt-session.ts` | **MODIFY** | Replaces static fallback `JWT_SECRET` at line 16 with a safe lazy getter `getJwtSecret()`. |
| **3** | `apps/backend/src/index.ts` | **MODIFY** | Imports and invokes `validateBootEnvironment()` immediately after `dotenv/config` and before `createApp()`. |
| **4** | `apps/backend/vitest.config.ts` | **MODIFY** | Adds `JWT_SECRET: "test-jwt-secret-minimum-32-characters-configured-for-vitest"` to `test.env` so tests pass when installed. |
| **5** | `apps/backend/.env.example` | **MODIFY** | Adds documentation for `JWT_SECRET=` configuration template. |

---

## 3. Production Secret Boundary Specification

The fallback development key must never be used in production or misconfigured environments:

```mermaid
flowchart TD
    Boot["Server Startup: validateBootEnvironment()"] --> CheckMode{"Evaluate NODE_ENV"}
    
    CheckMode -->|"production" or "prod"| ProdCheck{"JWT_SECRET configured?"}
    ProdCheck -->|No / Missing| Fail1["FATAL: Exit code 1<br/>(JWT_SECRET required in production)"]
    ProdCheck -->|Length < 32| Fail2["FATAL: Exit code 1<br/>(JWT_SECRET must be >= 32 chars)"]
    ProdCheck -->|Length >= 32| PassProd["Startup Validated: Continue boot"]
    
    CheckMode -->|"development", "dev", "test"| DevCheck{"JWT_SECRET configured?"}
    DevCheck -->|Yes| UseDevConfig["Use configured secret"]
    DevCheck -->|No| WarnDev["Log [DEV-WARN]:<br/>Use clearly identified dev fallback"]
    
    CheckMode -->|Unset or Misspelled (e.g. "staging", "Production")| StrictCheck{"JWT_SECRET configured?"}
    StrictCheck -->|No / Missing| Fail3["FATAL: Exit code 1<br/>(Unrecognized NODE_ENV with unset secret)"]
    StrictCheck -->|Length >= 32| PassOther["Startup Validated: Continue boot"]
```

### Exact Matrix of Behaviors:
1. **`NODE_ENV=production`, missing `JWT_SECRET`:** Startup terminates immediately with `process.exit(1)`.
2. **`NODE_ENV=production`, `JWT_SECRET` < 32 characters:** Startup terminates immediately with `process.exit(1)`.
3. **`NODE_ENV=production`, valid `JWT_SECRET` (>= 32 chars):** Startup succeeds.
4. **Development/Test with explicitly configured secret:** Uses that secret.
5. **Development/Test without configured secret:** Uses `dev-only-local-jwt-signing-secret-minimum-32-characters` and logs a prominent warning.
6. **Unset or misspelled `NODE_ENV` (e.g. `NODE_ENV=""` or `NODE_ENV="staging"`) without secret:** Startup terminates with `process.exit(1)`. It **never** falls back silently.

---

## 4. Startup Sequence in `apps/backend/src/index.ts`

To ensure configuration is loaded before validation, and validation occurs before accepting requests or initializing routes:

```typescript
// apps/backend/src/index.ts
import "dotenv/config";                                     // 1. Load .env into process.env
import { validateBootEnvironment } from "./lib/env-validator.js"; // 2. Import validator
import { createApp } from "./app.js";                       // 3. Import Express app factory
import { logger } from "./middleware/logging.js";
import { connectMongo } from "./lib/mongodb.js";

// 4. Validate environment secrets BEFORE application setup or accepting requests
validateBootEnvironment();

const PORT = parseInt(process.env["PORT"] ?? "4000", 10);
const app = createApp();

async function start() {
  try {
    if (process.env["MONGODB_URI"]) {
      await connectMongo();
      logger.info("MongoDB connected.");
    } else {
      logger.warn("MONGODB_URI not set — database features will error at runtime.");
    }

    app.listen(PORT, () => {
      logger.info(`ZoAssist backend running on http://localhost:${PORT}/v1`);
      logger.info(`Health: http://localhost:${PORT}/v1/health`);
    });
  } catch (err) {
    logger.error(err, "Failed to start server.");
    process.exit(1);
  }
}

void start();
```

### ESM Module Evaluation Invariant:
In `jwt-session.ts`, the secret is retrieved dynamically via `getJwtSecret()`:
```typescript
export function getJwtSecret(): string {
  const secret = process.env["JWT_SECRET"];
  if (secret && secret.length >= 32) return secret;
  if (isProduction()) {
    throw new Error("FATAL: JWT_SECRET must be set and at least 32 characters in production.");
  }
  if (secret && secret.length > 0) return secret;
  if (isExplicitDevOrTest()) return DEV_FALLBACK_SECRET;
  throw new Error("FATAL: Unrecognized environment mode and JWT_SECRET is unset.");
}
```
Because no secret validation throws during module evaluation, static ESM imports load safely without premature unhandled crashes.

---

## 5. Git-Less Pre-Edit Backup & Rollback Protocol

Because the working copy is not a Git repository, all operations use the filesystem backup manifest:

### 5.1 Pre-Edit Backup Directory & Manifest
Directory: `.zoassist-orchestration/backups/step-01/`

Files to back up before modifying:
```bash
mkdir -p .zoassist-orchestration/backups/step-01
cp apps/backend/src/lib/jwt-session.ts .zoassist-orchestration/backups/step-01/jwt-session.ts.bak
cp apps/backend/src/index.ts .zoassist-orchestration/backups/step-01/index.ts.bak
cp apps/backend/vitest.config.ts .zoassist-orchestration/backups/step-01/vitest.config.ts.bak
cp apps/backend/.env.example .zoassist-orchestration/backups/step-01/env.example.bak
```

### 5.2 Deterministic Rollback Command (Zero Git Operations)
```bash
cp .zoassist-orchestration/backups/step-01/jwt-session.ts.bak apps/backend/src/lib/jwt-session.ts
cp .zoassist-orchestration/backups/step-01/index.ts.bak apps/backend/src/index.ts
cp .zoassist-orchestration/backups/step-01/vitest.config.ts.bak apps/backend/vitest.config.ts
cp .zoassist-orchestration/backups/step-01/env.example.bak apps/backend/.env.example
rm -f apps/backend/src/lib/env-validator.ts
```
Verifies SHA-256 against pre-edit hashes. Deletes new file.

---

## 6. Required Post-Change Subprocess Verification Test Suite

A standalone native test script (`.zoassist-orchestration/verify-step-1.mjs`) executing via Node 24 native child processes:

1. **Subprocess Test 1 (Production Missing Secret):**
   Spawns `node --experimental-strip-types apps/backend/src/index.ts` with `NODE_ENV=production` and `JWT_SECRET=""`.
   *Assertion:* Exits with code `1`; stderr contains `"FATAL: JWT_SECRET environment variable is required in production"`.
2. **Subprocess Test 2 (Production Undersized Secret):**
   Spawns with `NODE_ENV=production` and `JWT_SECRET="short-secret-under-32-chars"`.
   *Assertion:* Exits with code `1`; stderr contains `"FATAL: JWT_SECRET must be at least 32 characters long"`.
3. **Subprocess Test 3 (Production Valid Secret):**
   Spawns with `NODE_ENV=production` and `JWT_SECRET="valid-production-secret-at-least-32-characters-long"`.
   *Assertion:* Validation passes (does not exit on validator; attempts normal startup).
4. **Subprocess Test 4 (Dev Unset Secret):**
   Spawns with `NODE_ENV=development` and unset `JWT_SECRET`.
   *Assertion:* Output contains `[DEV-WARN]`; uses fallback key without exiting.
5. **Native JWT Sign & Verify Test:**
   Calls `signSessionToken` and `verifySessionToken` directly to prove cryptographic integrity.

---

## 7. Stage 9 (Local MVP Launch) Rollback Plan

All Stage 9 pre-edit files are backed up under `.zoassist-orchestration/backups/phase1/`:
- `packages/shared/src/types/index.ts` -> `shared-types-index.ts` (SHA: `2f0c4232...`)
- `apps/mobile/app/plans/index.tsx` -> `plans-index.tsx` (SHA: `84aed217...`)
- `apps/backend/src/models/Payment.ts` -> `Payment.ts` (SHA: `521df05c...`)
- `apps/backend/src/routes/payments.ts` -> `payments.ts` (SHA: `d81218de...`)
- `apps/backend/src/routes/bookings.ts` -> `bookings.ts` (SHA: `8bb5f405...`)
- `apps/backend/src/routes/service-areas.ts` -> `service-areas.ts` (SHA: `78297fb2...`)
- `apps/backend/src/routes/subscriptions.ts` -> `subscriptions.ts` (SHA: `6495fa7b...`)
- `apps/backend/src/lib/firebase-admin.ts` -> `firebase-admin.ts` (SHA: `c5719f81...`)
- `apps/backend/src/services/partner-assignment.ts` -> `partner-assignment.ts` (SHA: `bc62e48e...`)
- `apps/mobile/src/lib/api.ts` -> `api.ts` (SHA: `b3dcec13...`)

### Rollback Commands:
```bash
cp .zoassist-orchestration/backups/phase1/shared-types-index.ts packages/shared/src/types/index.ts
cp .zoassist-orchestration/backups/phase1/plans-index.tsx apps/mobile/app/plans/index.tsx
cp .zoassist-orchestration/backups/phase1/Payment.ts apps/backend/src/models/Payment.ts
cp .zoassist-orchestration/backups/phase1/payments.ts apps/backend/src/routes/payments.ts
cp .zoassist-orchestration/backups/phase1/bookings.ts apps/backend/src/routes/bookings.ts
cp .zoassist-orchestration/backups/phase1/service-areas.ts apps/backend/src/routes/service-areas.ts
cp .zoassist-orchestration/backups/phase1/subscriptions.ts apps/backend/src/routes/subscriptions.ts
cp .zoassist-orchestration/backups/phase1/firebase-admin.ts apps/backend/src/lib/firebase-admin.ts
cp .zoassist-orchestration/backups/phase1/partner-assignment.ts apps/backend/src/services/partner-assignment.ts
cp .zoassist-orchestration/backups/phase1/api.ts apps/mobile/src/lib/api.ts
docker stop zoassist-mongo && docker rm zoassist-mongo
```
