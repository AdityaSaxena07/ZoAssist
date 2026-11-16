# ZOASSIST — INTEGRATION & API TEST PLAN [FINAL RECONCILED SPECIFICATION]
**Document Reference:** `ZO-TEST-002`  
**Version:** 1.2.0  
**Authors:** Integration QA (Agent 8), Application QA (Agent 7), Security Engineer (Agent 10)  
**Status:** **PROPOSED & AWAITING USER APPROVAL AT GATE 3**  
**Date:** 2026-11-14

---

## 1. Test Harness Architecture & Isolation Guarantees

All integration tests run using **Vitest** and **Supertest** against an ephemeral single-node replica set (`MongoMemoryReplSet`).

### Zero Production Leakage Guarantees:
- **No Production Credentials:** Synthetic test keys injected (`JWT_SECRET="test-jwt-secret-minimum-32-characters-long"`, `QUOTE_SECRET="test-quote-secret-minimum-32-chars-long"`, `RAZORPAY_KEY_SECRET="test_rzp_secret_key"`).
- **Ephemeral Database:** Port and memory destroyed immediately when test process terminates (`afterAll` teardown).
- **Test Mode Gating:** Payment verification tests run with `ZOASSIST_TEST_MODE="false"` to prevent automated mock bypass in `payments.ts`.

---

## 2. Measurable Test Suites & Scenarios

### Suite 1: Authentication & Session Security
- **IT-AUTH-01 (Fail-Fast Boot):** When `NODE_ENV=production` and `JWT_SECRET` is unset, `validateBootEnvironment()` exits process with code 1.
- **IT-AUTH-02 (Preserved Cooldown):** Rapid second OTP request (<60s) returns HTTP 429 with `cooldownRemainingSeconds > 0`.
- **IT-AUTH-03 (Preserved Hourly Limit):** 6th OTP request within 1 hour returns HTTP 429 (`"Too many OTP requests for this number"`).
- **IT-AUTH-04 (Mandatory Firebase Token):** `POST /v1/auth/firebase-session` with no `idToken` returns HTTP 400 (`"idToken and valid phone number are required"`).
- **IT-AUTH-05 (Firebase Token Phone Claim Match):** Token lacking `phone_number` claim or phone mismatch returns HTTP 401.
- **IT-AUTH-06 (Admin Route Protection):** `GET /v1/admin/bookings` with `x-admin-key: zoassist-admin-secret` returns HTTP 401/403.

### Suite 2: Cryptographic Quote Anti-Tampering
- **IT-QUOTE-01 (Valid Quote Submission):** Booking with unaltered `CanonicalItem` array and valid HMAC token returns HTTP 201.
- **IT-QUOTE-02 (Service Substitution Rejection):** Generating a quote for Standard Cleaning (₹199), and submitting a booking payload containing Deep Kitchen Cleaning (₹899) with forged subtotal = ₹199, returns HTTP 409 (`"Quote token does not match items payload"`).
- **IT-QUOTE-03 (Customer Mismatch Rejection):** Submitting a booking using a quote issued to a different `customerUid` returns HTTP 403.
- **IT-QUOTE-04 (Expiry Enforcement):** Submitting a booking after quote TTL (10 minutes) returns HTTP 409.

### Suite 3: Concurrency & Local MongoDB ACID Invariants
- **IT-CONC-01 (Slot Overbooking Prevention):**
  - Setup: `AvailabilitySlot` with `bookedCount: 0`, `capacity: 1`. (Aligned with `Catalogue.ts` schema).
  - Action: Fire 10 concurrent HTTP requests (`Promise.all`) to `POST /v1/bookings`.
  - Measurable Assertion: Exactly 1 request returns HTTP 201; exactly 9 requests return HTTP 409; `slot.bookedCount` in database equals 1.
- **IT-CONC-02 (Transaction Rollback on Error):**
  - Setup: Force failure during booking insertion inside transaction.
  - Measurable Assertion: Transaction aborts; `slot.bookedCount` remains 0.

### Suite 4: Dual-System Payment Reconciliation
- **IT-PAY-01 (Cross-Booking Signature Replay Rejection):**
  - Setup: Booking A has order `order_A` (₹100). Booking B has order `order_B` (₹5,000).
  - Action: Submit `POST /v1/payments/verify` for Booking B passing `razorpayOrderId: order_A` and valid signature for `order_A`.
  - Measurable Assertion: Returns HTTP 400 (`"Payment order does not match this booking"`). Booking B remains `PENDING_PAYMENT`.
- **IT-PAY-02 (Valid Client Verification Flow):**
  - Action: Submit valid verification matching `bookingId` and `providerOrderId`.
  - Measurable Assertion: Returns HTTP 200; `Payment.status` becomes `CAPTURED`; `Booking.status` becomes `CONFIRMED`.
- **IT-PAY-03 (Asynchronous Webhook Idempotency):**
  - Action: Send `payment.captured` webhook for `order_A` twice with identical `x-razorpay-event-id`.
  - Measurable Assertion: First webhook returns HTTP 200 and captures payment; second webhook returns HTTP 200 with `"Already processed"`; exactly one `PaymentEvent` record exists in database.
- **IT-PAY-04 (Reconciliation Cron Execution):**
  - Setup: Booking in `PENDING_PAYMENT`; Payment record in `ORDER_CREATED`; external Razorpay reports payment `captured`.
  - Action: Invoke `reconcileStrandedPayments()` job.
  - Measurable Assertion: Payment transitions to `CAPTURED`; Booking transitions to `CONFIRMED`; job assignment is triggered.

### Suite 5: Dispatch & Job Board Synchronization
- **IT-DISP-01 (Job Board Visibility):**
  - Setup: Confirm booking. Trigger `autoAssignPartner`.
  - Measurable Assertion: `Booking.status` is `PARTNER_ASSIGNED`; an `Assignment` document exists with `partnerUid: partner.uid`, `dispatchRing: 1`, and `status: "ASSIGNED"`; `GET /v1/partner/jobs` for that partner returns the booking.

### Suite 6: End-to-End Lifecycle & Contract Compatibility
- **IT-E2E-01 (Full Customer Lifecycle Flow):**
  - Steps: Quote -> Slot Reservation -> Booking -> Order Creation -> Payment Verify -> Auto-Dispatch -> Partner Visibility.
  - Measurable Assertion: Complete journey passes sequentially; booking status transitions from `PENDING_PAYMENT` to `CONFIRMED` to `PARTNER_ASSIGNED`.
- **IT-E2E-02 (Customer Cancellation & Slot Recovery):**
  - Setup: Confirmed booking.
  - Action: Customer sends `POST /v1/bookings/:bookingId/cancel`.
  - Measurable Assertion: Returns HTTP 200; `Booking.status` becomes `CANCELLED`; `AvailabilitySlot.bookedCount` decrements from 1 to 0; associated `Assignment.status` becomes `CANCELLED`.
- **IT-CONTRACT-QUOTE-01 (Mobile Review Payload Compatibility):**
  - Action: Pass the exact JSON structure output by `CheckoutReviewScreen.tsx` (with `taskOptionId`, `qty`, `unitPaise`, and `addOnIds`) to quote verification.
  - Measurable Assertion: Request succeeds with HTTP 201 (zero 409 canonical hash mismatches).
