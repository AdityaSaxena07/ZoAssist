# Claude Code engineering handover — 17 Nov 2026

For Antigravity's Chief Orchestrator (Agent 1) and the Product Owner.

Claude Code worked as an implementation engineer alongside Antigravity under the Product Owner's "Hands-On Engineering Mission". This document records what changed, the evidence, and what remains. Agent 1 still owns the registers: nothing under `.zoassist-orchestration/` was edited. Please register these batches under task IDs of your choosing.

## Coordination

- Starting point: `fc38395` (TSK-055 complete). TSK-056 was IN_PROGRESS with uncommitted changes in `app.ts`, `routes/admin.ts`, `package.json`, `tests/security-r3-pass-integrity.test.ts` and three new files. **None of those files was touched.** R8 / AUTH-09 (admin access) was left to TSK-056 because it lives in `admin.ts` and `app.ts`.
- Each commit contains only the files listed for its batch (`git commit -- <paths>`). There was no push, reset, rebase or amend.
- Test database: `zoassist_test` on the local Docker container `zoassist-mongo` (mongo 7.0, running in the Colima VM). Port 27017 on the Mac is Colima's SSH forward, not a remote server. The development database `zoassist` was not written to.
- Red/green runs used temporary Git worktrees in the Claude scratchpad, with the existing `node_modules` symlinked in. Nothing was installed.

## A. Architecture map (Graphify)

Rebuilt with `graphify update . --force` (code AST only, no LLM) at commit `1391aad`. The output is in `graphify-out/` (gitignored). Backup copies are now excluded through `.graphifyignore`.

- **Size:** 2,094 nodes, 4,450 edges, 161 communities. **No import cycles.**
- **Most depended-on modules (distinct dependants):**

  | Dependants | Module |
  |---|---|
  | 34 | `apps/mobile/src/store/index.ts` |
  | 30 | `apps/mobile/src/ui/tokens.ts` |
  | 26 | `apps/mobile/src/lib/api.ts` |
  | 23 | `apps/mobile/src/ui/index.tsx` |
  | 18 | `apps/backend/src/lib/env-validator.ts` |
  | 18 | `apps/backend/src/lib/mongodb.ts` |

- **Highest outward coupling:** `ui/index.tsx`, `routes/partner.ts`, `routes/admin.ts`, `(tabs)/home.tsx`, `app.ts`, `routes/auth.ts`, `checkout/review.tsx`, `routes/bookings.ts`.
- **Largest files (lines):** `booking/[bookingId].tsx` 1,916; `routes/admin.ts` 1,821; `(tabs)/home.tsx` 1,413; `demand-pools/[poolId].tsx` 1,404; `plans/index.tsx` 1,390; `location/index.tsx` 1,369; `routes/partner.ts` 1,248.
- **Correction to an earlier remark:** the "duplicate shared types" community came from `.zoassist-orchestration/backups/phase1/shared-types-index.ts`, not from a live second copy of the types.
- **Request path for authentication (relevant to this work):**
  1. `requireAuth` calls `verifySessionToken`, then the `DeviceSession` check (`isSessionActive`).
  2. If the token is not a ZoAssist JWT, it falls back to Firebase `verifyIdToken(checkRevoked)`.
  3. Sign-in (`/v1/auth/otp/*`, `/v1/partner/auth/*`, `/v1/auth/firebase-session`) issues a `DeviceSession` plus a JWT carrying its `sessionId`.

## B. Change log

| Commit | Batch | Files | What and why |
|---|---|---|---|
| `0c1be85` | R9 session robustness (AUTH-06, -07, -08) | `middleware/auth.ts`, `lib/jwt-session.ts`, `lib/firebase-admin.ts`, `routes/auth.ts`, new `tests/security-r9-session-robustness.test.ts` | See R9 below. |
| `ce7b9b5` | R2 fixture | `tests/security-r2-payment-binding.test.ts` | Its production-immunity case now uses a session-bound token, so it again reaches the payment routes and asserts 503. |
| `a0fa463` | R10 OTP hardening (AUTH-04, -05) | new `lib/otp.ts`, new `lib/phone.ts`, `models/OtpSession.ts`, `routes/auth.ts`, `routes/partner.ts`, new `tests/security-r10-otp-hardening.test.ts`, `tests/security-r1-env-gate.test.ts` (fixture) | See R10 below. |
| `3e07569` | Mobile session token | `apps/mobile/app/_layout.tsx`, `apps/mobile/src/store/index.ts`, new `src/__tests__/auth-session-token.test.ts` | See mobile fix below. |
| `1391aad` | R7 secret hygiene (JWT-01, -03, -04, ENV-04, -05) | `lib/env-validator.ts`, `lib/jwt-session.ts`, `docker-compose.yml`, `scratch/execute-final-live-customer-journey.mjs`, new `tests/security-r7-secret-hygiene.test.ts` | See R7 below. |
| `70fb8d0` | Chore | `.graphifyignore`, `models/UserProfile.ts` | Backups excluded from the graph; duplicate `householdId` index declaration removed. The field index remains, and the boot warning is gone. |

**R9 — session robustness**
- Session lookup fails closed: a database error returns 503 `SESSION_CHECK_UNAVAILABLE` instead of granting access.
- Tokens without a `sessionId` are refused outside explicit local dev/test.
- Sessions past `expiresAt`, or older than 90 days, are rejected.
- `/session/refresh` requires a bound session, re-reads the role from the database (the old code copied `ADMIN` from the presented token), caps expiry at `createdAt` + 90 days, and uses a conditional update.
- Firebase ID tokens are checked with `checkRevoked`, including on `/firebase-session`.
- The `__mockFirebaseVerifyIdToken` hook is ignored in production.

**R10 — OTP hardening**
- One shared OTP module for both customer and partner sign-in:
  - codes come from `crypto.randomInt`, not `Math.random()`
  - 60-second resend cooldown
  - an hourly request cap that now actually resets (the old one stopped applying after the first hour)
  - attempts are claimed with a conditional `$inc`, so parallel guesses cannot exceed the limit
  - a correct code is consumed by a conditional delete, so it signs in at most once
- Customer and partner challenges have separate records, so neither flow can overwrite or satisfy the other's code.
- Partner routes gain the resend cooldown and a per-IP limiter (30 requests per 15 minutes on `/v1/partner/auth`, skipped in local test mode like the existing limiters).
- Partner lookup is a single regex query instead of loading every `PartnerProfile` into memory; the same applies to session issuance.
- The partner "not registered" and "inactive" messages are unchanged (see PO decision 3).

**Mobile fix — session token kept on Firebase refresh**
- `onIdTokenChanged` replaced the ZoAssist session token with the raw Firebase ID token on every Firebase refresh, and cleared the stored phone and display name. The app then authenticated through the backend's Firebase fallback: no role, and revocation from "Logged-in devices" no longer applied.
- The new store action `adoptFirebaseIdToken` uses the Firebase token only before a ZoAssist session exists.

**R7 — secret hygiene**
- Outside local dev, `JWT_SECRET`, `ADMIN_API_KEY` and `QUOTE_SECRET` must not be short, a published fallback, a placeholder, or trivially repetitive.
- `MONGODB_URI` is required, and the Razorpay keys must be configured all together or not at all; `getJwtSecret` enforces the same rule at runtime.
- Tokens need header `alg` HS256, a numeric unexpired `exp`, a `uid` and a known role.
- `docker-compose.yml` passes `JWT_SECRET` and `ADMIN_API_KEY`, and refuses to start without the four required secrets.
- The hard-coded local admin key in the scratch script is replaced by an environment read.

### Behaviour changes to be aware of

- **Tokens without a session:** session tokens without a `sessionId` now get 401 `SESSION_REQUIRED` outside local dev/test. Every real issuer already includes one. Five test files and `scripts/advance-job.ts` still mint sessionless tokens; they work only in local dev/test.
- **Refresh:** `/v1/auth/session/refresh` now returns 401 `SESSION_REQUIRED` for sessionless tokens, 401 `SESSION_EXPIRED` beyond 90 days, and 401 `ACCOUNT_NOT_FOUND` when neither a partner nor a user profile exists.
- **Partner OTP:** partner OTP requests can now return 429, with `cooldownRemainingSeconds`. The success response gains `cooldownSec: 60`, which the partner login screen already reads; it previously defaulted to 30.
- **Deployed boot:** deployed environments refuse to boot with weak or published secrets, or without `QUOTE_SECRET` or `MONGODB_URI`. Local development is unaffected.

## C. Test evidence

All runs are against `zoassist_test`. Evidence classes:
- **Backend:** API integration (supertest through `createApp()` against a real MongoDB) plus unit tests.
- **Mobile:** store unit tests (Jest).
- **Not run:** browser, device, Razorpay sandbox and production tests.

| Run | Command (directory) | Result | Exit |
|---|---|---|---|
| Baseline `fc38395` (clean worktree) | `npx vitest run` (apps/backend) | 16 files, 214 tests passed | 0 |
| R9 red on `fc38395` | `npx vitest run src/tests/security-r9-session-robustness.test.ts` | 10 of 11 failed; the passing one is the local-dev compatibility case | 1 |
| R9 green `0c1be85` | full suite | 1 failure: the R2 production case received 401 instead of 503 (fixture), fixed in `ce7b9b5` | 1 |
| `ce7b9b5` | full suite; `tsc --noEmit` | 17 files, 225 passed; tsc clean | 0 / 0 |
| R10 red on `ce7b9b5` | R10 test file | 9 of 9 failed (predictable code accepted, 10 of 10 parallel guesses counted, two sign-ins from one code, partner code overwritten by a customer request) | 1 |
| R10 green `a0fa463` | full suite; tsc | 18 files, 234 passed; tsc clean | 0 / 0 |
| Mobile red on `a0fa463` | `npx jest src/__tests__/auth-session-token.test.ts` (apps/mobile) | 3 of 3 failed (`adoptFirebaseIdToken` missing) | 1 |
| Mobile green `3e07569` | `npx jest` (apps/mobile) | 8 suites, 62 tests passed | 0 |
| R7 red on `3e07569` | R7 test file | 12 of 14 failed; the 2 passing are compatibility cases | 1 |
| R7 green `1391aad` | full suite; tsc | 19 files, 248 passed; tsc clean | 0 / 0 |
| Main checkout including TSK-056's uncommitted work | `npx vitest run` | 20 files, 267 passed | 0 |
| Compose | `docker compose config` with the four secrets unset / set | fails / parses | 1 / 0 |

Notes:
- The mobile suites need `packages/shared/dist`, a gitignored build output. In a fresh worktree, link or build it first; otherwise two suites fail to load.
- **ESLint does not run:** `npx eslint` prints the ESLint 9 flat-config migration notice and lints nothing. The lint gate is not enforceable today (see D3).
- Test counts are per run and are not added together across runs.
- The 267 in the main checkout includes TSK-056's R3 file, which reports 16 tests because its content is duplicated (D1).

## D. Technical debt register

| # | Item | Impact | Suggested owner |
|---|---|---|---|
| D1 | `tests/security-r3-pass-integrity.test.ts` (uncommitted) contains its whole content twice: 38 tsc errors, 16 tests reported where 8 are unique | Inflated test count; typecheck fails on the working tree | Antigravity, TSK-056 |
| D2 | `seed/seed-clean-demo.ts` (uncommitted) has 3 tsc errors | Typecheck fails | Antigravity, TSK-056 |
| D3 | No ESLint flat config (`eslint.config.js`) | Lint gate cannot run | Separate task (may need `typescript-eslint` packages; dependency approval) |
| D4 | Five test files and `scripts/advance-job.ts` mint sessionless tokens | R9's session requirement is enforced only outside local dev | Migrate fixtures to session-bound tokens, then enforce everywhere |
| D5 | Firebase bearer fallback is still active (with `checkRevoked`, one extra Firebase call per request when used) | After `3e07569` it should be unused | Measure usage, then remove the fallback |
| D6 | The session cache is per process with a 15-second TTL | A revocation can take up to 15 s to apply on other instances | Accept or move to a shared cache when scaling out |
| D7 | Partner phone lookup is a regex the database cannot index | Fine at current size; slows as partners grow | Add a normalised `phoneE164` field with an index, plus a migration |
| D8 | 26 deprecated `findOneAndUpdate(..., { new: true })` options | Deprecation warnings; future Mongoose breakage | Mechanical change to `returnDocument: "after"` |
| D9 | Very large files: `booking/[bookingId].tsx`, `routes/admin.ts`, `(tabs)/home.tsx`, `routes/partner.ts` | Review and regression risk | Split by responsibility when next touched |
| D10 | 64 untracked `*bak*` files under `apps/` (21 in `backend/src/routes`); 30 tracked files in `.zoassist-orchestration/backups/` | Clutter; risk of editing the wrong copy | Delete only with PO approval; Git history is the backup now |
| D11 | AUTH-10 and AUTH-11 still open: client `x-device-id` and `x-forwarded-for` feed coupon eligibility; CORS prefix match (`app.ts`); mobile token in plain AsyncStorage; sign-in screen shows `devOtp` without its own dev check | Low severity | After TSK-056 releases `app.ts` |
| D12 | `DEV_ADMIN_API_KEY_FALLBACK` and the `x-admin-role` header in `routes/admin.ts` | AUTH-09 / R8 | TSK-056 |
| D13 | No SMS provider: OTP sign-in for real numbers cannot work in production | Product blocker for OTP sign-in | Product task |
| D14 | Tree-sitter cannot parse `apps/mobile/app/location/index.tsx` (tsc is fine) | Graph is partial for that screen | None needed; noted for graph readers |

## E. Handover and next steps

**For Agent 1:**
1. Register R7, R9, R10 and the mobile session-token fix with the commits above, and mark R2's production-immunity fixture change (`ce7b9b5`).
2. Before closing TSK-056, fix D1 and D2 so typecheck passes on the working tree.
3. Recommended next tasks, in order:
   1. R8 / AUTH-09 inside TSK-056.
   2. D4: fixture migration, then enforce `SESSION_REQUIRED` everywhere.
   3. D11 once `app.ts` is free.
   4. D8.
   5. D3, which needs the PO's dependency approval.

**For the Product Owner (decisions and actions only you can take):**
1. **Rotate the development `ADMIN_API_KEY`.** The old value is in Git history (`3056f32`, `scratch/execute-final-live-customer-journey.mjs`). Check it was never used anywhere else.
2. **Lock down the local MongoDB container.** `zoassist-mongo` is published on `0.0.0.0:27017` with no authentication, so other machines on your network can reach it. Bind it to `127.0.0.1` or enable auth (this needs recreating the container).
3. **Partner sign-in messages.** "Not registered" and "inactive" responses let someone test whether a phone number belongs to a partner. Rate limits now slow this down; switching to one generic response would stop it but changes the partner login UX. This is your decision.
4. **SMS provider (D13)** and the **Razorpay sandbox end-to-end pass** remain open gates.

**Release status:** unchanged. Local development only; production release is not supported by the evidence yet.

## Update — Continuous Product Enhancement Program

Later product batches are recorded in [claude-code-engineering-log.md](claude-code-engineering-log.md):

| Batch | Commit | Change |
|---|---|---|
| A1 | `5942ad9` | Bookings tab |
| A2 | `619b122` | Checkout schedule; stale restored slots fixed |
| A3 | `288aa1e` | Confirmation screen reflects the real booking status |
| B1 | `76fb470` | Partner offer countdown and dashboard reliability |

None of these touched TSK-056 or R8 files.
