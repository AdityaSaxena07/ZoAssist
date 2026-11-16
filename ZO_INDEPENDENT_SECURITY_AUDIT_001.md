# ZoAssist Assignment 001 — Independent Security Verification

| | |
|---|---|
| Auditor | Claude Code, acting as independent Senior Principal Engineer (read-only advisor) |
| Audit date | 15 November 2026 |
| Workspace | `/Users/saxena/Downloads/ZoAssist-main` (not a Git repository) |
| Source snapshot | First hashed 15:27 IST; re-hashed 20:04, 20:07 and 20:15 IST with identical results. Hashes are in section 2. |
| Mode | Read-only. No source, test, configuration, register, database or service was modified. No dependency was installed. No Git, gateway or production access took place. |
| Status | Findings only. This report does not mark any task or gate complete. Remediation waits for Product Owner approval. |

All paths below are relative to `apps/backend/src/` unless they start with another top-level folder.

---

## 1. Executive summary

**The backend is not safe to release.** Three of the four audited areas fail, and two of the failures let an ordinary signed-in customer get confirmed bookings without paying, in a correctly configured production deployment.

| Area | Verdict | Why |
|---|---|---|
| 1. JWT fallback secret and boot validation | **PARTIAL** | Production does refuse to boot with a missing or short JWT secret, and I confirmed that by running the existing process-level scripts. The check is length-only, the public fallback secret is still usable outside strict production, and tokens without an expiry are accepted. |
| 2. Firebase and session bypass | **FAIL** | The Firebase path itself is sound in production. The OTP paths around it are not: a fixed OTP works for the demo number in every environment, for every customer when `ZOASSIST_TEST_MODE=true`, and for every approved partner when that flag is set or `NODE_ENV` is anything other than the exact string `production`. |
| 3. Razorpay signature replay and payment integrity | **FAIL** | A valid payment signature for one booking confirms any other booking the same customer owns. Webhook idempotency is not durable, refunds are reported as complete before the gateway confirms them, and the support chat tells customers a refund was issued when none was requested. |
| 4. Quote tampering | **FAIL** | The quote token protects only the total. Booked items are taken from the client, coupon usage is recorded only if the client volunteers the code, and a change made today lets any pass confirm any booking at any price. Passes themselves can be obtained without payment. |

The five findings that matter most:

1. **PAY-01 (Critical).** `/v1/payments/verify` checks the Razorpay signature but never checks that the order belongs to the booking being confirmed. Pay for a cheap booking, replay the same three values against an expensive one, and it is confirmed.
2. **QTE-01 (Critical).** `routes/bookings.ts:621` treats a booking as paid whenever a pass is attached. `/v1/subscriptions/packs/purchase` creates an active pass with no payment. Together they give unlimited free confirmed bookings.
3. **AUTH-03 (Critical, depends on configuration).** The partner OTP endpoints added today accept `123456` for any approved partner's phone, with no OTP request needed, unless `NODE_ENV` is exactly `production` and test mode is off. Partner phone numbers are published by an unauthenticated endpoint.
4. **AUTH-01 / PAY-02 (Critical, depends on configuration).** `ZOASSIST_TEST_MODE=true` is not rejected at boot in production. With it set, every customer's OTP is `123456`, rate limiters are off, and `/v1/payments/orders` confirms bookings for free.
5. **PAY-07 (High).** The support chat cancels a booking, tells the customer "100% Refund Issued", makes no gateway call, and leaves the payment in a state that blocks the real refund endpoint.

**How much of this is proven.** Almost all findings come from reading the source. I executed only side-effect-free checks: two existing boot-validation scripts and one probe of pure functions in a clean subprocess. Nothing was tested through HTTP, against MongoDB, or against the Razorpay sandbox, because every existing way of doing so writes to the development database or depends on the bypasses under audit. Section 7 lists what was run and what was only inspected.

**The codebase moved during the audit.** Three backend files and both orchestration registers changed between 15:27 and 20:04 IST, including the new partner authentication code, and mobile files were still being changed at 20:14 while this report was being written. There is no version control, so I cannot tell who changed what or guarantee that the snapshot hashed here is the one that will be released.

---

## 2. Files and code paths inspected

### 2.1 Audited backend files (hash = first 16 hex characters of SHA-256, taken 20:07 IST)

| File | Lines | Hash | Changed during audit |
|---|---|---|---|
| `lib/env-validator.ts` | 142 | `1d119edd91c84557` | No |
| `lib/jwt-session.ts` | 121 | `57b4b00410f5a902` | No |
| `lib/quote-token.ts` | 58 | `5060b9b495bb58bb` | No |
| `lib/razorpay.ts` | 167 | `5ca847a90cb29745` | No |
| `lib/firebase-admin.ts` | 81 | `16f4ba3b027ed220` | No |
| `index.ts` | 33 | `1ee214aab2f6063e` | No |
| `app.ts` | 200 | `96539827498e3c82` | No |
| `middleware/auth.ts` | 248 | `d66968e7a0967c2c` | **Yes, 17:54** (re-read in full) |
| `routes/auth.ts` | 968 | `27e50f78c6131cf7` | No |
| `routes/partner.ts` | 1233 | `09781f7dfbd949c8` | **Yes, last at 20:04** (auth section re-read) |
| `routes/payments.ts` | 597 | `f5fe853fdd12ef85` | No |
| `routes/quotes.ts` | 318 | `6f4212249ab59136` | No |
| `routes/bookings.ts` | 899 | `f257aaf48e6889b7` | No |
| `routes/subscriptions.ts` | 571 | `dbb496dbfe89a4d8` | No |
| `routes/admin.ts` | 1769 | `ca0a43a19db5be89` | No |
| `routes/support-agent.ts` | 463 | `77ab4988a49f3a9d` | No |
| `services/partner-assignment.ts` | 366 | `e0d61a546df2afb8` | **Yes, 19:57** (re-read in full) |
| `services/coupon-engine.ts` | 600 | `3521e33f4e72ae00` | No |
| `models/Booking.ts` | 145 | `04a71fbf1b08a7d7` | No |
| `models/Payment.ts` | 53 | `6d4078e011d34c63` | No |

Line numbers in this report refer to these hashes. If a hash no longer matches, re-anchor before acting on a line reference.

### 2.2 Other files inspected

- Backend: `routes/user.ts`, `seed/index.ts`, `models/Assignment.ts`, `models/DeviceSession.ts`, `models/VisitPack.ts`, backup copies left inside `src` (`.impl003-bak`, `.p0-bak`, `.phase2a-bak`, `.secfix-bak`, `.tsk0xx-bak`), `apps/backend/Dockerfile`, `docker-compose.yml`, `apps/backend/package.json`.
- Backend environment file `apps/backend/.env`: variable names and lengths only. No value was printed or copied.
- Mobile: `apps/mobile/src/lib/api.ts`, `src/store/index.ts`, `app/_layout.tsx`, `app/(auth)/sign-in.tsx`, `app/checkout/review.tsx`, `app/booking/[bookingId].tsx`. The last file was modified at 16:05, after I read it, so I cite it by behaviour only. `src/lib/api.ts`, `src/store/index.ts` and `app/_layout.tsx` were modified again between 20:12 and 20:14 (backups suffixed `.p2b-bak`), together with new partner screens under `app/partner/`. I re-checked the AUTH-11 anchors by search at 20:15 but did not re-read those files in full, and the new partner screens were not audited.
- Tests: all ten files in `apps/backend/src/tests/`.
- Scripts: every `.mjs` in `.zoassist-orchestration/` and `scratch/`.
- Registers (read only): `.zoassist-orchestration/PROJECT_STATE.md`, `TASK_REGISTER.md`, `DECISIONS.md`, risk register.

### 2.3 Code paths traced

- Boot: `index.ts:1` (dotenv) → `index.ts:7` `validateBootEnvironment()` → `createApp()` → `listen`.
- JWT: `signSessionToken` and `verifySessionToken` in `lib/jwt-session.ts`. Every sign and verify call site in `src` goes through this module; there is no second JWT implementation and no `jsonwebtoken` or `jose` dependency.
- Customer sign-in: `/v1/auth/otp/request` → `/otp/verify` → `issueDeviceSessionAndToken`; `/v1/auth/firebase-session`; `/session/refresh`; logout and revoke routes.
- Partner sign-in: `/v1/partner/auth/request-otp` → `/verify-otp` → `signSessionToken`.
- Request authentication: `requireAuth`, `optionalAuth`, `requireAdmin`, `requireRole`, `requirePartnerAuth`, and `requireAdminAuth` in `routes/admin.ts`.
- Money: `/v1/quotes` → `/v1/bookings` → `/v1/payments/orders` → `/verify` or `/webhook` → `/reconcile/:bookingId` → `/:bookingId/refund`; cancellation in `routes/bookings.ts` and `routes/support-agent.ts`; pack and subscription purchase in `routes/subscriptions.ts`.

---

## 3. JWT fallback security findings — verdict: PARTIAL

### What holds

**JWT-P1 — Production refuses to start without a JWT secret of at least 32 characters. PASS.**
- Where: `lib/env-validator.ts:31-131`, `index.ts:7`, `lib/jwt-session.ts:27-31`.
- Behaviour: validation runs before `createApp()` and `listen`, so no request is served first. `getJwtSecret()` repeats the check lazily and throws in production.
- Evidence: static inspection, plus executed process-level scripts `verify-prod-precedence.mjs` (10/10) and `verify-step-1.mjs` (30/30), plus my probe P4 (`NODE_ENV=production`, test mode on, no secret → exit code 1).
- Test mode cannot bypass this particular check when `NODE_ENV` is `production` or `prod`.

**JWT-P2 — One JWT implementation. PASS (static).** All signing and verification go through `lib/jwt-session.ts`, with a timing-safe signature comparison at L103-107.

### What does not hold

**JWT-01 — Secret validation checks length only. High.**
- Where: `lib/env-validator.ts:31-64` (JWT), `:66-94` (admin key); `lib/jwt-session.ts:23-25`.
- Behaviour: any string of 32 or more characters is accepted, including the fallback constant `DEV_FALLBACK_SECRET` that is published in the source, and the admin fallback `DEV_ADMIN_API_KEY_FALLBACK`.
- Evidence: executed probe P3. With `NODE_ENV=production` and both variables set to the public fallback strings, the process booted, `isProduction()` returned true, and a token forged offline with `role: "ADMIN"` was accepted.
- Status: confirmed by execution.
- Impact: an operator who copies a sample value into production gets a deployment where anyone can mint admin tokens. Low likelihood, total compromise.
- Correction: reject the known fallback constants and obviously weak values at boot and in `getJwtSecret()`.

**JWT-02 — The public fallback secret is live whenever test mode is on and `NODE_ENV` is not production. High.**
- Where: `lib/env-validator.ts:11-20` (`isExplicitDevOrTest()` returns true for `ZOASSIST_TEST_MODE === "true"` alone); `lib/jwt-session.ts:33-39`.
- Evidence: executed probes P1 (`NODE_ENV` unset) and P2 (`NODE_ENV=staging`). Both booted with a warning only and accepted a forged `ADMIN` token.
- Status: confirmed by execution.
- Impact: any staging, preview or demo deployment reachable from the internet that runs test mode without a JWT secret accepts forged tokens for any user and role.
- Correction: allow the fallback only when `NODE_ENV` is explicitly `development` or `test`. Test mode alone must not qualify.

**JWT-03 — Tokens without an `exp` claim never expire, and the payload is not validated. Medium.**
- Where: `lib/jwt-session.ts:109` (`JSON.parse(...) as AuthTokenPayload`), `:113` (`if (payload.exp && payload.exp < now)`).
- Evidence: executed probe P5. A token with no `exp` and a ten-year-old `iat` was accepted in production mode.
- Status: confirmed by execution. Exploiting it requires the signing secret, so it compounds JWT-01 and JWT-02 rather than standing alone.
- Correction: require a numeric `exp` and validate `uid`, `role` and `sessionId` with a schema before trusting the payload.

**JWT-04 — Other money and data secrets are not checked at boot. Medium.**
- Where: `lib/env-validator.ts` has no check for `QUOTE_SECRET`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` or `MONGODB_URI`.
- Behaviour: a missing `QUOTE_SECRET` fails closed at request time (`lib/quote-token.ts:19`, `:32`), and a missing webhook secret rejects all webhooks. A missing Razorpay key pair combined with test mode opens PAY-02. No length or strength check is applied to `QUOTE_SECRET`.
- Status: confirmed (static).
- Correction: in production, require all of these at boot, with a minimum length for `QUOTE_SECRET`.

**ENV-01 — Two definitions of "production" disagree. High.**
- Where: `isProduction()` (`lib/env-validator.ts:6-9`) accepts `production` and `prod`. These sites compare with the exact string `"production"` instead: `app.ts:51-52` (CORS dev allowances), `app.ts:175-181` (`/admin/config.js`), `routes/auth.ts:294`, `:304`, `:322`, `routes/partner.ts:81`, `:139`, `services/partner-assignment.ts:146`, `seed/index.ts:37`.
- Evidence: probe P6 confirmed `NODE_ENV=prod` makes `isProduction()` true. The effect at each site is from static inspection.
- Impact: a deployment with `NODE_ENV=prod` passes the boot validator as production while the listed sites behave as development. The worst consequences are AUTH-03 and ENV-03.
- Correction: replace every direct `NODE_ENV` comparison with `isProduction()`.

**ENV-02 — Test mode is not rejected at boot in production. High.**
- Where: `lib/env-validator.ts:31-131` has no rule for `ZOASSIST_TEST_MODE` when `isProduction()` is true. `routes/quotes.ts:49` and `routes/bookings.ts:485` gate test mode correctly; `routes/payments.ts:38`, `:100`, `:381`, `:485`, `routes/auth.ts:237`, `:321`, `routes/partner.ts:81`, `:139` and `app.ts:114`, `:125` do not.
- Status: confirmed (static). The existing script `verify-prod-precedence.mjs` asserts "production always takes precedence over test mode", which is true for the JWT and boot checks it covers and false for the sites listed here.
- Impact: one environment variable turns off both rate limiters and enables AUTH-01, AUTH-03 and PAY-02 in production.
- Correction: make `ZOASSIST_TEST_MODE=true` fatal at boot when `isProduction()` is true, and read test mode through one helper that already includes that guard.

**ENV-03 — `/admin/config.js` serves the real admin API key without authentication outside exact `production`. High.**
- Where: `app.ts:175-181`.
- Behaviour: when `NODE_ENV` is not exactly `production`, the route returns the configured `ADMIN_API_KEY` as `window.__ADMIN_KEY__` to any caller.
- Status: confirmed (static).
- Impact: on staging, or on production with `NODE_ENV=prod`, anyone can fetch the admin key and, through AUTH-09, act as super admin.
- Correction: gate on `isProduction()` at minimum. Better, stop shipping a shared key to the browser and authenticate admins individually.

**ENV-04 — `docker-compose.yml` does not pass `JWT_SECRET` or `ADMIN_API_KEY`. Low.**
- Where: `docker-compose.yml:10-22`; `apps/backend/Dockerfile:29` sets `NODE_ENV=production`.
- Behaviour: the container exits at boot. This fails closed, so it is a deployment defect, not a vulnerability. The risk is the workaround an operator reaches for.
- Status: confirmed (static). Not executed.
- Correction: add both variables to the compose file as required pass-throughs with no default.

**ENV-05 — A working admin key is hard-coded in `scratch/*.mjs`. Medium.**
- Behaviour: the literal in those scripts equals the `ADMIN_API_KEY` in the local development `.env`. The value is deliberately not reproduced here.
- Status: confirmed (static comparison, value not printed).
- Correction: remove the literal, read it from the environment, and rotate the development key. Check that the same value was never used anywhere else.

---

## 4. Firebase session security findings — verdict: FAIL

### What holds

**AUTH-P1 — `/v1/auth/firebase-session` verifies the Firebase identity on the server in production. PARTIAL.**
- Where: `routes/auth.ts:437-610`; production branch calls `verifyIdToken` at L475 and requires the token's `phone_number` to match the requested phone at L477. If Firebase Admin is not configured, the route returns 503.
- Evidence: static inspection. A mocked handler-level script exists (`verify-step-2b.mjs`); I did not run it. There is no HTTP-level test.
- Identity cannot be substituted through request parameters on this route in production: the phone in the body must match the verified token.

**AUTH-P2 — Authenticated routes take the user from the verified token. PARTIAL (static).** Across the audited routes, `uid` comes from `req.user`, not from parameters or headers, and booking, payment and pass lookups are owner-scoped. Exceptions are listed under AUTH-10, QTE-06 and QTE-07.

### What does not hold

**AUTH-01 — With test mode on, every customer's OTP is `123456`, in any environment. Critical (depends on configuration).**
- Where: `routes/auth.ts:237` and `:321` (`isDevTestNumber = phone === DEV_TEST_PHONE || ZOASSIST_TEST_MODE === "true"`), `:245` (cooldown and hourly limit skipped), `:269` (OTP set to `DEV_TEST_OTP`).
- Behaviour: the fixed OTP is hashed and stored like a real one, so `/otp/verify` accepts it through the normal hash comparison. The `isDevEnv` guard at L347 is irrelevant to this path.
- Status: confirmed (static). Not executed, because doing so writes to the database.
- Impact: with `ZOASSIST_TEST_MODE=true` on a reachable deployment, anyone can sign in as any phone number. ENV-02 means nothing stops that flag being set in production.
- Correction: derive the test-OTP decision from a single helper that is false whenever `isProduction()` is true, and fix ENV-02.

**AUTH-02 — The demo number has a fixed OTP in production. High.**
- Where: `routes/auth.ts:21-22`, `:237`, `:269`.
- Behaviour: `+919999999999` always receives OTP `123456`, with no environment check. The mobile sign-in screen advertises this number to users (`apps/mobile/app/(auth)/sign-in.tsx:272`).
- Status: confirmed (static).
- Impact: a publicly known account that anyone can sign into on production. Whatever that account owns, including bookings, passes and addresses, is shared with the world. If the number belongs to a real subscriber, it is an account takeover.
- Correction: honour the demo number only outside production. If app-store review needs a demo login, provision it explicitly per release with a rotating secret.

**AUTH-03 — Partner sign-in accepts a fixed OTP unless `NODE_ENV` is exactly `production` and test mode is off. Critical (depends on configuration). New code, added today.**
- Where: `routes/partner.ts:81-82` and `:96` (request: OTP is `123456`, returned to the caller as `devOtp`), `:139-143` (verify: `if (isDevOrTest && otp === "123456") isValidOtp = true`, with no `OtpSession` lookup), `:200-207` (30-day `PARTNER` token issued).
- Behaviour: under that condition an attacker needs only an approved partner's phone number. No OTP request is required first. `GET /v1/subscriptions/partners` (`routes/subscriptions.ts:34-73`) returns partner phone numbers without authentication.
- Status: confirmed (static). The "secfix" pass applied to this file today changed field names and offer filtering; it did not touch this logic. `tests/partner-lifecycle.test.ts` does not exercise it.
- Impact: takeover of any partner account, giving access to customer names, addresses and phone numbers on assigned jobs, the ability to accept, reject and progress jobs, and earnings data. Triggered by `ZOASSIST_TEST_MODE=true` or by `NODE_ENV=prod` (ENV-01).
- Correction: use `isProduction()`, require a stored OTP session in every environment, and never return `devOtp` when `isProduction()` is true.

**AUTH-04 — Partner OTP endpoints have no abuse controls. Medium.**
- Where: `routes/partner.ts:45-101`; `app.ts:166` mounts `/v1/partner` without `writeLimiter`.
- Behaviour: no resend cooldown, no hourly cap, distinct error codes for "not registered" and each verification status (L64-78) that let a caller enumerate partner phones, a full `PartnerProfile.find({})` scan per request (L59), and an OTP record shared with the customer flow in the same collection keyed by phone (L87-91).
- Status: confirmed (static). The interaction between the customer and partner OTP records for the same phone is suspected, not analysed to conclusion.
- Correction: reuse the customer flow's cooldown and attempt limits, return one generic response, look the partner up by indexed phone, and separate the two OTP purposes.

**AUTH-05 — OTPs are generated with `Math.random()` and never delivered. Medium.**
- Where: `routes/auth.ts:269`, `routes/partner.ts:82`; comparison at `routes/auth.ts:346` is not constant-time; no SMS provider is integrated (`routes/auth.ts:292-296`).
- Status: confirmed (static).
- Impact: predictable OTPs in principle. In practice, production OTP sign-in cannot work for real numbers at all, which leaves the demo number and Firebase as the only working paths.
- Correction: `crypto.randomInt`, `timingSafeEqual`, and an SMS provider task before OTP sign-in is offered in production.

**AUTH-06 — Session revocation fails open and has gaps. Medium.**
- Where: `middleware/auth.ts:50-52` (database error → session treated as active), `:22` (15-second cache), `:77` (tokens without `sessionId` skip the check), `:100-111` (Firebase ID-token fallback has no session, no revocation and no role); `lib/firebase-admin.ts` calls `verifyIdToken` without `checkRevoked`.
- Evidence: static inspection. A mocked test covers the happy path of revocation in `requireAuth` (`coupons-and-sessions.test.ts:557-617`). It does not cover the database-error path or the Firebase path.
- Status: confirmed (static).
- Impact: a revoked session keeps working during a database outage; a Firebase ID token keeps working until it expires, whatever the user revokes in the app.
- Correction: fail closed on lookup error, require `sessionId` on every session token, and pass `checkRevoked: true` or drop the Firebase bearer fallback.

**AUTH-07 — Session lifetime is effectively unbounded. Medium.**
- Where: `lib/jwt-session.ts:62` (30-day default); `routes/auth.ts:612-667` (`/session/refresh` copies the role and issues a fresh 30 days with no absolute cap).
- Status: confirmed (static). The mobile client never calls refresh, so today's practical lifetime is 30 days.
- Correction: add an absolute session age limit on `DeviceSession` and re-derive the role from the database on refresh.

**AUTH-08 — A test hook lives in production code. Low.**
- Where: `lib/firebase-admin.ts:22-24` honours `globalThis.__mockFirebaseVerifyIdToken` in every environment.
- Status: confirmed (static). Exploiting it needs code execution inside the process.
- Correction: gate it on `!isProduction()` or move it to test setup.

**AUTH-09 — Admin role-based access control is advisory. High.**
- Where: `routes/admin.ts:206-253` (`x-admin-key` at L211, role read from the caller's own `x-admin-role` header at L212, default `SUPER_ADMIN` at L189); `:1222` (`/bookings/:bookingId/status` has no permission check and accepts any status).
- Status: confirmed (static).
- Impact: whoever holds the single shared key chooses their own role. Combined with ENV-03, that can be anyone. The status override also confirms bookings with no payment (PAY-09).
- Correction: bind role to an authenticated admin identity on the server; add a permission check and a transition whitelist to the status route.

**AUTH-10 — Client-supplied values are trusted in places. Low.**
- `x-device-id` and `x-forwarded-for` feed coupon eligibility (`routes/quotes.ts:187-188`, `routes/bookings.ts:674-690`).
- `routes/user.ts:19-23`, `:51-55` look profiles up by `uid` or phone or email, which can link identities across sign-in methods. Suspected, not reproduced.
- CORS uses a prefix match (`app.ts:61`), so `https://allowed.example.evil.tld` passes. Impact is limited because authentication uses bearer tokens, not cookies.
- `requireRole` and `requirePartnerAuth` let `ADMIN` through everywhere (`middleware/auth.ts:198`, `:223-235`). The `ADMIN` role is only reachable with a forged token, so this matters only alongside JWT-01 or JWT-02.

**AUTH-11 — Mobile client handling. Low.**
- The session token is persisted unencrypted through zustand on AsyncStorage (`apps/mobile/src/store/index.ts`), the device id is generated by the client and sent as `x-device-id` (`src/lib/api.ts:185` as of 20:15), the default LAN base URL is cleartext HTTP (`src/lib/api.ts:13`), and the sign-in screen displays the OTP whenever the server returns `devOtp` or `isTestMode`, without its own development check (`app/(auth)/sign-in.tsx:253-267`).
- The new partner login screen (`app/partner/login.tsx:71-73`, `:239-242`, created 20:12) fills in and displays whatever `devOtp` the server returns. It makes AUTH-03 visible to any user of a build pointed at a server in that state.
- Status: confirmed (static). No device testing was done.

---

## 5. Razorpay payment security findings — verdict: FAIL

### What holds

**PAY-P1 — Invalid signatures are rejected. PARTIAL.**
- Where: `routes/payments.ts:204` (webhook), `:62` (client verify); `lib/razorpay.ts:139`, `:158` (timing-safe comparisons).
- Evidence: static inspection, plus executed probe P8 on `verifyRazorpayPaymentSignature` (valid accepted; different order rejected; garbage rejected). The webhook verifier rejects everything when no webhook secret is set. No HTTP-level test exists.

**PAY-P2 — Customer payment routes require authentication and ownership. PARTIAL (static).** `/verify`, `/orders`, `/reconcile` and `/refund` use `requireAuth` and check that the booking belongs to the caller.

### What does not hold

**PAY-01 — A payment signature is not bound to the booking it confirms. Critical.**
- Where: `routes/payments.ts:41-44` (booking looked up by owner), `:62` (signature over `orderId|paymentId` only), `:74-80` (payment updated by `providerOrderId` alone), `:84-85` (`booking.status = "CONFIRMED"`).
- Behaviour: nothing checks that `razorpayOrderId` is the order created for this booking, or that its amount equals `booking.totalPaise`. The only status guard is "already confirmed" at L51-54, so a cancelled booking can also be re-confirmed.
- Reproduction path (not executed): customer creates bookings A (cheap) and B (expensive), pays A, then calls `/verify` with `bookingId = B` and A's order id, payment id and signature. B becomes `CONFIRMED` and a partner is dispatched.
- Status: confirmed (static). Needs no misconfiguration.
- Impact: any customer can obtain any service for the price of the cheapest one, repeatedly.
- Correction: load the `Payment` by `bookingId` and require `payment.providerOrderId === razorpayOrderId`, `payment.amountPaise === booking.totalPaise` and `booking.status === "PENDING_PAYMENT"`; apply both updates as conditional atomic operations.

**PAY-02 — Test-mode payment behaviour can run in production. Critical (depends on configuration).**
- Where: `routes/payments.ts:38`, `:100`, `:381`, `:485` read `ZOASSIST_TEST_MODE` with no production guard.
- Behaviour: with the flag on, `/orders` confirms the booking and returns a fake order with amount 0 (L133-147); `/reconcile` confirms any of the caller's bookings (L384-399); `/refund` records a mock refund id with no gateway call (L486-489); `/verify` confirms with no signature when the gateway is not configured (L67-70).
- Status: confirmed (static).
- Correction: same helper as ENV-02.

**PAY-03 — Webhook idempotency is neither durable nor atomic. High.**
- Where: `routes/payments.ts:268-277`, `:298-302`, `:329-336`.
- Behaviour: the key is synthetic (`eventType:paymentId`), kept in an array on the payment document, checked in memory and then saved. Razorpay's own event id header is never read. Consequences:
  - Two concurrent deliveries of the same event both pass the check.
  - `payment.captured` and `order.paid` for the same payment have different keys, so both are processed. The second resets a booking from `PARTNER_ASSIGNED` to `CONFIRMED` (L280-283) and runs dispatch again.
  - A late `payment.failed` overwrites `CAPTURED` with `FAILED` (L299-301), after which the refund endpoint refuses the payment.
- Evidence: static inspection. The existing "idempotency" checks are a local `Set` in `e2e-acceptance-criteria.test.ts` and a source-string match for `duplicate: true` in a `verify-stage` script. Neither runs the handler.
- Status: confirmed (static).
- Correction: persist each gateway event id in its own collection with a unique index and insert before processing; make every payment transition a conditional update that names the allowed prior states.

**PAY-04 — Amounts are never compared. High.**
- Where: `routes/payments.ts:243-259` (orphan recovery creates a `CAPTURED` payment from the event amount or the booking total), `:274-283` (capture), `:412-423` (reconcile accepts any captured item), `:155-166` (an existing order is reused even if the booking total changed since).
- Status: confirmed (static). Whether Razorpay can deliver a captured amount different from the order amount was not tested against the sandbox.
- Correction: compare gateway amount and currency with the stored order and the booking total in all three paths; refuse to reuse an order whose amount no longer matches.

**PAY-05 — Refund events are collapsed and partial refunds count as full. High.**
- Where: `routes/payments.ts:310-347`; `models/Payment.ts` has a single `refundId` and `refundAmountPaise`.
- Behaviour: `refund.created` (the refund has only been requested) and `refund.processed` both set the payment and the booking to `REFUNDED`. A second refund overwrites the first. A partial refund marks everything refunded.
- Status: confirmed (static).
- Correction: a refunds ledger (one row per gateway refund id, with amount and gateway status), `REFUNDED` only when processed refunds sum to the captured amount, and a distinct pending state.

**PAY-06 — The refund endpoint reports success before the gateway confirms it. High.**
- Where: `routes/payments.ts:485-514`.
- Behaviour: the payment and booking are marked `REFUNDED` as soon as the create call returns, whatever status Razorpay reports. If the gateway is not configured, test mode is on, or `providerPaymentId` is empty, no gateway call is made and a `mock_rfnd_…` id is stored with the same success response. The find-then-save sequence has no lock and no idempotency key (`lib/razorpay.ts`, `createRazorpayRefund`), so concurrent requests can each call the gateway. The mobile app then tells the customer the refund "has been processed".
- Status: confirmed (static).
- Correction: claim the payment atomically into a `REFUND_PENDING` state, send an idempotency key, store the gateway's status, and let the webhook move it to `REFUNDED`. Never write a mock refund when `isProduction()` is true.

**PAY-07 — The support chat announces refunds that are never requested. High.**
- Where: `routes/support-agent.ts:130-202`: booking set to `CANCELLED` (L180), payment set to `REFUND_INITIATED` (L193, a value outside the `Payment` status enum), reply titled "Booking Cancelled & 100% Refund Issued" (L199).
- Behaviour: no gateway refund is created. Because the payment is no longer `CAPTURED`, the real refund endpoint then rejects it (`routes/payments.ts:475-483`).
- Status: confirmed (static).
- Impact: customers are told money was returned when it was not, and the normal recovery path is blocked. This is a consumer-protection exposure as well as a defect.
- Correction: route chat cancellations through the same cancel-and-refund service as the API, and word the reply according to the gateway's actual status.

**PAY-08 — Customer cancellation does not start a refund and is not atomic. Medium.**
- Where: `routes/bookings.ts:722-780`; status set and saved at L738-739.
- Status: confirmed (static). A paid, cancelled booking stays paid until the customer separately calls the refund endpoint.

**PAY-09 — Bookings can be confirmed without payment through other doors. High.**
- Admin status override: `routes/admin.ts:1222`, any status, no payment check (needs the admin key; see AUTH-09, ENV-03).
- Reconcile: `routes/payments.ts:371-423` re-confirms a cancelled, refunded or completed booking if the gateway still shows a captured payment for its order.
- Status: confirmed (static).

**PAY-10 — Subscriptions and visit packs are activated without payment. High.**
- Where: `routes/subscriptions.ts:117-238` (subscription created `ACTIVE` with `paymentStatus: "PAID"`), `:384-418` (`UserPass` created `ACTIVE`). Neither route creates or verifies a payment.
- Status: confirmed (static). If these are deliberate placeholders, they are not marked or gated as such, and the registers list the features as complete.
- Impact: free subscriptions, and free passes that feed QTE-01.

**PAY-11 — Booking payment fields are never updated by real payments. Medium.**
- Behaviour: no path in `routes/payments.ts` sets `paymentStatus: "PAID"` or `amountPaidPaise` on the booking. The admin revenue overview aggregates exactly those fields (`routes/admin.ts:294` onward), so it would report no cash for genuinely paid bookings.
- Status: confirmed (static).

**PAY-12 — Minor. Low.** Internal error messages are returned to clients (`routes/payments.ts:442`, `:516`). If the raw body is missing, the webhook signature is computed over a re-serialised body (L201-202), which fails closed in practice.

**Not verified.** Nothing here was checked against the Razorpay sandbox: the local environment has no Razorpay keys, and I was instructed not to make gateway requests. Real event ordering, retry behaviour and refund statuses are therefore unconfirmed.

---

## 6. Quote integrity findings — verdict: FAIL

### What holds

**QTE-P1 — The quote token primitive is sound for the four fields it signs. PASS.**
- Where: `lib/quote-token.ts:18-50`; prices come from the database in `routes/quotes.ts:94-178`; verification at `routes/bookings.ts:532-545`.
- Evidence: static inspection; genuine unit tests in `tests/unit.test.ts`; executed probe P7 (unchanged payload accepted; changed total rejected; changed service area rejected; expired rejected).
- Test mode is correctly gated by `isProduction()` in `routes/quotes.ts:49` and `routes/bookings.ts:485`.

### What does not hold

**QTE-01 — Attaching any pass confirms any booking, and passes are free. Critical. Regression introduced today.**
- Where: `routes/bookings.ts:621` (`isPaidByPass = Boolean(body.appliedUserPassId && redeemedUserPass)`), `:628-634`, `:655` (status `CONFIRMED`), `:656-660` (`PASS_COVERED`, `passAmountRedeemedPaise = body.totalPaise`). The backup `bookings.ts.impl003-bak` additionally required `body.totalPaise === 0`.
- Behaviour: a customer takes an ordinary full-price quote, submits the booking with `appliedUserPassId` set to a pass they own, and the booking is confirmed with no payment. Redemption at L584-617 checks ownership and remaining visits; it does not check that the pass covers the service or that the quote was priced with the pass. `routes/quotes.ts:269` also lets one visit cover the entire cart at any value. Passes cost nothing (PAY-10).
- Status: confirmed (static). Needs no misconfiguration.
- Impact: unlimited confirmed bookings of any service at no cost for any signed-in customer.
- Correction: bind the pass into the signed quote (see QTE-02), restore the zero-total condition, check service eligibility at redemption, and require payment for packs.

**QTE-02 — The token signs the total only; the booked items come from the client. High.**
- Where: `routes/quotes.ts:293` (payload is `quoteId`, `serviceAreaId`, `totalPaise`, `expiresAt`); `routes/bookings.ts:548` (the only cross-check is that client subtotal − discount + fee equals the total), `:640` (`items: body.items`), `:650-653` (client subtotal, discount and fee persisted).
- Behaviour: quote a cheap service, then book with items describing an expensive one and the same total. The server stores the expensive items at the cheap price, and dispatch selects partners from those stored items (`services/partner-assignment.ts:96`).
- Status: confirmed (static). `PROJECT_STATE.md:42` describes the token as including a "canonical item hash". The code contains no such hash.
- Correction: add a canonical hash of the priced line items, the user id, the resolved area id, and the coupon, pool and pass identifiers to the signed payload; on booking, recompute or persist from server-side quote data, never from `body.items`.

**QTE-03 — Quotes can be replayed. Medium.**
- Where: `routes/bookings.ts:554-561` (find, then create, scoped to `quoteId` and `customerUid`); `models/Booking.ts:129` (`quoteId` index is not unique).
- Behaviour: the token is not bound to a user, so a quote priced with one user's discounts can be used by another; concurrent submissions by the same user can both pass the check.
- Status: confirmed (static). Not executed.
- Correction: a unique index on `quoteId` and the user id inside the signed payload.

**QTE-04 — Coupon usage is recorded only if the client sends the code again. High.**
- Where: `routes/bookings.ts:674-690`.
- Behaviour: the discount is already inside the signed total. A client that omits `couponCode` when booking keeps the discount and leaves no redemption record, so per-user and total usage limits never trigger.
- Status: confirmed (static). The coupon engine has mocked integration tests; none covers this route-level gap.
- Correction: carry the coupon in the signed quote and redeem from that, inside the same atomic step as booking creation.

**QTE-05 — Pass redemption and restoration can be manipulated. Medium.**
- Where: `routes/bookings.ts:584-617` (no eligibility check, not linked to the quote), `:705-713` and `:768-777` (restoration increments `remainingVisits` and sets `ACTIVE` with no owner, expiry or upper-bound guard), `:732-739` (cancellation status change is not atomic, so two concurrent cancels can restore twice).
- Status: confirmed (static) for the missing guards; the double-restore race is suspected and was not executed.
- The redemption decrement itself is a correct atomic conditional update (L587-606).

**QTE-06 — An anonymous quote can reference someone else's pass. Low.**
- Where: `routes/quotes.ts:258-264`: the owner filter is applied only when the caller is authenticated.
- Behaviour: an unauthenticated caller who supplies a pass id gets back the pack name, remaining visits and a zero-total quote. Redemption at booking is owner-scoped, so this leaks information but does not by itself yield a free booking.
- Status: confirmed (static).

**QTE-07 — The idempotency-key lookup is not scoped to the caller. Medium.**
- Where: `routes/bookings.ts:490-496`.
- Behaviour: a caller who presents another customer's idempotency key receives that customer's booking in the response.
- Status: confirmed (static).
- Correction: include `customerUid` in the lookup.

**QTE-08 — Service-area checks fall back to the client's claim. Medium.**
- Where: `routes/quotes.ts:59-68`, `routes/bookings.ts:499-529`.
- Behaviour: if the coordinates match no area, the area named by the client is used, and the token signs the client's string instead of the resolved area.
- Status: confirmed (static).

**QTE-09 — Smaller pricing gaps. Low to Medium.**
- An unknown task option silently becomes the service's first option (`routes/quotes.ts:131-139`); add-ons are not checked against the service (L157-163).
- A pool discount applies to any active pool id without a commitment at quote time (L210-252).
- Extensions change the booking subtotal and are auto-approved with payment pending (`routes/bookings.ts:269-463`).
- Booking ids derive from the clock (`routes/bookings.ts:580`); start and end OTPs are stored in plain text (`models/Booking.ts:115-116`).
- Status: confirmed (static).

---

## 7. Existing test coverage and limitations

### 7.1 What exists, by evidence class

| Class | Present? | What it covers |
|---|---|---|
| 1. Static source inspection | Yes (this audit) | Everything in sections 3–6. |
| 2. Unit tests | Yes, narrow | JWT sign and verify (`tests/auth.test.ts`), quote token (`tests/unit.test.ts`), boot validation at process level (`.zoassist-orchestration/verify-step-1.mjs`, `verify-step-2a.mjs`, `verify-prod-precedence.mjs`), partner helpers (`tests/partner-lifecycle.test.ts`). |
| 3. Mocked integration tests | Yes, narrow | Coupon engine and `requireAuth` revocation with `vi.mock` (`tests/coupons-and-sessions.test.ts`, `tests/promotional-device-eligibility.test.ts`); the `/firebase-session` handler with fake request and response objects (`verify-step-2b.mjs`). |
| 4. Real HTTP integration tests | **No** | `supertest` is a declared dependency but no test imports it or `createApp`. No request passes through Express, the rate limiters or the auth middleware in any automated test. |
| 5. Database integration tests | **No** | No test uses MongoDB or an in-memory equivalent. No atomic operation, unique index or race is exercised. |
| 6. External sandbox verification | **No** | No Razorpay sandbox or Firebase project is configured locally. |

### 7.2 Tests that do not test the code

- `tests/e2e-acceptance-criteria.test.ts` re-implements the logic it claims to verify inside the test file. Tenant isolation is a local function; webhook idempotency is a local `Set`.
- `tests/pricing-and-testmode.test.ts` asserts on object literals and on its own copy of the test-mode rule.
- `tests/auth.test.ts:91-136` re-implements the OTP logic inline.
- `verify-stage-2.mjs` through `verify-stage-7-e2e.mjs` mostly read source files and assert that certain strings are present. For example, webhook idempotency is "verified" by finding the text `duplicate: true`.

These pass regardless of whether the application is correct, and they account for a large share of the assertion counts quoted in the registers (254/254, 492 passed, 100/100).

### 7.3 Coverage against the assignment's checklist

| Required behaviour | Exercised by any existing test? |
|---|---|
| Real HTTP requests through Express | No |
| Authentication middleware | Mocked only (revocation happy path) |
| MongoDB persistence and atomic operations | No |
| Razorpay signature verification | Pure HMAC function only |
| Webhook replay and idempotency | No (string match and local `Set`) |
| Quote tampering | Token primitive only; not the booking route |
| Unauthorized object access | No (local re-implementation) |

### 7.4 What I executed and what I only inspected

Executed, all without touching the database, network, services or workspace files:
- `node .zoassist-orchestration/verify-prod-precedence.mjs` → 10/10 pass.
- `node .zoassist-orchestration/verify-step-1.mjs` → 30/30 pass.
- A probe script kept outside the workspace, run in clean-environment subprocesses, covering P1–P8 as cited above. It printed no secret values.

Inspected but not executed:
- The vitest suite. Running it rewrites a cache under `node_modules`, which is a workspace modification.
- `verify-step-2a.mjs`, `verify-step-2b.mjs`, `verify-stage-*.mjs`, `run-all-regressions.mjs`.

Not safely executable under this assignment's rules:
- `.zoassist-orchestration/local-mvp-e2e-smoke.mjs`: calls the live local API, signs in with the demo number and fixed OTP, and uses the test-mode payment path. It writes to the database and depends on the bypasses in AUTH-01 and PAY-02.
- `scratch/*.mjs` (six scripts): live API calls, direct MongoDB writes, and the hard-coded admin key (ENV-05).

The JWT probes remain valid for the final snapshot: `lib/jwt-session.ts` and `lib/env-validator.ts` did not change after they ran.

---

## 8. Confirmed vulnerabilities and severity

Severity reflects impact if exploited. "Config" in the last column means exploitation needs a specific environment setting that the code does not prevent; "None" means it works on a correctly configured production deployment.

| ID | Finding | Severity | Status | Precondition |
|---|---|---|---|---|
| PAY-01 | Payment signature replay across bookings | Critical | Confirmed, static | None |
| QTE-01 | Any pass confirms any booking; passes are free | Critical | Confirmed, static | None |
| AUTH-01 | Fixed OTP for all customers in test mode | Critical | Confirmed, static | Config |
| AUTH-03 | Fixed OTP for all partners | Critical | Confirmed, static | Config |
| PAY-02 | Test-mode payments in production | Critical | Confirmed, static | Config |
| AUTH-02 | Demo number fixed OTP in production | High | Confirmed, static | None |
| JWT-01 | Length-only secret validation | High | Confirmed, executed | Config |
| JWT-02 | Public fallback secret outside production | High | Confirmed, executed | Config |
| ENV-01 | Two definitions of production | High | Confirmed, static and probe | Config |
| ENV-02 | Test mode allowed at production boot | High | Confirmed, static | Config |
| ENV-03 | Admin key served unauthenticated | High | Confirmed, static | Config |
| AUTH-09 | Admin role self-selected; status override | High | Confirmed, static | Admin key |
| PAY-03 | Webhook idempotency not durable | High | Confirmed, static | None |
| PAY-04 | No amount verification | High | Confirmed, static | None |
| PAY-05 | Refund events collapsed | High | Confirmed, static | None |
| PAY-06 | Refund reported before gateway confirms | High | Confirmed, static | None |
| PAY-07 | Support chat false refund claim | High | Confirmed, static | None |
| PAY-09 | Confirmation without payment (admin, reconcile) | High | Confirmed, static | Varies |
| PAY-10 | Subscriptions and packs without payment | High | Confirmed, static | None |
| QTE-02 | Booked items not bound to quote | High | Confirmed, static | None |
| QTE-04 | Coupon usage not recorded | High | Confirmed, static | None |
| JWT-03 | Tokens without expiry accepted | Medium | Confirmed, executed | Secret |
| JWT-04 | Other secrets not boot-validated | Medium | Confirmed, static | Config |
| ENV-05 | Admin key hard-coded in scratch scripts | Medium | Confirmed, static | None |
| AUTH-04 | Partner OTP abuse controls missing | Medium | Confirmed, static | None |
| AUTH-05 | Weak OTP generation; no SMS delivery | Medium | Confirmed, static | None |
| AUTH-06 | Revocation fails open | Medium | Confirmed, static | None |
| AUTH-07 | Unbounded session lifetime | Medium | Confirmed, static | None |
| PAY-08 | Cancel without refund; non-atomic | Medium | Confirmed, static | None |
| PAY-11 | Booking payment fields never set | Medium | Confirmed, static | None |
| QTE-03 | Quote replay | Medium | Confirmed, static | None |
| QTE-05 | Pass restore and redemption guards | Medium | Confirmed, static; race suspected | None |
| QTE-07 | Idempotency key not user-scoped | Medium | Confirmed, static | None |
| QTE-08 | Service area falls back to client claim | Medium | Confirmed, static | None |
| ENV-04 | Compose file omits required secrets | Low | Confirmed, static | None |
| AUTH-08 | Test hook in production code | Low | Confirmed, static | Code execution |
| AUTH-10 | Trusted client headers; CORS prefix | Low | Confirmed, static; one item suspected | None |
| AUTH-11 | Mobile token storage and OTP display | Low | Confirmed, static | None |
| PAY-12 | Error message leakage | Low | Confirmed, static | None |
| QTE-06 | Anonymous quote reads another user's pass | Low | Confirmed, static | None |
| QTE-09 | Smaller pricing gaps | Low–Medium | Confirmed, static | None |

No finding was "not reproducible". Items marked suspected are named as such in sections 4 and 6.

---

## 9. Recommended remediation, with exact files and minimal scope

Each item is scoped to be assignable as one task. None has been started. File lists are the minimum; tests are additional.

**R1 — One environment gate. Closes ENV-01, ENV-02, AUTH-01, AUTH-02, AUTH-03, PAY-02, ENV-03; reduces JWT-02.**
- `lib/env-validator.ts`: add `isTestModeEnabled()` that returns false whenever `isProduction()` is true; make `ZOASSIST_TEST_MODE=true` fatal at boot in production; restrict `isExplicitDevOrTest()` to explicit `NODE_ENV` values.
- Replace every direct read of `NODE_ENV` or `ZOASSIST_TEST_MODE` with the helpers in: `app.ts` (L51-52, L114, L125, L175-181), `routes/auth.ts` (L237, L294, L304, L321-322), `routes/partner.ts` (L81, L96, L139-143), `routes/payments.ts` (L38, L100, L381, L485), `services/partner-assignment.ts` (L146), `seed/index.ts` (L37).
- `routes/partner.ts`: require a stored OTP session in all environments.
- This changes OTP and test-payment behaviour, so it needs explicit Product Owner approval under the "preserve existing OTP and Razorpay behaviour" rule.

**R2 — Bind payment verification to the booking. Closes PAY-01; part of PAY-04, PAY-09.**
- `routes/payments.ts` (`/verify` L24-89, `/reconcile` L353-444): match order to booking and amount, require `PENDING_PAYMENT`, use conditional atomic updates.

**R3 — Fix pass-covered bookings and paid packs. Closes QTE-01, PAY-10; part of QTE-05.**
- `routes/bookings.ts` (L584-634, L705-713, L768-777), `routes/quotes.ts` (L255-280), `routes/subscriptions.ts` (L117-238, L384-418).
- Needs a product decision: how packs and subscriptions are paid for, and what value one visit covers.

**R4 — Bind the quote to what is booked. Closes QTE-02, QTE-03, QTE-04, QTE-06, QTE-08.**
- `lib/quote-token.ts`, `routes/quotes.ts` (L289-294), `routes/bookings.ts` (L490-561, L636-690), `models/Booking.ts` (unique `quoteId` index).
- Simplest sound design: persist the server-computed quote and build the booking from it, so nothing financial is read from the request body.

**R5 — Durable webhook processing and a refund ledger. Closes PAY-03, PAY-04, PAY-05, PAY-06, PAY-11.**
- `routes/payments.ts` (L197-350, L447-518), `models/Payment.ts`, new event and refund models, `lib/razorpay.ts` (idempotency key on refund creation).

**R6 — Truthful cancellation and refund. Closes PAY-07, PAY-08.**
- `routes/support-agent.ts` (L130-202), `routes/bookings.ts` (L722-780), mobile refund message in `apps/mobile/app/booking/[bookingId].tsx`.

**R7 — Secret hygiene. Closes JWT-01, JWT-03, JWT-04, ENV-04, ENV-05.**
- `lib/env-validator.ts`, `lib/jwt-session.ts` (L109-115), `docker-compose.yml`, `scratch/*.mjs`. Rotate the development admin key.

**R8 — Admin access. Closes AUTH-09; part of PAY-09.**
- `routes/admin.ts` (L189, L206-253, L1222), `app.ts` (L175-181).

**R9 — Session robustness. Closes AUTH-06, AUTH-07, AUTH-08.**
- `middleware/auth.ts` (L50-52, L77, L100-111), `lib/firebase-admin.ts`, `routes/auth.ts` (L612-667).

**R10 — Partner and customer OTP hardening. Closes AUTH-04, AUTH-05.**
- `routes/partner.ts` (L45-214), `routes/auth.ts` (L269, L346), `app.ts` (L166). SMS delivery is a separate product task.

**R11 — Real tests. Addresses section 7.**
- New files under `apps/backend/src/tests/` using the already-declared `supertest` against `createApp()` with an isolated database. Minimum cases: PAY-01 replay, QTE-01 pass booking, QTE-02 item swap, QTE-04 coupon omission, webhook duplicate and out-of-order events, AUTH-01 and AUTH-03 with each `NODE_ENV` value, cross-user object access on every `:bookingId` route. An isolated database needs a dependency or a dedicated test instance, which requires authorization.

**R12 — Process. Addresses section 10.**
- Put the workspace under version control, remove backup files from `src`, and correct the register entries listed in section 10. The registers belong to the Chief Orchestrator; I have not edited them.

Suggested order: R1, R2 and R3 first (they close every Critical), then R4–R6, with R11 written alongside each so the fixes are proven by tests that run the real routes.

---

## 10. Release recommendation and unresolved risks

### Recommendation: do not release

The backend should not be exposed to real customers or real payments in its current state. PAY-01 and QTE-01 are exploitable by any signed-in customer on a correctly configured deployment, and AUTH-02 is a public backdoor account. The configuration-dependent Criticals are one environment variable away, and nothing in the code prevents that variable being set.

Minimum conditions before reconsidering:
1. R1, R2 and R3 implemented and verified by HTTP-level tests that fail on the current code.
2. R5 and R6 implemented, or real payments restricted to a path where refunds are handled manually and customers are not told otherwise.
3. One end-to-end pass against the Razorpay sandbox covering capture, duplicate webhooks, failure after capture, partial refund and full refund.
4. The release built from a version-controlled commit whose hash is recorded.

### Unresolved risks and limits of this audit

- **Not verified at runtime.** No finding was exercised through HTTP or against MongoDB. Static findings in simple code paths are reliable, but race conditions (PAY-03, QTE-03, QTE-05) are reasoned, not demonstrated.
- **No sandbox evidence.** Gateway behaviour is unverified in both directions: I cannot confirm the real flow works, and I cannot rule out gateway-side controls that reduce PAY-04.
- **Production configuration unknown.** I did not access production. Whether `ZOASSIST_TEST_MODE`, `NODE_ENV` or the secrets are set safely there is not established.
- **Moving target.** `middleware/auth.ts`, `routes/partner.ts` and `services/partner-assignment.ts` changed mid-audit, and new authentication code arrived with a Critical defect on the day it was written. Without version control, the hashes in section 2 are the only record of what was audited.
- **Areas outside this assignment** were read only where they touched the four areas: admin routes, partner job lifecycle, coupons, demand pools, extensions, the mobile app. Findings there are incidental, not a complete review.
- **Mobile.** No device or emulator testing was done. `app/booking/[bookingId].tsx`, `src/lib/api.ts`, `src/store/index.ts` and `app/_layout.tsx` changed after I read them, and the partner screens added at 20:12 were not audited.

### Register statements that the source does not support

These are for the Chief Orchestrator to resolve. I have not changed any register.

| Register statement | What the source shows |
|---|---|
| `PROJECT_STATE.md:42` — quote token "with canonical item hash" | The token signs four fields and no item hash (QTE-02). |
| `PROJECT_STATE.md:43` — "Gated fail-fast secret enforcement" | True for JWT and admin key length in production; not for content, other secrets, or test mode (JWT-01, JWT-04, ENV-02). |
| `TASK_REGISTER.md` TSK-020 — refunds and idempotency complete, evidence `verify-stage-6.mjs` 17/17 | The evidence is mostly source-string matching; the behaviour has the defects in PAY-03, PAY-05, PAY-06. |
| TSK-021 and Phase 9 — OWASP API Top 10 "independently audited and APPROVED" | Object-level and function-level authorization gaps remain (PAY-01, QTE-07, AUTH-09), and the cited tests do not run the application. |
| TSK-034 — Admin RBAC complete | Role is chosen by the caller's header (AUTH-09). |
| TSK-038 — `/admin/config.js` | Serves the admin key unauthenticated outside exact `production` (ENV-03). |
| TSK-046 and Phase 17 — partner OTP authentication "COMPLETED & VERIFIED" | Fixed-OTP bypass with no test covering it (AUTH-03). |
| `verify-prod-precedence.mjs` — production always overrides test mode | True only for the JWT and boot checks it covers (ENV-02). |

---

*End of report. No remediation has been performed. Awaiting Product Owner approval.*
