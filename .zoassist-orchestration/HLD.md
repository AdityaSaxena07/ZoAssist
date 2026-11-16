# ZOASSIST — HIGH-LEVEL DESIGN (HLD) [FINAL PRE-IMPLEMENTATION SPECIFICATION]
**Document Reference:** `ZO-HLD-001`  
**Version:** 1.3.0  
**Authors:** Chief Orchestrator (Agent 1), Security & Performance Engineer (Agent 10), Feature Gap Analyst (Agent 3)  
**Status:** **PROPOSED & CONDITIONALLY APPROVED FOR ARCHITECTURE DIRECTION AT GATE 3**  
**Date:** 2026-11-14

---

## 1. System Vision & Architecture Principles

ZoAssist is an on-demand house-help services platform delivering professional, verified cleaning, cooking, and chore services with 15-minute SLA delivery.

### Core Architecture Principles:
1. **Existing Foundation First:** Preserve verified investments in the React Native customer mobile app (`apps/mobile/`), Node.js/Express backend (`apps/backend/`), and Razorpay payment integration.
2. **Explicit Distributed Boundaries:** Razorpay and Firebase are external third-party services. MongoDB ACID transactions are strictly confined to internal local database document updates; they do **not** and **cannot** cover external HTTP network calls.
3. **Dual-System Payment Resiliency:** Handle payment order creation, client verification, asynchronous webhook delivery, idempotency, retries, and background reconciliation with compensation (refunds) through an explicit dual-system state machine.
4. **Preserved Authentication Engine:** Maintain the existing passwordless phone OTP lifecycle (including its 60s cooldown, 5/hour abuse limits, multi-device tracking, and household profile resolution) while eliminating security vulnerabilities (fail-fast secrets, mandatory Firebase token checks, and admin RBAC).
5. **Measurable Quality Criteria:** Replace speculative confidence claims with deterministically verified acceptance criteria tested via real HTTP requests and database interactions.

---

## 2. Existing vs Proposed System Components

| Subsystem | Existing in ZoAssist Codebase (`apps/`) | Proposed Architecture Modifications | Scope / Impact |
|---|---|---|---|
| **Customer Mobile App** | **Exists** (`apps/mobile/`): React Native 0.76.5 / Expo SDK 52, TypeScript, UI screens, Zustand store, Firebase client. | In-place contract alignment: Pass domain-aligned `CanonicalItem` payload to backend quote verification. | **In-Place Improvement** (No new app) |
| **Partner Mobile App** | **DOES NOT EXIST**. There is no partner mobile app in the repository. | **Phase 1-5 Scope:** Partner operations are served strictly via existing backend REST endpoints (`apps/backend/src/routes/partner.ts`) and Partner PWA/web portal. Mobile app deferred to future roadmap. | **No App Rewrite** (Backend endpoint fixes only) |
| **Admin Operations** | **Exists** (`apps/backend/src/admin/index.html`): Static single-page HTML/JS/CSS served directly by Express. | Remove hardcoded admin API key (`zoassist-admin-secret`), implement secure session-based authentication or Firebase Admin OAuth. | **In-Place Security Patch** |
| **Backend API Gateway** | **Exists** (`apps/backend/src/`): Express 4 app, Zod validators, Mongoose models, routes for auth, bookings, payments, partner, admin. | Harden secrets (fail-fast), enforce atomic multi-document transactions on local Mongo operations, add item-bound quote hashing. | **In-Place Hardening** |
| **Payment Gateway** | **Exists** (`apps/backend/src/routes/payments.ts`): Razorpay Orders API, checkout verify endpoint, webhook handler. | **Preserve Razorpay integration**. Implement dual-system reconciliation: bind `order.receipt === bookingId`, verify amount, handle asynchronous webhooks idempotently. | **In-Place Reconciliation Logic** |
| **Authentication Engine** | **Exists** (`apps/backend/src/routes/auth.ts`): Phone OTP request/verify with salt+hash, 60s cooldown, 5/hr limits, multi-device sessions. | **Preserve core OTP engine**. Make `JWT_SECRET` fail-fast, enforce mandatory `idToken` in `/firebase-session`, isolate dev bypass to test mode. | **In-Place Security Hardening** |

---

## 3. Distributed Razorpay Failure Paths & Recovery Architecture

### 3.1 Failure Path 1: Provider Order Succeeds, Local Payment Persistence Fails
- **Scenario:** Backend calls `razorpay.orders.create({ amount, receipt: bookingId })`. Razorpay successfully returns `order_ABC`. The server attempts to save `Payment` to MongoDB, but the write fails (timeout/glitch).
- **Risk:** Razorpay has an active order `order_ABC`, but ZoAssist MongoDB has no record.
- **Recovery Protocol:**
  1. Client catches error and automatically retries `POST /v1/payments/orders { bookingId }`.
  2. On retry, backend first checks local database for `Payment` with `bookingId`.
  3. If missing in DB, backend queries Razorpay Orders API: `razorpay.orders.all({ receipt: bookingId })`.
  4. If an existing order for `receipt: bookingId` with matching amount exists within the last 30 minutes, backend reuses that order ID, inserts the `Payment` document, and returns it to the client.
  5. Prevents duplicate charges and orphaned orders without manual intervention.

### 3.2 Failure Path 2: Webhook Arrives BEFORE Client Verification
- **Scenario:** Customer completes UPI payment. Razorpay delivers `payment.captured` webhook before the mobile client's `POST /v1/payments/verify` request reaches the server.
- **Protocol:**
  1. Webhook endpoint verifies HMAC signature against `req.rawBody` and `RAZORPAY_WEBHOOK_SECRET`.
  2. Idempotency check: Inserts `PaymentEvent { eventId: x-razorpay-event-id }` with unique index.
  3. Inside local MongoDB ACID transaction:
     - Updates `Payment.status = "CAPTURED"`, records `providerPaymentId`.
     - Updates `Booking.status = "CONFIRMED"`.
  4. Asynchronously triggers `autoAssignPartner(bookingId)`.
  5. When Client Verify subsequently arrives:
     - Verifies client Razorpay signature.
     - Queries `Payment` where `bookingId`, `providerOrderId`, `customerUid`.
     - Detects `Payment.status === "CAPTURED"`.
     - Immediately returns HTTP 200 `{ data: { bookingId, status: "CONFIRMED" } }` without re-running transactions or triggering duplicate partner dispatch.

### 3.3 Failure Path 3: Late Webhook / Verification on Cancelled or Expired Bookings
- **Scenario:** Customer begins payment, but completes it after the 15-minute slot reservation has expired, causing the booking to be cancelled (`Booking.status = "CANCELLED"`). Later, a `payment.captured` webhook arrives.
- **Protocol:**
  1. Signature is verified; `PaymentEvent` is recorded.
  2. In local Mongo transaction, backend checks `Booking.status`.
  3. **Strict Guard:** If `Booking.status !== "PENDING_PAYMENT"` (e.g. `CANCELLED`, `COMPLETED`):
     - DO NOT revive the booking! Status remains `CANCELLED`.
     - Update `Payment.status = "CAPTURED"`.
     - Flag `Payment.needsCompensation = true`, `refundReason = "BOOKING_EXPIRED"`.
     - Asynchronously invoke Razorpay Refund API: `razorpay.payments.refund(paymentId, { notes: { reason: "Booking expired prior to payment" } })`.
     - Update `Payment.status = "REFUNDED"`.
     - If client called `/verify`, return HTTP 409 (`"Booking expired. Payment has been automatically refunded."`).

---

## 4. Firebase Compatibility & Authentication Safeguards

### 4.1 Token Claim Analysis Across Sign-In Providers
- **Phone Auth (Primary Customer Mobile Flow):**
  When mobile signs in via Firebase Phone Auth (`confirmationResult.confirm(otp)`), `decoded.phone_number` is ALWAYS present in E.164 format (e.g. `+919876543210`).
- **OAuth / Google / Apple Sign-In (Legitimate Missing Claim):**
  When a user signs in via Google or Apple OAuth in Firebase, `decoded.phone_number` is **undefined** (only `email` and `name` are populated).

### 4.2 Compatibility-Preserving Approach:
1. **E.164 Normalization:** Both `decoded.phone_number` and `req.body.phone` are normalized to strict E.164 (stripping whitespace, hyphens, and leading zero artifacts).
2. **If `decoded.phone_number` is present (Phone Auth):**
   Strictly verify: `normalize(decoded.phone_number) === normalize(phone)`. This guarantees that an attacker cannot use their own phone's token to log into a victim's phone account.
3. **If `decoded.phone_number` is absent (OAuth Provider):**
   - The token is valid, but does NOT authenticate phone ownership.
   - If the user is claiming a phone number, the backend requires native OTP verification (`/v1/auth/otp/request` and `/v1/auth/otp/verify`) to prove phone ownership before linking.
   - If logging in via verified email, profile lookup uses `decoded.email`.
   - Prevents account takeover while allowing future OAuth expansions without breaking existing mobile phone logins.

---

## 5. Test Infrastructure Separation

To avoid unapproved binary downloads or installations:

1. **Verified Test Infrastructure (Available Today):**
   - Node.js 24 runtime, Vitest (`vitest run`), existing unit test suites in `apps/backend/src/tests/` and `apps/mobile/src/__tests__/`.
   - Zero external binary downloads; 100% offline execution.
2. **Planned Test Infrastructure (Requires User Approval):**
   - `supertest` and `mongodb-memory-server` (ReplSet mode).
   - On macOS arm64, `mongodb-memory-server` requires downloading the macOS MongoDB binary (~80 MB) on first launch.
   - No installation or downloads will take place without explicit user approval. Initial test verification will run using verified offline test infrastructure.

---

## 6. Git-Less Rollback & Backup Architecture

Because the working directory `/Users/saxena/Downloads/ZoAssist-main` is not a Git repository, all rollbacks are handled via a **Controlled Filesystem Backup Protocol**:
1. Before modifying any target file, an exact copy is written to `.zoassist-orchestration/backups/step-XX/<filename>.bak`.
2. A `BACKUP_MANIFEST.json` records:
   - Target relative path
   - Backup path
   - SHA-256 before modification
   - Timestamp
3. In case of rollback:
   - The backup file is restored: `cp .zoassist-orchestration/backups/step-XX/<filename>.bak <target-file>`.
   - Restored SHA-256 is validated against the manifest.
   - Any newly created files are deleted.
   - Zero Git operations, zero branch state changes.
