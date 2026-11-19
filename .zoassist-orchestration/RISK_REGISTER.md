# ZOASSIST — ENTERPRISE RISK REGISTER [RECONCILED]
**Document Reference:** `ZO-RISK-001`  
**Version:** 1.1.0  
**Maintainer:** Chief Orchestrator (Agent 1) & Security & Performance Engineer (Agent 10)  
**Status:** **ACTIVE & AUDITED**  
**Date:** 2026-11-14

---

## 1. Risk Matrix & Scoring Standards

- **Likelihood:** Low (1), Medium (2), High (3)
- **Impact:** Minor (1), Moderate (2), Critical (3)
- **Score:** Likelihood × Impact (1 to 9)
  - 1–2: Low
  - 3–4: Medium
  - 6–9: High / Critical (Mandatory Blocker)

---

## 2. Active Risk Register

| Risk ID | Category | Risk Description | Likelihood | Impact | Score | Mitigation Strategy & Boundary | Owner Agent | Status |
|---|---|---|---|---|---|---|---|---|
| **RSK-01** | Security | Fallback JWT secret and exposed Admin API key lead to unauthorized system access. | 3 | 3 | **9** | Enforce fail-fast secret checks during server boot; remove fallback string; remove hardcoded admin key from `index.html`. | `security-performance-engineer` | **Phase 0 Plan Ready** |
| **RSK-02** | Security | Firebase session bypass allows arbitrary account access without valid `idToken`. | 3 | 3 | **9** | Make `idToken` mandatory in `/firebase-session` and cryptographically verify claims via Firebase Admin SDK. | `security-performance-engineer` | **Phase 0 Plan Ready** |
| **RSK-03** | Financial | Cross-booking Razorpay signature replay allows unverified booking confirmations. | 3 | 3 | **9** | Reconcile payment records: strictly verify `Payment.providerOrderId === razorpayOrderId` and amount match before confirming. | `integration-api-test-engineer` | **Phase 0 Plan Ready** |
| **RSK-04** | Financial / Architecture | Decoupled DB vs Razorpay network failures (money charged but DB commit fails). | 2 | 3 | **6** | Implement dual-system state machine: idempotency via `PaymentEvent`, asynchronous webhook processing, and background reconciliation cron. | `integration-api-test-engineer` | **Phase 0 Plan Ready** |
| **RSK-05** | Integrity | Incomplete quote signing allows service substitution / price tampering. | 3 | 3 | **9** | Embed canonical SHA-256 item hash (`itemsHash`) into HMAC quote token; verify on booking creation. | `implementation-engineer` | **Phase 0 Plan Ready** |
| **RSK-06** | Operational | Dispatch service updates booking but omits `Assignment` record, blinding partner portal. | 1 | 3 | **3** | Synchronize `Booking.assignedPartner` update and `Assignment` insert in `partner-assignment.ts`. Verified in runtime smoke test. | `implementation-engineer` | **MITIGATED & VERIFIED** |
| **RSK-07** | Data Integrity | Concurrent booking requests cause slot overbooking or race condition collisions. | 3 | 2 | **6** | Execute slot capacity claim and booking creation within a local MongoDB replica-set transaction. | `integration-api-test-engineer` | **Phase 0 Plan Ready** |
| **RSK-08** | Security | Dev OTP bypass (`123456`) exposed in non-production environments to arbitrary numbers. | 2 | 2 | **4** | Restrict dev bypass strictly to `DEV_TEST_PHONE` (`+919999999999`) or explicit `ZOASSIST_TEST_MODE === "true"`. | `security-performance-engineer` | **Phase 0 Plan Ready** |
| **RSK-09** | Quality | Mock testing provides false confidence while production Express routes fail. | 3 | 2 | **6** | Replace in-memory mocks with Supertest integration suites using ephemeral `mongodb-memory-server` ReplSet. | `integration-api-test-engineer` | **Phase 0 Plan Ready** |
| **RSK-10** | Mobile QA | Android 14+ kills background partner tracking due to missing FGS location declaration. | 2 | 3 | **6** | Declare `foregroundServiceType="location"` in manifest when partner tracking service is implemented. | `device-compatibility-qa-engineer` | **Architecture Documented** |

---

## 3. Backlog Findings: Checkout & Partner Token Security (H1, M1–M5, L1–L8)

| Item ID | Severity | Description | Current Status | Target Task ID / Recommendation |
|---|---|---|---|---|
| **H1** | **HIGH** | Partner/Customer Token Isolation: When `partnerApi` calls omit an explicit token, client `request()` previously fell back to customer `getEffectiveAuthToken()`, potentially dispatching customer credentials to `/v1/partner/*`. | **RESOLVED (In-Scope)** | Resolved in `apps/mobile/src/lib/api.ts`: `request()` checks `isPartnerPath` and routes strictly to `getEffectivePartnerToken()` or fails closed without sending customer credentials. Verified via `partner-api-client.test.tsx` (6 dedicated isolation tests). |
| **M1** | **MEDIUM** | Re-Auth Quote Refresh Binding: Customer re-authentication during checkout must bind newly signed quote token to customer UID. | **RESOLVED (In-Scope)** | Resolved in `review.tsx` via `effectiveAuthToken` dependency, deduped signature caching, and customer-authenticated quote fetch. |
| **M2** | **MEDIUM** | Double-Tap / Concurrent Payment Order Creation: Rapid multiple taps on confirm-and-pay could dispatch duplicate order initialization requests. | **RESOLVED (In-Scope)** | Resolved via `if (isSubmitting) return;` double-tap guard and single-submission lock. |
| **M3** | **MEDIUM** | Gateway Webhook Replay Deduplication: Duplicate Razorpay payment webhook delivery on network latency retries. | **RECORDED (Backlog)** | Handled in backend webhook ledger (`WebhookEvent` model unique idempotency index). |
| **M4** | **MEDIUM** | Address Coordinate Precision: Coordinate floating-point rounding differences between mobile client and backend bounding box checker. | **RECORDED (Backlog)** | Coordinate boundary tolerance check in `packages/shared/src/utils/geo.ts`. |
| **M5** | **MEDIUM** | Cart Quantity Upper Bounds: Excessive service item quantities causing pricing overflow. | **RECORDED (Backlog)** | Enforce client-side max quantity cap (max 10 items/service) in cart store. |
| **L1** | **LOW** | Open Redirect via `returnTo` Param: Unsanitized `returnTo` query parameter allowing navigation to external/protocol schemes. | **RESOLVED (In-Scope)** | Resolved via `getSafeReturnPath` whitelist in `sign-in.tsx` (rejects `//`, `:`, `\`, and non-relative URLs). |
| **L2** | **LOW** | Keyboard Avoiding View Behavior: Screen content overlap on small-screen Android virtual keyboards during OTP entry. | **RECORDED (Backlog)** | `KeyboardAvoidingView` height tuning on Android. |
| **L3** | **LOW** | Offline Network Banner: Visual offline banner when internet connectivity drops during active review. | **RECORDED (Backlog)** | NetInfo offline indicator card in review screen footer. |
| **L4** | **LOW** | Coupon Input Casing: Lowercase promo codes failing validation before submission. | **RESOLVED (In-Scope)** | Normalized via `.trim().toUpperCase()` in `handleApplyCoupon`. |
| **L5** | **LOW** | Slot Countdown Timer: Visual 10-minute slot reservation hold countdown banner on review screen. | **RECORDED (Backlog)** | Client-side visual timer synchronized with backend slot reservation TTL. |
| **L6** | **LOW** | Haptic Feedback Consistency: Missing tactile vibration on payment verification failure. | **RECORDED (Backlog)** | Invoke `triggerHaptic("error")` on payment verification failure. |
| **L7** | **LOW** | Stale Cart Cleanup: Persisted cart contents lingering across different customer logins. | **RECORDED (Backlog)** | Optionally prompt to retain or clear cart when switching user UIDs. |
| **L8** | **LOW** | Device Model Header Normalization: User-agent / model header discrepancies on iPad / tablet browsers. | **RECORDED (Backlog)** | User agent string sanitizer in `getDeviceId()`. |
