# ZoAssist Shared Task Ownership & Cross-Agent Coordination Register

Last Updated: 2026-11-18T01:32:00+05:30  
Orchestration Authority: Antigravity (Chief Orchestrator)  
Implementation Partners: Antigravity & Claude Code  

---

## 1. Mandatory Working Tree & Commit Rules

Effective immediately, to ensure zero collisions, zero accidental rollbacks, and strict red-green verification:

1. **Commit Hygiene:**
   - **NEVER** use unrestricted `git add .` or `git add -A`.
   - Stage and commit **ONLY** explicitly owned file paths (`git add <exact-path-1> <exact-path-2>`).
   - Always run and inspect `git diff --cached` before creating any commit to verify no foreign files are staged.
2. **Strict File Ownership:**
   - Do **NOT** modify or commit files owned by another active implementation task.
   - Do **NOT** modify or delete uncommitted files or tests created by the other engineer.
   - Do **NOT** modify the other engineer's tests to make your code pass without direct coordination.
3. **Destructive Git Operations Forbidden:**
   - No `git reset --hard`, no `git rebase`, no `git commit --amend`, no force pushing, and no remote pushing without explicit user instruction.
4. **Data Honesty:**
   - Zero fabricated data or invented fallbacks in either mobile UI or backend APIs. All counts, metrics, addresses, and statuses derive strictly from authoritative backend models.

---

## 2. File & Subsystem Ownership Matrix

| Subsystem / Path Pattern | Owner | Status | Notes |
|---|---|---|---|
| `apps/backend/src/admin/**` (`index.html`, `admin.js`) | **Claude Code (temporary)** | ACTIVE | Transferred 2026-11-19 by the Product Owner while Antigravity's quota is exhausted. See §5. |
| `apps/backend/src/routes/**` | **Antigravity** | ACTIVE | Partner APIs, dispatch, bookings, payments, refunds, admin endpoints. |
| `apps/backend/src/models/**` | **Antigravity** | ACTIVE | Mongoose schemas and invariants. |
| `apps/backend/src/seed/**` | **Antigravity** | ACTIVE | Clean demo data seeder, referential integrity. |
| `apps/backend/src/scripts/**` | **Antigravity** | ACTIVE | Database invariant verifiers and background sweepers. |
| `apps/backend/src/tests/**` | **Antigravity** | ACTIVE | Backend Vitest test suite. |
| `.zoassist-orchestration/**` | **Antigravity** | ACTIVE | Project state, task register, orchestrator lock. |
| `apps/mobile/app/partner/**` | **Claude Code** | ACTIVE | Worker application mobile screens (W1, W2, W3). |
| `apps/mobile/src/lib/partner-*.ts` | **Claude Code** | ACTIVE | Worker client helpers (earnings, navigation, job guards). |
| `apps/mobile/src/__tests__/partner-*.tsx` | **Claude Code** | ACTIVE | Worker mobile Jest regression suites. |
| `docs/engineering/claude-code-engineering-log.md` | **Claude Code** | ACTIVE | Claude's dedicated engineering log and findings. |

---

| `apps/backend/src/app.ts` (CSP), `apps/backend/src/routes/admin*.ts` | **Claude Code (temporary)** | ACTIVE | Only the admin integration and authorization changes the admin recovery needs. See §5. |
| `apps/backend/src/tests/admin-*.test.ts` | **Claude Code (temporary)** | ACTIVE | Admin CSP, RBAC and XSS regression suites. |

## 3. Active Tasks Register & Status

| Task ID | Task Description | Accountable Owner | Status | Handoff / Dependencies |
|---|---|---|---|---|
| **TSK-ADM-OPS** | Admin Operations Control & Service Catalogue Enhancement | Antigravity | **DONE** | Complete service lifecycle (draft/active/paused/unavailable/retired), safe retirement impact check, multi-tab modal, options drawer, collapsible nav (88/88 admin tests PASS). |
| **TSK-066** | Marketplace Synchronization Workflows | Antigravity | **DONE** (`0a6b2fd`) | Completed 5 sync workflows across customer, worker, and admin (15/15 tests PASS). |
| **TSK-B1** | Doorstep Address Privacy Masking | Antigravity | **DONE** (`2735d99`) | Strips flat/house & instructions on `/v1/partner/jobs/:bookingId` until `ARRIVED`. |
| **TSK-B2** | Server Time Reference (`serverNow`) | Antigravity | **DONE** (`2735d99`) | Exposed on `/v1/partner/dashboard` and `/v1/partner/jobs/:bookingId`. |
| **TSK-B3** | Earnings Summary Breakdown Exposure | Antigravity | **DONE** (`2735d99`) | Exposes `baseTotalPaise` and `extensionsTotalPaise` on `/v1/partner/earnings`. |
| **TSK-P0-WLC** | Worker Lifecycle Integrity (Privacy, Acceptance Races, OTP Enforcement) | Antigravity | **DONE** | 24/24 dedicated tests PASS, 464/464 backend suite PASS on `zoassist_e2e`, 76/76 mobile partner tests PASS. |
| **TSK-QTE-GEO** | Service-Area Resolution & Quote Integrity Remediation | Antigravity | **DONE** | Deterministic service area resolution (Rule A customer selection, Rule B smallest bounding box fallback, alphabetical tie-break), quote/token/booking contract consistency, fixed test fixture bounding box keys, 12/12 dedicated tests PASS, 487/487 full backend suite PASS. |
| **TSK-B4** | Orphan Completed Assignments & Invariant 5 | Antigravity | **IN PROGRESS** | Clean orphan assignments from demo DB; add Invariant 5 check to verifier and seeder. |
| **TSK-SEC-01** | Admin Stored-XSS Remediation | Antigravity | **IN PROGRESS** | Escape all 20 template sinks in `apps/backend/src/admin/index.html`; add regression tests. |
| **TSK-W1** | Worker Earnings Breakdown & Nav Honesty | Claude Code | **DONE** (`6181865`) | Verified in Expo Web. Paise-accurate, no hardcoded coordinates. |
| **TSK-W2** | Active Job Timer & Double-Tap Protection | Claude Code | **DONE** (`f9b5f44`) | Verified with 6 tests. Server-anchored timer, in-flight guards. |
| **TSK-W3** | Worker Mobile Experience Polish | Claude Code | **QUEUED** | Mobile UI refinements in assigned paths `apps/mobile/app/partner/**`. |

---

## 4. Coordination Protocol

1. If Claude Code requires backend contract additions or modifications, Claude documents the requirement in `docs/engineering/claude-code-engineering-log.md` under "Handoff to Antigravity".
2. Antigravity reviews the specification, implements the backend change in `apps/backend/src/**`, runs typecheck and unit tests, and commits solely the backend paths.
3. Once committed, Antigravity records the commit hash and updated schema in this file so Claude Code can consume it safely.

---

## 5. Temporary Ownership Transfer — 2026-11-19

- **Authority:** Product Owner instruction "ZoAssist — Admin Recovery, Enterprise Redesign & Full-Stack Synchronization". Antigravity is unavailable because its quota is exhausted.
- **Transferred to Claude Code:**
  - Admin console frontend (`apps/backend/src/admin/**`).
  - Admin API integration and authorization (`apps/backend/src/routes/admin*.ts`).
  - CSP configuration in `apps/backend/src/app.ts`.
  - Admin regression tests (`apps/backend/src/tests/admin-*.test.ts`).
- **TSK-SEC-01** (Admin stored-XSS remediation) continues under Claude Code. The escaping helpers and sink coverage are preserved. Their tests now read `admin/admin.js`.
- **Not transferred:** mobile customer screens, any other backend route, models, seed, `.zoassist-orchestration/**`.
- **Uncommitted work found at transfer and left untouched:**
  - `apps/backend/src/routes/partner.ts`
  - root `package.json`
  - `scripts/dev.mjs`
- **Warning:** the `partner.ts` working-tree edit removes `serverNow`, `dataIncomplete` and the earnings breakdown, and returns the unmasked booking before arrival. With that edit, `cancelled-assignment-reconciliation.test.ts` test 7 fails, while it passes at `d8822ce`. The owner must reconcile it before committing.
- **Return:** when Antigravity resumes, these paths revert to Antigravity after a handover note in `docs/engineering/claude-code-engineering-log.md`.

---

## 6. Post-acceptance remediation — ownership findings (2026-11-19, Claude Code)

| Path | Owner by matrix | Uncommitted state | Action taken |
|---|---|---|---|
| `apps/backend/src/routes/partner.ts` | Antigravity (§2) | 16-line edit, last modified 19 Nov 07:21. No register or lock entry records its author or task. It reverts TSK-B1/B2/B3. | **Reconciled & Applied.** Orphan edit preserved at `docs/engineering/handoffs/uncommitted-partner-0721.patch` (SHA-256: `b24795fd747a5a52c42c8964fcb6af10ca188a583f55c119c1208f86911194f4`). Clean baseline restored and P0 patch applied. See §7. |
| `apps/backend/src/routes/quotes.ts` | Antigravity | clean | Not edited. Area-resolution defect handed off (`test-reliability-quote-binding-2026-11-19.md`). |
| `apps/mobile/app/checkout/review.tsx`, `src/lib/api.ts`, `src/store/index.ts` | Not in matrix (customer app) | Uncommitted, last modified 19 Nov 12:27–12:29 | Not touched. |
| root `package.json`, `scripts/dev.mjs` | Not in matrix | Uncommitted or untracked | Not touched. |

---

## 7. Orchestrator Ownership Decision & Patch Application (2026-11-19, Antigravity)

- **Authority:** Chief Orchestrator (Antigravity).
- **Target:** `apps/backend/src/routes/partner.ts` and associated regression suites.
- **Ownership Decision:**
  1. The uncommitted edit in `partner.ts` (07:21) had no owner, no task ID, and regressed committed privacy masking (TSK-B1), `serverNow` (TSK-B2), and earnings breakdown (TSK-B3).
  2. The uncommitted diff was preserved verbatim to `docs/engineering/handoffs/uncommitted-partner-0721.patch` (SHA-256: `b24795fd747a5a52c42c8964fcb6af10ca188a583f55c119c1208f86911194f4`).
  3. `partner.ts` was restored to clean Git baseline `fc08560a9115454dfdda5b35a9324e36fd91c826`.
  4. The reviewed P0 patch from `docs/engineering/handoffs/2026-11-19-worker-lifecycle-p0/p0-worker-lifecycle.patch` was applied cleanly.
- **Verification Evidence:**
  - Dedicated regression suite (`partner-lifecycle-integrity.test.ts`): 24/24 PASS (12/24 failed against baseline).
  - Sync suite (`admin-marketplace-sync.test.ts`): 4/4 PASS.
  - Full backend test suite: 464/464 PASS across 35 files on isolated `zoassist_e2e` database.
  - Worker mobile tests (`apps/mobile/src/__tests__/partner-*`): 76/76 PASS across 16 suites.
  - Backend TypeScript checks (`tsc --noEmit`): 0 errors, exit code 0.

