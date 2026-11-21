# Claude Code engineering log

For Antigravity's Chief Orchestrator (Agent 1) and the Product Owner.

This is a running record of Claude Code's implementation batches under the "Continuous Product Enhancement Program". Security remediation from earlier on 17 Nov (R7, R9, R10) is in [claude-code-handover-2026-11-17.md](claude-code-handover-2026-11-17.md).

**Ground rules for every batch**
- Antigravity's TSK-056 files (`app.ts`, `routes/admin.ts`, backend `package.json`, the R3 test, the demo seed, the invariants script, the admin-auth test) and the R8 admin authentication and authorization code are not touched.
- Commits contain only the batch's own files. There is no push, reset, rebase or amend.
- Mobile tests run with Jest (`jest-expo` preset) and `react-test-renderer`, both already installed. Nothing was installed.
- "Before" results come from running the batch's new tests against the parent commit in a temporary worktree.
- **Not verified:** none of these batches was checked in a browser, on a device, or against the Razorpay sandbox.

---

## A1 — Bookings tab (`5942ad9`)

**Objective:** booking history that separates what is coming up from what is done, with readable dates and honest error and empty states.

**Graphify context:** `app/(tabs)/bookings.tsx` depends on `src/store/index.ts` (34 dependants), `src/ui/index.tsx` and `src/lib/api.ts`. The list of "in-service" statuses is also hard-coded in `app/booking/[bookingId].tsx` and `src/ui/FloatingBottomBar.tsx`. Those two were left unchanged because they use the list for different purposes.

**Files:**
- `app/(tabs)/bookings.tsx`
- new `src/lib/booking-status.ts`
- new `src/__tests__/booking-status.test.ts`
- new `src/__tests__/bookings-screen.test.tsx`

**Changes:**
- **Upcoming and Past tabs:** bookings are split into Upcoming (soonest first) and Past (most recent first), with counts and an empty state per tab. Previously there was one list in API creation order.
- **Readable schedules:** dates show as "Sun, 29 Nov · 10:00 AM – 11:00 AM".
- **Status labels:** `ASSIGNMENT_FAILED` and `REFUND_PENDING` get labels instead of raw codes, and pool statuses are humanised.
- **Payment prompt:** unpaid bookings say "Complete payment to confirm this booking". The detail screen already has a Complete Payment button.
- **Clearer failures:** a failed load explains itself and has a 44pt Try Again button.
- **Missing session:** a signed-in user without a session token sees the sign-in prompt rather than a misleading "No bookings yet".
- **Accessibility:** tab roles and selected state, descriptive card labels and hints, and button roles.

**Tests:** 6 helper unit tests and 6 screen tests.

**Results:**
- Before: all 6 screen tests fail on `1543c19`.
- After: full mobile suite 10 suites, 74 tests, exit 0. `tsc --noEmit` exit 0.

**Limitations:** the list renders all bookings returned by the API; the backend sorts by `createdAt` and does not paginate.

## A2 — Checkout schedule (`619b122`)

**Objective:** a slot picker that cannot carry a stale slot into checkout, and that is readable and accessible.

**Defect found:** the checkout store persists the selected slot across app restarts (its comment said "never persisted"). The schedule screen reused the restored slot unconditionally. A slot from an earlier session could therefore load slots for a past date with no day highlighted while "Review order" stayed enabled, and a monthly slot could leak into a one-time checkout.

**Files:**
- `app/checkout/schedule.tsx`
- `src/store/index.ts` (comment only)
- new `src/__tests__/schedule-screen.test.tsx`

**Changes:**
- **Stale slots:** a restored slot is reused only if its date is in this week's picker and it matches the cart's flow (monthly or one-time); otherwise it is cleared.
- **Times:** arrival windows are shown in 12-hour format.
- **Scarcity note:** "Only N spots left" appears when 2 or fewer remain. The API already returns `capacity` and `bookedCount`, and only returns slots with space.
- **Orientation:** a heading names the selected day, and the footer summarises the chosen slot or says "Pick a time slot to continue".
- **Accessibility:** day chips and slots have selected state, and selection gives haptic feedback.

**Tests:** 6 screen tests.

**Results:**
- Before: all 6 fail on `5942ad9`. One of them, "clears the slot on day switch", fails there only because of missing test IDs; that behaviour was already correct.
- After: full mobile suite 11 suites, 80 tests, exit 0. tsc exit 0.

**Not changed:** the monthly-plan path, slot validity and booking rules.

## A3 — Checkout confirmation (`288aa1e`)

**Objective:** the confirmation screen tells the truth about the booking.

**Defect found:** the screen always said "Booking Confirmed!" without asking the server. It is reached after every successful checkout step, including a zero-total quote whose booking may not be confirmed on the server.

**Files:**
- `app/checkout/confirmation.tsx`
- new `src/__tests__/confirmation-screen.test.tsx`

**Changes:** the screen loads the booking and its headline follows the server status:
- "Booking Confirmed!" only for confirmed or in-service bookings
- "Confirming your payment" for `PENDING_PAYMENT`, re-checking every 5 s until the status changes
- the actual outcome otherwise (for example "No Specialist Found")
- "Booking received" if the status cannot be loaded

It also shows the schedule and total, and makes the reference selectable.

**Tests:** 4 screen tests.

**Results:**
- Before: all 4 fail on `619b122`.
- After: full mobile suite 12 suites, 84 tests, exit 0. tsc exit 0.

**Not changed:** checkout and payment logic in `review.tsx`.

## B1 — Partner offer countdown and dashboard reliability (`76fb470`)

**Objective:** partners on duty see an accurate offer timer and know when they are not receiving updates.

**Graphify context:** `app/partner/dashboard.tsx` polls `partnerApi.getDashboard` every 5 s and passes the offer to `src/ui/PartnerAcceptanceModal.tsx`. Both read `PartnerPendingOffer` from `src/store/index.ts`. The backend (`routes/partner.ts`) sends both `expiresAt` and a server-computed `remainingSeconds`.

**Defects found:**
- **Clock skew:** the modal counted down from `expiresAt` against the phone's clock, so a phone with a wrong clock showed the wrong time left or expired the offer early.
- **Repeated buzz:** each 5-second poll replaced the offer object, which re-ran the modal's "new offer" effect: a haptic buzz and an error reset every 5 seconds.
- **Drift after backgrounding:** the countdown decremented a counter, so after the app had been in the background it showed too much time left.
- **Expiry inside a state updater:** `onExpired` was called from inside a React state updater, which React can run twice in development.
- **Silent failures:** the dashboard swallowed every sync error except 401, so an on-duty partner saw stale data with no warning.
- **No refresh on resume:** returning to the app did not refresh the dashboard.
- **Jumpy banner:** the offer banner's "Ns left" only changed when a poll landed.

**Files:**
- new `src/lib/offer-countdown.ts`
- `src/ui/PartnerAcceptanceModal.tsx`
- `app/partner/dashboard.tsx`
- new `src/__tests__/offer-countdown.test.tsx`
- new `src/__tests__/partner-offer-reliability.test.tsx`

**Changes:**
- **Shared countdown hook:** `useOfferCountdown` anchors to the server's `remainingSeconds` when each poll arrives, recomputes from elapsed time on every tick, and fires expiry once per offer.
- **Modal:** the haptic and error reset happen once per offer. Urgency nudges at 10 s and 5 s are kept.
- **Dashboard:**
  - a connection notice with Retry when a sync fails
  - a refetch whenever the app returns to the foreground
  - a live banner countdown (amber, turning red under 10 s)
  - a humanised active-job status
  - accessibility labels on the duty switch and the offer banner

**Tests:** 5 hook tests and 5 modal and dashboard tests.

**Results:**
- Before: all 5 modal and dashboard tests fail on `2fc4430`. On that commit the old code's timers also kept Jest running after the tests finished.
- After: full mobile suite 14 suites, 94 tests, exit 0. tsc exit 0.
- The existing `partner-acceptance.test.tsx` still passes unchanged.

**Not changed:** the server stays authoritative for offer expiry, acceptance, rejection and job status.

---

## Queue (not started)

- **B2:** partner active job (`app/partner/active-job.tsx`, 1,009 lines) and earnings screen. Covers network-interruption handling, step guidance, and empty and error states.
- **C:** admin dashboard presentation, after confirming which admin portal files TSK-056 / R8 own.
- **D:** backend observability (request correlation, readiness check, structured errors), outside `app.ts` while TSK-056 holds it.
- **Debt from the earlier handover:** D8 (26 deprecated `new: true` options) and D4 (migrate test fixtures to session-bound tokens).

---

# Parallel workstream: worker app (18 Nov)

**Coordination at start (00:55):**
- Antigravity had just committed the worker app (`174cc40`, TSK-064) and was editing backend files: `admin.ts`, the admin page, `partner.ts`, `bookings.ts` and `auth.ts`.
- Claude edited only mobile worker files and invented no endpoints.

**Visual QA method:**
- **Browser:** a private headless Chrome (port 9333, throwaway profile; Antigravity's Chrome on 9222 was not touched) drove the running Expo web app at a 390×844 phone viewport.
- **Session:** a dev partner session for `partner-priya-01` was placed in storage. The local backend accepts dev-signed tokens. The secret was read from `.env` and never printed.
- **Read-only:** only screens were opened and GET endpoints called. No accept, duty toggle or other state change was made against the dev database.
- **Evidence:** screenshots and the API responses are in the Claude scratchpad (`qa/shots`, `qa/after`).
- **Not done:** physical device testing.

## W1 — Worker earnings and navigation honesty (`6181865`)

**Found in the live screens (dev data):**
- **Payout card doesn't add up:** the history card read "Base ₹198 • TDS -₹3" next to "+₹275". The API is correct: base 19840 + extension 7920 − TDS 278 = 27482 paise. The card left out the extension fare and rounded each line separately.
- **Earnings screen never shows extensions:** the total therefore cannot be explained from the figures shown.
- **Invented data:** two completed jobs whose bookings have no schedule, address or earnings showed placeholder text such as "• Scheduled Window" and "Customer Location, Noida".
- **Wrong map destination:** "Open Turn-by-Turn GPS Maps" fell back to hard-coded Greater Noida coordinates (28.4744, 77.5040) when a booking had none. Dashboard and active-job addresses defaulted to "Noida" or "Greater Noida".
- **Raw values:** the service showed as the slug `general-housekeeping`, and windows and dates appeared in raw form.

**Files:**
- new `src/lib/partner-earnings.ts`
- new `src/lib/partner-navigation.ts`
- `app/partner/history.tsx`, `earnings.tsx`, `dashboard.tsx`, `active-job.tsx`, `profile.tsx`
- new `src/__tests__/partner-earnings-display.test.tsx`
- `src/__tests__/partner-history.test.tsx`: a one-line assertion that Antigravity updated in the working tree in response to this change

**Changes:**
- **Breakdown:** amounts are paise-accurate, and each payout shows Base fare, Extensions, Incentives and TDS. The lines add up to the server's net.
- **Missing data:** where the booking has no data, cards say "Schedule not available" or "Address not available", and flag a visit with no earnings record.
- **Navigation:** uses real coordinates, else an address search, else tells the partner the location is unavailable.
- **Readable values:** windows ("12:00 PM – 3:15 PM"), dates, payout status and service names.

**Tests:** 7 new tests.
- Before: the history-card test fails on `8469d29`.
- After: full mobile suite 17 suites, 106 tests, exit 0. tsc exit 0.

**Browser check after the change:** the breakdown is shown, no "Noida", no raw slug, and no HTTP errors or console errors on the history, earnings, dashboard and active-job screens.

**SHA-256 (first 16 hex):**

| Hash | File |
|---|---|
| `1d589f3ddd3924ee` | `partner-earnings.ts` |
| `e5e576cf80c02c02` | `partner-navigation.ts` |
| `96079eecea4a665f` | `history.tsx` |
| `b3d3203a237f3974` | `earnings.tsx` |
| `f057e5aaf8ba5cf6` | `dashboard.tsx` |
| `664ad102675c4661` | `profile.tsx` |
| `7745bb41a80b2182` | `partner-earnings-display.test.tsx` |
| `46262c99ad8e7566` | `partner-history.test.tsx` |

## W2 — Active job reliability (implementation `be6bd30` + `4af18c6`, tests `f9b5f44`)

**Defects found:**
- **Service timer:** it restarted at 00:00 whenever the screen mounted, and paused in the background.
- **Duplicate taps:** submission guards read React state, so two quick taps could submit a status change or OTP twice.
- **Silent load failure:** a failed job load was only logged to the console.
- **No cancellation detection:** a cancelled booking was not noticed.
- **No resume refresh:** the job was not refreshed when the app returned to the foreground.
- **Misleading arrival error:** a refresh failure after a successful arrival was shown as "failed to update status".

**Changes:**
- The timer derives from the server's `booking.startedAt` (or the moment this device verified the start OTP).
- A synchronous in-flight guard wraps every mutating action.
- A load error is shown with Retry.
- A banner appears when the booking is cancelled or the assignment is withdrawn.
- The job is refetched on app resume.
- An arrival is reported separately from the refresh that follows it.

**Commit history note:** Claude wrote these changes in the shared working tree. Antigravity committed them under its own commits before Claude had verified them: `be6bd30` (`active-job.tsx`) and `4af18c6` (`src/lib/partner-job.ts`, alongside its own backend change). The code is identical. Claude's regression tests are in `f9b5f44`.

**Tests:** 6 tests.
- Before: all 6 fail on `6181865`. One assertion was tightened after a first run passed on the old code for the wrong reason.
- After: full mobile suite 18 suites, 112 tests, exit 0. tsc exit 0.

**SHA-256:**

| Hash | File |
|---|---|
| `6d97cf483f8bb17a` | `partner-job.ts` |
| `4240d67d97be212a` | `active-job.tsx` |
| `f0ff83b81eb1997a` | `partner-active-job.test.tsx` |

## Admin dashboard: read-only assessment

**Current state:** a single `apps/backend/src/admin/index.html` (3,295 lines) with 11 tabs: areas, audit, bookings, bundles, catalogue, finance, partners, plans, promotions, sessions and support. TSK-065 (`8469d29`) added an operations overview, a bookings dossier, dispatch telemetry, worker duty states and a payouts ledger. Admin authentication, RBAC and CSP belong to TSK-056/065; none of these files was modified.

**Priorities:**
1. **Stored XSS review (security):** the page has 97 `innerHTML` assignments against 79 `escapeHtml`/`textContent` uses. Every assignment that interpolates customer- or partner-supplied text (names, addresses, support messages, review text) needs escaping, plus a test.
2. **Maintainability:** split the 3,295-line page into per-tab modules before more features are added. Each tab currently shares global state and helpers.
3. **Data honesty:** apply the W1 findings to admin as well. Completed assignments without booking data, and payouts without earnings records, must appear as exceptions to resolve rather than as normal rows.
4. **Operations:** active jobs by status, with stale ones flagged (no status change for N minutes); offers expiring without acceptance; partners on duty against open demand per area.
5. **Finance:** reconciliation views showing captured minus refunded minus partner payouts per period, flagging bookings whose payment, booking and payout states disagree.

## Handoff to Antigravity (backend contracts; `partner.ts` was being edited by Antigravity, so not changed by Claude)

1. **Orphan completed jobs.** `GET /v1/partner/jobs?status=COMPLETED` returns assignments `ZA-MWGSICTR` and `ZA-MWGRTWUT` with no schedule, address or `partnerEarnings`. `GET /v1/partner/earnings` counts 1 completed job while history lists 3. Either exclude assignments whose booking is incomplete, or return an explicit `dataIncomplete: true`. The data also needs a cleanup or migration decision.
2. **Address before arrival (privacy).** `GET /v1/partner/jobs/:bookingId` returns `address.flatOrHouse` (for example "Flat 402, Sunshine Apts") before the partner reaches `ARRIVED`. The app only hides it on screen. Mask it on the server until arrival.
3. **Earnings summary.** Add `baseTotalPaise` and `extensionsTotalPaise` to `/v1/partner/earnings`, so the summary card can explain its total and not just the per-visit rows.
4. **Clock reference.** Include a server `now` (ISO) in `/v1/partner/dashboard` and `/v1/partner/jobs/:bookingId`, so the service timer can correct for device clock skew. Offer countdowns already use the server's `remainingSeconds`.
5. **Commit hygiene.** Commit only your own paths (`git commit -- <paths>`). `4af18c6` and `be6bd30` included Claude's uncommitted, unverified work. That was harmless this time, but it bypasses the red/green check, and with partial edits it could commit broken code.

---

# 18 Nov (cont.): reconciliation, TSK-W3, journey acceptance plan, admin XSS inventory

## Reconciliation of W1/W2
- **`active-job.tsx`:** the committed version (`be6bd30`, by Antigravity) is unchanged through `2735d99`. It contains every intended piece: in-flight guard, `loadDetails` with retry, AppState refresh, server-anchored timer, ended-job banner, separated arrival refresh, and removal of the old timer formatter.
- **`partner-job.ts`:** `4af18c6` is unchanged and matches what Claude wrote.
- **Differences:** none found between the intended and committed code.
- **Tests:** the W1/W2 regression tests (26) pass on `2735d99`.

## TSK-W3 — Contract adoption, ended jobs, cold-start crash (`cd95932`)

Ownership was checked against `docs/engineering/TASK_OWNERSHIP.md`, which Antigravity created at 01:31. All nine files are in Claude's assigned paths: the redirect hook was named `partner-redirect.ts` to fit the `partner-*` pattern. Only those paths were staged, and `git diff --cached` was checked before committing.

**Contract (`2735d99`) adoption:**
- The service timer is corrected with `serverNow`, so a phone whose clock is an hour off still shows the right time.
- The customer's `specialInstructions` are now shown; they were never displayed before.
- `gateInstructions` appear after arrival, with a note before arrival saying when they will appear.
- The earnings summary has rows for `baseTotalPaise` and `extensionsTotalPaise`.
- History flags jobs the server marks `dataIncomplete`.

**Found by browser QA (live dev data, read-only):**
- **Cancelled job still actionable:** "Start Trip" and maps stayed visible under the cancellation banner. Actions and step guidance are now withdrawn.
- **Amounts disagreed:** the dashboard showed "₹275" and the earnings screen "₹274.82" for the same week. Both now use the same format.
- **Untrue completion text:** "Net payout credited" was shown while the payout was pending weekly settlement. It now says the payout appears under Earnings & Payouts and is settled weekly.
- **Cold-start crash:** all five partner screens crashed into the error boundary when opened with no session (relaunch or web refresh): "Attempted to navigate before mounting the Root Layout". Redirects now wait for the root navigator. Before: an error on all 5 routes. After: all 5 show the partner login and no console errors.

**Tests:** 6 contract and display tests (all fail on `2735d99`) and 2 redirect-hook tests. Full mobile suite: 20 suites, 120 tests, exit 0. tsc exit 0.

**SHA-256 (first 16 hex):**

| Hash | File |
|---|---|
| `263916ebe27a199d` | `active-job.tsx` |
| `af23a35b154b52dd` | `dashboard.tsx` |
| `5f77679bf2a13b8b` | `earnings.tsx` |
| `cd532ee49ffc4827` | `history.tsx` |
| `c4bffce8f77fab2f` | `profile.tsx` |
| `9a892ca4969ef89c` | `partner-job.ts` |
| `9a7617afede027da` | `partner-redirect.ts` |
| `266c2ae8749aeb54` | `partner-contract-display.test.tsx` |
| `70ca55c62dd59138` | `partner-redirect.test.tsx` |

## Worker journey acceptance plan and current evidence

Evidence classes:
- **Unit/component:** Jest with mocked API.
- **Browser (read-only):** headless Chrome against Expo web and live dev data, opening screens and calling GET endpoints only.
- **State-changing E2E:** not performed. It needs authorization to mutate dev data, plus a customer session for the OTPs.
- **Device:** none.

| Step | Automated (Jest) | Browser, read-only | Not yet verified |
|---|---|---|---|
| New incoming offer | Countdown hook; banner ticks every second | Dashboard renders | Real dispatch of an offer to this partner |
| Offer expiry | Expiry fires once; anchored to server `remainingSeconds`; immune to clock skew | — | Server expiring an offer while the app is open |
| Accept / reject | — | — | Accept and reject against the API (state-changing) |
| Accepted job | Load, retry, refresh on resume, cancellation banner | Active job, then cancellation banner on a cancelled booking | — |
| En route | Single submission on double tap | "Start Trip" visible on an active job, hidden on a cancelled one | Status change through the API |
| Arrival and address unmasking | Gate notes shown on arrival; arrival not reported failed when only the refresh fails | Masked text and "appears on arrival" note | Server unmasking after a real arrival |
| Start OTP | Timer start time comes from the server response | — | OTP from a real customer booking |
| Timer after reopening | Server `startedAt` plus `serverNow` offset | — | Live in-progress job |
| Network interruption | Load error with Retry; dashboard connection notice | — | Real offline toggling |
| Extension display | Earnings totals for extensions | Extension line visible on a real job's payout | Requesting an extension (state-changing) |
| Completion OTP | — | — | Real end OTP |
| Completed booking in history | Real date, window and address; incomplete-data flags | History screen with live data | — |
| Earnings reconciliation | Breakdown adds up to the server net | ₹198.40 + ₹79.20 − ₹2.78 = ₹274.82 shown consistently | Payout settlement |

**Proposed next step (needs authorization):** a scripted state-changing E2E run against `zoassist_test`, not the dev database, using a seeded booking and partner. It would cover accept → en route → arrive → start OTP → extension → end OTP → history and earnings, with a screenshot at each step. It would use the already-committed backend test fixtures and no new dependencies.

## Admin stored-XSS inventory (read-only; for Antigravity's TSK-SEC-01)

**Method:** a static scan of `apps/backend/src/admin/index.html` at `8469d29` (no uncommitted changes at scan time):
- **92** `innerHTML` sinks in total
- **40** interpolate values
- **34** have at least one `${…}` value not wrapped in `escapeHtml`
- some flags are nested templates that do escape internally; the rows below were confirmed by reading the code

**Why it matters:** the CSP `script-src` includes `'unsafe-inline'`, which the page needs for its 121 inline `onclick` handlers, so injected `<img onerror>` payloads would execute in the admin session. Nothing was executed: injection would require writing to the dev database.

| Rank | Location | Sink | Unescaped values | Who controls them | Reachability |
|---|---|---|---|---|---|
| 1 | Sessions tab (~L2180) | `tr.innerHTML` | `s.userAgent`, `s.deviceModel`, `s.ipAddress`, `s.deviceId`, `s.phone`, `reasonText` | **Any customer or partner at sign-in**: the User-Agent header (unbounded), the `x-forwarded-for` header, `deviceModel` and `deviceId` in the body or `x-device-*` headers (`routes/auth.ts` L60-62, L172-175) | **Critical.** Sign in with a crafted User-Agent; the script runs when an admin opens Sessions. |
| 2 | Coupon redemptions (~L1997) | `tr.innerHTML` | `r.deviceId`, `r.ipAddress`, `r.phone` | Customer, via `x-device-id` and `x-forwarded-for` at checkout | **High.** Runs when an admin views redemptions. |
| 3 | Bookings list (~L1470) | `tr.innerHTML` | `tasksText` (item names) | Admin-entered catalogue, but check whether customer text such as special instructions flows in | Medium; needs confirming |
| 4 | Error rows (~15 sites) | `tbody.innerHTML` | `err.message` | Server error messages; any message that echoes request input would reflect it | Low to medium |
| 5 | Service areas (L2520), services (L2335), plans (L2244), bundles (L2653), banners (L2301), coupons (L1935), subscriptions (L2276), audit (L2693) | `tr.innerHTML` | Display names, descriptions, codes, titles, `adminEmail` | Admins only | Low. Admin-to-admin, but escape anyway (defence in depth, and these feed `onclick` attribute strings) |

**Recommended regression tests:**
1. Supertest plus jsdom: sign in with `User-Agent: <img src=x onerror=window.__xss=1>` and `x-forwarded-for: <svg onload=window.__xss=1>`. Load the Sessions table renderer with that API response and assert that `window.__xss` is unset and the text renders literally.
2. The same for coupon redemptions, using `x-device-id` and `x-forwarded-for` payloads.
3. A static guard: fail CI if any `${…}` inside an `innerHTML` template lacks `escapeHtml`, except for an explicit allow-list of numbers and server enums.
4. Longer term: drop `'unsafe-inline'` by moving inline handlers to `addEventListener`, so the CSP becomes an actual barrier.

## Handoff to Antigravity (new)
1. **Cancelled job still active on the dashboard.** `GET /v1/partner/dashboard` returns `activeJob` for `ZA-MWHKHVQH`, whose booking is `CANCELLED` while its assignment is still `ACCEPTED`. The partner sees it as active until they open it. The dashboard should exclude it, or the assignment should move to `CANCELLED` (`4af18c6` fixes this going forward; this record predates it).
2. **Customer phone before arrival.** `contactPhone` and `contactName` are still returned before arrival; `2735d99` masks only the flat number and instructions. It is a product decision whether the partner may call while en route; until it is made, the app shows contact details only after arrival.
3. **`serverNow` on OTP responses.** Include `serverNow` in the start-OTP response as well as `startedAt`, so a timer started on this device is skew-corrected immediately.
4. **XSS ranks 1-2 above** should be in TSK-SEC-01. They come from request headers, not just form fields.

---

# TSK-W4 — Worker app final polish and acceptance readiness (`310648c`)

## W3 reconciliation
- `cd95932` and its parent were checked; there were no changes to worker paths since.
- All 46 worker regression tests (W1–W3, offer and countdown) pass.
- Full mobile suite: 20 suites, 120 tests. tsc clean.

## Defects fixed in W4

**Offer flow**
- Accepting an offer that the server reports as expired (410), taken (409) or withdrawn (404) left the modal open with a live Accept button. Declining one that had already closed (404) did the same.
- The offer now closes, the partner sees why, and the dashboard re-syncs. Other errors still show in the modal.

**Profile: wrong response shape** (found by visual QA)
- `GET /v1/partner/profile` returns `{ profile, kyc }`, but the screen read it as flat. Every partner saw "Specialist Name", "Home Specialist" and a false "Verification Under Review", because a missing status defaulted to `SUBMITTED`.
- The existing `partner-profile.test.tsx` mocks a flat response, so it passed while the live screen was broken.

**Profile: invented bank details**
- With no account on file, the screen showed "••••••••1234 / HDFC Bank / HDFC0001234".
- Partner approval was shown as bank "VERIFIED".
- The card claimed payouts "are credited to this account every Monday".

**Invented metrics**
- 150 visits, a 4.9 rating, 48 reviews and 3+ years' experience on the profile, and a 4.9 rating on the dashboard. These now show "—" or "No ratings yet", and ratings are never rounded up.

## Tests
- **New:** 10 in total: 5 offer-flow and 5 profile tests.
- **Before:** on `885d503`, 4 of the 5 offer-flow tests fail (the fifth is a compatibility case that passes on both), and the profile screen test fails.
- **After:** full mobile suite 22 suites, 130 tests, exit 0. tsc exit 0.

## Visual QA
- **Setup:** headless Chrome at 320×568, 390×844 and 768×1024, against live dev data, read-only.
- **Screens:** dashboard, active job, history, earnings and profile.
- **Results:**
  - no console errors or failed API calls at any size
  - no raw status codes remain; `NOT_SUBMITTED` on the profile was fixed
  - no "Noida", "NaN", "undefined" or "credited"
- **After the fix:** the profile shows "Priya Sharma", "Verified & Approved for Duty", and the bank as "Not submitted".
- **Not done:** physical device testing.

## SHA-256 (first 16 hex)

| Hash | File |
|---|---|
| `330de5aa4f7862d8` | `dashboard.tsx` |
| `12d60d02f39e7182` | `profile.tsx` |
| `578d6122c856b57d` | `partner-job.ts` |
| `35c10cf9d65c05ea` | `partner-profile.ts` |
| `1c16cf1e4082ee7b` | `partner-offer-flow.test.tsx` |
| `81aaa272b82cab28` | `partner-profile-honesty.test.tsx` |

## Failure-scenario coverage (frontend)

Coverage types:
- **J:** Jest
- **B:** browser, read-only
- **—:** not verified

| Scenario | Behaviour | Coverage |
|---|---|---|
| Network loss on an active job | Error with Retry; data refreshed on retry | J (W2) |
| Network loss on the dashboard | "Can't reach ZoAssist" notice with Retry | J (B1) |
| Backgrounding and resume | Dashboard and job refetch on foreground; timer and countdown derived from elapsed time | J (B1, W2) |
| Expired or missing session | All 5 screens redirect to login once navigation is ready; 401 on dashboard or job → login | J + B (W3) |
| Cancelled booking | Banner shown; Start Trip, maps and step guidance withdrawn | J + B (W2, W3) |
| Withdrawn assignment | Same banner when the assignment is `REJECTED`, `EXPIRED` or `CANCELLED` | J for the helper; the screen is tested only for the cancelled booking |
| Expired offer | Countdown expiry, or a 410/409/404 response → offer closed with an explanation | J (B1, W4) |
| Duplicate taps | Synchronous in-flight guard on status, OTP and extension actions | J (W2) |
| Failed OTP | Server message shown; attempts remaining **not** shown (see handoff) | Code review only |
| Failed status update | Server message shown; arrival not reported failed when only the refresh fails | J (W2) |
| Missing address or schedule | "Address not available" / "Schedule not available"; `dataIncomplete` flag | J + B (W1, W3) |
| Missing earnings record | "No earnings record for this visit" | J + B (W1) |
| Delayed API responses | Buttons show spinners and are disabled while in flight | Code review; no timing test |

## Frontend observation checklist for Antigravity's end-to-end test

Run on an isolated database. At each step, record a screenshot of the worker app and the API response.
1. **Offer:** the dashboard shows an offer banner whose seconds tick down every second, and the modal opens. The amount matches the API's `estimatedEarningsPaise`.
2. **Expiry:** let one offer lapse. The modal closes and the notice "That offer expired…" appears. The next poll shows no offer, and accepting returns 410.
3. **Accept:** the active job opens with "Ready to Travel" and a scheduled slot like "12:00 PM – 3:00 PM", with no raw codes. Customer instructions are visible. The flat number and gate notes are **not** visible.
4. **En route:** a double tap on Start Trip produces one `POST …/status`. The step indicator moves to En Route.
5. **Arrival:** after "I Have Arrived", the flat number and gate notes appear (the server unmasks them). Contact details follow whatever policy is decided.
6. **Start OTP:** a wrong code shows the server message. The right code starts the timer from the server's `startedAt`.
7. **Reopen:** background the app or reload the page. The timer continues from the server's start time and does not restart at 00:00.
8. **Network:** go offline. The job shows "Couldn't refresh this job" and Retry recovers it.
9. **Extension:** request one. A success message appears and nothing is submitted twice.
10. **Completion OTP:** the step changes to "Service Finished!", and the text says the payout is pending weekly settlement, not credited.
11. **History:** the visit is listed with its real date, window and address, and a payout breakdown that adds up to the server's net.
12. **Earnings and dashboard:** the totals agree (paise-accurate) and the base and extension totals are shown.
13. **Cancellation:** cancel a second booking mid-journey. The banner appears and the Start Trip and maps controls disappear. The dashboard should then drop the job (that last part depends on the backend handoff).

## Handoffs and decisions needed

**For Antigravity:**
1. **OTP attempts.** `ApiError` in the shared `src/lib/api.ts` keeps only the message, status and code. The server's `remainingAttempts` is lost, so the partner isn't told how many tries remain. Either add a `details` field to `ApiError`, or include the count in the error message. `api.ts` is not assigned to either owner.
2. **Bank details in the app.** The mobile API client has no KYC methods (`POST /v1/partner/kyc/bank-account` and others), so a partner cannot add a bank account in the app. The profile currently says "Contact partner support to add one".
3. **Profile test uses the wrong shape.** `partner-profile.test.tsx`, created by Antigravity, mocks a flat profile response, which is not what the API returns. It still passes because the screen now handles both shapes, but it should use `{ profile, kyc }`.
4. **Unassigned ownership.** `src/lib/offer-countdown.ts`, `src/ui/PartnerAcceptanceModal.tsx` and `src/__tests__/offer-countdown.test.tsx` were written by Claude (B1) but fall outside the register's patterns. Please assign them, so offer-modal changes don't need ad-hoc coordination.

**Still open from earlier:**
- the dashboard returning a cancelled job as active
- the customer-phone visibility policy
- `serverNow` on OTP responses
- XSS ranks 1–2

**Left deliberately:** the dashboard treats an unknown verification status as approved for duty-switch hints only. The server enforces approval (KYC-DUTY-01), and changing this could lock out approved partners while their profile loads.

## Acceptance readiness
- **Ready for the integrated test:** all frontend paths in the checklist exist, are covered by automated tests, and are checked in the browser where read-only data allows.
- **Not yet verified:** the full state-changing journey (offer → accept → en route → arrive → start OTP → extension → end OTP → payout). It has **not** been run. It needs Antigravity's isolated test environment, and Claude will assist from the worker side when that is available.
- **Not done:** physical device testing.

---

# Autonomous continuation, 18 Nov (Antigravity unavailable)

Preflight: the tree was clean at `c1d80ef`, and there were no Antigravity commits after `885d503`. Every commit below stages exact paths, and the staged diff was checked before each one.

## Task 1 — API connectivity and `ApiError` (`b7dc066`)
`api.ts` was edited under explicit Product Owner authorization, for these sections only.

**Base URL.** Web builds used to force `http://<host>:4000/v1`, and replaced any non-local URL with `localhost:4000`. The new `resolveWebApiUrl` keeps the configured protocol, port and path. A local host is still swapped for the page's hostname, for LAN use. Default dev behaviour and native resolution are unchanged.

**Errors.** `ApiError.remainingAttempts` is set only when the server sends a non-negative integer. The worker's OTP error now shows "2 attempts left." or "No attempts left. Contact partner support to continue this visit."

**Evidence.** `EXPO_PUBLIC_*` values are inlined at compile time, so the URL rule is tested through the pure resolver and the env wiring was verified in a browser:
- A separate Expo web instance on **8082** (`EXPO_PUBLIC_API_URL=http://localhost:4100/v1`) called `http://localhost:4100/v1/partner/dashboard`.
- The dev instance on 8081 still calls `:4000`.
- The 8082 instance was stopped afterwards. Antigravity's 4000 and 8081 processes were not touched.

**Tests:** 13 new. The OTP-attempts and `remainingAttempts` tests fail on `c1d80ef`. Full suite: 24 suites, 143 tests.

| Hash | File |
|---|---|
| `08f0c1ce21b31005` | `api.ts` |
| `8401cf4e8e05f2f8` | `active-job.tsx` |
| `2684051cdd39b14d` | `partner-api-client.test.tsx` |
| `1cfa8e5cdfa19678` | `partner-otp-attempts.test.tsx` |

## Task 2 — Ownership proposal (not applied; the register is Antigravity's)
Please assign to Claude:
- `apps/mobile/src/lib/offer-countdown.ts`
- `apps/mobile/src/ui/PartnerAcceptanceModal.tsx`
- `apps/mobile/src/__tests__/offer-countdown.test.tsx`
- the base-URL and `ApiError` sections of `apps/mobile/src/lib/api.ts` (authorized for Task 1 above)

Those files were not edited in this session apart from `api.ts`. New worker helpers follow the `partner-*` pattern: `partner-kyc.ts`, `partner-support.ts` and `partner-focus.ts`.

## Task 3 — Bank account onboarding (`dcb0826`)
- **Before:** the backend endpoint `POST /v1/partner/kyc/bank-account` (TSK-063) existed, but the app had no screen for it.
- **New screen:** `app/partner/bank-account.tsx`:
  - shows the server's current status
  - client checks mirror `bankAccountSubmissionSchema`
  - one submission per tap
  - after submitting, only the masked number and "Pending verification" are shown, and the full number is cleared
  - never shows "verified" unless the bank's own status is `VERIFIED`
  - replacing a verified account warns that payouts pause
- **No `api.ts` change:** `src/lib/partner-kyc.ts` uses the exported `api.post` with the worker session.
- **Profile:** gains an "Add bank account" / "Update bank details" button.
- **Not done:** no bank details were submitted to any database.

**Tests:** 8 new. Full suite: 25 suites, 150 tests.

| Hash | File |
|---|---|
| `aed9bf35f8f3d114` | `bank-account.tsx` |
| `96374a43d5309859` | `profile.tsx` |
| `195d52338642a478` | `partner-kyc.ts` |
| `025343e1cba9cc0c` | `partner-profile.ts` |
| `e76aa6a58f579a7e` | `partner-bank-account.test.tsx` |

## Task 4 — Worker SOS and support (`160ccc9`)
**Defect:** the active-job SOS button, the dashboard "Safety & Incident Hotline" and the profile support link all opened `/support`. That is the customer Help Centre (refund and "where is my specialist" flows), and it needs a customer session.

**Fix:** a new `app/partner/support.tsx` offers only real routes:
- "Emergency: call 112"
- the current job reference
- a ZoAssist partner line only when `EXPO_PUBLIC_PARTNER_SUPPORT_PHONE` is configured; otherwise it says in-app partner support isn't available yet

**Tests:** 4 new. The SOS routing test fails on `dcb0826`, which pushed `/support`. Full suite: 26 suites, 154 tests.

| Hash | File |
|---|---|
| `b6f9e31be48ce912` | `support.tsx` |
| `31f94c7b1a33baf4` | `partner-support.ts` |
| `4fd9d356edcc5827` | `partner-support.test.tsx` |

## Task 8 — Dashboard polling (`b5ba157`)
The dashboard kept polling every 5 s behind the active-job, history and earnings screens. Polling now runs only while it is the visible screen, with one refresh when the worker returns.

**Measured** with fake timers over 15 s while hidden: **3 requests before, 0 after**. Full suite: 27 suites, 155 tests. tsc clean.

| Hash | File |
|---|---|
| `97e49158fd710278` | `dashboard.tsx` |
| `066baeafb6587dd7` | `partner-focus.ts` |
| `059b8c6c0881b704` | `partner-dashboard-polling.test.tsx` |

## Task 6 — Admin stored-XSS re-review (read-only, `8c0ee92`)
**Fixed:** the earlier ranks 1 and 2 are now escaped: the Sessions table (`userAgent`, `deviceModel`, `ipAddress`, `deviceId`, `phone`) and coupon redemptions. Unescaped interpolations fell from 34 to 18. The remaining 18 are escaped where they are built, fixed labels, or nested templates that escape internally. No reachable HTML-body sink was found.

**Remaining:**
1. **Escaping for the wrong context.**
   - **Where:** 22 inline handlers such as `onclick="openBookingDossier('${escapeHtml(b.bookingId)}')"` (index.html L1506–1508, L1865–1866, L1954, L1959, L2119, L2210, L2357, L2545–2551, L2670, L2770, L2921, L3017, L3159, L3199, L3228).
   - **Why it matters:** the browser decodes `&#039;` back to `'` before the handler runs, so `escapeHtml` does not stop a value breaking out of the JavaScript string.
   - **Reachability:** low. Values are mostly server-generated IDs, and L2770 carries admin-written resolution notes. `p.uid` and `a.cityId` should be confirmed as never user-chosen.
   - **Fix:** use `data-*` attributes with `addEventListener`.
2. **CSP:** `script-src 'unsafe-inline'` remains, so there is no defence in depth.
3. **Invented data in admin:** L1578 `b.assignedPartner.rating || 4.9`.

Static review only. This is not a security certification.

## Task 7 — Acceptance preparation (updates to the W4 checklist)
**Topology:** backend on 4100 with `MONGODB_DB_NAME=zoassist_e2e`, and Expo web on 8082 with `EXPO_PUBLIC_API_URL=http://localhost:4100/v1`. Verified for routing only.

**New observation points:**
- the OTP attempts count after a wrong code
- bank onboarding: submit, see Pending verification, then the admin verifies and the screen shows Verified
- SOS opens the worker safety screen
- the dashboard does not poll while the active job is open

**Still blocked:** no state-changing step was run. The PO must approve `zoassist_e2e`, and Antigravity must start the 4100 backend with a seeded customer and worker.

## Task 5 — Customer app: not started this round
Its files are not in the ownership register, and `sign-in.tsx` and `checkout/review.tsx` were changed by Antigravity in `8c0ee92` (TSK-067).

**Proposed next batch:**
- booking details and live tracking (`app/booking/[bookingId].tsx`), browser QA with a read-only customer session
- the three hard-coded "in-service" status lists (bookings, booking details, floating bar)

## Handoffs to Antigravity (new)
1. **Plain-text account numbers.** `PartnerKyc.bankAccount.accountNumber` stores the full account number in plain text (`routes/partner.ts`, `models/PartnerKyc.ts`). Encrypt it at rest or tokenize it, and keep only the masked form readable.
2. **Bank field errors.** The 400 response's `details.fieldErrors` from `/kyc/bank-account` is dropped by `ApiError`. Either echo the first field error in `error`, or authorize adding `details` to `ApiError`.
3. **No partner support or incident API.** There is no `POST /v1/partner/incidents` or equivalent, and no ops helpline. PO decision: set `EXPO_PUBLIC_PARTNER_SUPPORT_PHONE`, or build an incident endpoint so SOS can alert operations.
4. **Admin XSS remainder:** items 1–3 above.

**Carried over:**
- the dashboard returning a cancelled job (`ZA-MWHKHVQH`) as active
- the customer-phone policy (PO)
- `serverNow` on the start-OTP response
- `partner-profile.test.tsx` mocking the wrong response shape

---

# Task C2 — Customer booking details and live tracking (`36f87c4`, 19 Nov)

## Preflight
- **Git:** HEAD was `62fd435`; my files were unchanged since `09086dd`. Antigravity's `c97eaf9` touched only `_layout.tsx` (a web `Alert` replacement) and `checkout/review.tsx`.
- **Target file:** `app/booking/[bookingId].tsx` was last changed on 16 Nov, has no owner in the register and had no uncommitted changes.
- **Not touched:** sign-in, checkout, payment, booking creation, backend, `FloatingBottomBar.tsx` and `InteractiveTileMap.tsx`.
- **Other activity:** during the task Antigravity restarted the dev servers and began editing the backend `partner.ts`, the root `package.json` and a new `scripts/` folder. None of those were staged.

## Defects fixed
| Area | Before | After |
|---|---|---|
| Status header | Any status without its own branch (`ASSIGNMENT_FAILED`, `REFUND_PENDING`, `REFUNDED`, any new status) read "Service Scheduled & Confirmed" | A header per status; an unknown status is shown as itself |
| Ended bookings | Only `CANCELLED` hid tracking | Cancelled, unstaffed, refunding and refunded bookings hide the stepper, tracking, OTP, extension and worker card |
| Payment text | "Final Confirmed Amount Paid / Transaction Verified" for every non-pending booking, including waived test bookings and failed payments; cancelled bookings claimed "refund processed" | Follows `paymentStatus`: Paid, Covered by Visit Pack, Not Charged (test), Payment Failed, Refund Processing, Refunded |
| ETA, heading, speed, rating | "15–20 mins" / "15m", "North", "Transit", 4.9 when missing | Server values only; otherwise left out or "—" |
| Map | Centred on Greater Noida (28.474, 77.503) when there were no coordinates | Hidden, with "Live location isn't available yet"; a note when only the home location is known |
| Refresh failure | Any failed background refresh replaced the screen with "Booking Not Found" | The last known booking stays, with a "Couldn't refresh, tap to retry" notice; a load failure without data says "Couldn't Load Booking", and 404 says "Booking Not Found" |
| Polling | Every 4 s from `CONFIRMED` on, even when hidden or backgrounded | 10 s while live, 30 s while waiting, off when finished; paused while hidden or backgrounded, with one refresh on return; "Updated h:mm" shown |
| Schedule | Raw "2026-11-16 • 12:00 – 15:00" | "Mon, 16 Nov · 12:00 PM – 3:00 PM" |

**Phone visibility is unchanged:** the worker call button appears only when the server sends the worker's phone. The worker-side rule (customer phone only after arrival) is untouched.

## Tests
- **New:** 15 (12 screen, 3 helper).
- **Before:** 10 of the 12 screen tests fail on `62fd435`. The two that pass, pending payment and in progress, were already handled correctly.
- **After:** full mobile suite 28 suites, 170 tests, exit 0. `tsc --noEmit` exit 0.

## Browser check
- **Setup:** read-only, using dev-signed customer sessions with GET requests only.
- **Bookings:** `BK-DEMO-CONFIRMED-01`, `BK-DEMO-INPROGRESS-02`, `BK-DEMO-COMPLETED-03` (demo customer) and `ZA-MWHKHVQH` (cancelled, payment `FAILED`), `ZA-MWHKHVNI` (completed, `WAIVED`).
- **Viewports:** 320×568, 390×844 and 768×1024.
- **Results:** no console errors or failed API calls, and the status and payment text was correct on every booking:
  - Booking Confirmed / Amount Paid
  - Service In Progress
  - Service Completed
  - Booking Cancelled / Payment Failed
  - Booking Amount (Not Charged)
- **Two real values confirmed:** the "4.95" rating is the server's stored value, and "+15m" is a real extension line.
- **Not done:** physical device testing.

## SHA-256 (first 16 hex)

| Hash | File |
|---|---|
| `f4219b8298afa610` | `app/booking/[bookingId].tsx` |
| `e2edfc0b67fa42a6` | `src/lib/customer-booking.ts` |
| `6a18875fa58185b2` | `src/__tests__/customer-booking-details.test.tsx` |

## Remaining
- **"Confirmed Subtotal"** is an invoice price label shown for every status. It is harmless, but could read "Subtotal".
- **Untested live states:** no booking in the dev data has live partner coordinates or a server ETA. The en-route map and ETA paths are covered by Jest only.
- **Reuse:** `customer-booking.ts` imports `useIsScreenFocused` from `partner-focus.ts`. The hook is generic; consider moving it to a shared name when ownership allows.

---

# Admin Recovery — Phase A: admin console works under a strict CSP (19 Nov)

**Ownership:** temporary transfer from Antigravity (quota exhausted), recorded in `TASK_OWNERSHIP.md` §5.

## Preflight
- **HEAD:** `d8822ce`.
- **Uncommitted, not mine, left untouched:**
  - `apps/backend/src/routes/partner.ts`
  - root `package.json`
  - `scripts/dev.mjs`
- **`partner.ts` warning:** the working-tree edit breaks TSK-B1 address masking (`cancelled-assignment-reconciliation` test 7). The test passes at `d8822ce` in a clean worktree.
- **Environment:**
  - Backend: `NODE_ENV=development`, `ZOASSIST_TEST_MODE=true`.
  - Database: `mongodb://127.0.0.1:27017`, db `zoassist`, the local Docker container `zoassist-mongo`, no credentials.
  - No Razorpay keys are configured.
  - Mobile app: `EXPO_PUBLIC_API_URL` points at the LAN backend on `:4000`.
  - **Nothing points at Atlas.** The header text "Connected • MongoDB Atlas Live Cluster" was hard-coded.
- **QA isolation:**
  - Browser QA used a dedicated local db, `zoassist_e2e`, cloned read-only from `zoassist` with `mongodump | mongorestore` inside the container.
  - The backends ran on `:4100` (HEAD) and `:4200` (working tree) with throwaway secrets.
  - `src/seed/index.ts` was **not** run. It hard-codes `dbName: "zoassist"` and ignores the URI.

## Root cause
1. **Blocked handlers:** Helmet 8 sends `script-src-attr 'none'` by default. The page bound all 125 controls with `onclick=`, `oninput=` and `onchange=` attributes. `script-src 'unsafe-inline'` let the inline `<script>` run, but every handler attribute was blocked. Reproduced in headless Chrome on HEAD: 111 `script-src-attr` violations, and 0 of 11 tabs switch.
2. **Missing closing tag:** `add-partner-modal` had no closing `</div>`. Seven later modals were nested inside a `display:none` overlay and could never appear: ticket, KYC, dossier, payout, coupon, redemptions and area.
3. **Fake success:** seven mutations called `fetch` without checking `res.ok`, so a 4xx or 5xx still showed a success toast:
   - partner verify
   - bundle toggle
   - service save
   - area active, pause and delete
   - partner onboarding
4. **Insecure key handling:** the admin key fell back to a hard-coded `"zoassist-admin-secret"` and was persisted in `localStorage`.
5. **Fabricated dispatch values:** the manual-dispatch modal sent a fabricated `rating: 4.9` and a fallback phone `+91 98765 43210`.

## Fix
- **Script:** `admin/admin.js` is now an external script. The markup declares `data-action`, `data-input-action` or `data-change-action`, and one delegated listener per event type dispatches through frozen allowlists (`ACTIONS`, `INPUT_ACTIONS`, `CHANGE_ACTIONS`).
- **Row controls:** rows rendered at runtime use `act(name, ...args)`, which writes HTML-escaped JSON args. IDs are data, never code. Unknown actions are refused.
- **Requests:** every request goes through `apiFetch`: a 15 s timeout, throws on non-2xx, and readable 401, 403, 429 and 5xx messages.
- **Connection badge:** shows the result of polling `/v1/ready` (database ping): ok, degraded or offline. Polling skips hidden tabs and resumes when the tab becomes visible.
- **Key handling:** `?key=` is moved to `sessionStorage` and stripped from the URL. Old `localStorage` copies are removed. There is no fallback key.
- **Dispatch:** sends only `partnerUid`. The server-side defaults are a Phase C item.
- **CSP is stricter, not weaker:**
  - `script-src 'self' https://checkout.razorpay.com`: `'unsafe-inline'` removed, and `cdn.jsdelivr.net` removed because it is an open-CDN bypass.
  - `script-src-attr 'none'`, `object-src 'none'`, `frame-ancestors 'none'`, `base-uri 'self'` and `form-action 'self'`.
- **Not fixed yet:** `style-src` still has `'unsafe-inline'` because of inline style attributes. Phase B removes them.
- **Dead button:** "+ Create Plan" was wired to a function that did not exist. It now says the feature is unavailable. Phase B builds the form.

## Tests
- **New:** `admin-csp-event-delegation.test.ts`, 16 tests. It checks the CSP header and that there are no inline handlers, inline scripts, eval or `new Function`. It also checks:
  - action and registry parity
  - jsdom tab switching
  - a hostile booking ID stays data, with no injected element
  - unknown actions are refused
  - modals sit at the top level
  - a 403 mutation shows an error and no success toast
  - the connection badge's ok, degraded and offline states
- **Red/green:** 15 of 16 fail at HEAD and 16 of 16 pass on this change. The test that passes at HEAD ("no eval") was already true.
- **Updated:** `admin-stored-xss.test.ts` now reads its sink and sanitizer assertions from `admin/admin.js`. 11 of 11 pass.
- **Full backend suite:** 363 passed, 1 failed. The failure is the `partner.ts` working-tree issue above. `tsc --noEmit` exit 0.
- **Lint and format:** not run. ESLint and Prettier are not installed and have no configs.

## Browser check (headless Chrome over CDP, `zoassist_e2e`)
- All 11 tabs switch and load: 0 stuck "Loading…" rows and 0 error rows.
- All 46 refresh and filter controls run, and filter pills activate.
- These modals open, with a box size above 0, and close by button or Escape:
  - add partner
  - coupon
  - area
  - configure service
  - booking dossier
  - status
  - KYC
- **Console:** 0 CSP violations, 0 exceptions, 0 console errors, 0 failed or 4xx requests. The favicon 404 was fixed.

## SHA-256 (first 16 hex)

| Hash | File |
|---|---|
| `c5c0e3baf7c20fee` | `src/admin/index.html` |
| `895ad83f17199034` | `src/admin/admin.js` |
| `abf6831f742f158f` | `src/admin/favicon.svg` |
| `5ded6683acedc2df` | `src/app.ts` |
| `0d5d36e4aa0d435b` | `src/tests/admin-csp-event-delegation.test.ts` |
| `f91dcef63b251bf1` | `src/tests/admin-stored-xss.test.ts` |

---

# Admin Recovery — Phase C: admin API contracts, authorization and race safety (19 Nov)

**Order note:** Phase C was done before the Phase B redesign. The audit found that the console's finance, payout and dispatch screens were built on broken contracts. Redesigning them first would have meant styling wrong numbers.

**Phase A commit:** `b12cd1c`.

## Defects found and fixed (server side; each one has a test)

| # | Defect | Fix |
|---|---|---|
| 1 | About 30 admin routes had no permission check: catalogue prices, service-area create and delete, session revoke, booking status, partner verify, banners, bundles, coupon toggle, support. Any authenticated role, including READONLY_ANALYST, could call them. | `admin-route-policy.ts` maps every method and path to a permission. It is **fail-closed**: an unmapped route is allowed only for `admin:all`. A coverage test walks `router.stack`. |
| 2 | The status override accepted any status. PENDING_PAYMENT→CONFIRMED bypassed payment, →IN_PROGRESS/COMPLETED bypassed the worker OTP (and made the booking payout-eligible), and terminal states could be resurrected. | `admin-booking-transitions.ts` transition table. A reason is required to cancel ARRIVED or IN_PROGRESS work. The update is a compare-and-set on the previous status, so concurrent cancels give one 200 and one 409. Only live assignments change; REJECTED and EXPIRED history is kept. |
| 3 | Manual dispatch trusted the client's `name`, `phone` and `rating`, and invented a 4.9 rating, `+91 98765 43210` and a stock Unsplash avatar. It also allowed dispatching COMPLETED, CANCELLED and PENDING_PAYMENT bookings, and double-booking a busy partner. | The partner snapshot comes from the partner record. The rating is the review average or `null`, and the avatar is the partner's or `null`. Dispatch is allowed only from CONFIRMED or ASSIGNMENT_FAILED, with `PARTNER_BUSY` 409 and a compare-and-set. Two parallel dispatchers give exactly one winner. |
| 4 | Release (`unassign`) moved PENDING_PAYMENT to CONFIRMED (payment bypass), reset IN_PROGRESS work, and left the partner `BUSY`. | Allowed only from PARTNER_ASSIGNED, EN_ROUTE or ARRIVED, with a compare-and-set. It frees the partner and records assignment history. |
| 5 | `PUT /partners/:uid/verify` had no permission check and no audit, and ignored the KYC state machine, so a REJECTED partner could become APPROVED. `POST /partners` created partners as APPROVED and overwrote the status of existing partners. | Verify is bound to `ALLOWED_PARTNER_TRANSITIONS`, uses a compare-and-set and writes `PARTNER_STATUS_CHANGED`. Onboarding inserts `UNDER_REVIEW` and never changes an existing status. |
| 6 | `GET /partners/:uid/kyc` sent the **plaintext bank account number** and full Aadhaar/PAN numbers to the browser. | `redactKycForAdmin`: masked account only, and document numbers as `XXXX` plus the last 4. The at-rest encryption proposal is in `bank-account-encryption-proposal.md`. It is not implemented. |
| 7 | Concurrent refund clicks could both refund. A live-gateway refund that was only *accepted* was recorded as COMPLETED. Gateway error details leaked to the client. | Atomic claim (`refundStatus → PROCESSING`) before calling the gateway. A gateway status other than `processed` stays PROCESSING (HTTP 202) and the booking is set to REFUND_PENDING, matching the `refund.created` → `refund.processed` webhook contract. Test-mode refunds are labelled `simulated: true` with a `rfnd_sim_` id. The gateway error is generic, and the claim is released as FAILED. |
| 8 | Payout settlement read-then-saved, so concurrent settles both succeeded and overwrote the UTR. The console sent `settlementRef` but the server required `utr`, so **every console settlement failed with 400**. | Compare-and-set on `status != PAID`. `settlementRef` is accepted as an alias. |
| 9 | Payout amounts were 80% of `totalPaise` minus 1% TDS. The worker app shows `calculatePartnerJobEarnings`: 80% of the subtotal, 80% of approved extensions, a ₹50 incentive when the subtotal is at least ₹300, and 1% TDS. A ₹500 job showed ₹446 to the worker but paid ₹396. Concurrent generation could create duplicate payouts. | Payouts use `calculatePartnerJobEarnings`. Runs are single-flight per process, with a deterministic `PO-<sha256(partner, bookingIds)>` id, so a duplicate insert is a no-op. **Decision for PO confirmation:** the worker-facing formula is authoritative. `admin-marketplace-operations` Test 8 expected net changed from 39600 to 44600 (+ `incentivesPaise` 5000). |
| 10 | Finance mixed categories, and the console read fields that did not exist (`grossAmountPaise`, `tdsPaise`, `netAmountPaise`, `bankDetails`). | `finance/summary` adds `categories` with `definitions`. Captured, waived, pass-covered, pending, refunds requested versus completed, worker earnings, platform commission, settled payouts and outstanding payouts are kept separate. WAIVED is never counted as paid, and a requested refund is never counted as completed. The legacy fields are unchanged. |
| 11 | The dispatch overview invented `partnerRating: 4.9`. `PartnerProfile.rating` and `Booking.assignedPartner.rating` both default to 4.9 in the schema. | Ratings come from `Review` joined through bookings (`partnerReviewStats`). With no reviews, the rating is `null` and `reviewCount` is 0. |
| 12 | `bookings` list `sortBy` sorted on any client-supplied field. Booking list and dossier responses carried `startOtp` and `endOtp`. | Sort fields are allowlisted. OTP fields are stripped from admin responses. |
| 13 | "Today" used the server's local midnight. | IST business day (`startOfIstDay`). The overview returns `todayStartsAt` and `todayTimezone`. |

## Added
- **`GET /v1/admin/system/status`:**
  - Environment and test mode.
  - Database name, host class (local, atlas or remote), ready state and ping.
  - Razorpay mode, taken from the key prefix only: not_configured, test or live.
  - States that realtime is polling.
  - Returns no URIs and no keys.
- **`GET /v1/admin/customers`:** paginated and searchable, with per-customer booking counts.
- **Overview additions:**
  - `totalPartnersCount`, `pendingKycCount`
  - `pendingPaymentBookingsCount`, `confirmedBookingsCount`, `waivedBookingsCount`
  - `grossBookingValuePaise`, `staleOfferCount`
- **Booking dossier:** `allowedActions` (status transitions, assign, auto-assign, release, refund) so the console offers only what the server accepts.

## Tests
- **New:** `admin-integration-hardening.test.ts`, 42 tests, including parallel-request races for cancel, dispatch, refund, payout generate and settle.
- **Red/green:** 41 of 42 fail on `b12cd1c` and 42 of 42 pass after. The one that passes on `b12cd1c` is "read-only roles can still read", which is expected.
- **Full backend suite:** 405 passed, 1 failed. The failure is the pre-existing `partner.ts` working-tree issue from Phase A. `tsc --noEmit` exit 0.

## Remaining backend handoffs (models are not in the transfer)
- `PartnerProfile.rating` and `Booking.assignedPartner.rating` schema defaults of 4.9. The admin API no longer surfaces them, but customer and worker apps may.
- `PartnerProfile.location` defaults to fixed coordinates [77.503, 28.474]. It cannot be told apart from real GPS. Live views must use `Booking.partnerLocation` (timestamped).
- A unique multikey index on `PartnerPayout.bookingIds` would make payout idempotency hold across processes. Today it holds within a single process.
- `Assignment` is upserted per booking, so re-dispatch overwrites the previous partner's assignment document. History survives only in `statusHistory`.

## SHA-256 (first 16 hex)

| Hash | File |
|---|---|
| `b5b662f49639acb7` | `src/routes/admin.ts` |
| `75e033490d071d03` | `src/routes/admin-route-policy.ts` |
| `6106da53ac7aa08a` | `src/routes/admin-booking-transitions.ts` |
| `894bcc2f0277c2fd` | `src/tests/admin-integration-hardening.test.ts` |
| `d5a29cdf01fbcdd3` | `src/tests/admin-marketplace-operations.test.ts` |

---

# Admin Recovery — Phase B: operations console redesign (19 Nov)

**Commits so far:** Phase A `b12cd1c`, Phase C `c30fd7f`.

## What changed
- **Shell:** a new console: sidebar, top bar, views, drawers and dialogs. Files: `admin/index.html`, `admin/admin.css`, `admin/admin.js`.
- **Navigation:** 17 sections in six groups, built from permission-filtered routes (`#/route`, so deep links work):
  - **Operate:** Overview, Bookings & Dispatch, Live Operations.
  - **People:** Customers, Workers & Partners, Support & Reviews.
  - **Catalogue:** Service Catalogue (with Bundles), Pricing & Availability, Plans & Subscriptions, Service Areas.
  - **Money:** Payments & Finance (with Payouts), Refunds & Reconciliation.
  - **Growth:** Coupons & Promotions (with device eligibility), Banners & Content.
  - **Trust & system:** Device Sessions & Security, Audit Logs, System Health.
- **Retained:** every existing function. Availability editing is marked as having no admin API rather than faked.
- **Rendering:** one escaping tagged template (`h`) and one `innerHTML` sink. `raw()` fragments are built only by the runtime, and URLs pass through `safeUrl`.
- **CSP is stricter again:** `style-src 'unsafe-inline'` is removed. There are no inline style attributes; bar widths are set through the CSSOM.
- **Data honesty:** a missing value shows as "—". There is no ₹149, ₹249, 15% or Greater Noida fallback.
  - Ratings come from reviews only. `GET /bookings/:id` now returns `partnerRating` and `partnerReviewCount`, because the stored `assignedPartner.rating` is often the 4.9 schema default.
  - Integer paise are formatted exactly, and `rupeesToPaise` converts without floating-point rounding.
- **Actions follow the server:**
  - The booking drawer shows only `allowedActions` from the server. The status dialog offers only server transitions.
  - KYC lifecycle transitions come from the server's `allowedTransitions`.
- **Errors:** typed API errors (auth, forbidden, validation, notFound, conflict, rateLimit, network, timeout, server, gateway, unavailable). 5xx details are never shown. A 401 returns to the sign-in gate.
  - A dialog stays open and shows the server's message on failure. Submission is single-flight.
- **Freshness:** only the active view polls (Overview 60 s, Bookings 30 s, Live 15 s, Finance 60 s, System 30 s).
  - Polling pauses while the tab is hidden and backs off after failures. Background polls never overlap.
  - Superseded responses are dropped by sequence number.
  - Status chips: API reachable, database ping from `/v1/ready`, "Polling" (no realtime channel exists), and Synced, Stale or Sync failed.
- **Access:**
  - A sign-in gate holds the key in `sessionStorage` only, and sign-out is available.
  - Navigation is filtered by permission. Mutations the role lacks are disabled with "Requires permission: X". The server still enforces.
- **Responsive and themes:** 1440, 834 and 390 px widths, with no page overflow. Tables scroll inside their card. Light and dark themes.

## Backend additions in this phase (`routes/admin.ts`)
- **Coupons:** removed the shadowing `GET`/`POST /coupons` pair. The zod-validated handler now runs, so the anti-abuse fields persist: first-order only, per-user/device/phone limits and designated device. Before, they were **silently dropped**.
- **Audit logs:** pagination plus `action`, `entityType` and `entityId` filters.
- **Payments:** a `refundStatus` filter (`ANY`, `PROCESSING`, …) for the refunds view.
- **Batch pricing:** prices must be integer paise between 0 and 10,000,000, and option and add-on ids are scoped to the service in the URL.
- **Banners:** `imageUrl` must be `https://`.
- **KYC dossier:** returns `allowedTransitions` and the real rating.
- **Platform commission is now signed.** It was clamped with `Math.max(0, …)`, which hid a loss. In `zoassist_e2e`, worker earnings (₹731.02) exceed completed booking value (₹639.82), because earnings use the pre-discount subtotal plus a ₹50 incentive. The console shows this as a red warning. **Business decision for the PO:** the earnings policy for discounted and waived jobs.

## Tests
- **`admin-csp-event-delegation.test.ts`:** rewritten, 22 tests. It renders all 17 views and the booking drawer in jsdom from hostile payloads. It checks:
  - no injected element, no `<img>`, and no `[object Object]`, `undefined` or `NaN`
  - every rendered `data-*action` resolves to a registry key
  - `javascript:` URLs become `#`
  - ratings are null-honest, and paise are exact
  - server-only transitions, a conflict keeps the dialog open, and a triple click sends one POST
  - the sign-in gate, the 401 path, RBAC hiding and disabling
  - the health chips' ok, bad and offline states
- **Mutation check:** reintroducing the array-rendering bug makes 2 tests fail.
- **`admin-stored-xss.test.ts`:** the literal sink check is replaced by a centralised-escaping check and `safeUrl` usage checks. 11 of 11 pass.
- **`admin-integration-hardening.test.ts`:** two signed-commission tests added. 43 of 43 pass.
- **Full suite:** 412 passed, 1 failed. The failure is the pre-existing `partner.ts` working-tree issue. `tsc` exit 0.

## Browser (headless Chrome, `zoassist_e2e`; evidence in `docs/engineering/evidence/admin-console-2026-11-19/`)
- **Sweep:**
  - 17 of 17 views load with no error states and no junk text.
  - 15 of 15 drawers and dialogs open and close.
  - No page overflow at tablet or phone width. The phone navigation drawer opens and closes.
  - **0 CSP violations, 0 exceptions, 0 console errors, 0 failed requests.**
- **Flows:** 13 of 13 pass, each checked against the API:
  - cancel a booking (only CANCELLED was offered)
  - a triple-clicked refund records one simulated refund
  - onboarding goes to UNDER_REVIEW, then approval through the state machine
  - the coupon's anti-abuse rules persist (`maxDiscountPaise` 15050, `minOrderPaise` 29900)
  - an invalid coupon is blocked before any request
  - a price saves as exactly 13001 paise
  - generating 3 payouts, then settling one with a UTR
  - pausing and resuming an area
  - the audit trail and drawer
  - sign-out, and a bad key is rejected
- **Bug found by screenshot and fixed:** KPI grids rendered as "[object Object]". The automated checks missed it, so the sweep now checks for this text and a jsdom regression test covers it.
- **Bug found and fixed:** the hamburger menu showed on desktop (a CSS specificity issue).
- **Not done:** physical-device testing.

## SHA-256 (first 16 hex)

| Hash | File |
|---|---|
| `c78b6e42a351ca94` | `src/admin/index.html` |
| `4255c71be8ef0649` | `src/admin/admin.js` |
| `fa4c6e9175761345` | `src/admin/admin.css` |
| `f1ebec26dfde82eb` | `src/app.ts` |
| `4d7bcdc8f551f95f` | `src/routes/admin.ts` |
| `78301632a68baf47` | `src/tests/admin-csp-event-delegation.test.ts` |
| `95807aa645132502` | `src/tests/admin-stored-xss.test.ts` |
| `c2a975c478f64e09` | `src/tests/admin-integration-hardening.test.ts` |

---

# Admin Recovery — Phase D: cross-application synchronization (19 Nov)

**Phase B commit:** `53f9854`.

## Real-time architecture (as built)

```
Customer app ─┐                      ┌─ Admin console (polls the active view: 15–60 s, paused when hidden)
              ├─ REST /v1 ─ Express ─┤
Worker app ───┘        │             └─ Worker app (dashboard polling, focus-aware; Task 8)
                    MongoDB (authoritative)
```

- **No realtime push:** the backend has no WebSocket or SSE channel. Every client reads server state over REST. The console says "Polling" rather than claiming realtime.
- **Offers:** the 45 s offer window is enforced in the database (`assignmentExpiresAt`) and by the sweeper. Clients only count down from server-provided values.

## Lifecycle as implemented (verified)
1. **Payment:** PENDING_PAYMENT → CONFIRMED.
2. **Offer:** dispatch creates an OFFERED assignment and **already sets the booking to PARTNER_ASSIGNED with the candidate as `assignedPartner`**.
3. **Accept:** a compare-and-set on the assignment, from OFFERED with `expiresAt > now` to ACCEPTED.
4. **Travel and arrival:** EN_ROUTE, then ARRIVED. Arrival unmasks the flat number and instructions for the worker.
5. **Start:** the START OTP moves the booking to IN_PROGRESS.
6. **Complete:** the END OTP moves it to COMPLETED.
7. **Reject or expire:** the assignment becomes REJECTED or EXPIRED, the booking returns to CONFIRMED with `assignedPartner = null`, and dispatch runs again excluding earlier candidates.
8. **Cancel:** admin cancel is a compare-and-set on the booking that also closes live assignments and frees the partner. **Cancelling never refunds by itself;** a refund is a separate action.

## New: `admin-marketplace-sync.test.ts` (4 tests, one canonical booking ID per flow)
1. **Offer to payout:** offer → competing worker refused → accept once (second accept 409) → EN_ROUTE + GPS → no flat number before arrival → ARRIVED → wrong OTP does nothing → direct COMPLETED is refused → START and END OTPs → COMPLETED.
   - At each step the admin dossier, the admin dispatch board, the worker dashboard and the customer booking agree.
   - Worker app `/earnings` equals `calculatePartnerJobEarnings`, which equals the generated payout's `netPayoutPaise`.
2. **Admin cancel of an en-route job:**
   - The customer sees CANCELLED, the worker's active job is gone, the live board drops it, and the assignment is CANCELLED.
   - The worker's next status update returns 404.
   - The payment stays CAPTURED until an explicit refund; after the refund, every view shows REFUNDED.
3. **Expired offer:** acceptance returns 410, and the overview `staleOfferCount` reports it.
4. **`it.fails` (known defect):** a late acceptance revives a cancelled booking. See the handoffs below.

**Results:** 4 of 4 on the committed `partner.ts` (worktree at `53f9854`). In the main tree, test 1 fails at the pre-arrival masking check. That is the same `partner.ts` working-tree regression recorded in Phase A, not new code.

## Console fix
- **Live board:** a PARTNER_ASSIGNED booking with an open offer appeared under both "Offers out" and "Assigned". It is now listed only under Offers out. jsdom regression test added; the console suite has 23 tests.

## Handoffs (routes/partner.ts, models — outside this transfer)
1. **Late-acceptance revival (correctness):**
   - **Defect:** `POST /v1/partner/jobs/:id/accept` sets `booking.status = PARTNER_ASSIGNED` without a status guard. A cancellation landing between offer and accept is overwritten. Pinned by the `it.fails` test.
   - **Fix:** use the filter `{ bookingId, status: { $in: ["CONFIRMED","PARTNER_ASSIGNED"] } }`. On no match, revert the assignment to CANCELLED and return 409.
2. **OTP fail-open:**
   - **Defect:** `POST /jobs/:id/status` lets IN_PROGRESS and COMPLETED through when `startOtp` or `endOtp` is null. All 10 non-pending dev bookings have OTPs, so this affects only seeded or legacy data.
   - **Fix:** fail closed, so a missing OTP requires an admin-recorded exception.
3. **Uncommitted `partner.ts` working-tree edit** (from Phase A): it leaks `flatOrHouse` and `contactPhone` before arrival. Now caught by two tests.
4. **Demo seeder:** `seed-clean-demo.ts` writes a CONFIRMED booking that has an `assignedPartner` (`BK-DEMO-CONFIRMED-01`), a state the runtime never produces.
5. **Earnings policy (PO decision):** worker earnings use the pre-discount subtotal plus a ₹50 incentive. Discounted or waived jobs can pay out more than they earned. The console now shows the negative commission.

## SHA-256 (first 16 hex)

| Hash | File |
|---|---|
| `85298b3b370632de` | `src/admin/admin.js` |
| `6f6dd14ee13c5991` | `src/tests/admin-marketplace-sync.test.ts` |
| `f49c1ff73e056837` | `src/tests/admin-csp-event-delegation.test.ts` |

---

# Admin Recovery — Phase E: isolated integrated acceptance (19 Nov)

**Build under test:** `9926fc3`, from a clean worktree. That uses the committed `partner.ts`, not the uncommitted working-tree edit.
**Database:** `zoassist_e2e` only, freshly re-cloned from `zoassist`. `zoassist` was only read.

## Automated suites on `zoassist_e2e` (vitest config override in the scratch worktree only)
- **Run 1:** 410 of 418 passed. All 8 failures were in `security-r4-quote-binding`.
- **Same file run alone:** 9 of 9 passed.
- **Immediate full rerun:** **418 of 418 passed.**
- **Assessment:**
  - The failures depended on state and did not reproduce.
  - **Probable cause, not proven:** my QA backend on :4200 was running the assignment and checkout sweepers against the same database during run 1.
  - **Rule:** never run suites against a database a live server is using.

## Browser acceptance (clean backend on :4300, fresh `zoassist_e2e`)
- **Sweep:**
  - 17 of 17 views with 0 error states and no `[object Object]`, `undefined` or `NaN`.
  - 14 of 15 overlays opened and closed. The audit drawer had no data yet on a fresh database; flow H covers it.
  - 0 page overflow at 1440, 834 and 390 px.
  - **0 CSP violations, 0 exceptions, 0 console errors, 0 failed requests.**
- **Mutation flows:** **13 of 13 pass**, each checked against the API. The only 401 is the deliberate bad-key check.

## Incident (local only)
- **What happened:** while I re-cloned `zoassist_e2e`, the `docker exec … mongodump | mongorestore` session was killed (exit 137) and the `zoassist-mongo` container stopped.
- **Recovery:** I restarted the same container (`docker start`). Its data volume was intact:
  - `zoassist`: 34 collections, 10 bookings, 6 partners, 10 services, 0 audit logs, the same as at the start.
  - `zoassist_e2e`: a complete clone.
- **Impact:** any dev backend on :4000 lost its database connection while the container was down.

## Not verified
- Physical devices.
- Live Razorpay: no keys are configured, and refunds are simulated in test mode.
- Firebase admin sign-in in the console: it signs in with the admin key only.
- Production or Atlas: never contacted.
- Lint and format: no ESLint or Prettier installation exists.

---

# Post-acceptance remediation (19 Nov) — evidence summary

**HEAD at start:** `0b599a3`.
**Tests:** ran only against `zoassist_e2e`, from a scratch worktree with a vitest config override. No writes to `zoassist` or `zoassist_test`.

## P0 (privacy, acceptance race, OTP) — BLOCKED on `routes/partner.ts` ownership; patch ready
- **Owner and edit:** Antigravity owns `partner.ts` (§2). The file holds an uncommitted edit with no recorded author or task, so it was not edited.
- **Patch:** `docs/engineering/handoffs/2026-11-19-worker-lifecycle-p0/` (patch SHA-256 prefix `4a5839180e5cf71b`).
- **New suite:** `partner-lifecycle-integrity` with 24 tests. **12 fail** at `0b599a3` and **24 of 24 pass** with the patch.
- **Full suite with the patch:** 442 of 442 on `zoassist_e2e`.
- **Defects confirmed in committed code (beyond the uncommitted edit):**
  - The worker dashboard embeds the full unmasked booking before arrival.
  - `specialInstructions` is unmasked in the job detail.
  - Acceptance and status updates revive cancelled bookings.
  - Two workers can both accept.
  - `/status` lets start or completion through without an OTP.
  - Parallel wrong OTP guesses bypass the 5-attempt limit.
  - Concurrent START records duplicate transitions.

## P1 financial policy — documented, no change
- `docs/engineering/financial-policy-review-2026-11-19.md`.
- **₹500 example:** worker net ₹446.
- **₹731.02 against ₹639.82:** reconciled to the paisa. Earnings use the pre-discount subtotal, and include waived and pass-covered test bookings and an unpaid extension.
- Six PO decisions are listed.

## P1 bank-account encryption — proposal v2
- `docs/engineering/bank-account-encryption-proposal.md`: keys, dual-read compatibility, masking, logs (verified clean), verification, rollback and payout continuity.
- Six unresolved decisions (D1–D6).

## P2 quote-binding flakiness — cause established and reproduced; fix needs other owners
- `docs/engineering/test-reliability-quote-binding-2026-11-19.md`.
- **Cause, test side:** `security-r3` wipes the shared `bengaluru` bounding box (wrong keys).
- **Cause, product side:** `quotes.ts` ignores the requested `serviceAreaId` and picks the first overlapping area in storage order.
- **Reproduction:** deterministic, run twice. The Phase E "sweeper" explanation is withdrawn.

## CORRECTION to Phases B and E (19 Nov): dialog forms unusable with a real pointer
- **Defect in `53f9854`:** in `admin.css` the dialog's `.scrim` (fixed, `z-index: 60`) stacks **above** the `.dialog` (relative, no z-index) inside `.dialog-layer`. Real pointer hit-testing with headless Chrome, using `elementFromPoint` at the centre of a dialog's input and its Save button, returns the scrim for both. A real click therefore closes the dialog instead of reaching the form.
- **Why QA missed it:** the Phase B and E "13 of 13 UI flows" drove controls with scripted `element.click()`, which skips hit-testing. That evidence proves the handlers and the server effects. **It does not prove that dialog forms are usable with a mouse or touch.** The claim is withdrawn for dialogs.
- **Fix found in the working tree:** an uncommitted 2-line `admin.css` change, made 19 Nov 12:46 by someone else, adds `.dialog-layer .scrim { z-index: 0 }` and `z-index: 1` on `.dialog`. The same hit-test against it reaches the input and the button.
- **Not committed by me:** it is another engineer's uncommitted work, and the remediation brief excludes admin redesign files. It needs its author or the PO to commit it.
- **Required follow-up:** browser QA must use real pointer input (CDP `Input.dispatchMouseEvent` at element coordinates) rather than `element.click()`.

---

# Bug Fix — Admin Service Configuration Modal Stacking & Blur Regression (19 Nov — `3f9ccfd`)

## Problem & Root Cause
- **Symptom:** In Service Catalogue, clicking **Configure** opened the modal but blurred the entire screen including the modal container and form fields. Clicking anywhere on the modal immediately dismissed it without allowing edits.
- **Root Cause:**
  In `apps/backend/src/admin/admin.css`, `.dialog-layer` establishes a stacking context with `position: fixed; inset: 0; z-index: 70`.
  Its child `.scrim` has `position: fixed; inset: 0; z-index: 60; backdrop-filter: blur(2px)`.
  Its sibling child `.dialog` had `position: relative` with default `z-index: auto` (stacking level 0).
  Because stacking level 60 > 0, the browser painted `.scrim` in front of `.dialog`.
  This caused:
  1. `.scrim`'s `backdrop-filter: blur(2px)` and dark semi-transparent background to filter and blur `.dialog` itself.
  2. Pointer events hit `.scrim` (which declares `data-action="closeDialog"`) rather than `.dialog` controls, immediately dismissing the modal on click.

## Changes Implemented
- **`apps/backend/src/admin/admin.css`:**
  - Added `.dialog-layer .scrim { z-index: 0; }`
  - Updated `.dialog` to `position: relative; z-index: 1;`
  This guarantees that within `.dialog-layer`, `.dialog` is stacked above `.scrim` (1 > 0).
  The background dashboard is blurred and dimmed by the backdrop scrim, while `.dialog` remains completely sharp, legible, and directly receives pointer/keyboard events.
- **`apps/backend/src/tests/admin-csp-event-delegation.test.ts`:**
  - Added static CSS stacking assertion ensuring `.dialog-layer .scrim` has `z-index: 0` and `.dialog` has `z-index: 1`.
  - Added full Service Catalogue configure modal regression suite testing field edits, `PUT /v1/admin/services/:slug` submission, and dismissal via Cancel, Close (X), Escape, and backdrop click (26/26 tests PASS).

## Verification Evidence
- **Real CDP Pointer Verification (`Input.dispatchMouseEvent`):**
  - Click Configure on service row -> modal opens.
  - Click into `input[name="name"]` -> input is focused directly (not intercepted by scrim).
  - Edit fields (name, pricing model, unit label, scope, description, live toggle).
  - Click Save with real mouse click -> `PUT /v1/admin/services/:slug` succeeds with 200, toast displayed, table row updated.
  - Page reload -> verified configuration persisted to database.
  - Click Cancel -> unsaved edits discarded, modal dismissed.
  - Click Close (X) -> modal dismissed.
  - Press Escape -> modal dismissed.
  - Click Backdrop scrim outside modal -> modal dismissed.
- **Cross-Viewport Testing:**
  - Desktop (1440x900): Sharp modal, zero overflow.
  - Tablet (834x1112): Centered, sharp modal, zero overflow.
  - Mobile (390x844): Responsive 358px card with 16px margins, single-column form grid, scrollable body.
- **Shared Dialog Regression Check:**
  - Verified Coupon creation modal, Plan creation modal, and Service Area modal all render sharp with direct pointer access.
- **Security & Quality:**
  - 0 CSP violations, 0 console errors, 0 unhandled exceptions.
  - Strict Content-Security-Policy preserved.
  - `tsc --noEmit` exit 0.
- **Evidence Files:**
  - `docs/engineering/evidence/admin-modal-bug-2026-11-19/before-catalogue-modal.png` (demonstrates blurred regression)
  - `docs/engineering/evidence/admin-modal-bug-2026-11-19/after-catalogue-modal.png` (demonstrates sharp modal fix)
  - `docs/engineering/evidence/admin-modal-bug-2026-11-19/tablet-catalogue-modal.png`
  - `docs/engineering/evidence/admin-modal-bug-2026-11-19/mobile-catalogue-modal.png`
  - `docs/engineering/evidence/admin-modal-bug-2026-11-19/coupon-modal-fixed.png`
  - `docs/engineering/evidence/admin-modal-bug-2026-11-19/plan-modal-fixed.png`
  - `docs/engineering/evidence/admin-modal-bug-2026-11-19/area-modal-fixed.png`

---

# P0 Remediation — Worker Lifecycle Integrity Patch Applied (19 Nov — Antigravity Orchestrator)

## 1. Ownership & Working Tree Reconciliation
- **File Under Ownership Review:** `apps/backend/src/routes/partner.ts` (owned by Antigravity per `TASK_OWNERSHIP.md` §2).
- **Working Tree State:** An uncommitted 16-line edit from 19 Nov 07:21 was present in `partner.ts`. Investigation confirmed no task ID, commit history, or log entry authorized this edit, which regressed TSK-B1 (doorstep privacy masking), TSK-B2 (`serverNow`), and TSK-B3 (earnings breakdown).
- **Preservation Action:**
  - Preserved the exact uncommitted diff to `docs/engineering/handoffs/uncommitted-partner-0721.patch` (SHA-256: `b24795fd747a5a52c42c8964fcb6af10ca188a583f55c119c1208f86911194f4`).
  - Restored `partner.ts` to clean baseline commit `fc08560a9115454dfdda5b35a9324e36fd91c826`.
- **Foreign Uncommitted Files:** Preserved all unrelated working-tree modifications (`apps/mobile/app/checkout/review.tsx`, `apps/mobile/src/lib/api.ts`, `apps/mobile/src/store/index.ts`, root `package.json`, `scripts/`).

## 2. Patch Review & Verified Defect Fixes
Applied patch `docs/engineering/handoffs/2026-11-19-worker-lifecycle-p0/p0-worker-lifecycle.patch`:
1. **Doorstep Privacy Masking:** Unified `maskBookingForWorker` across `GET /dashboard` (activeJob.booking) and `GET /jobs/:id` — flat/house number, customer phone, and special instructions are hidden until partner status is `ARRIVED`, `IN_PROGRESS`, or `COMPLETED`.
2. **Acceptance vs Cancellation Race:** Atomic compare-and-set on `Booking` requiring status `CONFIRMED` or `PARTNER_ASSIGNED` and matching `assignedPartner.partnerUid`. If booking was cancelled, rolls back assignment claim to CANCELLED and returns 409 `BOOKING_NOT_ACCEPTABLE`.
3. **Status Update Invariant:** Atomic compare-and-set preventing `EN_ROUTE` or `ARRIVED` updates from reviving cancelled bookings (returns 409 `BOOKING_NOT_ACTIVE`).
4. **OTP Enforcement:** `POST /jobs/:id/status` rejects `IN_PROGRESS` and `COMPLETED` with 400 `OTP_REQUIRED` (must use `/verify-otp`). Missing issued OTP returns 409 `OTP_NOT_ISSUED`.
5. **Atomic Attempt Throttling:** `$inc: { attempts: 1 }` bounded by `MAX_OTP_ATTEMPTS: 5` before comparing codes. Parallel wrong guesses cannot bypass the limit.
6. **Concurrent Start Protection:** Atomic compare-and-set transitions booking status exactly once; concurrent winners return 200, concurrent losers return 409 `INVALID_STATE`.
7. **Contract Preservation:** Retained `serverNow` on dashboard and job endpoints, plus `baseTotalPaise` / `extensionsTotalPaise` on earnings.

## 3. Verification Evidence
- **Dedicated Regression Suite (`partner-lifecycle-integrity.test.ts`):** 24/24 PASS (12/24 failed against baseline `0b599a3`).
- **Sync Suite (`admin-marketplace-sync.test.ts`):** 4/4 PASS (late acceptance revival test unpinned from `it.fails` to `it`).
- **Full Backend Suite:** 464/464 PASS across 35 test files on isolated `zoassist_e2e` database.
- **Worker Mobile Suite (`apps/mobile/src/__tests__/partner-*`):** 76/76 PASS across 16 test suites.
- **TypeScript Compilation (`tsc --noEmit`):** 0 errors, exit code 0.
- **Database Isolation:** All backend Vitest suites configure `zoassist_e2e` exclusively; zero access to `zoassist` or `zoassist_test`.


---

# TSK-W3 — Worker job lifecycle after acceptance (19 Nov 2026, Claude Code)

**Scope:** `apps/mobile/app/partner/**`, `src/lib/partner-*.ts`, `src/__tests__/partner-*.tsx` only. No backend, `api.ts`, store or customer-app changes. Nothing staged or committed by me.

## Journey map (before this task)
| Step | Screen / API | State found |
|---|---|---|
| Offers, countdown, accept/reject | `dashboard.tsx`, `offer-countdown.ts`; `GET /partner/dashboard`, `POST /jobs/:id/accept|reject` | Done: server-anchored countdown, 410/409/404 handled, tested. |
| Trip, arrival | `active-job.tsx`; `POST /jobs/:id/status` | Worked on the happy path. 404/409 shown as raw text; no re-sync. |
| Job load | `GET /jobs/:id` | **Defect:** a cancelled booking closes the assignment, so the server answers 403; the screen said "check your connection" and kept every action live. |
| Start/End OTP | `POST /jobs/:id/verify-otp` | Attempts handled; 400/409 status conflicts not re-synced. |
| Extension | `POST /jobs/:id/request-extension` | **Broken:** the panel was never rendered, and the client sent `extensionMinutes` where the server requires `durationMinutes` ∈ {15,30,45,60} (every request would be 400). |
| Completion | — | **Untruthful:** "payout has been recorded and credited", "settled weekly". |
| Session expiry | — | 401 navigated to login without clearing the partner session. |

## Changes
- `src/lib/partner-lifecycle.ts` (new): `classifyJobError` maps each step's real status/code (from `routes/partner.ts`) to SESSION_EXPIRED / JOB_ENDED / STATE_CONFLICT / NETWORK / REJECTED with a re-sync flag; `requestPartnerExtension` sends `durationMinutes` with the partner token and refuses without one; `summarizeExtensions` / `hasPendingExtension` render the server's extension records.
- `app/partner/active-job.tsx`: 403/404 → ended state with actions withdrawn; 401 → `clearPartnerSession` + login; 409/400 conflicts → server message + re-read; network → "may not have been recorded" + re-read; server-reported status applied; every step passes the partner token explicitly (no customer-token fallback); working inline extension panel with pending/approved/declined rows and a block on stacking requests; completion copy no longer promises payment; success card hidden once the server says the job is not this partner's; `Alert` removed (no-op on web).
- `login.tsx`: no `rating ?? 4.9` default. `earnings.tsx`: removed the unbacked "every Monday via NEFT/IMPS" promise. `history.tsx`: no "credited" claim.

## Tests
- `partner-job-lifecycle.test.tsx` 21 tests, `partner-payout-honesty.test.tsx` 3 tests.
- Red/green (scratch worktree at HEAD `a80e278`): lifecycle 14/17 screen tests fail on HEAD, pass now (privacy, wrong-OTP count and duplicate-tap tests pass on both: regression guards); payout honesty 3/3 fail on HEAD.
- Full mobile: 211/211 (32 suites); partner suites 109/109 (19). `tsc --noEmit`: 0 errors in these files; 6 remain in `documents.tsx` / `partner-kyc-documents.test.tsx` (other session).

## Browser (headless Chrome over CDP, Expo web on :8081)
Every request to `localhost:4000` intercepted and answered from labelled fixtures (`Fetch.fulfillRequest`, never continued): no backend or DB touched. Real pointer clicks with hit-test. Phone 390×844 and tablet 820×1180. 9/9 checks pass, 0 page exceptions. Visual inspection found three defects the checks missed (Send-request label overflow; success card beside the ended banner; "Doorstep details visible" with no details), fixed and re-verified. Evidence: scratchpad `worker-browser/` (not committed).

## Coordination incident
- During this task another session edited my owned paths (`documents.tsx`, `profile.tsx`, `partner-kyc.ts`, `partner-kyc-documents.test.tsx`), added `afterEach` unmounting to my test file (kept: hygiene only), and at 19:46:15 committed my uncommitted work together with its KYC work as `243892a`. I did not stage or commit. My fixes after 19:46 (active-job +11/−5, test +10) are uncommitted.

## SHA-256 (first 16 hex, working tree)
- `active-job.tsx` c6c92bc071a24793 · `partner-lifecycle.ts` 3a5ab526386330af · `partner-job-lifecycle.test.tsx` 4d3945fb286c0994 · `partner-payout-honesty.test.tsx` c9cea50dd2fc99c7

## Backend handoffs (Antigravity)
1. `GET /partner/dashboard` fabricates `rating ?? 4.9`, `reviewCount ?? 48`, `completionRate: 98`, `onTimeRate: 99`; the app cannot tell real from default.
2. `partnerApi.requestExtension` in `api.ts` sends `extensionMinutes` (server rejects); unused by the worker app now, should be fixed or removed.
3. `partnerApi.*` falls back to the customer token when no partner token exists (`token || getEffectivePartnerToken() || undefined` → `request()`); the active-job screen now always passes the partner token, other screens still rely on the fallback chain.
4. No payout schedule exists server-side; if one is intended it needs a field the app can display.

---

# TSK-QTE-GEO — Deterministic Service-Area Resolution & Quote Integrity Remediation (19 Nov 2026, Antigravity)

**Scope:**
- `packages/shared/src/utils/geo.ts`
- `apps/backend/src/routes/quotes.ts`
- `apps/backend/src/routes/bookings.ts`
- `apps/backend/src/tests/unit.test.ts`
- `apps/backend/src/tests/security-r3-pass-integrity.test.ts`
- `apps/backend/src/tests/security-r4-quote-binding.test.ts`
- `apps/backend/src/tests/service-area-overlap-resolution.test.ts`
- `docs/engineering/TASK_OWNERSHIP.md`
- `docs/engineering/claude-code-engineering-log.md`

## 1. Approved Business Rules Implemented
1. **Rule A (Explicit Customer Selection Priority):**
   - When `serviceAreaId` is supplied in `POST /v1/quotes` or `POST /v1/bookings`, resolve the exact canonical area matching `cityId`.
   - Validate that the area exists, is active (`isActive: true`, `stateActive !== false`, `regionActive !== false`), is not paused (`!isPaused`), and encloses the customer's coordinates (`isInsideBoundingBox`).
   - If any check fails, return 422 immediately (e.g. `isPaused: true`, `comingSoon: true`, or out of boundary). Never silently fall back to an overlapping or default area.
2. **Rule B (Deterministic Fallback when Area Omitted):**
   - When `serviceAreaId` is omitted, query all active, unpaused service areas containing the point.
   - If 0 matching areas: return 422 with `comingSoon: true`.
   - If 1 matching area: select it.
   - If multiple matching areas: select the area with the smallest bounding box surface area (`computeBoundingBoxArea(box)` = `|neLat - swLat| * |neLng - swLng|`).
   - Break equal-area ties deterministically by alphabetical order of `cityId` (`localeCompare`).
3. **Rule C (Quote & Booking Contract Consistency):**
   - In quote generation (`routes/quotes.ts`), compute quote using canonical `area.cityId`.
   - Embed canonical `serviceAreaId: area.cityId` into HMAC-signed `quoteToken` payload.
   - Return canonical `serviceAreaId: area.cityId` in quote JSON response.
   - In booking creation (`routes/bookings.ts`), validate address using `resolveServiceArea` with the same rules. Verify `quoteToken.serviceAreaId === area.cityId` (HTTP 409 mismatch rejection).
   - Persist canonical `serviceAreaId: area.cityId` to `Booking.create`.

## 2. Test Fixture & Teardown Remediations
1. **Invalid Bounding Box Keys in `security-r3-pass-integrity.test.ts`:**
   - Corrected invalid keys (`minLat` → `swLat`, `minLng` → `swLng`, `maxLat` → `neLat`, `maxLng` → `neLng`).
   - Switched test fixture from shared `"bengaluru"` to isolated `"bengaluru-r3-pass-zone"`.
   - Added proper `afterAll` teardown (`ServiceArea.deleteOne`, `AvailabilitySlot.deleteMany`).
2. **Teardown in `security-r4-quote-binding.test.ts`:**
   - Added cleanup in `afterAll` to delete test service area and slot fixtures, preventing pollution of subsequent test suites.
3. **Coordinate Bounds Validation:**
   - Added `isValidLatLng(point)` to validate `-90 <= lat <= 90` and `-180 <= lng <= 180` (finite numbers).
   - Enforced Zod coordinate bounds in `quoteRequestSchema` and `addressSchema`.

## 3. Verification & Test Evidence
- **Dedicated Overlap Resolution Suite (`service-area-overlap-resolution.test.ts`):** 12/12 PASS.
  - Tests explicit Area A & B selection in overlapping zones.
  - Tests explicit area outside boundary (422 rejection without fallback).
  - Tests paused, inactive, and unknown explicit area rejections.
  - Tests fallback to smallest bounding box and alphabetical tie-break.
  - Tests points outside all serviceable areas.
  - Tests quote response & token canonical ID symmetry.
  - Tests end-to-end quote-to-booking under overlapping boundary conditions.
  - Tests tampered/mismatched booking area rejection (HTTP 409).
  - Tests Greater Noida / Noida boundary overlap resolution.
- **Unit Suite (`packages/shared` / `backend` unit tests):** 36/36 PASS (+11 new unit tests).
- **R3 / R4 Order-Independence Verification:**
  - Order 1: R3 (8/8 PASS) → R4 (9/9 PASS)
  - Order 2: R4 (9/9 PASS) → R3 (8/8 PASS)
  - Zero test order dependency, zero flakiness.
- **Full Backend Suite:** 487/487 PASS across all 36 test files on isolated `zoassist_e2e` database.
- **TypeScript Compilation:**
  - `@zoassist/shared`: 0 errors (`tsc --noEmit` clean).
  - `@zoassist/backend`: 0 errors (`tsc --noEmit` clean).


---

# Handoff to Antigravity — Worker-app ownership reconciliation (19 Nov 2026, Claude Code)

**For:** Chief Orchestrator (Antigravity). **Action requested:** acknowledge the ownership boundary below and record it in `TASK_OWNERSHIP.md` (I do not edit orchestration records).

## Facts
1. Commit `243892a` (19:46:15, "feat(worker-app): advance specialist lifecycle, active job controls, and KYC document flows") contains work from two sessions. Claude Code did not stage or commit it.
   - **Worker lifecycle (Claude Code, TSK-W3):** `app/partner/active-job.tsx`, `app/partner/login.tsx` (rating default), `app/partner/earnings.tsx` (payout notice), `app/partner/history.tsx` (empty-state copy), `src/lib/partner-lifecycle.ts`, `src/__tests__/partner-job-lifecycle.test.tsx`, `src/__tests__/partner-payout-honesty.test.tsx`.
   - **KYC documents (other session):** `app/partner/documents.tsx`, `app/partner/profile.tsx` (+27, documents card), `src/lib/partner-kyc.ts` (+94), `src/__tests__/partner-kyc-documents.test.tsx`.
   - The same commit includes an `afterEach` unmount added to `partner-job-lifecycle.test.tsx` by the other session (test hygiene; kept).
   - HEAD does not typecheck: 6 errors, all in the KYC files (`documents.tsx` ×5, `partner-kyc-documents.test.tsx` ×1).
2. Commit `b21ce04` (19:50:32, TSK-QTE-GEO) includes `docs/engineering/claude-code-engineering-log.md`: my TSK-W3 entry (verbatim, verified) plus a TSK-QTE-GEO section written into this Claude-owned log.
3. Still uncommitted and Claude-owned (verified against the hashes recorded in the TSK-W3 entry, unchanged since 19:47):
   - `apps/mobile/app/partner/active-job.tsx` (+11/−5): success card gated on the job still being assigned; "Doorstep details visible" and "Household Specialized Service" placeholders replaced; Send-request and Return-to-Dashboard button sizing. SHA-256 `c6c92bc071a24793…`
   - `apps/mobile/src/__tests__/partner-job-lifecycle.test.tsx` (+10): regression test for the ended + completed state. SHA-256 `4d3945fb286c0994…`
   - This handoff (this file).

## Requested boundary
- `apps/mobile/app/partner/**`, `apps/mobile/src/lib/partner-*.ts`, `apps/mobile/src/__tests__/partner-*.tsx`, `docs/engineering/claude-code-engineering-log.md`: Claude Code only; no other session edits, stages or commits them.
- The KYC files above stay as committed. If KYC work continues, please name its owner and either transfer those exact paths in the register or route the change through a handoff.
- Please stage only exact paths and inspect `git diff --cached` so Claude-owned files are not swept into other commits.

## Decisions needed before TSK-WORKER-APP-003
1. **Ownership acknowledged** (above).
2. **Performance metrics contract (backend):** `PartnerProfile` defaults `rating: 4.9`, `reviewCount: 48`, `completedBookings: 150` at the schema (`models/Other.ts:32-35`), and `GET /partner/dashboard` adds `rating ?? 4.9`, `reviewCount ?? 48`, `completionRate: 98`, `onTimeRate: 99`. Stored defaults are indistinguishable from real values on the client. The app can only hide unestablished figures if the server sends `null`/absent (or a provenance flag) for them; existing documents would need values recomputed from `Review`/completed bookings. Owner: Antigravity (models, routes, data).

# TSK-WORKER-APP-003 — Worker Dashboard, History & Earnings Auth Integrity (prepared, not started)

**Scope:** `app/partner/dashboard.tsx`, `history.tsx`, `earnings.tsx`, new `src/__tests__/partner-*.tsx`. No `api.ts`, store, backend or KYC changes.

**API calls traced (all accept an explicit `token`, which `request()` uses with no fallback when non-empty):**
| Screen | Call | Endpoint | Today |
|---|---|---|---|
| dashboard | `getDashboard()` | `GET /partner/dashboard` | no token passed → `getEffectivePartnerToken()` → customer token when null |
| dashboard | `setAvailability(next)` | `POST /partner/availability` | same |
| dashboard | `acceptJob(id)` / `rejectJob(id, reason)` | `POST /partner/jobs/:id/accept|reject` | same |
| history | `getJobs({status, limit})` | `GET /partner/jobs` | same (`getJobs(params, token)`) |
| earnings | `getEarnings()` | `GET /partner/earnings` | same |

**Plan:** pass the store's trimmed partner token to every call; fail closed (no request, clear session, partner login) when it is missing or blank; treat 401 the same way where a screen does not already. Rating card: show only a finite server rating; hide the card when the server sends none, never derive a value. Completion/on-time rates stay undisplayed. Tests assert the exact token each request carries (partner set, partner missing with a customer session present, blank token), and absent vs real metrics. Feasible without shared API-client changes. **Limitation until decision 2:** with today's backend defaults the rating still shows 4.9 for partners with no reviews.

# TSK-WORKER-APP-003 — Worker Dashboard, History & Earnings Auth Integrity & Honest Metrics (19 Nov 2026, Claude Code) — DONE

**Assigned by:** Chief Orchestrator (Antigravity). **Depends on:** backend `914b1af` (TSK-BE-PTR-METRICS: `rating: null` defaults, `performance.hasEstablishedRating`, `completionRate`/`onTimeRate` `null`).

## What changed
1. **Explicit partner token on every call** (`dashboard.tsx`, `history.tsx`, `earnings.tsx`). Each screen derives `sessionToken = partnerToken?.trim() || null` from `usePartnerStore` and passes it to `getDashboard(token)`, `setAvailability(next, token)`, `acceptJob(id, token)`, `rejectJob(id, reason, token)`, `getJobs(params, token)` and `getEarnings(token)`. Before this, the screens passed no token, so `api.ts` fell back to `getEffectivePartnerToken()` and AsyncStorage. History even sent the jobs request with no partner token at all (red run below).
2. **Fail closed.** If there is no token, the screen makes no request, and `useRedirectWhen(!sessionToken, "/partner/login")` redirects once navigation is ready. That hook is now keyed on the trimmed token, so a blank token also redirects.
   - A **blank** token is cleared with `clearPartnerSession()`.
   - A **null** token is deliberately not cleared. There is nothing to clear, and the store has no hydration gate: calling `set()` before AsyncStorage rehydrates on a cold start could overwrite a valid persisted session.
   - The dashboard controls (shift switch, offer accept/reject) are also fail-closed. With no token they make no request and close the offer modal.
3. **401 ends the session** on every partner call on these screens: `clearPartnerSession()` + `router.replace("/partner/login")`.
   - Dashboard sync already did this. Availability, accept and reject now do too; before, they showed the 401 as a shift or modal error.
   - History and earnings are new: before, they showed "Session expired"-type errors and stayed on screen.
4. **Honest rating chip** (`describeDashboardRating` in `dashboard.tsx`).
   - It shows a number only when `performance.hasEstablishedRating !== false`, `rating` is a finite number above 0, and `reviewCount` is not 0. The value comes from `formatRating` (never rounded up) with the label `Rating (n)`.
   - When the server has no established rating, the chip shows **"New Specialist" / "No ratings yet"**. A numeric rating with `hasEstablishedRating: false` is also hidden, because the flag wins.
   - Before the first sync the chip shows "—".
   - The login-time `partner.rating` store fallback (which could hold a legacy 4.9) is removed.
   - Completion and on-time rates are still not displayed or derived.
5. `earnings.tsx`: removed the unused `partner` destructure.
6. `history.tsx`: `loadJobs` is keyed on the token only. With `router` in the deps, tests whose `useRouter()` mock returns a new object each render reloaded in a loop, and the first full-suite run hung. Real expo-router routers and zustand actions are stable.

## Outside the listed scope (flagged)
- `src/__tests__/partner-history.test.tsx`: two `toHaveBeenCalledWith` assertions now also require the token argument (`{ status, limit }, "test-partner-token"`). This is the required contract change; nothing else in the file was touched.

## Not committed (other work in my files)
- `dashboard.tsx` in the working tree also contains an uncommitted KYC "Identity Verification Required / KYC Review In Progress" banner (`testID="partner-kyc-banner"`) from the KYC work. I committed only my hunks: the index blob is HEAD + TSK-WORKER-APP-003 without the banner (145 changed lines vs HEAD, 0 KYC lines). The banner stays uncommitted in the working tree, unchanged.
- `active-job.tsx`, `partner-job-lifecycle.test.tsx`, the KYC files, `partner-tracking.*`, `package.json`, `scripts/` and `.zoassist-orchestration/SESSION_REGISTRY.md` were not touched or staged.

## Evidence
- **Red** (new test against HEAD screens, scratch worktree): **14 failed / 4 passed / 18**. The 4 that pass cover behaviour HEAD already had: null token on dashboard and earnings, dashboard-sync 401, no completion/on-time rates.
- **Green** (working tree): `npm --prefix apps/mobile run test -- partner-auth-integrity.test.tsx` → **18/18 passed**.
- **Full partner suite** (working tree): `jest 'partner-.*'` → **21 suites, 145 tests passed**. Baseline before the change: 20 suites, 127 tests.
- **Exact commit content** (HEAD + staged files, scratch worktree): partner suite **20 suites, 135 tests passed**. This excludes the untracked `partner-tracking` suite.
- **Typecheck:** `npm --prefix apps/mobile run typecheck` → **0 errors** (working tree). In the HEAD-based scratch worktree, `tsc` reports errors only in files outside this task: HEAD's known KYC errors (`documents.tsx`, `partner-kyc-documents.test.tsx`) and missing DOM-lib names (`localStorage`, `navigator`) in that environment. There are 0 errors in the 5 files of this task.
- No browser run: the backend `914b1af` dashboard shape was checked by reading `routes/partner.ts:896-951` (`rating: realRating`, `hasEstablishedRating`, `completionRate: null`, `onTimeRate: null`).

## SHA-256
| File | SHA-256 |
|---|---|
| `apps/mobile/app/partner/dashboard.tsx` (committed blob, without KYC banner) | `f46241b9abbff9d8dc8fbd66a6f0db5ab84ac31f9315996f35157528cc40f253` |
| `apps/mobile/app/partner/dashboard.tsx` (working tree, with uncommitted KYC banner) | `5d354b6c0819d990fb7572629ac2008be9b629f31b73e79ccb6172fb59c6727a` |
| `apps/mobile/app/partner/history.tsx` | `3412c8acac74ad2d02f616df4386954b18628284bd70d3aefed715494bdc3090` |
| `apps/mobile/app/partner/earnings.tsx` | `c5dd4963ff0173fd45ffb4538ad1f27a6cf4dbc8e903d4891fb9a5800d924b01` |
| `apps/mobile/src/__tests__/partner-auth-integrity.test.tsx` | `e08e8aa4824b5de7de7f8caeede6acd311420e6302325c51ba8a0962a0973857` |
| `apps/mobile/src/__tests__/partner-history.test.tsx` | `a1b2e5041ce1ba922593e557570151b1647bdbbec2cd897ef247a71a07b88462` |

## Follow-ups (not done; outside scope)
- The fail-closed and 401 logic is now repeated in three screens. A shared `usePartnerSessionToken()` hook in `src/lib/partner-*.ts` would remove the duplication. Other partner screens (`active-job`, `profile`, `documents`, `support`) should get the same treatment.
- `PartnerDashboardData.partner.rating` / `performance.rating` are typed `number` in `api.ts`, but the server now sends `null`, and `hasEstablishedRating` is missing from the type. The `api.ts` owner should widen them.
- A hydration gate in the partner store (`persist.hasHydrated()`) would let screens tell "not loaded yet" from "logged out".

---

# TSK-PAYMENT-WORKER-UX-001: Payment gateway, worker origin, demo worker, UX and configurability (2026-11-21)

**Authority:** Product Owner sprint brief "TSK-PAYMENT-WORKER-UX-001". It explicitly authorises the payment, worker-routing, demo-seed, UX and admin-configuration work across the backend, mobile and admin, including files that the matrix assigns to Antigravity. See `TASK_OWNERSHIP.md` §10. The working tree was clean at the start, so no other writer's uncommitted work was touched.

## Commits
| Commit | Scope |
|---|---|
| `6a41361` | P0: payments require a verified Razorpay capture before any booking is paid |
| `c061377` | P1+P2: worker app on its own origin; demo worker account; next-action worker dashboard |
| `c298f57` | P3 admin + P4: audited platform settings, global search, payout integrity |

## P0: root cause
With the shipped local config (`NODE_ENV=development`, `ZOASSIST_TEST_MODE=true`, no Razorpay keys), four paths waived payment:
- `POST /v1/bookings` created bookings as `CONFIRMED`/`WAIVED`;
- `POST /payments/orders` confirmed the booking and returned `test_order`;
- `POST /payments/verify` confirmed with only a `bookingId`;
- `POST /payments/reconcile` confirmed.

The client also routed `testMode`, and any `CONFIRMED` create response, straight to the confirmation screen. The booking-details "Pay now" flow showed "Payment Successful" even when `/verify` failed.

## P0: what changed
- All waivers are removed. `ZOASSIST_TEST_MODE` now only enables the demo OTP.
- `getPaymentGatewayStatus()` returns explicit 503 codes. It refuses live keys outside production and test keys in production, both at runtime and at boot.
- New public `GET /v1/payments/config`.
- `services/payment-settlement.ts` is the single settlement path for verify, webhook and reconcile. It checks the order↔booking↔customer binding plus amount and currency, uses compare-and-set transitions, never revives a refunded payment, and flags captures for expired bookings for refund.
- Order creation: the server computes the amount, order reuse makes double taps safe, and binding uses a compare-and-set.
- **Bug found and fixed in my own first draft:** writing `providerPaymentId: null` collides on the unique *sparse* index, because sparse indexes still index explicit nulls. Orders now use `$unset`.
- Webhook: deterministic dedupe key; the dedupe claim is released if processing fails; `payment.failed` never regresses `CAPTURED` or `REFUNDED`.
- A FAILED attempt followed by a valid signed retry on the same order now confirms. The R2 test is split: REFUNDED stays terminal.
- Dispatch gate `PAYMENT_NOT_SETTLED` on both auto and admin assign.
- The customer refund route never simulates a refund. Payment status is never reported `CAPTURED` without a gateway record.
- Mobile `lib/checkout-payment.ts` is an awaited flow: success only on a server-verified `CONFIRMED`+`PAID`, the lock is held while the window is open, and retries pay the same booking.

## P1: root cause
`scripts/dev.mjs` served `:8082` as a 302 to `http://<host>:8081<path>`. The backend `/worker` route and the download portal also linked `:8081`.

Fix:
- `scripts/worker-web-proxy.mjs`: a same-origin reverse proxy (HTTP plus the HMR WebSocket) that injects a role marker.
- `lib/app-role.ts` and `WorkerOriginGuard` keep the worker origin on worker routes.
- The backend uses `workerWebLoginUrl()` (`WORKER_WEB_URL`).
- `api.ts` now reads `EXPO_PUBLIC_API_URL` in dot notation. Expo does not inline bracket access.

## P2
- `npm run seed:demo-worker` creates "Meera (Demo)" on `+919000000001`.
- The seed refuses production, non-local `NODE_ENV` and non-loopback MongoDB, and touches only `DEMOW` records.
- Demo data is financially inert: `isTestBooking`, `WAIVED`, no Payment, no payout, no bank account.
- `request-otp` stores the normal challenge with the demo code only for demo phone + `isDemoAccount` + local test mode. `verify-otp` is unchanged.
- Local docs: `docs/engineering/local-demo-accounts.md`.

## P4
- `services/platform-settings.ts`: a closed registry, all-or-nothing validation, version compare-and-set, per-key audit.
- New permissions `settings:read`/`settings:write`, plus the admin Settings page and public `GET /v1/config/public`.
- Consumers: instant-booking switch (server-enforced), payment hold (sweeper), notification copy overrides, home announcement, support contact.
- Admin global search is role-filtered.
- **Found in QA:**
  - bottom-right toasts covered the sticky save bar and swallowed clicks, so toasts moved to the top-right;
  - payout generation paid out the demo worker's waived visits, so it now excludes `isTestBooking` and WAIVED/REFUNDED/FAILED.

## Evidence (`docs/engineering/evidence/payment-worker-ux-2026-11-21/`)
- Red/green: `payment-gateway-integrity.test.ts` fails 22/27 on `df26574` (the 5 passing cover protections that already existed) and passes 28/28 on `6a41361`.
- Payout regression: red in run5 (two demo payouts created), green after the fix.
- Final full suites:
  - backend **725/725** (60 files) on `zoassist_e2e`;
  - mobile **47 suites / 404 tests**;
  - typecheck clean for backend and mobile.
- Browser (headless Chrome over CDP, real pointer input, writes only to `zoassist_e2e`):
  - checkout with a local stub gateway: 16/16;
  - checkout with the gateway unavailable: 4/4;
  - worker origin and demo worker: 19/19;
  - admin settings, search and customer consumption: 18/18.
  - All screenshots were inspected by eye.

## Not verified / open
- **Real Razorpay sandbox checkout: NOT VERIFIED.** No `rzp_test_` keys exist on this machine. The stub gateway proves the ZoAssist client/server integration, not Razorpay itself.
- **`:8082` change takes effect only after restarting `npm run dev`.** The running `dev.mjs` still serves the old redirector. The new proxy was verified on `:8092` against the same Metro.
- Subscriptions and visit-pack purchases still waive payment in test mode (`routes/subscriptions.ts`). Out of this task's booking scope, but the same class of defect.
- An intermittent failure was seen once in about 8 full runs: `partner-lifecycle-integrity.test.ts` "two workers holding offers cannot both accept", where both accepts lost. It passed 5/5 in isolation. The accept route is untouched by this task. Owner: Antigravity.
- Bracket-notation `process.env["EXPO_PUBLIC_*"]` remains in `firebase.ts`, `partner-support.ts`, `support/index.tsx` and `booking/[bookingId].tsx`. Expo does not inline these on native builds.
- The earnings screen says "Paid visits: completed visits with a payout record" even when there are no payouts. The copy needs an owner decision.

## Addendum: P0 follow-up, independent review, final state (2026-11-21, late)

**Additional commits**
| Commit | Scope |
|---|---|
| `8e4ec90` | Visit-pack purchase bound to a single-use, server-priced `PackOrder` |
| `ff94701` | Remediation of the independent-review findings |
| (this commit) | Plans screen crash guard; pack purchase browser E2E |

**The pack defect was Critical.** I found it during the P0 sweep, and the independent reviewer reported it independently as finding #1. `/packs/purchase` accepted any valid signature, with no binding to the pack, price or customer and no replay protection, and it waived payment entirely in test mode.

**Independent review** (adversarial subagent, `df26574..c298f57`): 1 Critical, 1 High, 5 Medium, 3 Low. All are fixed in `8e4ec90` and `ff94701`, with 8 new regression tests:
- **#2:** subscriptions are never ACTIVE or WAIVED without payment.
- **#3:** the sweeper uses a compare-and-set on `PENDING_PAYMENT`.
- **#4:** a repeated capture is a no-op.
- **#5:** test keys fail closed when `NODE_ENV` is unset.
- **#6:** partial settings writes are audited, and versions are required.
- **#7:** refunds are never simulated outside local dev.
- **#8:** the proxy validates Host and script-escapes the injected JSON.
- **#9:** no "pay again" after a gateway success, and no inferring cancellation from numeric SDK codes.
- **#10:** the stub URL is local-dev only.

The reviewer could not break: order binding, idempotency and races, key gating, the demo OTP gate, seed safety, settings validation and RBAC, search escaping and role filtering, `admin.js` escaping, the payout filter, and the dispatch payment gate.

**Pack browser E2E** (stub gateway, `zoassist_e2e`): 8/8.
- The gateway order uses the server price (₹499 = 49900 paise).
- Closing the window activates nothing and says "You haven't been charged".
- A verified payment activates exactly one pass, and success is shown only after the server returns it ACTIVE.

It also exposed a pre-existing crash: the plans screen died on a specialist without a `name`. Now guarded.

**Final suites**
- Backend 729/735. The 6 failures are `marketplace-synchronization` Workflow 1. They fail **identically on `df26574`**, the baseline before this task, when run after about 22:00 IST. That makes them time-of-day dependent and pre-existing, probably the default worker shift versus the clock. Owner: Antigravity.
- Mobile 47 suites / 405 tests.

**Open items (revised)**
- **Real Razorpay sandbox checkout: NOT VERIFIED.** It needs `rzp_test_` keys (see `payments-sandbox-setup.md`).
- **`:8082` is still the old redirector until `npm run dev` is restarted.**
- **Subscription plans have no online payment flow at all.** They are created PENDING and the app now says "requested". Building plan checkout is a product decision.
- Intermittent concurrent-accept failure in `partner-lifecycle-integrity` (owner: Antigravity).
- Bracket `EXPO_PUBLIC_*` access in `firebase.ts`, `partner-support.ts` and two screens.
- Plans page has a document-level horizontal overflow at 390px.
- Earnings copy "Paid visits … with a payout record" needs an owner decision.
- R3 test fixtures accumulate duplicate "Monthly Daily Cleaning" plans in `zoassist_e2e`.
