# ZoAssist — Production Deployment & Launch Readiness

**Status:** Release runbook baseline; complete and record each gate for the
specific release candidate
**Audience:** Platform engineering, backend engineering, operations, security,
and release management
**Owner:** Release manager, with service owners accountable for their controls

This runbook covers deployment of the customer application, backend API, and
operations portal. Values below are examples only. Production credentials and
customer data must never be copied into this document, source control, or
ticket comments.

## 1. Production Architecture Overview

```
                        [ Cloudflare CDN / WAF / DDoS Protection ]
                                           │
                                  HTTPS (TLS 1.3)
                                           ▼
                       [ Reverse Proxy / Ingress Controller ]
                         (Rate Limiting, HSTS, gzip/brotli)
                                           │
                        ┌──────────────────┴──────────────────┐
                        ▼                                     ▼
             [ Customer Mobile App ]             [ Admin Portal & API ]
           (React Native / iOS / Android)        (Node.js 22 LTS Alpine)
                        │                                     │
                        │                                     ▼
                        │                        [ MongoDB Atlas M10+ ]
                        │                        (Replica Set + PITR)
                        ▼                                     │
            [ Third-Party Gateways ]                          ▼
       - Razorpay (Webhooks / UPI)               [ Audit & Logs Engine ]
       - Firebase Auth (Phone OTP)               (Pino JSON Structured Logs)
```

---

## 2. Environment Variables & Secret Management Reference

All production secrets must be provisioned via **AWS Secrets Manager**, **GCP Secret Manager**, or **HashiCorp Vault**. **Never commit production credentials to version control.**

| Variable Name | Required | Example / Format | Purpose |
| :--- | :---: | :--- | :--- |
| `NODE_ENV` | Yes | `production` | Enables production optimizations, disables debug routes |
| `PORT` | Yes | `4000` | HTTP port on internal container interface |
| `MONGODB_URI` | Yes | `mongodb+srv://user:pass@cluster.mongodb.net/zoassist` | Connection URI with TLS enforcement and replica set |
| `QUOTE_SECRET` | Yes | `64-hex-char-secret` | HMAC-SHA256 signing secret for dynamic price quotes |
| `FIREBASE_ADMIN_PROJECT_ID` | Yes | `zoassist-service` | Firebase project identifier for token verification |
| `FIREBASE_ADMIN_CLIENT_EMAIL`| Yes | `firebase-adminsdk@...iam.gserviceaccount.com` | Service account client email |
| `FIREBASE_ADMIN_PRIVATE_KEY` | Yes | `-----BEGIN PRIVATE KEY-----\n...` | Service account RSA private key |
| `ADMIN_UIDS` | Yes | `uid1,uid2,uid3` | Comma-delimited list of verified admin Firebase UIDs |
| `ADMIN_API_KEY` | Optional | `32-byte-hex` | High-privilege API key for server-to-server operations |
| `RAZORPAY_KEY_ID` | Yes | `rzp_live_...` | Live Razorpay merchant key identifier |
| `RAZORPAY_KEY_SECRET` | Yes | `...` | Live Razorpay merchant secret for order signing |
| `RAZORPAY_WEBHOOK_SECRET` | Yes | `...` | HMAC secret for verifying incoming payment webhooks |
| `FRONTEND_URL` | Yes | `https://app.zoassist.in` | Allowed CORS origin for web clients |

---

## 3. Database Backup, Disaster Recovery & High Availability

1. **Continuous Backup & Point-in-Time Recovery (PITR):**
   - Retain 7-day continuous oplog for 1-minute granularity recovery.
   - Configure automated daily snapshots with 30-day retention and monthly snapshots with 365-day retention.
2. **Replica Set Configuration:**
   - 3-node replica set distributed across 3 Availability Zones (Primary, Secondary, Secondary).
   - Read preference `primary` for mutations, bookings, and quotes; `secondaryPreferred` for audit logs and catalogue browsing.
3. **Disaster Recovery Runbook:**
   ```bash
   # Restore snapshot to target disaster-recovery cluster
   mongorestore --uri="mongodb+srv://admin:...@dr-cluster.mongodb.net" --archive="snapshot-latest.archive.gz" --gzip
   ```

---

## 4. Security Hardening & Compliance Checklist

- [x] **Zero Hardcoded Secrets:** All credentials loaded via environment variables; `.env` excluded in `.gitignore`.
- [x] **Server-Authoritative Pricing:** Quotes signed with HMAC-SHA256; booking prices reconciled on backend.
- [x] **Object-Level Authorization:** Customers can only view their own bookings, addresses, and tickets.
- [x] **Partner Isolation:** Partners can only view assigned jobs; customer contact masked until dispatch.
- [x] **Rate Limiting:** Enforced via `express-rate-limit` on write endpoints (quotes, bookings, auth OTP, admin).
- [x] **Idempotent Payments:** Razorpay webhook events validated via HMAC signature and processed idempotently.
- [x] **Security Headers:** `helmet` enabled for X-Content-Type-Options, Strict-Transport-Security, and X-Frame-Options.
- [x] **Auditing Trail:** Every administrative pricing, dispatch, and serviceability mutation recorded in `AuditLog`.

---

## 5. Observability, Logging & Health Monitoring

1. **Health Check Endpoint:**
   - `GET /v1/health` returns `{ status: "ok", uptime: ..., mongo: "connected", timestamp: ... }`.
   - Used by load balancer / Kubernetes liveness and readiness probes.
2. **Structured Logging:**
   - Standardized JSON logs via `pino` with request correlation IDs (`req.id`).
   - Sensitive fields (passwords, OTPs, raw payment card numbers, authorization headers) redacted.
3. **Metrics & Alerts:**
   - Alert on HTTP 5xx rate > 1% over 5-minute window.
   - Alert on average quote calculation latency > 200ms.
   - Alert on payment webhook processing failures > 0.

---

## 6. Release procedure

1. Confirm the release candidate, database migration plan, feature flags, and
   rollback owner.
2. Provision secrets into the target environment and verify access using a
   least-privileged deployment identity.
3. Deploy the backend and verify `GET /v1/health`, authenticated API access,
   payment webhook signature validation, and database connectivity.
4. Run smoke tests for sign-in, service-area selection, quote creation,
   checkout, payment confirmation, booking status transitions, and support
   access.
5. Promote the mobile release only after the backend health check and
   commercial transaction smoke tests pass.
6. Monitor error rate, latency, payment events, booking creation, and support
   volume during the agreed observation window.

## 7. Rollback and incident response

- Stop the rollout and notify the release manager when a launch gate fails or
  customer transactions become unreliable.
- Roll back the application to the last known-good version. Do not roll back a
  database migration unless the migration has an approved reversal procedure.
- Reconcile payment provider events and booking records before retrying failed
  operations. Preserve idempotency keys and audit records.
- Record impact, start/end time, affected components, customer communication,
  root cause, and corrective actions in the incident record.

## 8. Launch sign-off

| Area | Owner | Evidence | Status |
| :--- | :--- | :--- | :---: |
| Backend and database | Backend owner | CI, staging smoke test, migration review | ☐ |
| Mobile release | Mobile owner | Build artifact and device smoke test | ☐ |
| Payments and reconciliation | Finance/operations owner | Provider test evidence and reconciliation check | ☐ |
| Security and privacy | Security owner | Security review and secret scan | ☐ |
| Customer support readiness | Operations owner | Escalation rota, FAQs, and ticket workflow | ☐ |
| Final release approval | Release manager | Completed checklist and rollback confirmation | ☐ |
