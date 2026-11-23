# ZOASSIST MASTER SPECIFICATION CHANGELOG

**Document ID:** ZA-SPEC-LOG-001  
**Authority:** Chief Orchestrator & Product Owner  
**Current Specification Version:** 1.1.0  
**Baseline Specification Version:** 1.0.0 (`MASTER_SPECIFICATION_v1.0.md`)  

---

## Change Log Summary

| Version | Date | Author / Agent | Changes Summary | Status |
|---|---|---|---|---|
| **1.0.0** | 2026-11-14 | Chief Orchestrator | Original baseline master specification (Parts 1–17, 115 Canonical Requirements). | BASELINE |
| **1.1.0** | 2026-11-19 | Chief Orchestrator | Systematic Specification-Gap Audit & Master Expansion across 12 required domains (§5.1–§5.12). Added Parts 18–29, expanded requirements register to machine-readable JSON format, documented outstanding Product Owner decision gates, and preserved backward traceability. | ADOPTED |
| **1.1.1** | 2026-11-23 | Antigravity | Worker App Demo Login & Developer OTP Support (TSK-WORKER-DEMO-LOGIN-001): Implemented 'Login as Demo Worker' dev button, credentials autofill, deterministic OTP testing helper, /v1/partner/auth/demo-config & demo-login endpoints, and server-authoritative security gating. | ADOPTED |

---

## Detailed Version History

### Version 1.1.0 (2026-11-19) — Systematic Specification-Gap Expansion

#### 1. Added Domains & Parts
- **Part 18 (§5.1) Commercial and Financial Rules:**
  - Standardized integer paise arithmetic, rounding half-up, and zero floating-point money storage.
  - Formulated pricing model: Base pricing + Task options + Add-ons + Pro-rated duration extensions.
  - Formulated GST tax treatment (18% GST: 9% CGST + 9% SGST / 18% IGST) subject to professional tax review; 1% Section 194-O TDS withholding on gross partner payouts.
  - Standardized Coupon allocation (flat vs percentage, minimum order, maximum discount cap, platform funded vs partner funded, single-use per customer, server-bound to quoteToken).
  - Standardized Partner remuneration: 80% partner split / 20% platform commission on base and extensions.
  - Platform GMV and Net Revenue authoritative accounting definitions.
  - Multi-visit pass prepaid redemption and atomic cancellation restitution.
  - Refund eligibility tiers: full refund before dispatch; pro-rated / cancellation fee within 2 hours of slot; gateway refund execution vs wallet/pass credit.
  - Weekly partner payout settlement batch state machine (`PENDING` -> `PROCESSING` -> `SETTLED`) with bank UTR transaction references.

- **Part 19 (§5.2) Booking and Dispatch Rules:**
  - Booking creation and confirmation atomic slot decrement and quote token binding.
  - 10-minute abandoned checkout reservation TTL with automated sweeper daemon.
  - Concentric distance ring dispatch algorithm (<3km Ring 1, 3–7km Ring 2, 7–15km Ring 3).
  - 45-second circular SVG countdown per candidate, candidate exclusion on reject/timeout, automatic concentric escalation.
  - Atomic Compare-And-Swap (CAS) assignment acceptance (`isAssigned = false`), 410 `OFFER_EXPIRED` handling.
  - Partner/Customer no-show, late arrival, manual admin re-dispatch, and cancellation windows.

- **Part 20 (§5.3) Safety and Incident Management:**
  - Dual-track SOS emergency flow for customers and partners.
  - Native phone dialer intent invocation (`tel:112` or designated safety line) with zero network dependency.
  - P0 safety incident creation and operations response target (< 5 min SLA).
  - Instant partner duty eviction and active job offline lock upon safety suspension.
  - Restricted-access incident evidence logging and audit trail.

- **Part 21 (§5.4) Privacy and Compliance:**
  - Personal data inventory (PII, location, financials, KYC documents).
  - Doorstep address privacy masking prior to partner status `ARRIVED`.
  - Public partner catalogue phone masking (`+91 ******3210`).
  - Sensitive document handling: Aadhaar / PAN tokenized; bank accounts masked (`••••••••1234`).
  - Ephemeral GPS tracking breadcrumb 24-hour purge.
  - DPDPA 2023 compliance notes flagged for qualified legal counsel review.

- **Part 22 (§5.5) Security Architecture:**
  - OWASP API Security Top 10 threat model and defense matrix.
  - Trust boundaries and fail-closed RBAC middleware (`requireAuth`, `requireRole`, `requireAdminAuth`, `requirePartnerAuth`).
  - Cryptographic quote integrity: HMAC-SHA256 signature with canonical item hash and 15-minute TTL.
  - Payment signature verification and webhook deduplication via unique `WebhookEvent` indices.
  - Session and token lifecycle: max 90-day validity, session checking with fail-closed 503 if session store unreachable.
  - Content Security Policy (CSP), timingSafeEqual on keys and OTPs, stored-XSS sanitization via `escapeHtml` and `escapeJsAttr`.

- **Part 23 (§5.6) Notifications and Communications:**
  - Event-to-notification matrix (OTP, booking confirmation, dispatch, arrival, start/end OTP, payments, refunds, payouts).
  - Retries, idempotency, delivery logging, and fallback notification channels.

- **Part 24 (§5.7) Reliability and Disaster Recovery:**
  - Service-Level Objectives (SLOs): 99.9% uptime for core booking/dispatch API; <50ms catalogue latency; <200ms checkout.
  - RTO < 1 hour, RPO < 15 minutes; automated MongoDB backups.
  - Background job retries, queue recovery, orphan assignment sweepers.

- **Part 25 (§5.8) Data and API Governance:**
  - Canonical source of truth definitions for all core entities.
  - Standardized error envelope `{ error: { code, message, details, requestId } }`.
  - API versioning policy (`/v1/`), pagination contracts, and rate limiting rules.
  - Idempotency contract: `Idempotency-Key` header with customer-scoped compound index.

- **Part 26 (§5.9) Product Analytics and Operations:**
  - Authoritative formulas for GMV, Net Revenue, Take Rate, Active Customers, Active Partners, Partner Utilization, Assignment Success Rate, and Cancellation Rate.

- **Part 27 (§5.10) Release and Delivery Engineering:**
  - Multi-tier environment architecture (`development`, `staging`, `production`).
  - Fail-closed environment validation gate (`lib/env-validator.ts`).
  - Staged rollouts, release acceptance criteria, and rollback runbooks.

- **Part 28 (§5.11) Accessibility and Device Quality:**
  - WCAG 2.2 AA compliance standards, 4.5:1 text contrast, minimum 44x44pt touch bounding boxes.
  - Screen reader accessibility labels, dynamic text scaling, and low-memory device resilience.

- **Part 29 (§5.12) Product Scope and Boundaries:**
  - Local MVP scope vs Production Release scope.
  - Identification of Gated items requiring explicit human authorization (`GATE-2` real payments, `GATE-5` real SMS billing).

---

## Traceability to Baseline

All 115 original requirements defined in Version 1.0.0 (`ZA-VIS`, `ZA-UX`, `ZA-CUS`, `ZA-PAR`, `ZA-ADM`, `ZA-MAP`, `ZA-API`, `ZA-DAT`, `ZA-PAY`, `ZA-SEC`, `ZA-PRI`, `ZA-PERF`, `ZA-ACC`, `ZA-DEV`, `ZA-QA`, `ZA-OPS`, `ZA-REL`, `ZA-ORC`) remain completely preserved with zero deletions or weakenings. Version 1.1.0 introduces detailed functional and architectural specifications that operationalize these requirements into verifiable implementation criteria.
