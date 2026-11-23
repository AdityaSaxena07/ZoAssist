# ZOASSIST SOCIETY GATE ENTRY WEBHOOK INTEGRATION (STAGE 75)

**Task:** `TSK-SOCIETY-GATE-WEBHOOK-001`  
**Executed:** 2026-11-23T12:31:37+05:30  
**Test Suite:** `apps/backend/src/tests/society-webhook-integration.test.ts` (8/8 PASS)  
**Regression Suites:** `society-gate-pass-lifecycle.test.ts` (8/8 PASS), `partner-lifecycle-integrity.test.ts` (24/24 PASS)  
**Status:** **100% GREEN (All 8 Tests Passed, Zero Regressions)**  

---

## 1. Executive Summary

In gated residential communities (e.g., ATS Dolce, Purvanchal Royal City, Gaur City, etc.), visitor management systems such as MyGate, NoBrokerHood, ApnaComplex, and guard tablet scanners record visitor arrivals and clear entry.

Prior to Stage 75, security clearance required an assigned specialist to manually tap `POST /v1/partner/jobs/:bookingId/gate-pass/clear`. Stage 75 introduces first-class inbound webhook infrastructure allowing society security systems and gate kiosks to directly notify ZoAssist:
- Inbound endpoint: `POST /v1/webhooks/society-gate` (with route alias `/v1/webhooks/gate-pass`).
- Identifiers supported: 6-digit visitor PIN code (`gatePassCode`), `passId`, or `bookingId`.
- Atomic Compare-And-Swap (CAS) transitions pass status from `PRE_APPROVED` to `GATE_CLEARED`.
- Emits real-time In-App Notification to the resident customer (`"Specialist Entered Society"`).
- Idempotent deduplication protects against duplicate webhook retries.
- Webhook secret authorization (`x-society-webhook-secret` / `x-gate-provider-key`).

---

## 2. Inbound Webhook Specification

### 2.1 Route & Headers
- **Route:** `POST /v1/webhooks/society-gate` / `POST /v1/webhooks/gate-pass`
- **Headers:**
  - `Content-Type: application/json`
  - `x-society-webhook-secret: <secret>` (or `x-gate-provider-key: <key>`, enforced when `SOCIETY_WEBHOOK_SECRET` is set)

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

| Test # | Test Scenario | Expected Outcome | Result |
| :--- | :--- | :--- | :--- |
| **1** | **6-Digit PIN Clearance** | Resolves pass by `gatePassCode`, transitions to `GATE_CLEARED`, emits In-App notification with provider & gate telemetry. | **PASS** |
| **2** | **Idempotent Duplicate Replay** | Replaying same webhook returns HTTP 200 with `status: "ALREADY_CLEARED"`, `alreadyCleared: true`, zero duplicate notifications. | **PASS** |
| **3** | **PassId / BookingId Lookup** | Successfully clears pass via `passId` or `bookingId` using `/gate-pass` route alias. | **PASS** |
| **4** | **Expired Pass Rejection** | Passes with `status: "EXPIRED"` or past `validUntil` rejected with HTTP 422 `Society gate pass is expired`. | **PASS** |
| **5** | **Non-Existent Identifier** | Unknown PIN code rejected with HTTP 404 `Society gate pass not found`. | **PASS** |
| **6** | **Malformed Payload Rejection** | Payloads omitting all identifiers rejected with HTTP 400 Zod validation error. | **PASS** |
| **7** | **Webhook Secret Auth** | When `SOCIETY_WEBHOOK_SECRET` is configured: missing/wrong secret returns 401; valid secret returns 200. | **PASS** |
| **8** | **Health Probe Endpoint** | `GET /v1/webhooks/society-gate/health` returns HTTP 200 `{ status: "OK", service: "society-gate-webhooks" }`. | **PASS** |
