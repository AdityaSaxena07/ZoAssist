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
