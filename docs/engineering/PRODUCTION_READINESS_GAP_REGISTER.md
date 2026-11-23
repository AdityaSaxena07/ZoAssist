# ZOASSIST — COMPREHENSIVE PRODUCTION READINESS GAP REGISTER
**Document Reference:** `ZO-GAP-PROD-001`  
**Authoritative Baseline:** Master Specification Parts 18–29 (v1.1.0) & Live Monorepo Codebase  
**Auditor:** Chief Engineering Orchestrator & Autonomous Senior Verification Engineer  
**Date:** 2026-11-23  
**Status:** ACTIVE & AUTHORITATIVE  

---

## 1. Executive Summary & Verification Methodology

This register provides an exhaustive, evidence-based audit of ZoAssist's production readiness across all 12 Master Specification domains (Parts 18–29). Every requirement has been evaluated against live source code in `apps/backend`, `apps/mobile`, and `apps/backend/src/admin`, cross-referenced with automated test suites and real browser DevTools verification.

### Status Definitions:
- **`IMPLEMENTED & VERIFIED`**: Production code exists, automated tests pass, adversarial edge cases verified, zero remaining defects.
- **`PARTIALLY IMPLEMENTED (STAGE 79 TARGET)`**: Production code exists for core path, but residual edge cases, compliance artifacts (e.g. Credit Notes), or crash failure windows require hardening.
- **`BLOCKED (EXTERNAL CREDENTIALS)`**: Requires live third-party production credentials (e.g. Razorpay live production merchant account, production Firebase SMS gateway) beyond local development scope.

---

## 2. Exhaustive Domain-by-Domain Audit (Parts 18–29)

### Part 18: Commercial and Financial Rules (Domain 5.1)

| Req ID | Requirement Description | Implementation State | Evidence / Code References | Status | Severity |
|---|---|---|---|---|---|
| **FIN-01** | Non-negative integer paise precision standard across all models and calculation engines. | Full compliance. `Booking`, `Invoice`, `Payment`, `Quote` use integer paise. No floating-point math in financial calculations. | `models/Invoice.ts`, `models/Booking.ts`, `services/invoice.ts` | **IMPLEMENTED & VERIFIED** | Low |
| **FIN-02** | Half-up integer rounding (`Math.round`) applied at each step before summation. | Full compliance. Net taxable subtotal, total tax, CGST/SGST split use integer rounding. | `services/invoice.ts` L99-L112 | **IMPLEMENTED & VERIFIED** | Low |
| **FIN-03** | Indian Financial Year boundary calculation (April 1 to March 31 rollover). | Full compliance. `calculateFinancialYear` correctly maps March 31 to previous FY and April 1 to new FY. | `services/invoice.ts` L14-L37, `invoice-lifecycle-and-gst-compliance.test.ts` | **IMPLEMENTED & VERIFIED** | Medium |
| **FIN-04** | Sequential, financial-year-scoped GST invoice numbering (`ZA-FY2627-XXXXXX`). | Atomic counter via `InvoiceSequence.findByIdAndUpdate`. Formats with 6-digit zero padding. | `services/invoice.ts` L43-L55, `models/Invoice.ts` | **IMPLEMENTED & VERIFIED** | High |
| **FIN-05** | Indian GST rate discrimination (18% IGST for Inter-State vs 9% CGST + 9% SGST for Intra-State). | Full compliance. Discriminates between Uttar Pradesh (supplier state code 09) and Karnataka/other states (code 29). | `services/invoice.ts` L58-L69, L107-L113 | **IMPLEMENTED & VERIFIED** | High |
| **FIN-06** | Digital, print-ready, XSS-safe GST Tax Invoice HTML rendering with official SAC 998533. | Full compliance. Context-safe escaping (`escapeHtml`), `@media print` rules, amount in words in Indian currency. | `services/invoice.ts` L286-L587 | **IMPLEMENTED & VERIFIED** | High |
| **FIN-07** | Section 34 CGST Act Statutory Credit Notes for Cancellations & Partial/Full Refunds. | **Gap Identified**. When bookings are refunded, invoice status is set to `REFUNDED`, but no formal GST Credit Note (`ZA-CN-FY2627-XXXXXX`) document is generated or retrievable. | `services/invoice.ts`, `routes/admin.ts`, `routes/bookings.ts` | **PARTIALLY IMPLEMENTED (STAGE 79 TARGET)** | **High** |
| **FIN-08** | Invoice Sequence Concurrency Gap Prevention & GSTR-1 Table 13 Void Tracking. | **Gap Identified**. Under high concurrent requests for the same booking, a sequence number can be incremented before CAS deduplication, causing skipped numbers in statutory audit. | `services/invoice.ts` L43-L55, L239-L250 | **PARTIALLY IMPLEMENTED (STAGE 79 TARGET)** | **Medium** |
| **FIN-09** | Section 194-O 1% TDS withholding and partner net payout calculation. | Full compliance. Calculates 80% partner split, withholds 1% TDS, enforces valid PAN requirement. | `routes/admin.ts`, `services/analytics.ts` | **IMPLEMENTED & VERIFIED** | Medium |
| **FIN-10** | Multi-visit pass atomic redemption, zero-total invariant (`QTE-01`), and restitution (`QTE-05`). | Full compliance. Verified atomic decrement on booking, visit restoration on cancellation, zero cash refund. | `services/pass-restoration.ts`, `security-r3-pass-integrity.test.ts` | **IMPLEMENTED & VERIFIED** | High |

---

### Part 19: Booking and Dispatch Engine (Domain 5.2)

| Req ID | Requirement Description | Implementation State | Evidence / Code References | Status | Severity |
|---|---|---|---|---|---|
| **DIS-01** | Full booking lifecycle state machine (`CONFIRMED` -> `ASSIGNED` -> `EN_ROUTE` -> `ARRIVED` -> `IN_PROGRESS` -> `COMPLETED`). | Full compliance. Enforced across backend routes and partner client. | `models/Booking.ts`, `routes/bookings.ts`, `routes/partner.ts` | **IMPLEMENTED & VERIFIED** | High |
| **DIS-02** | 10-Minute Abandoned Checkout Hold TTL Sweeper (`TD-03`). | Full compliance. `sweepExpiredPendingBookings` runs periodically, releases slot holds and unclaims coupons. | `partner-assignment.ts` L80-L150 | **IMPLEMENTED & VERIFIED** | Medium |
| **DIS-03** | Concentric Ring Dispatch Algorithm (<3km Ring 1, 3-7km Ring 2, 7-15km Ring 3). | Full compliance. Strict 15km perimeter cutoff. No fallback beyond 15km. | `partner-assignment.ts`, `instant-dispatch-engine.test.ts` | **IMPLEMENTED & VERIFIED** | High |
| **DIS-04** | 45-Second Specialist Offer Lifecycle with circular countdown and CAS concurrency. | Full compliance. Real-time timer on partner app. Atomic `findOneAndUpdate` prevents double-assignment. | `routes/partner.ts`, `partner-accept-concurrency.test.ts` | **IMPLEMENTED & VERIFIED** | High |
| **DIS-05** | Dual-OTP Handover Security (Start-OTP on arrival, End-OTP on service completion). | Full compliance. 4-digit CSPRNG OTPs, max 5 failed attempts lockout, customer verification. | `routes/partner.ts`, `routes/bookings.ts` | **IMPLEMENTED & VERIFIED** | High |

---

### Part 20: Safety and Incident Management (Domain 5.3)

| Req ID | Requirement Description | Implementation State | Evidence / Code References | Status | Severity |
|---|---|---|---|---|---|
| **SAF-01** | Zero network dependency in-app Emergency SOS dialing (`tel:112`). | Full compliance. Direct OS dialer intent executed immediately without awaiting API response. | `apps/mobile/app/booking/[bookingId].tsx` | **IMPLEMENTED & VERIFIED** | Critical |
| **SAF-02** | Parallel silent SOS incident telemetry emission to backend. | Full compliance. Emits coordinates, battery, and role payload asynchronously to `POST /v1/safety/sos`. | `routes/safety.ts`, `models/SafetyIncident.ts` | **IMPLEMENTED & VERIFIED** | Critical |
| **SAF-03** | Operations Command Center P0 visual beacon & Web Audio dual-tone siren (880Hz / 659.25Hz). | Full compliance. High-urgency visual beacon mounted in topbar, dual-tone A5/E5 audio synthesis. | `apps/backend/src/admin/admin.js`, `admin.css`, `index.html` | **IMPLEMENTED & VERIFIED** | Critical |
| **SAF-04** | Real-time 300-second (5-minute) SLA countdown ticker with overdue escalation flags. | Full compliance. Exact wall-clock countdown, turns amber at 60s, red at 0s, and counts overdue seconds. | `apps/backend/src/admin/admin.js` L320-L358, `safety-siren-and-sla-countdown.test.ts` | **IMPLEMENTED & VERIFIED** | High |
| **SAF-05** | AudioContext Autoplay Unblock & Operator Click Lifecycle Resumption. | **Gap Identified**. AudioContext resumes on click, but if an active P0 is unacknowledged, audio synthesis must be triggered immediately rather than awaiting next polling tick. | `apps/backend/src/admin/admin.js` L501-L505 | **PARTIALLY IMPLEMENTED (STAGE 79 TARGET)** | **Medium** |
| **SAF-06** | Vestibular & Photosensitive Motion Accessibility (`prefers-reduced-motion`). | **Gap Identified**. Siren beacon CSS animations must respect operator's reduced motion settings with solid border fallbacks. | `apps/backend/src/admin/admin.css` L470-L510 | **PARTIALLY IMPLEMENTED (STAGE 79 TARGET)** | **Medium** |

---

### Part 21: Privacy and Compliance (Domain 5.4)

| Req ID | Requirement Description | Implementation State | Evidence / Code References | Status | Severity |
|---|---|---|---|---|---|
| **PRI-01** | Doorstep Privacy Masking (flat number, house name, and phone masked until `ARRIVED`). | Full compliance. Implemented in partner assignment formatting and booking detail endpoints. | `partner-assignment.ts`, `routes/partner.ts` | **IMPLEMENTED & VERIFIED** | High |
| **PRI-02** | 24-Hour Ephemeral Location Data Purge via MongoDB TTL Index. | Full compliance. `PartnerLocationBreadcrumb` has `{ expireAfterSeconds: 86400 }` index on `createdAt`. | `models/PartnerLocationBreadcrumb.ts` | **IMPLEMENTED & VERIFIED** | High |
| **PRI-03** | Indian DPDPA 2023 customer data export (`/account/export`) and right to erasure (`/account/delete`). | Full compliance. Secure endpoints with identity verification and cascading anonymization. | `routes/auth.ts`, `routes/user.ts` | **IMPLEMENTED & VERIFIED** | High |

---

### Part 22: Security Architecture (Domain 5.5)

| Req ID | Requirement Description | Implementation State | Evidence / Code References | Status | Severity |
|---|---|---|---|---|---|
| **SEC-01** | Cryptographic HMAC Quote Token Binding (signing canonical items hash, price, customer, area). | Full compliance. Prevents tampering, price modification, and cross-customer replay. | `services/quote.ts`, `security-r4-quote-binding.test.ts` | **IMPLEMENTED & VERIFIED** | Critical |
| **SEC-02** | Content Security Policy (CSP) & context-safe HTML escaping across all web views. | Full compliance. Helmet CSP headers, context-safe template escaping, safeUrl protocol whitelist. | `apps/backend/src/index.ts`, `admin.js`, `services/invoice.ts` | **IMPLEMENTED & VERIFIED** | Critical |
| **SEC-03** | Admin Console Role-Based Access Control (RBAC) & Timing-Safe Secret Validation. | Full compliance. Constant-time crypto comparison, session token gating, privilege boundaries. | `middleware/auth.ts`, `routes/admin.ts` | **IMPLEMENTED & VERIFIED** | High |

---

### Part 23: Notifications and Communications (Domain 5.6)

| Req ID | Requirement Description | Implementation State | Evidence / Code References | Status | Severity |
|---|---|---|---|---|---|
| **NOT-01** | Unified Multi-Channel Notification Dispatcher (FCM Push, SMS, WhatsApp, Email). | Full compliance. Provider-independent architecture with dev mock fallback and production FCM support. | `services/push-delivery.ts`, `notification-delivery-e2e.test.ts` | **IMPLEMENTED & VERIFIED** | High |
| **NOT-02** | Recipient Notification Preferences & Emergency Safety Alert Bypass Invariant. | Full compliance. Honors user mute settings for marketing/updates, but safety alerts bypass all mutes. | `services/notifications.ts`, `push-token-lifecycle.test.ts` | **IMPLEMENTED & VERIFIED** | High |

---

### Part 24: Reliability and Disaster Recovery (Domain 5.7)

| Req ID | Requirement Description | Implementation State | Evidence / Code References | Status | Severity |
|---|---|---|---|---|---|
| **REL-01** | Durable Marketplace Outbox Journal with Generational Deduplication (`REC-${type}-${id}-${gen}`). | Full compliance. Recovers from worker crashes, prevents duplicate processing, distributed lease fencing. | `services/outbox-journal.ts`, `marketplace-lifecycle-recovery.test.ts` | **IMPLEMENTED & VERIFIED** | Critical |
| **REL-02** | Distributed Lease Fencing with atomic CAS on task completion/failure. | Full compliance. Guards against zombie workers and lease expiration races. | `services/outbox-journal.ts` L180-L240 | **IMPLEMENTED & VERIFIED** | High |
| **REL-03** | Financial Sentry Hardening (queries gateway for captured payments before voiding bookings). | Full compliance. Prevents uncollected revenue leakage on abandoned checkout sweeps. | `partner-assignment.ts` L100-L140 | **IMPLEMENTED & VERIFIED** | Critical |

---

### Part 25: Data and API Governance (Domain 5.8)

| Req ID | Requirement Description | Implementation State | Evidence / Code References | Status | Severity |
|---|---|---|---|---|---|
| **GOV-01** | Standard Error Response Envelope with machine-readable error codes and requestId tracking. | Full compliance. All errors wrapped in `{ error: { code, message, requestId } }`. | `middleware/errorHandler.ts` | **IMPLEMENTED & VERIFIED** | Medium |
| **GOV-02** | End-to-End Idempotency Engine (`Idempotency-Key` header with 24h TTL cache). | Full compliance. Compound index `{ customerUid: 1, idempotencyKey: 1 }`, handles concurrent races with 409. | `middleware/idempotency.ts`, `idempotency-end-to-end.test.ts` | **IMPLEMENTED & VERIFIED** | High |

---

### Part 26: Product Analytics and Metrics (Domain 5.9)

| Req ID | Requirement Description | Implementation State | Evidence / Code References | Status | Severity |
|---|---|---|---|---|---|
| **ANA-01** | Authoritative Operational Metrics Service (GMV, 20% Net Revenue, Take Rate, Utilization). | Full compliance. Exact mathematical formulas, division-by-zero protection, time-bucketed aggregation. | `services/analytics.ts`, `analytics-and-metrics.test.ts` | **IMPLEMENTED & VERIFIED** | High |
| **ANA-02** | Admin Operations Analytics View & Timeframe Filtering (Day, Week, Month, All-Time). | Full compliance. Interactive charts and KPIs in admin operations console. | `apps/backend/src/admin/admin.js` L2100-L2250 | **IMPLEMENTED & VERIFIED** | Medium |

---

### Part 27: Release and Delivery Engineering (Domain 5.10)

| Req ID | Requirement Description | Implementation State | Evidence / Code References | Status | Severity |
|---|---|---|---|---|---|
| **REL-04** | Fail-Closed Environment Variable Boot Gate (`lib/env-validator.ts`). | Full compliance. Server refuses to boot if required secrets or database URIs are missing or malformed. | `lib/env-validator.ts`, `security-r1-env-gate.test.ts` | **IMPLEMENTED & VERIFIED** | Critical |
| **REL-05** | Production Gate Clearances (`GATE-2` Live Razorpay, `GATE-5` Live Firebase SMS). | External dependency. Requires production merchant credentials and authorized SMS sender IDs. | Project State documentation | **BLOCKED (EXTERNAL CREDENTIALS)** | High |

---

### Part 28: Accessibility and Device Quality (Domain 5.11)

| Req ID | Requirement Description | Implementation State | Evidence / Code References | Status | Severity |
|---|---|---|---|---|---|
| **ACC-01** | WCAG 2.1 Level AA color contrast ratios (>= 4.5:1 text, >= 3:1 graphical objects). | Full compliance. Colors verified across mobile screens and admin dashboard. | `theme/colors.ts`, `admin.css` | **IMPLEMENTED & VERIFIED** | Medium |
| **ACC-02** | Minimum 44x44 pt interactive touch targets across customer and worker interfaces. | Full compliance. Responsive touch padding and layout envelopes. | `components/Button.tsx`, `components/Input.tsx` | **IMPLEMENTED & VERIFIED** | Medium |

---

### Part 29: Product Scope and Boundaries (Domain 5.12)

| Req ID | Requirement Description | Implementation State | Evidence / Code References | Status | Severity |
|---|---|---|---|---|---|
| **SCP-01** | Clean Local MVP boundary with full end-to-end customer and worker journey demonstration. | Full compliance. Tested and operational across web, mobile viewports, and admin console. | `MASTER_SPECIFICATION.md` Part 29 | **IMPLEMENTED & VERIFIED** | High |

---

## 3. Prioritized Engineering Action Plan (Stage 79 Targets)

From the exhaustive gap audit, three high-value production-readiness enhancements are identified for immediate implementation in Stage 79:

1. **GST Credit Note Engine (`InvoiceCreditNote`)**:
   - Create Mongoose model `CreditNote` with sequential financial year numbering (`ZA-CN-FY2627-XXXXXX`).
   - Implement Credit Note calculation and generation upon full/partial refund or booking cancellation.
   - Add customer and admin endpoints: `GET /v1/bookings/:bookingId/credit-note` (JSON/HTML).
   - Render official print-ready GST Credit Note HTML document in compliance with Section 34 of the CGST Act.
2. **Invoice Sequence Reservation & Statutory Void Tracking**:
   - Prevent sequence number waste during concurrent requests by requiring an atomic CAS lock on `Booking` (`invoiceGenerationStatus: "PENDING"`) before sequence allocation.
   - Introduce `InvoiceVoidLedger` collection to record any spoiled or cancelled sequence numbers to fulfill GSTR-1 Table 13 statutory reporting requirements.
3. **Admin Operations Safety Siren & Accessibility Hardening**:
   - Wire document click handler in `admin.js` to immediately trigger `safetyMonitor.startSiren()` if an active unacknowledged P0 exists once the `AudioContext` is unlocked.
   - Add `@media (prefers-reduced-motion: reduce)` in `admin.css` to disable high-frequency siren pulsing for operators with motion sensitivity, substituting high-contrast solid warning indicators.
