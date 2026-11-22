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
- **ID:** CDE-006
- **Title:** Paid bookings must keep their worker capacity (hold expiry vs payment window)
- **Priority:** P0 class (money captured with no capacity behind it)
- **Status:** COMPLETED (independent review pending: the reviewer agent is rate-limited until about 07:40 IST)
- **Started:** 2026-11-22
- **Files owned:**
  - `apps/backend/src/services/worker-slots.ts`
  - `apps/backend/src/services/payment-settlement.ts` (settlement call site only)
  - new tests `tests/paid-slot-hold-integrity.test.ts`
- **Defects:**
  1. The worker hold is hardcoded at 10 min, but an unpaid booking stays payable for the admin-configured `checkout.paymentHoldMinutes` (5–30). With 30, the worker is re-sellable from minute 10 to minute 30 while the first customer can still pay.
  2. A capture after hold expiry calls `confirmSlotReservation`, which refuses expired holds. Its `{success:false}` is discarded, so the booking becomes CONFIRMED and PAID with no worker reserved; the window may already be sold to someone else. The `reconcileConfirmedBookingSlotHolds` job cannot recover it, because it only confirms unexpired holds.
- **Design:**
  - Default hold = payment hold + 5 min grace (the sweep releases abandoned holds).
  - At settlement, `confirmOrReclaimSlotReservation`: confirm, else re-claim the same window through the ledger CAS (same worker preferred). If no worker is free, keep the money and the booking (no auto-refund: that is policy) and flag the payment for admin triage with an explicit SLOT_LOST note.
- **Acceptance:** red→green tests for the hold length, re-claim after expiry, lost window → no double booking plus triage flag, and no reservation invented for bookings that never had one.
- **Verification:**
  - `paid-slot-hold-integrity` 5/5, stable across 3 runs; red on `1e5739c`: 3 failed / 2 passed (the 2 are guard rails).
  - `scheduling-integrity` 10/10.
  - Full backend suite: 891/891; typecheck clean.
  - Triage visibility: the note contains "requires admin triage", so the admin payments view shows the "Needs triage" badge (`admin.js` around line 776).

## Deep Engineering Backlog (ranked)
| ID | Title | Rationale | Impact | Risk | Status |
|---|---|---|---|---|---|
| CDE-001 | Earnings & payout integrity | see Completed | High | Med | COMPLETED |
| CDE-002 | Scheduling & capacity engine integrity | 7 defects incl. P0 double-booking (see Active Task) | High | Med | COMPLETED (commit `e82588f`) |
| CDE-003 | Authorization/IDOR sweep across every route (customer↔worker↔admin isolation) | Comprehensive adversarial test suite with 39 attack vectors | High (P0 class) | Med | COMPLETED (Stage 53) |
| CDE-004 | Dispatch matching audit (skills fallback, 15 km radius, fairness, starvation) | Dispatch falls back to "all eligible" when no skill matches; no fairness | Med | High (Antigravity in `partner-assignment.ts`) | COMPLETED (Stage 55) |
| CDE-006 | Paid bookings keep worker capacity (hold expiry vs payment window) | Capture after 10-min hold expiry leaves a paid booking with no worker | High (P0 class) | Med | COMPLETED (review pending) |
| CDE-005 | Quote engine pass coverage for mixed carts | One pass makes the whole cart free (`quotes.ts`) | Med (revenue) | Policy | BLOCKED (owner decision) |

## Completed Tasks
| ID | Description | Commit | Verification | Reviewer | Limitations |
|---|---|---|---|---|---|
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
