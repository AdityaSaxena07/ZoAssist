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


---

## 4. Commercial, Legal & Operational Policy Decisions (Specification Domain 5.1 & 5.7)

### ADR-011: Partner/Platform Revenue Remuneration Split
- **Date:** 2026-11-19
- **Status:** **PROPOSED / PENDING PRODUCT OWNER APPROVAL**
- **Policy Question:** What is the authoritative revenue split between service professionals (partners) and the ZoAssist marketplace platform on completed base bookings and pro-rated duration extensions?
- **Current Proposed Value:** 80% to partner, 20% to platform (`apps/backend/src/tests/master-lifecycle-e2e.test.ts`).
- **Business & Technical Implications:**
  - Determines marketplace take rate and unit economics.
  - Hardcoded or schema-driven split directly drives client earnings display, tax withholding base, and payout batching calculations.
- **Required Product Owner Decision:** Confirm whether 80/20 is the global baseline across all service categories, or whether category-specific commission rates (e.g. 15% for high-frequency cooking vs 25% for deep cleaning) should be configured.
- **Required Legal/Tax Review:** None for commercial ratio; legal review required for partner contractual terms.

### ADR-012: Goods and Services Tax (GST) Treatment & Invoicing Model
- **Date:** 2026-11-19
- **Status:** **PROPOSED / REQUIRES QUALIFIED TAX COUNSEL REVIEW**
- **Policy Question:** How is GST assessed, collected, and invoiced across customer bookings and marketplace platform convenience fees under Indian GST law?
- **Current Proposed Value:** 18% standard GST (9% CGST + 9% SGST for intra-state; 18% IGST for inter-state) calculated on net service value and displayed as a line item on checkout and invoices.
- **Business & Technical Implications:**
  - Affects pricing engine, quote cryptographic hash, customer invoice generation, and GST tax liability reporting.
  - Determining whether the platform acts as an agent under Section 9(5) of the CGST Act (liable to pay GST on specified services like housekeeping) or as an intermediary charging commission + GST on platform fees.
- **Required Product Owner Decision:** Sign-off on tax display (GST inclusive catalogue vs line-item addition at checkout).
- **Required Qualified Legal/Tax Review:** **MANDATORY.** Qualified chartered accountant / Indian indirect tax counsel must formally review the Section 9(5) liability classification before commercial launch.

### ADR-013: Statutory Section 194-O Tax Deducted at Source (TDS) Withholding
- **Date:** 2026-11-19
- **Status:** **PROPOSED / REQUIRES QUALIFIED TAX COUNSEL REVIEW**
- **Policy Question:** How should Section 194-O withholding be calculated and reported on marketplace payouts to e-commerce participants (partners)?
- **Current Proposed Value:** 1% TDS withheld on gross partner remuneration when a valid PAN is linked; higher statutory rate (5% or 20% under Section 206AA) or onboarding block if PAN is missing.
- **Business & Technical Implications:**
  - Impacts partner KYC document validation (`PartnerKyc.ts`), weekly payout batch generation, Form 16A issuance, and quarterly TRACES filing reconciliation.
- **Required Product Owner Decision:** Approval to require mandatory PAN verification prior to first payout settlement.
- **Required Qualified Legal/Tax Review:** **MANDATORY.** Indian direct tax advisor review of gross vs net calculation base and compliance thresholds.

### ADR-014: Tiered Booking Cancellation Windows and Refund Policy
- **Date:** 2026-11-19
- **Status:** **PROPOSED / PENDING PRODUCT OWNER APPROVAL**
- **Policy Question:** What are the customer cancellation cutoff windows, fee percentages, and partner dispatch compensation amounts?
- **Current Proposed Value:**
  - Free cancellation > 2 hours prior to scheduled slot (100% refund).
  - 10% platform reservation fee retained if cancelled between 2 hours and partner departure (`EN_ROUTE`).
  - ₹150 base dispatch compensation fee charged if cancelled while partner is `EN_ROUTE` or `ARRIVED`.
  - Zero refund post-arrival / `IN_PROGRESS` except through operational support ticket escalation.
- **Business & Technical Implications:**
  - Configures automated refund state machine in `routes/bookings.ts` and `routes/payments.ts`.
  - Determines gateway refund vs platform credit issuance.
- **Required Product Owner Decision:** Formal sign-off on cancellation fee amounts and grace period rules.
- **Required Legal Review:** Terms of Service and consumer protection compliance review.

### ADR-015: Partner Payout Settlement Cadence & Bank UTR Settlement
- **Date:** 2026-11-19
- **Status:** **PROPOSED / PENDING OPERATIONAL FINANCE APPROVAL**
- **Policy Question:** What is the authoritative payout settlement schedule and reconciliation contract for partner earnings?
- **Current Proposed Value:** Weekly batch generation every Monday at 00:00 UTC for previous week's completed jobs. Payout settlement endpoint (`POST /v1/admin/payouts/:payoutId/settle`) requires explicit Bank UTR reference (`utrNumber`) with HTTP 409 duplicate settlement defense.
- **Business & Technical Implications:**
  - Determines working capital flow, automated banking integrations (RazorpayX / IMPS / NEFT), and audit trail integrity.
- **Required Product Owner Decision:** Approve weekly vs daily on-demand payout schedule and minimum payout threshold (e.g. ₹500).

### ADR-016: Multi-Visit Pass Redemption & Cancellation Restitution
- **Date:** 2026-11-19
- **Status:** **PROPOSED / PENDING PRODUCT OWNER APPROVAL**
- **Policy Question:** How are multi-visit passes debited, expired, and restored upon booking cancellation?
- **Current Proposed Value:** Atomic decrement of 1 visit upon booking confirmation; atomic restoration of 1 visit upon cancellation prior to partner arrival (`QTE-05`), with zero cash refund.
- **Business & Technical Implications:**
  - Eliminates payment gateway transaction costs on repeat usage.
  - Requires tamper-proof ledger in `UserPass.history`.
- **Required Product Owner Decision:** Approve pass expiration periods (e.g. 90 days) and rollover policies.

### ADR-017: Operational Response SLAs and SLO Targets
- **Date:** 2026-11-19
- **Status:** **OPERATIONAL TARGET (NOT BINDING GUARANTEE)**
- **Policy Question:** What are the operational response targets for safety incidents and system reliability?
- **Current Proposed Value:**
  - P0 Safety Incident Response Target: 300 seconds (5 minutes) for operations team triage.
  - API Availability Target: 99.9% uptime.
  - API p95 Latency Target: <50ms for catalogue, <200ms for checkout.
- **Explicit Boundary:** These metrics are explicitly categorized as **ENGINEERING TARGETS** until an active, staffed 24/7 operations monitoring team and production cloud infrastructure are formally established.
