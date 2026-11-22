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
- **ID:** CDE-007
- **Title:** Paid-but-unfulfillable booking recovery (owner decision 2026-11-22: automated customer recovery, no permanent manual triage)
- **Priority:** P0 class (customer money held with no service)
- **Status:** COMPLETED (independent review pending: reviewer rate-limited)
- **Started:** 2026-11-22
- **Files owned (new):**
  - `models/FulfilmentException.ts`
  - `services/fulfilment-recovery.ts`
  - `routes/fulfilment-recovery.ts`
  - `tests/fulfilment-recovery.test.ts`
- **Files owned (existing, mine):**
  - `services/payment-settlement.ts`
  - `services/worker-slots.ts`
  - `services/platform-settings.ts` (one new setting)
- **Shared one-line integration points (cross-ownership, owner-directed, documented here):**
  - `app.ts`: mount `/v1/fulfilment-recovery`.
  - `index.ts`: start the recovery sweeper next to `startAssignmentSweeper()`.
- **Design:**
  - Reuse the existing "cannot fulfil" lifecycle state, `ASSIGNMENT_FAILED`, rather than adding a new booking state. In that state:
    - the customer app already offers Retry, Reschedule and Refund;
    - the approved refund route already allows a customer full refund (existing policy, unchanged);
    - dispatch treats it as dispatchable.
  - A durable `FulfilmentException` record is the recovery case: at most one active per booking (unique partial index).
  - Flow:
    1. Settlement: confirm or re-claim the original window (CDE-006).
    2. If the window is lost: open the case, compare-and-set the booking CONFIRMED → ASSIGNMENT_FAILED, and notify the customer honestly with the genuinely available options. Never silently move the booking.
    3. The customer chooses: a gated reschedule (catalog slot plus worker ledger claim, all-or-nothing, with a durable intent record for crash rollback), the existing refund, or the existing retry-dispatch.
    4. The sweeper resolves cases from booking truth (FULFILLED / RESCHEDULED / REFUNDED / CANCELLED), recovers interrupted reschedules, detects paid bookings whose hold silently lapsed (covers finding 9 without touching `lifecycle-reconciliation.ts`), and escalates after a deadline.
- **Policy gates (no invented policy):**
  - Refund eligibility, amount and timing follow the existing refund route unchanged.
  - No auto-refund on timeout.
  - The escalation deadline (`recovery.escalateAfterHours`, provisional default 12 h, capped at the original window start) is an owner-confirmable setting. Escalation only alerts admin and re-notifies the customer.
- **Coordination:** Antigravity committed its recovery-outbox work in `40eb8c2`, which touched none of Claude's files. Finding 9 is still open: `reconcileConfirmedBookingSlotHolds` uses plain confirm. CDE-007's lapse detector covers the gap independently, and the two do not conflict.
- **Verification:**
  - `fulfilment-recovery` 16/16, stable across 3 runs.
  - Red on `b4e2b72`: settlement left the booking `CONFIRMED` with no worker.
  - Two self-review bugs fixed red→green:
    - 9b: re-claim targeted the old window;
    - 9c: a stale hold at the old time was kept.
  - Mobile `checkout-payment-flow`: 2 red on HEAD's client, green after.
  - Full backend suite 926/926; mobile 438/438; typecheck clean.
- **Deploy guard:** the lapse detector only scans visits from 2 days ago onward, so the first sweep after deploy cannot mass-notify customers about historical bookings.
- **Runtime note:** the dev server on :4000 (DB `zoassist`) restarted at 12:33 and runs the working tree. A read-only check found 0 recovery cases opened there.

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
| CDE-005 | Quote engine pass coverage for mixed carts | One pass makes the whole cart free (`quotes.ts`) | Med (revenue) | Policy | BLOCKED (owner decision) |

## Completed Tasks
| ID | Description | Commit | Verification | Reviewer | Limitations |
|---|---|---|---|---|---|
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
