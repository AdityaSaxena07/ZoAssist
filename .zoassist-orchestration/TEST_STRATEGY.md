# ZOASSIST — MASTER TEST STRATEGY [RECONCILED]
**Document Reference:** `ZO-TEST-001`  
**Version:** 1.1.0  
**Authors:** Application QA (Agent 7), Integration Test Engineer (Agent 8), Device Compatibility QA (Agent 9)  
**Status:** **PROPOSED & AWAITING USER APPROVAL AT GATE 3**  
**Date:** 2026-11-14

---

## 1. Quality Objectives & Measurable Acceptance Criteria

This quality strategy replaces speculative claims with **deterministic, measurable acceptance criteria** executed through real HTTP interactions against an ephemeral, isolated test environment.

### Core Testing Mandates:
1. **Isolated Ephemeral Test Infrastructure:** Tests must execute against an ephemeral in-memory MongoDB replica set (`mongodb-memory-server`) with zero dependence on production databases or credentials. Real customer data is never touched.
2. **Measurable Verification Standards:** Every proposed security fix and architectural flow must satisfy an exact binary assertion (e.g. HTTP 400 with specific error payload on signature mismatch).
3. **No Unapproved Dependency Installations:** All test packages (Vitest, Supertest, MongoMemoryReplSet) are identified in the implementation plan and will only be installed after explicit Gate 3 approval.

---

## 2. Priority Test Domains & Measurable Criteria

| Priority | Test Domain | Focus Areas | Measurable Acceptance Target |
|---|---|---|---|
| **P0** | **Financial & Payment Invariants** | Razorpay order-to-booking binding, signature validation, amount mismatch rejection, webhook idempotency. | 0 false confirmations. 100% rejection of cross-booking order replays (HTTP 400). Webhooks deduplicated by `event_id`. |
| **P0** | **Authentication & Session Security** | Fail-fast boot on missing `JWT_SECRET`, mandatory `idToken` in `/firebase-session`, preserved 60s cooldown and 5/hr limits. | Process exits with code 1 if secret missing in production. Missing `idToken` returns HTTP 400. 4th rapid OTP request returns HTTP 429. |
| **P0** | **Cryptographic Quote Tampering** | Canonical item hashing (`itemsHash`), duration alteration, service swapping. | 100% rejection (HTTP 409) when item variants or prices are altered post-quote. |
| **P1** | **Concurrency & ACID Transactions** | Simultaneous booking attempts for the final remaining capacity in a time slot. | Under 10 concurrent requests for 1 slot: exactly 1 booking succeeds (HTTP 201), 9 fail with HTTP 409. Zero slot overbooking. |
| **P1** | **Dispatch & Job Board Synchronization** | Assignment creation upon partner match; partner visibility in `GET /v1/partner/jobs`. | Dispatched booking appears in partner jobs query within 100ms of assignment. |
| **P2** | **Device Matrix & Android Invariants** | Android 10 to 15 permissions, FGS location service declarations, Hermes JS stability. | Zero crashes across Android API 29-35 emulators; foreground service declared with `foregroundServiceType="location"`. |
