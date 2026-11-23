# ZOASSIST SOCIETY GATE ENTRY WEBHOOK INTEGRATION & SECURITY HARDENING (STAGE 75 / TSK-SOCIETY-GATE-WEBHOOK-001)

**Task:** `TSK-SOCIETY-GATE-WEBHOOK-001`  
**Executed:** 2026-11-23T13:45:45+05:30  
**Test Suite:** `apps/backend/src/tests/society-webhook-integration.test.ts` (13/13 PASS)  
**Regression Suites:** `society-gate-pass-lifecycle.test.ts` (8/8 PASS), `partner-lifecycle-integrity.test.ts` (24/24 PASS)  
**Status:** **100% GREEN (All 13 Security & Invariant Tests Passed, Zero Regressions)**  

---

## 1. Executive Summary & Adversarial Security Audit

In gated residential communities (e.g., ATS Dolce, Purvanchal Royal City, Gaur City, etc.), visitor management systems such as MyGate, NoBrokerHood, ApnaComplex, and guard tablet scanners record visitor arrivals and clear entry.

An adversarial security review of the initial webhook surface revealed critical vulnerabilities:
1. **Unauthenticated Open Access in Production:** Initial implementation defaulted to permitting calls when `SOCIETY_WEBHOOK_SECRET` was unconfigured. In production environments, this would allow internet-wide unauthorized PIN clearance.
   - *Resolution:* Implemented strict fail-closed enforcement using `isProduction()`. In production, missing secrets reject immediately with `503 Service Unavailable` before any processing.
2. **Timing Attack Vulnerability:** Plain string equality (`===`) on webhook secrets was vulnerable to timing attacks.
   - *Resolution:* Replaced with constant-time comparison via `crypto.timingSafeEqual` with dummy comparison buffering on length mismatches.
3. **PIN Brute-Force & Code Enumeration Attack Surface:** 6-digit PIN codes could be systematically enumerated without rate limits.
   - *Resolution:* Attached `rateLimit` middleware (`societyWebhookLimiter`) enforcing 60 requests/minute per IP.
4. **Information Leakage via Diagnostic Errors:** Error responses leaked internal status details.
   - *Resolution:* Standardized generic error responses (`"Society gate pass not found."`, `"Society gate pass is expired."`).
5. **Missing Enterprise HMAC Signature Support:** Enterprise gate systems require HMAC-SHA256 signatures over request bodies.
   - *Resolution:* Implemented HMAC-SHA256 verification supporting `x-society-signature: sha256=<hex>` and `x-mygate-signature`.
6. **Missing Audit Logging & Concurrency Protection:** Inbound clearances lacked immutable audit tracking, and manual specialist clearance could race with webhook clearance causing duplicate customer notifications.
   - *Resolution:* Updated `clearGatePass` and `clearGatePassViaWebhook` to use atomic CAS (`findOneAndUpdate({ status: "PRE_APPROVED" })`) guaranteeing exactly-once status transitions and notifications; added `AuditLog` entry creation with action `SOCIETY_GATE_ENTRY_CLEARED` and entity `SOCIETY_PASS`.

---

## 2. Inbound Webhook Specification

### 2.1 Route & Authentication Schemes
- **Endpoints:** `POST /v1/webhooks/society-gate` and `POST /v1/webhooks/gate-pass`
- **Supported Authentication Schemes:**
  1. **HMAC-SHA256 Signature:** `x-society-signature: sha256=<hex>` or `x-mygate-signature: sha256=<hex>` (timing-safe verified against `SOCIETY_WEBHOOK_SECRET`).
  2. **Static Secret Header:** `x-society-webhook-secret: <secret>` or `x-gate-provider-key: <key>`.
  3. **Bearer Authorization:** `Authorization: Bearer <secret>`.
- **Fail-Closed Rule:** In production (`NODE_ENV=production`), missing secret configuration rejects with HTTP 503.

### 2.2 Request Payload
```json
{
  "provider": "MYGATE",
  "event": "VISITOR_ENTRY_CLEARED",
  "gatePassCode": "945646",
  "guardId": "GUARD-GATE-01",
  "gateNumber": "GATE-02",
  "entryTimestamp": "2026-11-23T12:00:00.000Z"
}
```

### 2.3 Response Payload
```json
{
  "success": true,
  "data": {
    "status": "GATE_CLEARED",
    "alreadyCleared": false,
    "passId": "SPASS-88E023D7",
    "bookingId": "ZA-WARROOM-MWSX4F39",
    "societyName": "ATS Dolce",
    "clearedAt": "2026-11-23T12:00:00.000Z"
  }
}
```

---

## 3. Test Verification Matrix (`society-webhook-integration.test.ts`)

| Test # | Test Scenario | Verified Invariant | Result |
| :--- | :--- | :--- | :--- |
| **1** | **6-Digit PIN Clearance** | Resolves pass by `gatePassCode`, transitions to `GATE_CLEARED`, emits In-App notification with provider & gate telemetry. | **PASS** |
| **2** | **Idempotent Duplicate Replay** | Replaying same webhook returns HTTP 200 with `status: "ALREADY_CLEARED"`, `alreadyCleared: true`, zero duplicate notifications. | **PASS** |
| **3** | **PassId / BookingId Lookup** | Successfully clears pass via `passId` or `bookingId` using `/gate-pass` route alias. | **PASS** |
| **4** | **Expired Pass Rejection** | Passes with `status: "EXPIRED"` or past `validUntil` rejected with HTTP 422 `Society gate pass is expired.` | **PASS** |
| **5** | **Non-Existent Identifier** | Unknown PIN code rejected with HTTP 404 `Society gate pass not found.` | **PASS** |
| **6** | **Malformed Payload Rejection** | Payloads omitting all identifiers rejected with HTTP 400 Zod validation error. | **PASS** |
| **7** | **Static Webhook Secret Auth** | When `SOCIETY_WEBHOOK_SECRET` is configured: missing/wrong secret returns 401; valid secret returns 200. | **PASS** |
| **8** | **Health Probe Endpoint** | `GET /v1/webhooks/society-gate/health` returns HTTP 200 `{ status: "OK", service: "society-gate-webhooks" }`. | **PASS** |
| **9** | **HMAC-SHA256 Signature Auth** | Header `x-society-signature: sha256=<hmac>` verified in constant time; forged signature rejected with 401. | **PASS** |
| **10** | **Bearer Token Auth** | `Authorization: Bearer <secret>` header verified in constant time. | **PASS** |
| **11** | **AuditLog Persistence** | `AuditLog` entry created with `action: "SOCIETY_GATE_ENTRY_CLEARED"`, `entityType: "SOCIETY_PASS"`, guard ID and gate number. | **PASS** |
| **12** | **Production Fail-Closed** | With `NODE_ENV=production` and unconfigured secret, rejects with HTTP 503 before processing. | **PASS** |
| **13** | **Concurrency & Race Condition Safety** | Concurrent specialist manual clearance and guard webhook clearance execute safely: exactly 1 customer notification emitted. | **PASS** |
