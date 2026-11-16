# ZOASSIST — PHASE 0 SECURITY & ARCHITECTURE RISK REPORT [RECONCILED]
**Document Reference:** `ZO-SEC-001`  
**Author:** Chief Orchestrator (Agent 1) & Security & Performance Engineer (Agent 10)  
**Status:** AUDITED & RECONCILED WITH EXISTING ARCHITECTURE  
**Date:** 2026-11-14

---

## 1. Executive Summary

This report documents the line-by-line verification of ten critical vulnerabilities and architectural flaws in the ZoAssist repository. The findings have been reconciled against the existing architecture to ensure that **no unapproved authentication rewrite** occurs, existing cooldown and hourly abuse controls are preserved, and all fixes are surgical, targeted, and measurable.

---

## 2. Reconciled Vulnerability Register & Targeted Remediations

### Finding 1: Hardcoded JWT Fallback Secret (Critical)
- **File:** `apps/backend/src/lib/jwt-session.ts#L16`
- **Existing Code:**
  ```typescript
  const JWT_SECRET = process.env["JWT_SECRET"] ?? "zoassist-super-secret-production-signing-key-minimum-32-chars";
  ```
- **Exploit Vector:** If `JWT_SECRET` is unset in deployment, anyone can forge HMAC-SHA256 tokens and impersonate any customer or administrator.
- **Targeted Remediation:** Fail-fast startup check. In production (`NODE_ENV === "production"`), if `!JWT_SECRET || JWT_SECRET.length < 32`, exit process immediately with code 1.

---

### Finding 2: Default Admin API Key and Public Disclosure (Critical)
- **Files:**
  - `apps/backend/src/routes/admin.ts#L42`
  - `apps/backend/src/admin/index.html#L1026`
- **Existing Code in `admin.ts`:**
  ```typescript
  const expectedKey = process.env["ADMIN_API_KEY"] ?? "zoassist-admin-secret";
  ```
- **Existing Code in `admin/index.html`:**
  ```javascript
  const API_KEY = "zoassist-admin-secret";
  const HEADERS = { "Content-Type": "application/json", "x-admin-key": API_KEY };
  ```
- **Exploit Vector:** Client-side HTML exposes the plaintext fallback key, granting administrative access to any visitor.
- **Targeted Remediation:** Remove fallback key in `admin.ts`. Remove plaintext key from `admin/index.html`. Authenticate admin requests via session tokens or Firebase Admin claims (`requireRole("ADMIN")`).

---

### Finding 3: Firebase Session Authentication Bypass (Critical)
- **File:** `apps/backend/src/routes/auth.ts#L433-L448`
- **Existing Code:**
  ```typescript
  let verifiedUid = firebaseUid;
  if (idToken && firebaseAdminConfigured) {
    try {
      const decoded = await getAdminAuth().verifyIdToken(idToken);
      ...
    } catch (err: any) { ... }
  }
  // Continues to issue 30-day session even if idToken was omitted!
  ```
- **Exploit Vector:** Omitting `idToken` bypasses token verification and issues a valid session for any supplied phone number.
- **Targeted Remediation:** Make `idToken` mandatory (`z.string().min(20)`). Verify token cryptographically and enforce phone number and UID matches. If Firebase Admin is unconfigured in production, return HTTP 503 instead of falling open.

---

### Finding 4: Incomplete Cryptographic Quote Binding (High)
- **Files:**
  - `apps/backend/src/lib/quote-token.ts#L7-L22`
  - `apps/backend/src/routes/bookings.ts#L239-L243`
- **Existing Code:**
  ```typescript
  // 4b. Components must reconcile with the signed total (only totalPaise is signed).
  if (body.subtotalPaise - body.discountPaise + body.serviceFeePaise !== body.totalPaise) { ... }
  ```
- **Exploit Vector:** Only total price is signed; items are not bound, allowing cheap quote tokens to be submitted with expensive service variants.
- **Targeted Remediation:** Embed `itemsHash = sha256(canonical(items))` into the quote payload and verify `itemsHash` and `customerUid` during booking creation.

---

### Finding 5: Payment Order / Booking ID Decoupling in Verification (High)
- **File:** `apps/backend/src/routes/payments.ts#L53-L85`
- **Existing Code:**
  Verifies `verifyRazorpayPaymentSignature(orderId, paymentId, signature)` without checking if `orderId` belongs to the booking being confirmed.
- **Exploit Vector:** A valid payment signature from a minor booking can be replayed to confirm an expensive booking.
- **Targeted Remediation:** Enforce database lookup: `Payment.findOne({ bookingId, providerOrderId: razorpayOrderId })`. Require exact order match before confirming booking.

---

### Finding 6: Dispatch / Partner Job Board Architecture Disconnect (High)
- **Files:**
  - `apps/backend/src/services/partner-assignment.ts#L175-L179`
  - `apps/backend/src/routes/partner.ts#L20-L25`
- **Existing Code:**
  `partner-assignment.ts` updates `Booking.assignedPartner`, but never inserts into the `Assignment` collection. `routes/partner.ts` queries `Assignment` and returns empty results.
- **Targeted Remediation:** Atomically update `Booking.assignedPartner` AND insert an `Assignment` document with status `ASSIGNED` within a local MongoDB transaction.

---

### Finding 7: In-Memory / Standalone Mock Testing Antipattern (High)
- **Files:**
  - `apps/backend/src/tests/e2e-acceptance-criteria.test.ts#L8-L43`
  - `apps/backend/src/tests/auth.test.ts#L1-L60`
- **Existing Code:**
  Tests define custom mock functions and assert against static Javascript objects rather than testing live Express routes.
- **Targeted Remediation:** Replace mock tests with real HTTP integration tests using Vitest + Supertest connected to an ephemeral MongoDB replica set.

---

### Finding 8: Triplicate Schema Redundancy and Type Drift (Medium)
- **Files:**
  - `packages/shared/src/types/index.ts`
  - `apps/backend/src/routes/*.ts`
  - `apps/backend/src/models/*.ts`
- **Finding:** Schemas defined in three places without automated derivation or single-source validation.
- **Targeted Remediation:** Align status enums and validation schemas, deriving TypeScript types via `z.infer<T>`.

---

### Finding 9: Concurrency Race Conditions on Local Slot & Booking State (High)
- **Files:**
  - `apps/backend/src/routes/bookings.ts#L256-L280`
- **Finding:** Slot capacity decrement and booking creation occur in separate uncoordinated writes.
- **Targeted Remediation:** Wrap local slot claiming and booking creation within a local MongoDB transaction (`session.withTransaction`).

---

### Finding 10: Quoting Endpoint Abuse & Dev OTP Gating (Medium)
- **Files:**
  - `apps/backend/src/routes/auth.ts#L335`
  - `apps/backend/src/routes/bookings.ts#L30-L70`
- **Existing Architecture Audit:**
  - **Existing Cooldown & Hourly Limits:** `auth.ts` already enforces a 60-second resend cooldown (`COOLDOWN_LIMIT = 60`) and a 5/hour request limit (`requestCountHour >= 5`) in `OtpSession`. These controls are functional and will be **preserved**.
  - **Defect 1 (Dev OTP Bypass):** In non-production, `otp === DEV_TEST_OTP` bypassed verification for ANY phone number. Remediation: strictly restrict dev bypass to `DEV_TEST_PHONE` or `ZOASSIST_TEST_MODE === "true"`.
  - **Defect 2 (Quote Spamming):** `POST /v1/bookings/quote` lacks IP-level request limiting. Remediation: add rate limiting to quote generation.
