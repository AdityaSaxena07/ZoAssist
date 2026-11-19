# ZOASSIST DATA MODEL SPECIFICATION

**Document ID:** ZA-DATA-001  
**Authority:** Chief Orchestrator & Backend Engineering Lead  
**Related Documents:** [LLD.md](file:///Users/saxena/Downloads/ZoAssist-main/.zoassist-orchestration/LLD.md), [ARCHITECTURE.md](file:///Users/saxena/Downloads/ZoAssist-main/.zoassist-orchestration/ARCHITECTURE.md)  
**Status:** **ACTIVE & OPERATIONAL**  

---

## 1. Canonical Database Entities (MongoDB 7.0 / Mongoose)

### 1.1 `Booking` (`apps/backend/src/models/Booking.ts`)
- Primary entity for all customer service orders.
- **Fields:**
  - `bookingId`: Unique monotonic human-readable identifier (e.g. `ZA-MWHP3DBO`). Indexed unique.
  - `customerUid`: Firebase user UID of the booking owner.
  - `status`: Enum (`DRAFT`, `CONFIRMED`, `ASSIGNED`, `EN_ROUTE`, `ARRIVED`, `IN_PROGRESS`, `COMPLETED`, `CANCELLED`, `DISPUTED`).
  - `serviceAreaId`: Canonical city area ID (e.g. `bengaluru`).
  - `address`: Embedded document with `doorstep` (flat, house, floor, instructions) and `locality` (society, area, city).
  - `items`: Array of booked service items, selected task options, and add-ons.
  - `totalPaise`: Integer total amount payable (paise). Zero float money invariant.
  - `paymentStatus`: Enum (`PENDING`, `CAPTURED`, `FAILED`, `REFUNDED`).
  - `paymentId`: Razorpay payment transaction reference.
  - `isAssigned`: Boolean flag for atomic CAS candidate claiming.
  - `assignedPartnerId`: Reference to `PartnerProfile`.
  - `startOtpHash`, `endOtpHash`: Cryptographic OTP hashes for dual-handover.
  - `passCovered`: Boolean flag indicating if covered by multi-visit pack.

### 1.2 `PartnerProfile` & `PartnerKyc` (`apps/backend/src/models/Other.ts`, `PartnerKyc.ts`)
- Specialist account, duty state, earnings, and KYC verification.
- **Fields:**
  - `partnerId`: Unique specialist identifier.
  - `phone`: Contact phone number (masked in public queries: `+91 ******3210`).
  - `dutyState`: Enum (`AVAILABLE`, `BUSY`, `OFFLINE`).
  - `activeAssignment`: Reference to current active booking ID.
  - `kycStatus`: Enum (`PENDING`, `SUBMITTED`, `VERIFIED`, `REJECTED`, `SUSPENDED`).
  - `bankAccount`: Masked account number (`••••••••1234`), IFSC code, and account holder name.
  - `pan`: Verified Permanent Account Number for Section 194-O TDS compliance.

### 1.3 `ServiceArea` (`apps/backend/src/models/ServiceArea.ts`)
- Bounding box and polygon geofences for operational service delivery.
- **Fields:**
  - `cityId`: Canonical ID (e.g. `bengaluru`, `greater-noida`).
  - `displayName`: Human-readable name.
  - `boundingBox`: Geographical bounds (`swLat`, `swLng`, `neLat`, `neLng`).
  - `isActive`: Operational availability toggle.

### 1.4 `WebhookEvent` (`apps/backend/src/models/WebhookEvent.ts`)
- Immutable log of external gateway webhooks guaranteeing idempotency.
- **Fields:**
  - `eventId`: Razorpay webhook event ID. Indexed unique with code 11000 duplicate handling.
  - `payload`: Raw webhook JSON payload.
  - `processedAt`: Timestamp of successful state transition.

### 1.5 `UserPass` (`apps/backend/src/models/Subscription.ts`)
- Multi-visit pass balance and redemption ledger.
- **Fields:**
  - `customerUid`: Owner identifier.
  - `totalVisits`, `remainingVisits`: Integer visit balances.
  - `validUntil`: Expiration timestamp.
  - `history`: Array of atomic decrement and restoration events.

---

## 2. Referential Integrity & Database Invariants

1. **Invariant 1 (Paise Precision):** All monetary attributes end with `Paise` and store positive integers.
2. **Invariant 2 (Payment Linkage):** Bookings marked `COMPLETED` must have `paymentStatus: "CAPTURED"` or `passCovered: true`.
3. **Invariant 3 (Active Duty Constraint):** A partner cannot have `dutyState: "AVAILABLE"` while `activeAssignment` is non-null.
4. **Invariant 4 (Unique Quote Token):** Compound index `{ customerUid: 1, quoteId: 1 }` prevents token reuse across customers.
5. **Invariant 5 (Zero Orphan Assignments):** Every `Assignment` record must reference a valid, non-deleted `Booking`. Stale assignments are swept by automated verifiers.
