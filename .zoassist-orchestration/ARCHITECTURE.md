# ZOASSIST SYSTEM ARCHITECTURE

**Document ID:** ZA-ARCH-001  
**Authority:** Chief Orchestrator & Principal Architects  
**Related Documents:** [HLD.md](file:///Users/saxena/Downloads/ZoAssist-main/.zoassist-orchestration/HLD.md), [LLD.md](file:///Users/saxena/Downloads/ZoAssist-main/.zoassist-orchestration/LLD.md), [MASTER_SPECIFICATION.md](file:///Users/saxena/Downloads/ZoAssist-main/.zoassist-orchestration/MASTER_SPECIFICATION.md)  
**Status:** **ACTIVE & OPERATIONAL**  

---

## 1. Architectural Overview

ZoAssist is an on-demand hyperlocal home-services marketplace connecting urban households with trained, background-verified specialists. The system consists of four primary operational surfaces:
1. **Customer Application:** React Native / Expo (iOS, Android, Responsive Web) in `apps/mobile/`.
2. **Partner Specialist Application:** Role-specific mobile console in `apps/mobile/app/partner/`.
3. **Admin Operations Portal:** Unified HTML5/Tailwind operations console in `apps/backend/src/admin/`.
4. **Backend Services & APIs:** Node.js 24 / Express REST API with MongoDB 7.0 and Mongoose ODM in `apps/backend/`.

---

## 2. Core Subsystems

```
 ┌─────────────────────────────────────────────────────────────┐
 │                      Client Surfaces                        │
 │  ┌──────────────────────┐        ┌───────────────────────┐  │
 │  │ Customer Mobile/Web  │        │ Worker Mobile Console │  │
 │  │ (apps/mobile/)       │        │ (app/partner/)        │  │
 │  └──────────┬───────────┘        └───────────┬───────────┘  │
 │             │                                │              │
 │             │   ┌────────────────────────┐   │              │
 │             └──►│ Admin Operations Portal│◄──┘              │
 │                 │ (apps/backend/admin/)  │                  │
 │                 └───────────┬────────────┘                  │
 └─────────────────────────────┼───────────────────────────────┘
                               │ HTTPS / TLS 1.3
 ┌─────────────────────────────▼───────────────────────────────┐
 │                   Backend API Gateway                       │
 │  ┌────────────────────────────────────────────────────────┐ │
 │  │ Express App (routes/, middleware/, lib/)               │ │
 │  │ - Fail-Closed RBAC & Session Revocation                │ │
 │  │ - Cryptographic Quote Token Engine (HMAC-SHA256)       │ │
 │  │ - Concentric Ring Auto-Dispatch Engine                 │ │
 │  │ - Razorpay Payment & Webhook State Machine             │ │
 │  └──────────────────────────┬─────────────────────────────┘ │
 └─────────────────────────────┼───────────────────────────────┘
                               │
 ┌─────────────────────────────▼───────────────────────────────┐
 │                  Data & Persistence Tier                    │
 │  ┌────────────────────────────────────────────────────────┐ │
 │  │ MongoDB 7.0 Replica Set (Internal ACID Transactions)   │ │
 │  │ Models: Booking, UserProfile, PartnerProfile,          │ │
 │  │ PartnerKyc, ServiceArea, Payment, WebhookEvent, etc.   │ │
 │  └────────────────────────────────────────────────────────┘ │
 └─────────────────────────────────────────────────────────────┘
```

---

## 3. Trust Boundaries & Security Invariants

1. **Client to API Gateway:** Zero trust. All inputs validated with Zod schemas. Zero client-directed role elevation (`AUTH-09`).
2. **Internal ACID vs External Calls:** MongoDB transactions are strictly internal. External API calls (Razorpay, Firebase) execute outside transaction boundaries with idempotent compensation handlers (`HLD.md §1.2`).
3. **Cryptographic Quote Integrity:** Quote payloads are signed with `QUOTE_SECRET` using canonical item hash. Tampering or replay across users returns HTTP 403/422 (`QTE-02`, `QTE-03`).
4. **Doorstep Privacy Guard:** Specialist queries mask customer flat number, building, and phone number until booking status transitions to `ARRIVED` (`TSK-B1`, `ZA-PRI-003`).
5. **Fail-Closed Environment Gate:** Server terminates boot if test mode (`ZOASSIST_TEST_MODE`) is enabled in staging or production (`lib/env-validator.ts`).
