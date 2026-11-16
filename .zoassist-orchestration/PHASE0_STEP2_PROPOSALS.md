# ZOASSIST — PHASE 0, STEP 2 INDEPENDENT IMPLEMENTATION PROPOSALS
## Proposal A: Admin API-Key Hardening | Proposal B: Firebase Token & Identity Enforcement

**Document Reference:** `ZO-PHASE0-STEP2-PROPOSALS-001`  
**Author:** Chief Orchestrator (Agent 1) on behalf of Security Engineer (Agent 10) & Implementation Engineer (Agent 4)  
**Date:** 2026-11-14  
**Status:** PROPOSALS READY FOR REVIEW — STRICTLY GATED (ZERO MODIFICATIONS EXECUTED)

---

# PROPOSAL A: Admin API-Key Security Remediation

## 1. Problem Statement & Risk Assessment
In `apps/backend/src/routes/admin.ts:41-48`:
```typescript
const adminKey = req.headers["x-admin-key"];
const expectedKey = process.env["ADMIN_API_KEY"] ?? "zoassist-admin-secret";

if (adminKey && adminKey === expectedKey) {
  req.adminUser = { uid: "admin-system", email: "admin@zoassist.com" };
  next();
  return;
}
```
### Vulnerabilities:
1. **Critical Privilege Escalation (Finding 2):** If `ADMIN_API_KEY` is unset or empty in production, any external attacker providing header `x-admin-key: zoassist-admin-secret` gains full administrative capabilities (service catalog tampering, partner approval bypass, booking manipulation).
2. **Timing-Attack Vulnerability:** Standard string comparison (`adminKey === expectedKey`) leaks key length and byte prefix via variable execution time.
3. **No Boot Validation:** `validateBootEnvironment()` currently checks only `JWT_SECRET`, leaving `ADMIN_API_KEY` unvalidated at boot time.

---

## 2. Proposed Exact File Modifications (Proposal A)

### Authorized File List:
1. `apps/backend/src/lib/env-validator.ts` (Modify)
2. `apps/backend/src/routes/admin.ts` (Modify)
3. `apps/backend/vitest.config.ts` (Modify)
4. `apps/backend/.env.example` (Modify)

### Technical Specification:

#### A1. `apps/backend/src/lib/env-validator.ts`
Add `ADMIN_API_KEY` validation to `validateBootEnvironment()`:
- In production (`isProduction() === true`), `ADMIN_API_KEY` must be present and at least 32 characters long. If missing/short, output fatal error and `process.exit(1)`.
- In unrecognized environments, exit code 1 if missing/short.
- In explicit dev/test, log `[DEV-WARN]` and permit fallback.

#### A2. `apps/backend/src/routes/admin.ts`
Implement helper function `verifyAdminApiKey(headerKey: string | undefined): boolean`:
- Use `timingSafeEqual` with buffer length pre-checks to eliminate timing attacks.
- In production, if `ADMIN_API_KEY` is missing from `process.env`, reject all `x-admin-key` header attempts immediately (return `false`).
- Never accept `"zoassist-admin-secret"` in production.

#### A3. `apps/backend/vitest.config.ts`
Add `ADMIN_API_KEY: "test-admin-api-key-min-32-chars-configured-for-vitest"` to `test.env`.

#### A4. `apps/backend/.env.example`
Add:
```
# Admin API key for machine-to-machine admin routes (min 32 chars: openssl rand -hex 32)
ADMIN_API_KEY=
```

---

## 3. Backward Compatibility & Test Plan (Proposal A)

- **Compatibility:** Authorized admin scripts providing valid `x-admin-key` continue to function without changes. Firebase admin token authentication via `ADMIN_UIDS` is completely preserved.
- **Verification Tests (Node 24 Subprocess):**
  1. `NODE_ENV=production`, unset `ADMIN_API_KEY` -> Boot validation exits 1.
  2. `NODE_ENV=production`, `ADMIN_API_KEY` < 32 chars -> Boot validation exits 1.
  3. `NODE_ENV=production`, request with `x-admin-key: zoassist-admin-secret` -> Returns 401/403.
  4. `NODE_ENV=production`, request with valid 32+ char key -> Constant-time verification succeeds, returns 200.
  5. `NODE_ENV=development`, unset key -> Emits `[DEV-WARN]`, permits fallback.
- **Rollback Command:**
  Restore backups from `.zoassist-orchestration/backups/step-02a/`.

---

# PROPOSAL B: Firebase Token & Identity Enforcement

## 1. Problem Statement & Risk Assessment
In `apps/backend/src/routes/auth.ts:425-447` (`POST /v1/auth/firebase-session`):
```typescript
let verifiedUid = firebaseUid;
if (idToken && firebaseAdminConfigured) {
  try {
    const decoded = await getAdminAuth().verifyIdToken(idToken);
    verifiedUid = decoded.uid;
    ...
  } catch { ... }
}
```
### Vulnerabilities:
1. **Unauthenticated Session Forgery (Finding 3):** If `idToken` is omitted in the request body, or if `firebaseAdminConfigured` is false, the endpoint blindly trusts `firebaseUid` from the unverified request body (`let verifiedUid = firebaseUid;`). An attacker can issue valid ZoAssist mobile session tokens for any customer phone number simply by passing an arbitrary `firebaseUid` and target `phone`!
2. **Silent Failure in Production:** If Firebase Admin SDK credentials are missing or corrupted in production, `/firebase-session` does not fail closed; it falls back to trusting arbitrary client input.

---

## 2. Proposed Exact File Modifications (Proposal B)

### Authorized File List:
1. `apps/backend/src/routes/auth.ts` (Modify)
2. `apps/backend/src/lib/env-validator.ts` (Modify)
3. `apps/backend/src/lib/firebase-admin.ts` (Modify)
4. `apps/backend/vitest.config.ts` (Modify)

### Technical Specification:

#### B1. `apps/backend/src/routes/auth.ts` (`/firebase-session`)
- **Strict Requirement:** In non-test environments, `idToken` is strictly mandatory. If missing, immediately return `400 Bad Request: "Firebase ID token is required."`
- **Mandatory Verification:** `idToken` must be verified via `getAdminAuth().verifyIdToken(idToken)`.
- **Identity Matching:** `decoded.phone_number` must match the request `phone`. If mismatched, immediately return `401 Unauthorized: "Phone number mismatch on verified token."`
- **Fail-Closed Configuration:** If `firebaseAdminConfigured === false` in production, reject with `503 Service Unavailable: "Firebase authentication service is not configured."` Never fall through to unverified client UIDs.
- **Controlled Dev/Test Mode:** Only when `isExplicitDevOrTest() === true` AND `idToken` is not provided, allow dev mock token if `phone === DEV_TEST_PHONE` (`+919999999999`).

#### B2. `apps/backend/src/lib/env-validator.ts`
- If Firebase environment variables are partially set (e.g. `FIREBASE_ADMIN_PROJECT_ID` is set but `PRIVATE_KEY` is missing), emit fatal error at boot to prevent half-configured runtimes.

---

## 3. Backward Compatibility & Test Plan (Proposal B)

- **Compatibility:** Legitimate mobile clients using the standard Firebase Auth flow always pass `idToken` retrieved from `user.getIdToken()`. Legitimate phone OTP users using `/v1/auth/otp/verify` are completely unaffected (pure passwordless HMAC engine).
- **Verification Tests (Node 24 Subprocess):**
  1. `POST /firebase-session` without `idToken` in production -> Returns 400 (rejected).
  2. `POST /firebase-session` with forged `firebaseUid` and no `idToken` in production -> Returns 400 (rejected).
  3. `POST /firebase-session` with mismatched token phone vs body phone -> Returns 401 (rejected).
  4. `POST /firebase-session` with unconfigured Firebase in production -> Returns 503 (fail-closed).
  5. Passwordless phone OTP flow (`/otp/request` -> `/otp/verify`) -> Fully functional and untouched.
- **Rollback Command:**
  Restore backups from `.zoassist-orchestration/backups/step-02b/`.

---

## 4. Execution Governance

Both proposals are completely decoupled and independently implementable.
- Proposal A can be executed first to eliminate admin backdoor risks.
- Proposal B can be executed subsequently to close identity forgery risks.
**Neither proposal will be executed without explicit user sign-off.**
