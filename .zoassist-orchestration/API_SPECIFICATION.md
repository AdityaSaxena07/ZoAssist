# ZOASSIST REST API SPECIFICATION

**Document ID:** ZA-API-SPEC-001  
**Authority:** Integration & API Test Lead  
**Related Documents:** [API_VERIFICATION_REGISTER.md](file:///Users/saxena/Downloads/ZoAssist-main/.zoassist-orchestration/API_VERIFICATION_REGISTER.md), [ARCHITECTURE.md](file:///Users/saxena/Downloads/ZoAssist-main/.zoassist-orchestration/ARCHITECTURE.md)  
**Status:** **ACTIVE & OPERATIONAL**  

---

## 1. Overview & Protocol Standards

- **Base URL:** `http://localhost:4000/v1` (Local) / `https://api.zoassist.com/v1` (Production)
- **Transport:** HTTPS with TLS 1.3
- **Authentication:** Bearer JWT in `Authorization` header (`Bearer <token>`)
- **Admin Auth:** `x-admin-key` header with constant-time comparison
- **Correlation:** `x-request-id` header generated or propagated on every request
- **Idempotency:** Supported via `Idempotency-Key` header on state mutations

---

## 2. API Namespaces & Endpoints Summary (66 Endpoints across 15 Namespaces)

### 2.1 Public & System
- `GET /v1/health` — System uptime and MongoDB connectivity status.
- `GET /v1/ready` / `GET /v1/health/ready` — Deep readiness probe with database ping latency.

### 2.2 Authentication (`/v1/auth`)
- `POST /v1/auth/request-otp` — Request 6-digit phone OTP with 60s cooldown.
- `POST /v1/auth/verify-otp` — Verify OTP and obtain JWT session token.
- `GET /v1/auth/household` — Query registered household profiles.
- `POST /v1/auth/household` — Create or switch household profile.
- `POST /v1/auth/account/delete` — GDPR/DPDPA account deletion.

### 2.3 Service Catalogue (`/v1/services`, `/v1/service-areas`)
- `GET /v1/services` — Full service catalogue with active task options and add-ons.
- `GET /v1/services/:id` — Service details by ID.
- `GET /v1/service-areas` — List of operational geofences and bounding boxes.

### 2.4 Quotes & Pricing (`/v1/quotes`)
- `POST /v1/quotes` — Cryptographic quote calculation with HMAC token signing.

### 2.5 Bookings (`/v1/bookings`)
- `POST /v1/bookings` — Create booking with quoteToken verification.
- `GET /v1/bookings` — List authenticated user's bookings.
- `GET /v1/bookings/:id` — Single booking details with tracking status.
- `POST /v1/bookings/:id/cancel` — Cancel booking with tiered refund triage.
- `POST /v1/bookings/:id/review` — Submit star rating and review (COMPLETED only).

### 2.6 Payments & Refunds (`/v1/payments`)
- `POST /v1/payments/orders` — Create Razorpay order bound to booking.
- `POST /v1/payments/verify` — Verify gateway payment signature and capture state.
- `POST /v1/payments/webhook` — Durable Razorpay webhook ingestion.

### 2.7 Partner Specialist (`/v1/partner`)
- `POST /v1/partner/request-otp` / `verify-otp` — Specialist phone authentication.
- `GET /v1/partner/dashboard` — Specialist dashboard with duty toggle and active job.
- `POST /v1/partner/availability` — Toggle duty state (`AVAILABLE` vs `OFFLINE`).
- `GET /v1/partner/jobs/:id` — Assigned job details with doorstep privacy masking.
- `POST /v1/partner/jobs/:id/accept` — Atomic CAS job claim.
- `POST /v1/partner/jobs/:id/reject` — Reject offer and trigger concentric re-dispatch.
- `POST /v1/partner/jobs/:id/status` — Update transit status (`EN_ROUTE`, `ARRIVED`).
- `POST /v1/partner/jobs/:id/verify-otp` — Verify Start-OTP or End-OTP.
- `POST /v1/partner/location` — Emit real-time GPS telemetry (bearing, speed).
- `GET /v1/partner/earnings` — Authoritative earnings breakdown (80/20 split, 1% TDS).
- `GET /v1/partner/history` — Completed job history.

### 2.8 Subscriptions & Passes (`/v1/subscriptions`)
- `GET /v1/subscriptions/passes` — Customer active multi-visit pass balances.
- `POST /v1/subscriptions/passes/purchase` — Purchase multi-visit pass pack.

### 2.9 Customer Support (`/v1/support`)
- `POST /v1/support/tickets` — Submit support ticket linked to booking.
- `GET /v1/support/tickets` — View ticket triage status and responses.

### 2.10 Admin Operations (`/v1/admin`)
- `GET /v1/admin/overview` — Real-time platform KPI metrics and alerts.
- `GET /v1/admin/bookings` — 360° bookings management ledger with search/filters.
- `POST /v1/admin/bookings/:id/auto-assign` — Manual trigger of concentric dispatch.
- `POST /v1/admin/bookings/:id/unassign` — Release assigned specialist back to pool.
- `GET /v1/admin/partners` — Specialist roster with live duty states and payouts.
- `GET /v1/admin/payments` — Transaction ledger with filter by status/booking.
- `POST /v1/admin/payments/:id/refund` — Administrative refund mutation.
- `GET /v1/admin/payouts/generate` — Generate weekly partner payout batch.
- `POST /v1/admin/payouts/:id/settle` — Settle payout with Bank UTR reference.
- `GET /v1/admin/rbac/permissions` — Introspect admin role permissions.
- `GET /v1/admin/audit-logs` — Immutable audit log of administrative actions.
