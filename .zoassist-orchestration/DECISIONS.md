# ZOASSIST ARCHITECTURE & PROJECT DECISION LOG

**Governance Principle:** No architecture decision is ACCEPTED until the user explicitly reviews and approves it. Prior to explicit user sign-off at Gate 3, all new technical proposals remain **PROPOSED**.

---

## 1. Accepted Architectural Decisions (Historical Baselines)

### ADR-001: Antigravity Native Orchestration Architecture
- **Date:** 2026-11-14
- **Status:** **ACCEPTED** (User Approved during Phase 2A)
- **Context:** Establishing a multi-agent team across functional engineering roles for ZoAssist.
- **Decision:** Use Antigravity native subagent definitions (`define_subagent`), structured inter-agent messaging, and isolated/shared task workspaces. Expand team from 7 to 10 agents to include dedicated Integration API QA, Device Compatibility QA, and Security & Performance specialists.

### ADR-002: Isolation of Reference Reverse Engineering
- **Date:** 2026-11-14
- **Status:** **ACCEPTED** (User Approved during Phase 2)
- **Context:** Reverse engineering Snabbit and Pronto APKs to inform ZoAssist architecture.
- **Decision:** Isolate all decompilation and static analysis inside the REA v6.9.0 headless toolkit via MCP (`rea`). Extract base APKs safely into `reference-apk/extracted/` with immutable checksum tracking. No live device execution without explicit Gate 2 human approval.

### ADR-003: Sequential Write and Independent Review Gates
- **Date:** 2026-11-14
- **Status:** **ACCEPTED** (User Approved during Phase 2)
- **Context:** Preventing race conditions and unreviewed code changes across mobile, backend, and admin codebases.
- **Decision:** Implementation Engineer will only write code sequentially with explicit file declarations; Code Reviewer, Security Engineer, and Application QA operate independently to audit diffs before user presentation.

### ADR-004: Claude Code CLI as Independent Architecture Consultant
- **Date:** 2026-11-14
- **Status:** **ACCEPTED** (User Approved during Phase 2B)
- **Context:** Incorporating Claude Code CLI into the engineering workflow.
- **Decision:** Claude Code CLI operates in strict read-only plan mode (`--permission-mode plan --tools "Read,Glob,Grep"`) as an adversarial architecture reviewer and design auditor. Antigravity Chief Orchestrator remains the sole authority for project state and code modification.

---

## 2. Proposed Architectural Decisions (Awaiting User Sign-Off at Gate 3)

### ADR-005: MongoDB Replica-Set Local Multi-Document Transactions for Internal State Consistency
- **Date:** 2026-11-14
- **Status:** **PROPOSED (Awaiting User Approval at Gate 3)**
- **Context:** Booking creation, slot claiming, and assignment creation span multiple collections. Concurrency spikes can cause slot overbooking or orphan records.
- **Decision:** Use MongoDB replica-set transactions (`session.withTransaction`) strictly within internal MongoDB boundaries (slot decrement + booking insert).
- **Explicit Boundary:** External network calls (Razorpay API, SMS gateways, Firebase push) are strictly excluded from MongoDB transaction blocks.
- **Assumptions:** The MongoDB deployment runs as a replica set (standalone mongod cannot execute transactions).
- **Migration Risks:** Local development setups without replica sets require `mongodb-memory-server` in ReplSet mode or a single-node replica set (`mongod --replSet rs0`).

### ADR-006: Item-Bound Canonical HMAC-SHA256 Cryptographic Quoting
- **Date:** 2026-11-14
- **Status:** **PROPOSED (Awaiting User Approval at Gate 3)**
- **Context:** Existing quote token only signs `totalPaise` and `serviceAreaId`, allowing service variant substitution.
- **Decision:** Compute a deterministic SHA-256 hash over the sorted canonical items array (`itemsHash = sha256(canonical(items))`) and embed it in the HMAC-SHA256 signed quote token payload. Verify both `itemsHash` and `totalPaise` on booking submission.
- **Assumptions:** Client app echos the exact items and quote token received during quoting.
- **Migration Risks:** Mobile app clients must send items in identical structure without client-side mutation.

### ADR-007: Dual-System Payment Lifecycle with Strict Order-to-Booking Verification
- **Date:** 2026-11-14
- **Status:** **PROPOSED (Awaiting User Approval at Gate 3)**
- **Context:** Existing payment verification confirms bookings without checking if the Razorpay order ID matches the booking ID or amount, and does not formally handle asynchronous webhooks or network failures.
- **Decision:** Preserve existing Razorpay integration. Redesign the payment lifecycle into an asynchronous dual-system state machine:
  1. Orders API call creates order bound to `receipt = bookingId`.
  2. Verification checks signature AND confirms `providerOrderId` matches the registered order in the database for that `bookingId`.
  3. Webhook idempotency via `PaymentEvent` collection deduplicates asynchronous events.
  4. Scheduled reconciliation cron detects stranded captured orders and transitions bookings or triggers refunds.
- **Assumptions:** Razorpay webhooks are delivered with valid HMAC signatures (`x-razorpay-signature`).
- **Migration Risks:** Existing in-flight unverified orders during deployment must be reconciled before schema migration.

### ADR-008: Preservation of Core OTP Engine with Fail-Fast Secrets & Strict Auth Guards
- **Date:** 2026-11-14
- **Status:** **PROPOSED (Awaiting User Approval at Gate 3)**
- **Context:** Need to eliminate critical vulnerabilities (fallback JWT secret, null token bypass in `/firebase-session`, plaintext admin key) while preserving existing OTP behavior.
- **Decision:** Preserve the existing OTP request/verify engine, 60-second cooldown, 5/hour limits, multi-device tracking, and household profile resolution. Enforce:
  1. Mandatory fail-fast secret checks during server boot (exit 1 if `JWT_SECRET` is missing).
  2. Mandatory non-empty `idToken` requirement in `/v1/auth/firebase-session` with cryptographic verification.
  3. Strict gating of dev bypass (`isDevBypass`) to test mode (`ZOASSIST_TEST_MODE === "true"` or `DEV_TEST_PHONE`).
  4. Elimination of hardcoded admin key from `routes/admin.ts` and `admin/index.html`.
- **Assumptions:** Production environment injects a valid `JWT_SECRET` (>= 32 chars) and `ADMIN_UIDS`.
- **Migration Risks:** Existing client sessions minted with the old fallback secret will be invalidated upon secret change, requiring customers to re-login once.

### ADR-009: Integration Testing via Supertest and Ephemeral MongoDB ReplSet
- **Date:** 2026-11-14
- **Status:** **PROPOSED (Awaiting User Approval at Gate 3)**
- **Context:** Existing tests test local in-memory mocks rather than real Express routes.
- **Decision:** Replace mock testing with real HTTP integration tests using Vitest, Supertest, and `mongodb-memory-server` (in replica set mode).
- **Assumptions:** Development environment has permission to download/run `mongodb-memory-server` binaries.
- **Migration Risks:** Requires installing dev dependencies once user approves implementation.

### ADR-010: Containerized Local MongoDB & Multi-Interface Local MVP Architecture
- **Date:** 2026-11-14
- **Status:** **ACCEPTED & OPERATIONAL**
- **Context:** Local launch remediation required a persistent, non-destructive MongoDB service and simultaneous availability of backend (Express 5 on 4000) and mobile (Expo Metro on 8081) across macOS localhost, Android emulator (10.0.2.2 / LAN), and physical devices on local Wi-Fi.
- **Decision:**
  1. Use local Colima/Docker daemon to host a dedicated `mongo:7.0` container on port 27017 with a named persistent volume (`zoassist-data`).
  2. Seed the database idempotently via `npm run seed --workspace=apps/backend` with service areas, categories, definitions, slot capacity, partner profiles, and subscription plans.
  3. Configure `apps/backend/.env` with secure cryptographically generated 32-byte hex secrets and `ZOASSIST_TEST_MODE=true` for local sandbox execution.
  4. Configure `apps/mobile/.env` with active LAN IP (`http://192.168.1.6:4000/v1`) to seamlessly bridge physical devices and emulators.
- **Assumptions:** Host machine has port 27017, 4000, and 8081 available.
- **Migration Risks:** None. All configuration is local, isolated, and reversible.

---

## 3. Unresolved Decisions Requiring Explicit User Input

1. **Gated Community Pass Integration (Feature Scope):** Should partner visitor gate-pass generation (identified from Snabbit's society queries) be scheduled for Phase 6 or deferred to Phase 7?
2. **Payment Gateway Scope:** Confirm preservation of single gateway (Razorpay) vs exploring multi-gateway intent (Juspay/PhonePe) in a future phase.
3. **Admin Web Architecture:** Confirm whether to patch `apps/backend/src/admin/index.html` in-place or migrate admin console to a standalone React/Vite dashboard.
