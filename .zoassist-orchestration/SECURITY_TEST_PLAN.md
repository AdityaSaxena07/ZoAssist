# ZOASSIST — SECURITY TEST PLAN & OWASP AUDIT SUITE
**Document Reference:** `ZO-SEC-002`  
**Version:** 1.0.0  
**Author:** Security & Performance Engineer (Agent 10)  
**Status:** PROPOSED & READY FOR APPROVAL  
**Date:** 2026-11-14

---

## 1. OWASP API Security Top 10 (2023) Coverage Matrix

| OWASP Category | ZoAssist Threat Model & Vulnerability Surface | Test Procedure & Validation |
|---|---|---|
| **API1: Broken Object Level Authorization (BOLA)** | Accessing another customer's booking or tracking stream via `bookingId`. | Send request with valid User A token requesting `GET /v1/bookings/:userBBookingId`. Must assert HTTP 404/403. |
| **API2: Broken Authentication** | Hardcoded secrets, null `idToken` bypass in `/firebase-session`, OTP replay. | Automated suite sending missing `idToken`, tampered signatures, expired JWTs, and replayed OTP codes. |
| **API3: Broken Object Property Level Authorization** | Customer tampering with `status`, `assignedPartner`, or pricing fields on booking creation. | Send payload with `status: "CONFIRMED"` or `totalPaise: 0`. Schema must strip or reject untrusted properties. |
| **API4: Unrestricted Resource Consumption** | SMS OTP flooding, quote token spamming, unbound MongoDB pagination. | Execute 50 rapid OTP requests for a single phone number; verify IP and phone rate limits block requests after threshold. |
| **API5: Broken Function Level Authorization (BFLA)** | Regular customer calling administrative routes (`/v1/admin/*`) or partner job endpoints. | Send requests to all admin endpoints with `CUSTOMER` token. Must return HTTP 403 Forbidden. |
| **API6: Unrestricted Access to Sensitive Business Flows** | Quoting engine manipulation: swapping expensive services into cheap signed quotes. | Quote ₹199 cleaning, alter items array in `POST /v1/bookings` to ₹1,499 service. Must reject with HTTP 409. |
| **API7: Server Side Request Forgery (SSRF)** | Image upload URLs or external webhook endpoints. | Validate that all URLs are restricted to authorized CDN endpoints with no internal RFC 1918 IP resolution. |
| **API8: Security Misconfiguration** | Default admin API key in `admin.ts`, CORS `*`, debug headers in production. | Audit all HTTP response headers (HSTS, CSP, X-Content-Type-Options), verify fail-fast secret checks. |
| **API9: Improper Inventory Management** | Zombie endpoints, deprecated v1 test routes left unauthenticated. | Full API contract enumeration against OpenAPI schema; verify no undocumented routes respond. |
| **API10: Unsafe Consumption of APIs** | Razorpay payment webhook forgery, malformed signature acceptance. | Send fabricated Razorpay webhook payloads with invalid HMAC-SHA256 signatures; assert HTTP 400 rejection. |

---

## 2. Adversarial Penetration Test Cases

### Test Case SEC-TC-01: Hardcoded JWT Fallback Key Attack
- **Objective:** Verify server rejects startup if `JWT_SECRET` is missing.
- **Method:** Launch backend process with `unset JWT_SECRET`.
- **Expected Result:** Server must exit with fatal error code 1 and refuse to bind to port.

### Test Case SEC-TC-02: Public Admin Secret Extraction
- **Objective:** Verify no static admin secret exists in client-side code.
- **Method:** Grep client bundles (`apps/backend/src/admin/index.html` and mobile assets) for `zoassist-admin-secret` or hardcoded headers.
- **Expected Result:** Zero matches found. Admin authentication strictly requires credentials or session cookies.

### Test Case SEC-TC-03: Firebase Authentication Bypass Exploit
- **Objective:** Prevent unverified phone session creation.
- **Method:** Send `POST /v1/auth/firebase-session` with `{ "phone": "+919876543210", "firebaseUid": "hacker123" }` and no `idToken`.
- **Expected Result:** Server must return HTTP 400 Bad Request ("idToken is required").

### Test Case SEC-TC-04: Cross-Booking Payment Signature Replay
- **Objective:** Prevent using one valid payment signature to confirm a different booking.
- **Method:** Generate valid Razorpay payment for Booking A (₹100). Send those payment credentials to `/v1/payments/verify` for Booking B (₹5,000).
- **Expected Result:** Server verifies that `orderId` does not match Booking B's registered payment record and rejects with HTTP 400.

### Test Case SEC-TC-05: Quote Tampering (Service Substitution)
- **Objective:** Prevent price tampering through service variant substitution.
- **Method:** Obtain signed quote token for 30-min Standard Clean (total: ₹199). Submit `POST /v1/bookings` with 120-min Deep Sanitization (normal: ₹1,499) while forging `subtotal - discount = 199`.
- **Expected Result:** Server compares `computeItemsHash(items)` against quote token claims, detects mismatch, and rejects with HTTP 409.
