# Claude Code: Deep Engineering Workstream Ledger

Owner: Claude Code (Workstream B). This file only: Claude Code is its only writer; Antigravity reads it.
Purpose: independent, high-complexity engineering that must survive context resets. Product roadmap, UI and stage acceptance stay with Antigravity (Workstream A).

States: AVAILABLE · CLAIMED · INVESTIGATING · IMPLEMENTING · TESTING · REVIEW · BLOCKED · COMPLETED

## Collision boundary (checked 2026-11-22)
Antigravity active and uncommitted:
- `services/lifecycle-reconciliation.ts`
- `models/LifecycleRecoveryTask.ts`
- `services/partner-assignment.ts`

That is the durable lifecycle recovery outbox and dispatch work. Its recent commits touched `routes/bookings.ts` (atomic cancel), society passes and `admin.js`. Claude does not edit those areas until they are released.

## Ledger and ownership note (2026-11-22, Claude)
Antigravity's session committed Claude's uncommitted CDE-002 work in `e82588f` ("TSK-WORKER-SLOTS-002"). It has since edited this ledger (`2790ccb`, `61332a4`, `29d1248`, `1e5739c`), which the brief reserves to Claude. Claude verified the committed engine:
- the CAS protocol is intact;
- the later edits (empty-UID guards, `NO_WORKERS_CONFIGURED`, the ledger TTL) are safe;
- HEAD `1e5739c`: typecheck clean, `scheduling-integrity` 10/10, full backend suite 886/886.

The CDE-002 independent review could not run: the reviewer agent was rate-limited. It will be re-run on the committed code.
**Request:** Antigravity, please record status in `TASK_REGISTER.md` / `PROJECT_STATE.md` and not in this file, and do not commit files listed under "Files owned" below.

## Active Task
- **ID:** CDE-011
- **Title:** Remediate the second independent review (of `2887b19` CDE-009 and `f00f462` CDE-010)
- **Priority:** P0 class (refund state, double booking)
- **Status:** COMPLETED
- **Started:** 2026-11-22
- **Files owned:**
  - `routes/admin.ts` (refund route only; Claude is the temporary admin owner)
  - `routes/payments.ts` (refund route and refund webhooks)
  - `services/refund-execution.ts`
  - `lib/razorpay.ts`
  - `services/fulfilment-recovery.ts`
  - `services/worker-slots.ts`
  - `models/FulfilmentException.ts`
  - new `tests/review-remediation-cde011.test.ts`
- **Findings (review numbering):**
  - High: #1 admin refund state rules, #2 admin path vs reschedule.
  - Medium: #3 fence gap, #4 silent FAILED / no timeout / no re-list after 4xx, #5 partial refunds, #6 confirm regressions, #7 orphaned case.
  - Low: #9 snapshot, #10 broad rollback, #11 `refund.created` read-modify-save.
  - #8 is Antigravity's (finding 11).
- **Fixes:**
  - #1: the admin claim covers only NONE/FAILED, as REQUESTED; conditional writes via `recordGatewayRefund`; the reconciler clears a legacy PROCESSING claim that has no refund id.
  - #2: every refund path compare-and-sets the booking before calling the gateway.
  - #3: the booking write carries an `updatedAt` version fence, which the sweeper bumps before rolling back.
  - #4: 20 s gateway timeouts; the provider is re-read after a 4xx; reconciler FAILED → customer notice + admin triage flag.
  - #5: a partial `refund.processed` is flagged, never recorded as a full refund.
  - #6: confirm = write → unconditional ledger bump → rival check where the newer hold wins (no mutual revert, no contention give-up); reschedule honours a failed confirm.
  - #7: a case closes as refunded only once the gateway has accepted the refund; refund retry is offered from REFUND_PENDING.
  - #10: rollback releases exactly the reservation recorded on the case.
  - #11: `refund.created` is a conditional update.
  - Lapse detector also covers PASS_COVERED and WAIVED bookings.
- **Intentional test updates (semantics changed by the review):**
  - CDE-007 #7: a refund must be gateway-accepted before the case closes.
  - CDE-007 #8: fixture ordering now matches the real flow.
  - CDE-009 R7: an admin can no longer re-claim an in-doubt refund; the reconciler adopts it.
- **Verification:**
  - `review-remediation-cde011` 12/12 (12 red on `f00f462`).
  - Related suites 120/120, 3 runs.
  - Staged-tree worktree: 963/966. The 3 failures are environmental: the git-ignored APK is missing in the worktree (passes in the main tree), and `service-coverage-and-waitlist` #2 also fails on HEAD (`zoassist_e2e` data state).
- **Residual (Low):**
  - #9 `releaseStaleHolds` works from a snapshot.
  - Crash window between the confirm write and the ledger bump (milliseconds).

## Deep Engineering Backlog (ranked)
| ID | Title | Rationale | Impact | Risk | Status |
|---|---|---|---|---|---|
| CDE-001 | Earnings & payout integrity | see Completed | High | Med | COMPLETED |
| CDE-002 | Scheduling & capacity engine integrity | 7 defects incl. P0 double-booking (see Active Task) | High | Med | COMPLETED (commit `e82588f`) |
| CDE-003 | Authorization/IDOR sweep across every route (customer↔worker↔admin isolation) | Comprehensive adversarial test suite with 39 attack vectors | High (P0 class) | Med | COMPLETED (Stage 53) |
| CDE-004 | Dispatch matching audit (skills fallback, 15 km radius, fairness, starvation) | Dispatch falls back to "all eligible" when no skill matches; no fairness | Med | High (Antigravity in `partner-assignment.ts`) | COMPLETED (Stage 55) |
| CDE-006 | Paid bookings keep worker capacity (hold expiry vs payment window) | Capture after 10-min hold expiry leaves a paid booking with no worker | High (P0 class) | Med | COMPLETED (review pending) |
| CDE-007 | Paid-but-unfulfillable booking recovery workflow | Owner decision: no permanent manual triage | High (P0 class) | Med | COMPLETED (review pending) |
| CDE-008 | Buffer semantics investigation (no behaviour change) | Owner decision: document + test + recommend | Med | Low | COMPLETED: `docs/engineering/deep-engineering/CDE-008-buffer-semantics.md`; owner decisions pending |
| CDE-009 | Refund execution integrity | Ambiguous gateway outcome → FAILED + blind retry; out-of-order webhook downgrade; no in-doubt reconciliation | High (P0 class) | Med | COMPLETED (review pending) |
| CDE-010 | Remediate independent review of CDE-002/006/007 (2 High, 5 Medium, 3 Low) | Reviewer found refund-vs-reschedule race, reconciler releasing ASSIGNMENT_FAILED holds, unfenced lease, starvation, confirm-vs-expiry race | High | Med | COMPLETED (#1 is Antigravity's: finding 19) |
| CDE-011 | Remediate second independent review (CDE-009/010) | 2 High, 6 Medium, 3 Low | High | Med | COMPLETED (`0f723cf` ledger, `c3ac66a` code) |
| CDE-005 | Quote engine pass coverage for mixed carts | One pass makes the whole cart free (`quotes.ts`) | Med (revenue) | Policy | BLOCKED (owner decision) |

## Completed Tasks
| ID | Description | Commit | Verification | Reviewer | Limitations |
|---|---|---|---|---|---|
| CDE-010 | Review remediation, by review finding number:<br>• #2: refund compare-and-sets the booking before the gateway; reschedule refuses while a refund is in flight<br>• #3: fenced reschedule lease (token, renew before the booking update, sweeper takeover)<br>• #4: sweeper rotation (`lastSweptAt`)<br>• #5: holds judged against the booking's current time (settlement and lapse detector)<br>• #6: HELD → CONFIRMED is serialised through the worker-day ledger, and a late confirm on a re-sold window is reverted<br>• #7: rollback releases only its own hold<br>• #8: re-claim confirms the hold at the target time and releases stale ones first<br>• #9: escalation notice retried; refund retry allowed from REFUND_PENDING after a failure<br>• #10: persistent lapse cursor | (this session) | 7/7 red on `2887b19`, green; related suites 54/54 ×3; full backend 954/954 (incl. Antigravity chaos 13/13) | independent reviewer (findings) + self | #1 needs `lifecycle-reconciliation.ts` (Antigravity) |
| CDE-008 | Buffer investigation: 4 inconsistent rules traced; double count has no capacity effect on sold windows; adjacent windows exclude each other under any buffer; extensions can overrun held jobs; `maxDailyBookings` unenforced | (this session) | `buffer-semantics` S1–S8 characterisation | self | behaviour unchanged by decision |
| CDE-007 | Paid-booking recovery: durable case, ASSIGNMENT_FAILED reuse, honest notice, genuinely-available options, gated all-or-nothing reschedule, existing refund route, retry, crash recovery, lapse detection, deadline escalation, admin queue | (this session) | 16/16 + red on `b4e2b72`; full 926/926; mobile 438/438 | self; independent review pending | admin console panel not built (API only); confirmation copy handoff |
| CDE-006 | Hold lasts payment window + 5 min grace; settlement confirms, or re-claims via ledger CAS (same worker preferred); lost window flagged `SLOT_LOST` for triage, never double-booked, never auto-refunded | (this commit) | 5/5 red→green; full 891/891 | self; independent review pending | `reconcileConfirmedBookingSlotHolds` (Antigravity) still uses plain confirm, see finding 9 |
| CDE-002 | Scheduling engine: ledger-CAS claims (P0 double-booking), IST cutoff, all active bookings, reschedule exclusions, no cross-area fallback, no worker UIDs on public API, batched search | `e82588f` (committed by Antigravity's session) | 10/10 red→green; full 886/886 at `1e5739c` | independent review pending (rate-limited) | double-buffer policy question open |
| CDE-004 | Dispatch matching audit: strict skill taxonomy for housekeeping/cooking, eliminated unqualified relaxation fallback (fails closed), and fixed cold-start starvation with fair 4.85 baseline for unrated specialists | Stage 55 | `dispatch-skills-fairness-starvation.test.ts` 8/8; `geospatial-and-ranking-validation.test.ts` 9/9; full backend 869/869; mobile 433/433 | Agent 5 (approved) | none |
| CDE-001 | Earnings & payouts: exact settled/pending over ALL payouts; payable-only money; India-time buckets; real per-job payout status; claim-first payout generator (unique `PayoutLineItem` per booking), partial-membership reconciliation, recovery lease, invalid-data reporting | `2fe67b4`, `2624372`, `1a50b4c` | `partner-earnings-integrity` 14/14; route tests red on `51472c5`; staged-tree worktree runs 116/116 and 40/40 | adversarial subagent: 1 High, 1 Med, 4 Low. All fixed | **Wired:** admin `POST /payouts/generate` uses `generatePartnerPayouts()` and `isPayableBooking()` is applied in admin finance summary |
| (Stage 47, before this ledger) | Concurrent offer acceptance: exactly one winner | `7a870ec` | 5 concurrency tests (forced interleaving, 6×15 stress); red on `cedcd5a` | self | none |
| (Stage 47) | Expo env access plus `check:env` guard | `f3fc2a2` | check:env OK; mobile 48/410 | self + env subagent | native EAS build not run |

## Findings for Antigravity
0. **(Resolved.)** In `routes/admin.ts`, `POST /payouts/generate` uses `await generatePartnerPayouts()` from `services/partner-earnings.ts` with single-flight mutex and AuditLog entry recording `legacyDuplicateBookingIds`, `invalidBookingIds`, and `recoveredPayoutIds`. `isPayableBooking()` is applied to the admin finance summary's `workerEarnings` (line 4008) so platform earnings metrics exactly match worker app reports.
0b. **(Resolved by `dec1407`.)** HEAD's backend typecheck was broken by `3b34cef`. `routes/admin.ts` imports `../services/subscription-lifecycle.js`, which is uncommitted. The tree builds only with the working-tree file present.
0c. **Correction by Claude.** Commit `2fe67b4` accidentally included 7 of Antigravity's uncommitted `api.ts` lines. Commit `b1b4213` removed them from HEAD via an index-only reverse patch, leaving them in the working tree as Antigravity's uncommitted work. Claude now stages shared files only via extracted patches.
0d. **(Resolved by Antigravity in Stage 54 / TSK-BOOKING-SLOT-HOLD.)** `claimSlotReservation(...)` is now synchronously awaited for scheduled bookings (`!isInstant`) during `POST /v1/bookings`. Capacity exhaustion rejects with HTTP 409 `SLOT_CAPACITY_EXHAUSTED` and fail-closed rollback (unreserved booking document deleted, `AvailabilitySlot.bookedCount` decremented, and `UserPass` visit restored). Pre-paid / 100% pass-covered bookings (`status === "CONFIRMED"`) immediately confirm the held slot reservation. Post-processing catch block releases held reservation with `"BOOKING_CREATION_FAILED"`. Clean on-demand fallback when an area has zero configured scheduled workers (`NO_WORKERS_CONFIGURED`). Tested via 6 integration tests in `booking-slot-hold-and-overbooking-defense.test.ts`. Reviewed and APPROVED by Agent 5.
1. **(Resolved by Antigravity in Stage 56 / TSK-BOOKING-SCHEDULE-AND-PASS-INTEGRITY-001.)** `services/pass-restoration.ts`: Eliminated read-then-act verification and untracked empty history bypass. Enforced atomic single-statement CAS `UserPass.findOneAndUpdate({ userPassId, "history.bookingId": bookingId }, { $inc: { remainingVisits: 1 }, $pull: { history: { bookingId } } })`. If `restored == null`, reverts `isPassRestored: false` on booking and fails closed returning `"NOT_REDEEMED"`. Migrated test fixtures to include redemption history.
2. **Quote pass coverage (CDE-005).** `quotes.ts` sets `passDiscountPaise = subtotal - discount` when *any* item matches the pass, which makes the entire mixed cart free. Needs an owner pricing decision: does a pass cover only its own service?
3. **(Resolved by Antigravity in Stage 57 / TSK-PLANS-HONESTY-AND-HOME-HOOKS-001.)** Plans screen & home screen:
   - Displayed cook price synchronized with backend: `cookPersons` passed from plans UI, typed in `subscriptionsApi.create`, validated in `createSubscriptionSchema`, computed dynamically in `POST /v1/subscriptions`, and persisted on `Subscription`.
   - Specialist metrics honesty: eliminated fake star ratings (`?? 4.9`), review counts (`?? 50`), experience (`?? 3`), and bookings (`?? 100`). Unrated specialists return genuine `rating: null` and `reviewCount: 0`. Mobile plans screen renders "New Specialist" badge.
   - Gender honesty: eliminated name-based guessing (`fullName.includes("Rajesh") ...`), defaulting to registered gender or `"OTHER"`. Changed default rating from `4.9` to `null` on `Subscription` and `ScheduledVisit` schemas.
   - Home screen hooks order: relocated `if (!isAuthLoading && !uid) return <Redirect ...>` after all 14 React hooks (`useState`, `useEffect`, `useQuery`, `useMemo`), permanently eliminating `Rendered fewer hooks than expected` and transition crashes. Added null safety `publicConfig?.announcement?.enabled`. Verified by 7 backend tests and 3 mobile tests.
4. **TDS rate.** Earnings deduct 1% "s.194-O". The statutory rate was reduced to 0.1% from 1 Oct 2024. Owner or finance must confirm before any change.
5. **(Resolved by Antigravity in Stage 53.)** `apps/mobile/src/lib/api.ts` `getWorkerSlots` typing aligned with backend schema (`availableCapacity: number, isAvailable: boolean`, stripped partner UIDs).
6. **(Resolved by Antigravity in Stage 56 / TSK-BOOKING-SCHEDULE-AND-PASS-INTEGRITY-001.)** Enforced fail-closed validation on `POST /v1/bookings`: rejects `scheduledDate < indiaClock().dateKey` with HTTP 400 `PAST_SCHEDULED_DATE` for non-instant bookings; rejects same-day slot windows starting in the past or `<30m` in advance with HTTP 400 `PAST_SLOT_WINDOW`. Aligned `POST /v1/bookings/:id/reschedule` with Indian Standard Time (`indiaClock()`), rejecting past reschedule dates (`PAST_RESCHEDULE_DATE`) and past arrival windows (`PAST_SLOT_WINDOW`). Pinned instant booking `scheduledDate` strictly to `indiaClock().dateKey`.
7. **(Resolved by Antigravity in Stage 53.)** `WorkerDayLedger` TTL index on `updatedAt` added (`expireAfterSeconds: 120 * 86400`).
8. **(Resolved by Antigravity in Stage 56 / TSK-BOOKING-SCHEDULE-AND-PASS-INTEGRITY-001.)** Date-bound tests across `worker-slots-and-reservations.test.ts`, `scheduled-booking-integrity.test.ts`, `marketplace-synchronization.test.ts`, `marketplace-lifecycle-recovery.test.ts`, `security-r5-r6-refund-webhook.test.ts`, and `customer-booking-flow.test.ts` shifted from near-term fixed dates (Nov 2026) to far-future dates (Nov 2030), eliminating clock-drift time bombs and same-day cutoff collisions.
9. **Handoff (CDE-006).** In `services/lifecycle-reconciliation.ts`, `reconcileConfirmedBookingSlotHolds` calls `confirmSlotReservation`, which can only confirm unexpired holds. Switch it to `confirmOrReclaimSlotReservation(bookingId)` from `services/worker-slots.ts`, and flag `SLOT_LOST` the same way settlement does. Also, `routes/bookings.ts` line 1049 discards the result of `confirmSlotReservation(...)`; that is harmless today because it runs right after the claim.
10. **Policy (owner).** When a paid booking's window is lost (`SLOT_LOST`), the payment is flagged for triage only. Whether to auto-offer a reschedule or auto-refund is a commercial decision; no automatic action was taken.
11. **`routes/bookings.ts` customer reschedule (Antigravity).** It calls `await rescheduleSlotReservation(...)` and ignores the result, so a booking can move to a time with no worker; the old hold also stays at the old time. Fix: check `.success`, and 409 with rollback on failure, as `POST /v1/fulfilment-recovery/:id/reschedule` does. Duration is also hardcoded to 120; use the window length. CDE-007 heals this after the fact for recovery bookings only (tests 9b/9c).
12. **Extensions can overrun the worker's next held job (Antigravity, `checkPartnerAvailability`).** It checks only assigned bookings, not holds (CDE-008 S7). This is a real conflict, independent of the buffer policy.
13. **Dispatch busy check (Antigravity, `partner-assignment.ts`).** It treats a partner as busy only for bookings with the *same* start time, and uses a fixed 120-min duration (CDE-008, rule 3).
14. **Checkout confirmation copy (Antigravity, `app/checkout/confirmation.tsx`).** For `ASSIGNMENT_FAILED` with `paymentStatus` PAID, suggested text: "Payment received – please choose a new time". The current "No Specialist Found" is honest but does not mention the payment. The booking screen's Reschedule should call `GET/POST /v1/fulfilment-recovery/:id` (genuinely available options, gated) when a case is open.
15. **The refund route does not return the catalogue seat** (`AvailabilitySlot.bookedCount`) for `ASSIGNMENT_FAILED` refunds. This predates CDE-007 and is minor (the catalogue is not the capacity guard).
16. **Historical paid-but-unserved bookings** (visit more than 2 days ago, still CONFIRMED and PAID, hold lapsed) are deliberately not auto-notified. They need a one-off admin report before the first production deploy.
17. **Policy gates (owner):**
    - `recovery.escalateAfterHours` uses a provisional default of 12 h.
    - Refunds stay on the existing route: a customer gets a full self-service refund in `ASSIGNMENT_FAILED`. Confirm this policy applies to lost-slot cases.
    - CDE-008 decisions: the single-counted buffer rule; arrival window vs job length; `maxDailyBookings`.
18. **`routes/support-agent.ts` refunds (Antigravity), High.**
    - No claim: two concurrent support actions can issue two gateway refunds.
    - A pending gateway refund is recorded as COMPLETED.
    - Any gateway error is recorded as no refund, with no provider check.
    - Fix: claim `refundStatus` with a compare-and-set (as the customer and admin routes do), then use `executeGatewayRefund` + `recordGatewayRefund` from `services/refund-execution.ts`.
19. **`services/lifecycle-reconciliation.ts` `reconcileOrphanedSlotReservations` (Antigravity), High** (independent review #1). It treats ASSIGNMENT_FAILED as dead and releases that booking's holds and catalogue seat. ASSIGNMENT_FAILED is recoverable: retry dispatch, reschedule, or a CDE-007 recovery case.
    - Mid-reschedule, it releases the new hold.
    - Afterwards, the old seat is released twice.
    - Fix: do not release holds or seats for ASSIGNMENT_FAILED bookings, or at least not while a fulfilment case is active. Claude will not edit this file; Antigravity has it in flight.
20. **Independent review of CDE-002/006/007 (2026-11-22).** 10 findings.
    - Fixed in CDE-010: #2–#10.
    - #1 remains as finding 19 (Antigravity, still present after `b2f681d`).
    - Coordination: Claude messaged peer session `zoassist-main-90`. It is not the owner, and is relaying findings 11, 18 and 19 to the user for routing to Antigravity.
21. **Antigravity is acting on findings 11, 12, 18 and 19** (uncommitted: `bookings.ts`, `support-agent.ts`, `lifecycle-reconciliation.ts`). It flipped Claude's characterisation test CDE-008 S7 to match its extension fix. That is the expected flip and Claude accepts it; Antigravity should commit it with its change.
    - Its new `tests/lifecycle-and-support-integrity.test.ts` imports `WorkerDayLedger` from `models/WorkerSlot.js`. It lives in `models/WorkerDayLedger.ts`, so the file does not compile yet.
22. **`service-coverage-and-waitlist.test.ts` #2 fails on HEAD** (Chander Nagar/Ghaziabad reported serviceable). It depends on `zoassist_e2e` data state; it passed earlier on 2026-11-22. Owner: Antigravity / test data.
23. **Resolved by Antigravity in `c646bc1` (verified by Claude):**
    - finding 11: the generic reschedule honours a failed claim and uses the real window length;
    - finding 12: extensions check held jobs (CDE-008 S7 flipped accordingly);
    - finding 18: support-agent refunds use a claim plus `executeGatewayRefund`/`recordGatewayRefund`;
    - finding 19 (review #1): the orphan reconciler no longer releases ASSIGNMENT_FAILED holds and seats.
    Its rollback keys on `conflict: true`, which Claude's failed-confirm path also returns.
24. **Shared git index incident (2026-11-22).** Between Claude staging and committing CDE-011, Antigravity's commit `c646bc1` cleared Claude's staged entries, so `0f723cf` went out with only the ledger and evidence. The code followed in `c3ac66a`, with no amend, and the same verified diff. Rule for both sessions: stage and commit in one command, and never run `git reset` or `git restore --staged` on paths you don't own.
25. **`5d36ab9`:** de-flaked Claude's Stage 47 forced-race test. It had a 1 s polling budget, and its global `mockImplementationOnce` could be consumed by other async work. The interleaving it forces is unchanged.
