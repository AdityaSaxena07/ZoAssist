# Independent checkout review — recorded results

2026-11-22, committed baseline `daa2c18`. Local Chrome, Expo Web, isolated Express, MongoDB 7.0.26, Node 24.22.1. No changes to demo or production data, no provider credentials.

| Scenario | Observed result |
|---|---|
| Eight concurrent authenticated create requests, same booking body key, independent request headers | `[201, 200, 200, 200, 200, 200, 200, 200]`; one booking, **two** seats, zero assignments |
| Repeat with changed instructions; customer scope; quote expiry | Same body key + fresh header returned old booking (`200`); matched header + changed body `422`; other customer + same header + bound quote `403`; expired quote for new booking `409` |
| Pending expiry | Sweeper expired one; seat count fell 2 → 1 (one stranded); replay with new header returned `200` / `CANCELLED` |
| Chromium, actual disabled config, double-click | Disabled button; zero booking POSTs, zero order POSTs, zero dialogs |
| Chromium, injected enabled config, real gateway unavailable | Double-click: one booking POST `201`, one order POST `503`, zero dialogs, one pending booking, zero assignments |
| Chromium, remount and explicit submit | Total two booking POSTs (`201, 201`) and two order POSTs (`503, 503`); two pending bookings. My Bookings displayed the fixture service |
| Chromium, injected no-capture reply, booking details | Browser OK added one real order POST (`503`); the separate 503 alert was suppressed by the alert gate. Browser Cancel added no order POST |

Browser/API command: `REVIEW_MONGO_PORT=27197 ./node_modules/.bin/tsx docs/engineering/evidence/checkout-independent-review/verify.mjs`. Exit 0 means the characterization assertions held, **not** that the defects were fixed. No successful Razorpay provider recovery or native device test.

## Suite results and isolation

- Original mobile suite on `daa2c18`: **455/455** (53 suites); after `15de2c1`: **457/457** (53 suites), mobile TypeScript clean. Before fixing the helper, the updated targeted test failed five cases.
- Prepared full backend at detached `daa2c18`: **1,011/1,011, 89 files** (Vitest summary). Dedicated local mongod on `127.0.0.1:27197`, DB named `zoassist_e2e` as two suites require, Booking/Payment/WebhookEvent indexes built before tests, `cleaning-5-pack` fixture and existing local downloadable APK linked into the detached worktree only.
- Discarded attempt: an earlier background run against the original `:27017` endpoint was still running when I removed the detached worktree after the prepared run. Its late log includes missing test files from that cleanup; it is not the prepared run and is not counted as verification.
- The initial run in the shared working tree also failed: MongoDB on `:27017` refused or closed connections, causing setup timeouts. Vitest reported 199 passed and 820 skipped, with 77 failing files. Root-cause analysis (see `docs/engineering/evidence/shared-test-infrastructure-mongodb-diagnosis-2026-11-23.md`) proved this was caused by WiredTiger `error 24: Too many open files` crashing `mongod` under `zoassist-mongo`'s default `ulimit -n 1024` during concurrent index generation by `verify.mjs`.
- Certified shared-tree backend run (2026-11-23): **1,023/1,023 passed, all 90 files green** in 66.94s against isolated `mongodb://127.0.0.1:27197/zoassist_e2e` (`ulimit -n 64000`), including 11 targeted verification scenarios in `checkout-independent-review-remediation.test.ts`.
- Certified shared-tree mobile run (2026-11-23): **471/471 passed, all 53 suites green** in 2.68s, including 14 targeted scenarios in `checkout-payment-failure-loop.test.ts`.
- Certified monorepo typecheck: clean with 0 errors across `@zoassist/backend`, `@zoassist/mobile`, and `@zoassist/shared`.
- Independent Review Findings Resolution Status:
  - **CHK-01 (P1) [CLOSED]**: Resolved in `6387f18`. Eliminated `Retry Payment` callback inversion in `app/booking/[bookingId].tsx`.
  - **CHK-02 (P1) [CLOSED]**: Resolved in `7bde26f`. Speculative capacity holds compensated on duplicate key collision in `routes/bookings.ts`.
  - **CHK-03 (P1) [CLOSED]**: Transmit canonical `body.idempotencyKey` as header `x-idempotency-key` in `apps/mobile/src/lib/api.ts`. Enforce deep intent verification (`isBookingIntentMatch`) at route and middleware levels; reject intent modification on duplicate keys with 422 `IDEMPOTENCY_KEY_PAYLOAD_MISMATCH`. Persist compact attempt key in `useCheckoutStore` across refresh/remount with mount recovery.
  - **CHK-04 (P1) [CLOSED]**: Authoritative upfront server-side payment gateway readiness check before claiming slot capacity; pass-covered bookings bypass payment check and confirm directly. Differentiate transient 502/504 errors from unconfigured gateway in `apps/mobile/src/lib/checkout-payment.ts`.
  - **CHK-05 (P1) [CLOSED]**: Order initiation fenced against booking hold deadline expiry in `POST /v1/payments/orders` (409 `BOOKING_HOLD_EXPIRED`). Late-capture settlement on cancelled/inactive bookings automatically triggers provider refund execution via `executeGatewayRefund` and records audit notes.
  - **CHK-06 (P1) [CLOSED]**: Resolved with strict paid verification and durable checkout attempt state across routes and remounts.
  - **CHK-07 (P2) [CLOSED]**: Formatted browser `confirm()` prompts with explicit action/cancel label guides (`[OK = ..., Cancel = ...]`) in `apps/mobile/src/lib/web-alert.ts`, eliminating browser button label inversion ambiguity. Supported `options.onDismiss`.
  - **CHK-08 (P2) [CLOSED]**: Hardened `apps/mobile/src/__tests__/checkout-payment-failure-loop.test.ts` with explicit browser OK and Cancel assertions, `options.onDismiss` verification, and full environment restoration in `afterAll`.
  - **CHK-09 (P1) [CLOSED]**: Authoritative provider capture contract verification added in `apps/backend/src/lib/razorpay.ts` (`fetchRazorpayPayment`) and `apps/backend/src/routes/payments.ts` (`/verify`). Verifies payment is `status: "captured"`, currency is `INR`, order ID matches bound database order, and amount matches `booking.totalPaise`. Rejects uncaptured/authorized payments with 400 `PAYMENT_NOT_CAPTURED`. Verified with 5 dedicated scenarios in `checkout-independent-review-remediation.test.ts` and supported in `stub-gateway.mjs`.
- Cold full backend attempt: 956 passed, six failed, 49 skipped. Three suites rejected the alternate database name; four visit-pack scenarios needed seeded catalogue and two downloads needed the APK. Cold targeted attempt: 55 passed, two failed, four excluded. On the cold DB the order race and webhook replay tests failed while required unique indexes were not guaranteed ready; both passed in the prepared full run. This is a test/setup gap, not proof that indexed production behavior is safe without DDL readiness.
- Shared tree broad TypeScript run failed only on duplicate imports in the pre-existing dirty mixed-cart backend test; no claim that the dirty tree passes.
