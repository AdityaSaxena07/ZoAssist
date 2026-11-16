# ZOASSIST — FEATURE IMPLEMENTATION PROPOSAL 01
## Customer Live Booking Delivery & Service Verification Engine (Check-In OTP, Check-Out OTP, Live ETA & Status Stepper)

**Proposal Reference:** `ZO-FEAT-PROP-001`  
**Author:** Implementation Engineer (Agent 4) & Chief Orchestrator (Agent 1)  
**Date:** 2026-11-14  
**Status:** PROPOSAL SUBMITTED FOR USER APPROVAL (NO APPLICATION SOURCE MODIFIED)

---

## 1. Feature Summary & Strategic Justification

In on-demand home services (benchmark: Pronto & Snabbit), the critical customer trust gap occurs between booking confirmation and service completion. 

Currently in ZoAssist:
- Customers see static text icons on `apps/mobile/app/booking/[bookingId].tsx`.
- There is no physical verification that a partner has arrived at the customer's doorstep.
- A partner can prematurely trigger status changes without customer presence.

### Proposed Upgrade:
Inspired by Pronto's `BookingPlacedStatusOtpCard` and Snabbit's `OtpCardCheckInTitle` & `OtpCardCheckOutTitle`, this feature introduces:
1. **Cryptographic Check-In OTP:** A secure 4-digit code generated at booking confirmation, displayed prominently in the customer app when partner arrives. The partner must verify this OTP to transition the booking to `IN_PROGRESS`.
2. **Check-Out OTP:** A separate 4-digit code displayed when service finishes, required to transition the booking to `COMPLETED`.
3. **5-Stage Visual Progress Stepper:** A visual progress bar on the customer tracking screen (Confirmed -> Assigned -> En Route -> In Progress -> Completed).
4. **Live ETA Countdown:** Displays estimated arrival time based on concentric partner assignment distance.

---

## 2. User Journey Progression

```mermaid
sequenceDiagram
    autonumber
    actor Customer as Customer (Mobile App)
    participant Backend as ZoAssist Backend
    actor Partner as Service Specialist

    Customer->>Backend: Confirms Booking (Razorpay / Test Mode)
    Backend->>Backend: Generates startOtp (4 digits) & endOtp (4 digits)
    Backend-->>Customer: Booking Confirmed (Shows ETA & Specialist Profile)
    Partner->>Backend: Accepts & En Route (Status: PARTNER_EN_ROUTE)
    Customer->>Customer: App shows "Specialist En Route (ETA ~8m)"
    Partner->>Backend: Arrived at Doorstep (Status: PARTNER_ARRIVED)
    Customer->>Customer: App surfaces prominent START OTP Card (e.g. "4821")
    Partner->>Customer: Asks customer for Start OTP
    Partner->>Backend: POST /v1/partner/bookings/:id/verify-otp { type: "START", otp: "4821" }
    Backend->>Backend: Verifies OTP, sets startedAt=NOW, status=IN_PROGRESS
    Customer->>Customer: App auto-refreshes (timer starts, shows "Service In Progress")
    Partner->>Customer: Finishes service tasks
    Customer->>Customer: App surfaces prominent END OTP Card (e.g. "9135")
    Partner->>Backend: POST /v1/partner/bookings/:id/verify-otp { type: "END", otp: "9135" }
    Backend->>Backend: Verifies OTP, sets completedAt=NOW, status=COMPLETED
    Customer->>Customer: App auto-refreshes (shows Final Invoice, Rating & Tip Nudge)
```

---

## 3. Scope & Exact File Modifications

### Backend Files (3 Files):
1. **`apps/backend/src/models/Booking.ts`**
   - Add schema fields:
     ```typescript
     startOtp: { type: String, default: null },
     endOtp: { type: String, default: null },
     startedAt: { type: Date, default: null },
     completedAt: { type: Date, default: null },
     partnerLocation: {
       latitude: { type: Number, default: null },
       longitude: { type: Number, default: null },
     },
     estimatedArrivalMinutes: { type: Number, default: null },
     ```
2. **`apps/backend/src/routes/bookings.ts`**
   - In booking creation / confirmation:
     Generate cryptographically secure 4-digit random numbers (`randomInt(1000, 10000).toString()`) for `startOtp` and `endOtp`.
   - In `GET /v1/bookings/:bookingId`:
     Return `startOtp` and `endOtp` in customer response if `req.user.uid === booking.customerUid`.
3. **`apps/backend/src/routes/partner.ts`**
   - Implement `POST /v1/partner/bookings/:bookingId/verify-otp`:
     ```typescript
     const { type, otp } = req.body; // type: "START" | "END"
     // Verify matching OTP with constant-time comparison
     // If type === "START": advance to "IN_PROGRESS", set startedAt = new Date()
     // If type === "END": advance to "COMPLETED", set completedAt = new Date()
     ```

### Mobile Files (1 File):
4. **`apps/mobile/app/booking/[bookingId].tsx`**
   - Add `OtpVerificationCard` component:
     - Render when status is `PARTNER_ARRIVED` (showing `startOtp` with label "Share this Start Code with your specialist upon arrival").
     - Render when status is `IN_PROGRESS` (showing `endOtp` with label "Share this Completion Code once work is inspected and done").
   - Add `StatusProgressBar` component:
     - 5 interactive steps with icons and green completion ticks.
   - Add `LiveEtaBadge`:
     - Displays `estimatedArrivalMinutes` when status is `PARTNER_EN_ROUTE`.

---

## 4. API Wire Contracts

### `GET /v1/bookings/:bookingId` (Customer Response Additions)
```json
{
  "data": {
    "bookingId": "ZA-BKG-8831",
    "status": "PARTNER_ARRIVED",
    "startOtp": "4821",
    "endOtp": "9135",
    "estimatedArrivalMinutes": 6,
    "startedAt": null,
    "completedAt": null,
    "assignedPartner": {
      "partnerUid": "PTR-9012",
      "name": "Ramesh Kumar",
      "phone": "+919876543210",
      "rating": 4.92,
      "verificationStatus": "VERIFIED"
    }
  }
}
```

### `POST /v1/partner/bookings/:bookingId/verify-otp` (Partner Verification)
- **Request Body:**
  ```json
  {
    "type": "START",
    "otp": "4821"
  }
  ```
- **Success Response (200 OK):**
  ```json
  {
    "success": true,
    "newStatus": "IN_PROGRESS",
    "startedAt": "2026-11-14T14:50:00.000Z"
  }
  ```
- **Error Response (400 Bad Request):**
  ```json
  {
    "error": "Invalid verification code. Please check with customer."
  }
  ```

---

## 5. Verification Test Cases

1. **OTP Entropy & Masking:**
   - 4-digit code generation generates values in `[1000, 9999]`.
   - Anonymous/unauthenticated requests cannot retrieve OTPs.
2. **Start OTP Verification:**
   - Partner submitting wrong OTP receives 400 Bad Request; booking remains `PARTNER_ARRIVED`.
   - Partner submitting correct OTP updates status to `IN_PROGRESS` and sets `startedAt`.
3. **End OTP Verification:**
   - Partner submitting wrong End OTP receives 400 Bad Request; booking remains `IN_PROGRESS`.
   - Partner submitting correct End OTP updates status to `COMPLETED` and sets `completedAt`.
4. **Sequential Invariant:**
   - Cannot verify End OTP before Start OTP has succeeded.
5. **Mobile Rendering:**
   - Low-end mobile screens render the OTP card in high-contrast (accessible font size >= 32px, letter spacing).

---

## 6. Rollback Plan

All database schema additions are optional fields with default `null`. In the event of rollback:
```bash
git checkout (or copy backups from .zoassist-orchestration/backups/feat-01/)
```
Existing bookings continue to load without errors.
