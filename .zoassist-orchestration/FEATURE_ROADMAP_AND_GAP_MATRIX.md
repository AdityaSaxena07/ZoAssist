# ZOASSIST — PRIORITIZED FEATURE ROADMAP & GAP MATRIX
## Strategic Implementation Plan Based on Snabbit & Pronto Benchmark Findings

**Document Reference:** `ZO-FEATURE-ROADMAP-001`  
**Author:** Chief Orchestrator (Agent 1) on behalf of Feature Gap Analyst (Agent 3) & Implementation Engineer (Agent 4)  
**Date:** 2026-11-14  
**Target Milestone:** Post-Phase 0 Product Feature Development

---

## 1. Executive Summary

This roadmap prioritizes the complete customer booking journey and operational trust loop inspired directly by the static discoveries in Snabbit and Pronto. 

Development is sequenced into five (5) focused, independently testable Epics:
1. **Epic 1 (P0 — Immediate):** Live Service Delivery & Dual-OTP Verification Protocol (Check-In & Check-Out OTP, Live Partner ETA, Progress Stepper).
2. **Epic 2 (P1):** Dynamic In-Service Extensions & Real-Time Bill Recalculation (15/30 min extension cards).
3. **Epic 3 (P1):** Society & Micro-Geofenced Gated Community Discovery (Society polygon maps, tower/flat picker, gate instructions).
4. **Epic 4 (P2):** Multi-Visit Offer Packs & Subscription Pass Checkout Deduction (Pre-purchased visit bundles).
5. **Epic 5 (P2):** Payment Gateway State Hardening & Webhook Reconciliation (Dual-system consistency & auto-refunds).

---

## 2. Detailed Epic Specifications & Technical Mappings

### Epic 1 (P0): Live Service Delivery & Dual-OTP Verification Protocol

- **User Journey:** Customer books a service -> Specialist is assigned -> Specialist arrives at doorstep -> Customer mobile app presents 4-digit **Check-in OTP** -> Partner enters OTP to start timer -> Status advances to `IN_PROGRESS` with live elapsed countdown -> Service finishes -> Customer presents **Check-out OTP** to partner -> Status advances to `COMPLETED` -> Rating & Tip nudge appears.
- **Existing Implementation:**
  - Backend has booking lifecycle states (`CONFIRMED`, `PARTNER_ASSIGNED`, `PARTNER_EN_ROUTE`, `PARTNER_ARRIVED`, `IN_PROGRESS`, `COMPLETED`) in `apps/backend/src/models/Booking.ts`.
  - Concentric partner assignment exists in `apps/backend/src/services/partner-assignment.ts`.
  - Mobile has detail invoice view in `apps/mobile/app/booking/[bookingId].tsx` with 4-second polling.
- **Missing Functionality:**
  - Secure generation of 4-digit `startOtp` and `endOtp` upon booking confirmation.
  - Partner verification endpoint: `POST /v1/partner/bookings/:id/verify-otp` (type: `START` | `END`).
  - Partner ETA estimation calculation and coordinates on booking response.
  - Mobile UI: High-contrast OTP Card (matching Pronto `BookingPlacedStatusOtpCard`) and 5-stage visual progress stepper (`BookingPlacedStatusProgressBar`).
- **Affected Files & API Contracts:**
  - `apps/backend/src/models/Booking.ts`: Add `startOtp`, `endOtp`, `startedAt`, `completedAt`, `partnerLocation`, `estimatedArrivalMinutes`.
  - `apps/backend/src/routes/bookings.ts`: Return OTPs to authorized customer only; hide from unassigned partners.
  - `apps/backend/src/routes/partner.ts`: Implement `POST /v1/partner/bookings/:bookingId/verify-otp`.
  - `apps/mobile/app/booking/[bookingId].tsx`: Render `OtpVerificationCard`, `LiveEtaBanner`, and `StatusProgressBar`.
- **Dependencies:** Preserved salted crypto utilities (`node:crypto`), existing MongoDB schema.
- **Acceptance Criteria:**
  - Status cannot transition to `IN_PROGRESS` without valid `startOtp`.
  - Status cannot transition to `COMPLETED` without valid `endOtp`.
  - Customer app displays OTP prominently when partner arrives.
- **Test Strategy:**
  - *Unit:* OTP generation entropy, hash comparison.
  - *Integration:* API flow: Create -> Assign -> Verify Start OTP -> Verify End OTP.
  - *Device:* Render testing on low-end Android (480x800) and iOS.
- **Security & Regression Risks:** Low regression risk (additive fields). Security check: OTPs must never leak in unauthenticated responses or logging.
- **Complexity Estimate:** **Medium (3–4 engineering days)**.

---

### Epic 2 (P1): Dynamic In-Service Extensions & Bill Recalculation

- **User Journey:** During an active booking (`IN_PROGRESS`), customer or partner realizes more time is needed -> Customer taps "Extend Service (+30 mins)" -> System calculates incremental cost with active quote rules -> Customer authorizes extension -> New bill detail generated -> Booking duration extended seamlessly.
- **Existing Implementation:**
  - Quote engine (`apps/backend/src/lib/quote-token.ts`) calculates item pricing and HMAC tokens.
  - Static bill breakdown card exists in `apps/mobile/app/booking/[bookingId].tsx`.
- **Missing Functionality:**
  - Backend endpoint `POST /v1/bookings/:id/extend` to create an extension request with a cryptographic delta quote.
  - Handling of extension payment (post-pay vs immediate Razorpay order).
  - Mobile UI extension modal matching Pronto's `ExtensionAddedModal.tsx`.
- **Affected Files & API Contracts:**
  - `apps/backend/src/routes/bookings.ts`: Endpoint `POST /:bookingId/extensions`.
  - `apps/backend/src/models/Booking.ts`: Array field `extensions: [{ durationMinutes, additionalPaise, status, requestedAt }]`.
  - `apps/mobile/app/booking/[bookingId].tsx`: Extension action button & modal.
- **Dependencies:** Epic 1 (requires booking to be in active `IN_PROGRESS` state).
- **Acceptance Criteria:**
  - Extension calculates correct pro-rated task rate.
  - Service schedule window adjusts automatically.
- **Complexity Estimate:** **Medium (3 engineering days)**.

---

### Epic 3 (P1): Society & Micro-Geofenced Gated Community Discovery

- **User Journey:** Customer opens app -> Selects city (Bangalore / Mumbai) -> Searches gated society (e.g. "Prestige Shantiniketan") -> App zooms into society boundary on MapLibre map -> Customer selects Tower, Floor, and Flat -> Gate-pass instructions pre-fill -> Available specialists for that cluster display instant availability.
- **Existing Implementation:**
  - Bounding box checks exist in `apps/backend/src/routes/service-areas.ts`.
  - MapLibre map rendering exists in `apps/mobile/src/ui/InteractiveTileMap.tsx`.
  - Saved address schema includes `societyOrBuilding` text string.
- **Missing Functionality:**
  - Dedicated `Society` MongoDB model with GeoJSON polygon boundaries (`coordinates: [[[lng, lat], ...]]`).
  - Society search & autocomplete endpoint: `GET /v1/service-areas/societies?query=...`.
  - MapLibre polygon fill/stroke layer in mobile UI (matching Snabbit's `society_fill_`, `society_stroke_`).
  - Tower/Wing/Flat selector modal.
- **Affected Files & API Contracts:**
  - `apps/backend/src/models/Society.ts` (New Model).
  - `apps/backend/src/routes/service-areas.ts`: Autocomplete and polygon endpoints.
  - `apps/mobile/app/location/society-picker.tsx` (New Screen) and `InteractiveTileMap.tsx`.
- **Dependencies:** MongoDB 2dsphere indexing for GeoJSON polygons.
- **Acceptance Criteria:**
  - Sub-10ms lookup of society boundaries using `$geoIntersects`.
  - Polygons render smoothly without UI stutter on mobile.
- **Complexity Estimate:** **Medium-High (4–5 engineering days)**.

---

### Epic 4 (P2): Multi-Visit Offer Packs & Subscription Pass Deduction

- **User Journey:** Customer purchases "Domestic Help 5-Visit Pass" -> Pass appears in user wallet -> On checkout for cleaning or cooking, customer selects "Apply 1 Visit from Active Pass" -> Payable cash amount reduces to ₹0 -> Pass remaining visits decrements by 1.
- **Existing Implementation:**
  - Recurring subscriptions modeled in `apps/backend/src/models/Other.ts` and `subscriptions.ts`.
- **Missing Functionality:**
  - Visit-pack ledger in customer profile (`remainingVisits`, `allowedCategories`).
  - Quote engine support for pass discount deductions (`passDiscountPaise: totalPaise`).
  - Atomic decrement inside MongoDB transaction during booking confirmation.
- **Affected Files & API Contracts:**
  - `apps/backend/src/routes/quotes.ts`: Accept `passId` in quote calculation.
  - `apps/backend/src/routes/bookings.ts`: Validate pass ownership and atomically decrement balance.
  - `apps/mobile/app/checkout/review.tsx`: Offer pass toggle card.
- **Dependencies:** Phase 0 MongoDB transaction reliability.
- **Acceptance Criteria:**
  - Concurrency test: Two parallel bookings cannot double-spend a single remaining pass visit.
- **Complexity Estimate:** **High (5 engineering days)**.

---

### Epic 5 (P2): Payment Gateway State Hardening & Webhook Reconciliation

- **User Journey:** Customer initiates Razorpay payment -> Closes browser or network disconnects -> Razorpay webhook fires asynchronously -> Backend reconciles payment and automatically confirms booking without user friction.
- **Existing Implementation:**
  - Razorpay order creation and webhook verification in `apps/backend/src/routes/payments.ts`.
- **Missing Functionality:**
  - Webhook delivery idempotency table (`WebhookEventLog`).
  - Automatic reconciliation worker for orphaned orders (orders where client crashed before sending signature).
  - Dedicated refund state machine (`REFUND_PENDING` -> `REFUND_PROCESSED`).
- **Affected Files & API Contracts:**
  - `apps/backend/src/models/Payment.ts` & `apps/backend/src/models/WebhookLog.ts`.
  - `apps/backend/src/routes/payments.ts`: Hardened webhook handler with transaction locks.
- **Dependencies:** Razorpay Webhook secret configuration.
- **Acceptance Criteria:**
  - 100% duplicate webhook deduplication.
  - Zero lost payments or unconfirmed paid bookings.
- **Complexity Estimate:** **Medium (3–4 engineering days)**.
