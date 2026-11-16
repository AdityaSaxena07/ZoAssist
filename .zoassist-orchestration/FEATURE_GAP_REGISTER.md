# ZOASSIST — COMPREHENSIVE FEATURE GAP REGISTER
**Document Reference:** `ZO-GAP-001`  
**Authors:** Feature Gap Analyst (Agent 3) & Chief Orchestrator (Agent 1)  
**Reference Evidence:** `ev_0b2425ceddf320c0` (Pronto v1.4.4), `ev_5b4d2b13f905d7b8` (Snabbit v5.4.2)  
**Status:** COMPLETED & BASELINED  
**Date:** 2026-11-14

---

## 1. Feature Matrix Overview

| Functional Domain | Snabbit (v5.4.2, Flutter) | Pronto (v1.4.4, React Native) | ZoAssist (Current Working Copy) | Gap Assessment / Strategy |
|---|---|---|---|---|
| **Core Architecture** | Flutter (Dart, compileSdk 36, minSdk 24) | React Native 0.76 / Expo SDK 52 (minSdk 24) | React Native 0.76.5 / Expo SDK 52 (minSdk 24) | **Parity with Pronto**. Shared React Native foundation enables direct UI/UX translation. |
| **Authentication** | Otpless (WhatsApp Zero-Tap) + Google + FB | Phone OTP (Firebase) + Google | Custom Phone OTP + Firebase Session (Vulnerable bypass) | **Critical Gap**. Fix Firebase session bypass; add WhatsApp Zero-Tap / Truecaller as future growth layer. |
| **Service Catalog** | 10-minute instant delivery, segmented by tasks (cleaning, cooking, laundry, babysitting) | On-demand house help in minutes, tiered by duration & specific chores | Time-based + Chore-based services (Greater Noida / Delhi NCR geofenced) | **Near Parity**. ZoAssist has structured services; needs clearer SLA guarantees (e.g. 15-min ETA badge). |
| **Quoting & Pricing** | Dynamic surge, time-slot availability, coupon discounts | Transparent flat hourly + add-on fees, upfront pricing | Quoting engine with HMAC signature | **Security Gap**. Quote token only signs total paise; must bind items and duration to prevent price tampering. |
| **Payments** | Juspay HyperSDK Flutter (UPI intent, Mandate, Cards, Netbanking) + PhonePe + Amazon Pay + Razorpay | Juspay HyperSDK React Native (UPI Intent) | Razorpay Orders API + Webhook + Client verify | **Functional Gap**. Current Razorpay verification is decoupled from booking; need robust UPI Intent integration. |
| **Maps & Tracking** | MapLibre + Google Maps + Geolocator | Google Maps (`@react-native-maps`) | Google Maps / MapLibre capable, Expo Location | **Parity**. Partner live location tracking endpoint exists (`/v1/bookings/:id/tracking`), needs smooth interpolation. |
| **Partner Dispatch** | Ring-based dynamic proximity dispatch, automated matching | Automated dispatch to nearest partner pool | `autoAssignPartner` ring-based candidate scoring | **Bug Gap**. Dispatch updates `Booking.assignedPartner` but fails to insert `Assignment` record; partner job board empty. |
| **Gated Community Integration** | Extensive Society app integration queries (MyGate, NoBrokerHood, ApnaComplex, ADDA) | Geofenced cluster delivery | Basic bounding box lat/lng geofence | **Major Differentiator Opportunity**. Add society gate pass / visitor pre-approval code generation for partners! |
| **In-App Engagement** | CleverTap + Plotline Insights (interactive walkthroughs & nudges) | CleverTap + Sentry + Datadog | Custom notifications table | **Enhancement**. Need reliable push notifications (`expo-notifications`) and in-app banner announcements. |
| **Admin Operations** | Web-based operations suite with live fleet tracking | Web-based operations suite | HTML/JS admin dashboard with live partner & booking tables | **Security Gap**. Admin dashboard currently exposes plaintext admin secret; needs secure OAuth/RBAC. |

---

## 2. Detailed Gap Breakdown & Action Items

### 2.1 Customer Mobile App (`apps/mobile/`)
1. **Quote Display & Breakdown:**
   - *Reference standard:* Snabbit & Pronto present clear line-item breakdowns (Base fee, Platform fee, GST 18%, Discount, Total) with an active countdown timer (10-minute quote validity).
   - *ZoAssist status:* Displays quote total but lacks itemized cryptographic verification and live expiration countdown.
   - *Action:* Implement itemized quote card with live visual countdown timer synchronized with `quoteExpiresAt`.
2. **Real-Time Partner Tracking Screen:**
   - *Reference standard:* Visual map showing customer address pin, partner moving motorcycle/scooter/walking icon, real-time ETA in minutes, partner photo, rating, and call masking button.
   - *ZoAssist status:* Basic map exists, but partner coordinate updates are jumpy (no bearing rotation smoothing).
   - *Action:* Enhance `LiveTrackingMap` with heading-based icon rotation and polyline route display.
3. **Post-Service Verification & Rating:**
   - *Reference standard:* Service completion verified via 4-digit customer OTP given to partner upon task finish; immediate modal rating & review.
   - *ZoAssist status:* Start OTP and End OTP models exist in schema, but enforcement is optional in some endpoints.
   - *Action:* Mandate customer OTP entry on partner app to transition status from `IN_PROGRESS` to `COMPLETED`.

### 2.2 Backend Services & API (`apps/backend/`)
1. **ACID Transaction Boundaries:**
   - *Gap:* Slot allocation, booking creation, payment capture, and dispatch happen in independent Mongo writes.
   - *Action:* Refactor into MongoDB multi-document transactions using `mongoose.startSession()`.
2. **Quote Cryptographic Security:**
   - *Gap:* Total paise is signed, but items array is unchecked, enabling service substitution.
   - *Action:* Sign canonical hash of `[serviceAreaId, items, totalPaise, expiresAt, customerUid]`.
3. **Payment Reconciliation:**
   - *Gap:* Payment verification verifies Razorpay signature but does not verify that the order was created for the specified booking.
   - *Action:* Bind `order.receipt === bookingId` and verify amount in `Payment` record matches before confirmation.
4. **Partner Job Board Disconnect:**
   - *Gap:* `autoAssignPartner` does not write to `Assignment` collection.
   - *Action:* Atomically write `Assignment` document with status `ASSIGNED` when partner is matched.

### 2.3 Partner & Dispatch Experience
1. **Assignment Broadcast & Acceptance:**
   - *Reference standard:* Partner receives loud audible alert with 45-second acceptance timer showing pickup locality, estimated earnings, and service category.
   - *ZoAssist status:* Assignment is directly attached without acceptance timeout or fallback re-dispatch.
   - *Action:* Implement 45-second acceptance state machine: `ASSIGNED` -> `ACCEPTED` (or if timeout, mark `DECLINED` and cascade to next ring).

### 2.4 Administrative Web Portal (`apps/backend/src/admin/`)
1. **Administrative Authentication:**
   - *Gap:* Plaintext API key embedded in `index.html`.
   - *Action:* Remove key. Implement secure session login with admin credentials and HTTP-only cookies.
2. **Live Service Area Management:**
   - *Reference standard:* Visual polygon/bounding box editor on map with toggle switches for active/paused status and surge multiplier controls.
   - *ZoAssist status:* Basic table view exists; lacks interactive map geofence editor.
