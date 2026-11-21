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

## Active Task
- **ID:** CDE-002
- **Title:** Scheduling & capacity engine integrity
- **Priority:** P1 (one defect is P0 class: double-booking)
- **Status:** REVIEW
- **Started:** 2026-11-22
- **Files owned:**
  - `apps/backend/src/services/worker-slots.ts`
  - `apps/backend/src/routes/availability.ts`
  - new model `models/WorkerDayLedger.ts`
  - new tests `tests/scheduling-integrity.test.ts`
  - Public function signatures used by `bookings.ts` and `lifecycle-reconciliation.ts` stay compatible; only optional parameters were added.
- **Defects found and fixed (each red on `1a50b4c`, green after):**
  1. **P0, double-booking.** The claim guard inserted a hold, then looked for an *earlier* conflicting hold by the client-side `createdAt`/`_id`. When an insert landed after a competitor's check, both claims won. Ordinary single-process concurrency triggers this (stress test: overlapping 14:00 and 15:15 holds), and instance clock skew makes it trivial. **Fix:** optimistic concurrency on a per-worker-day ledger, `WorkerDayLedger {_id: partnerUid|date, seq}`. Each claim reads `seq`, re-checks availability, inserts its HELD hold, then commits with a compare-and-set `updateOne({_id, seq}, {$inc: {seq: 1}})`. A loser withdraws its hold and re-verifies. The result is independent of any process clock.
  2. **IST cutoff.** The same-day cutoff used the SERVER's local clock, so a UTC host offered already-passed IST slots. Now uses `indiaClock()` (UTC+5:30).
  3. **All active bookings.** The active-booking conflict check used `findOne`, so only one of a worker's bookings that day was checked. Now checks all of them, using each booking's own `scheduledWindowEnd`. That end includes approved extensions; the old code assumed a fixed 120 min.
  4. **Reschedule.** Reschedule tested availability against the booking's OWN reservation and Booking record, so same-worker moves failed. It now excludes both and prefers the same worker.
  5. **Unknown area.** An unknown `serviceAreaId` silently fell back to another area's slots, on both `/v1/availability` and `/worker-slots`. Both now return `[]` with `reason`.
  6. **Public endpoint.** The public `/worker-slots` endpoint exposed worker UIDs (`candidatePartnerUids`). Removed from the response; the service still returns them internally.
  7. **N+1 queries.** Slot search was N+1 (120 queries for 12 workers). It is now 4 queries total.
- **Intentionally unchanged (policy question for the owner):** the buffer is applied around *both* the new window and each existing one, so two consecutive bookings need 2 × buffer between them (30 min at the default). Existing tests encode this behaviour.
- **Verification:**
  - `scheduling-integrity` 10/10, stable across 3 runs; red evidence 8 failed / 2 passed on HEAD.
  - 10 slot and lifecycle suites: 107/107.
  - Full backend suite: 816/816.
- **Next action:** process the independent review, then commit.

## Deep Engineering Backlog (ranked)
| ID | Title | Rationale | Impact | Risk | Status |
|---|---|---|---|---|---|
| CDE-001 | Earnings & payout integrity | see Completed | High | Med | COMPLETED |
| CDE-002 | Scheduling & capacity engine integrity | 7 defects incl. P0 double-booking (see Active Task) | High | Med | COMPLETED (commit `e82588f`) |
| CDE-003 | Authorization/IDOR sweep across every route (customer↔worker↔admin isolation) | Comprehensive adversarial test suite with 39 attack vectors | High (P0 class) | Med | COMPLETED (Stage 53) |
| CDE-004 | Dispatch matching audit (skills fallback, 15 km radius, fairness, starvation) | Dispatch falls back to "all eligible" when no skill matches; no fairness | Med | High (Antigravity in `partner-assignment.ts`) | COMPLETED (Stage 55) |
| CDE-005 | Quote engine pass coverage for mixed carts | One pass makes the whole cart free (`quotes.ts`) | Med (revenue) | Policy | BLOCKED (owner decision) |

## Completed Tasks
| ID | Description | Commit | Verification | Reviewer | Limitations |
|---|---|---|---|---|---|
| CDE-004 | Dispatch matching audit: strict skill taxonomy for housekeeping/cooking, eliminated unqualified relaxation fallback (fails closed), and fixed cold-start starvation with fair 4.85 baseline for unrated specialists | Stage 55 | `dispatch-skills-fairness-starvation.test.ts` 8/8; `geospatial-and-ranking-validation.test.ts` 9/9; full backend 869/869; mobile 433/433 | Agent 5 (approved) | none |
| CDE-001 | Earnings & payouts: exact settled/pending over ALL payouts; payable-only money; India-time buckets; real per-job payout status; claim-first payout generator (unique `PayoutLineItem` per booking), partial-membership reconciliation, recovery lease, invalid-data reporting | `2fe67b4`, `2624372`, `1a50b4c` | `partner-earnings-integrity` 14/14; route tests red on `51472c5`; staged-tree worktree runs 116/116 and 40/40 | adversarial subagent: 1 High, 1 Med, 4 Low. All fixed except #3 (handed off) | **Not yet wired:** admin `POST /payouts/generate` still uses its inline generator (Antigravity owns `routes/admin.ts`) |
| (Stage 47, before this ledger) | Concurrent offer acceptance: exactly one winner | `7a870ec` | 5 concurrency tests (forced interleaving, 6×15 stress); red on `cedcd5a` | self | none |
| (Stage 47) | Expo env access plus `check:env` guard | `f3fc2a2` | check:env OK; mobile 48/410 | self + env subagent | native EAS build not run |

## Findings for Antigravity
0. **Action needed (CDE-001 handoff):**
   - In `routes/admin.ts`, replace the body of `POST /payouts/generate` with `await generatePartnerPayouts()` from `services/partner-earnings.ts`. Keep the in-flight flag and the AuditLog entry, and add `legacyDuplicateBookingIds` and `invalidBookingIds` to the audit details.
   - Delete the inline generator in the same change. While both exist, the inline path ignores `PayoutLineItem` and could re-batch a claimed booking.
   - Also apply `isPayableBooking()` to the admin finance summary's `workerEarnings` (about line 3794) so it matches what the worker app shows.
0b. **(Resolved by `dec1407`.)** HEAD's backend typecheck was broken by `3b34cef`. `routes/admin.ts` imports `../services/subscription-lifecycle.js`, which is uncommitted. The tree builds only with the working-tree file present.
0c. **Correction by Claude.** Commit `2fe67b4` accidentally included 7 of Antigravity's uncommitted `api.ts` lines. Commit `b1b4213` removed them from HEAD via an index-only reverse patch, leaving them in the working tree as Antigravity's uncommitted work. Claude now stages shared files only via extracted patches.
0d. **(Resolved by Antigravity in Stage 54 / TSK-BOOKING-SLOT-HOLD.)** `claimSlotReservation(...)` is now synchronously awaited for scheduled bookings (`!isInstant`) during `POST /v1/bookings`. Capacity exhaustion rejects with HTTP 409 `SLOT_CAPACITY_EXHAUSTED` and fail-closed rollback (unreserved booking document deleted, `AvailabilitySlot.bookedCount` decremented, and `UserPass` visit restored). Pre-paid / 100% pass-covered bookings (`status === "CONFIRMED"`) immediately confirm the held slot reservation. Post-processing catch block releases held reservation with `"BOOKING_CREATION_FAILED"`. Clean on-demand fallback when an area has zero configured scheduled workers (`NO_WORKERS_CONFIGURED`). Tested via 6 integration tests in `booking-slot-hold-and-overbooking-defense.test.ts`. Reviewed and APPROVED by Agent 5.
1. **`services/pass-restoration.ts` (modified in `83f48f4`).** It now restores a visit when the pass history is *empty*, so the "only visits this booking redeemed" rule no longer holds for legacy passes. The history check is also read-then-act. Low–Medium risk: real redemptions always write history. Suggested fix: migrate legacy fixtures to include history, then restore the strict `"history.bookingId"` filter in the update itself.
2. **Quote pass coverage (CDE-005).** `quotes.ts` sets `passDiscountPaise = subtotal - discount` when *any* item matches the pass, which makes the entire mixed cart free. Needs an owner pricing decision: does a pass cover only its own service?
3. **Plans screen (Stage 47 inventory).**
   - Displayed cook price ≠ charged price (`cookPersons` is never sent).
   - Specialist ratings, reviews and experience are invented (`?? 4.9`, `?? 50`, ...).
   - Gender is guessed from the name.
   - Home screen has a hooks-order crash (Redirect before hooks).
   - These are UI items, handed to Antigravity.
4. **TDS rate.** Earnings deduct 1% "s.194-O". The statutory rate was reduced to 0.1% from 1 Oct 2024. Owner or finance must confirm before any change.
5. **`apps/mobile/src/lib/api.ts` `getWorkerSlots` (unused today).** It types the response as `availableWorkers` / `candidateWorkerUids`, but the backend returns `availableCapacity`, and as of CDE-002 no worker UIDs. Fix the type before any screen uses it.
6. **Slot search offers past dates.** `findAvailableSlots` returns full slots for a date before today (IST). Booking creation must reject past dates. Not changed in CDE-002, because many fixed-date tests (2026-11-25) would become time bombs. Recommend a check at booking creation instead.
7. **`WorkerDayLedger` grows by one small document per worker-day that has ever had a claim.** Optional later: a TTL index on `updatedAt`, around 120 days.
8. **Date-bound tests.** `worker-slots-and-reservations.test.ts` (dates 2026-11-2x) and `scheduled-booking-integrity.test.ts` (2026-11-28) use near-term fixed dates. On those calendar days the same-day IST cutoff hides the morning slots, so assertions on "09:00" can fail. This was true before CDE-002, with the server-local clock. Suggested fix: move them to a far-future date, as `scheduling-integrity.test.ts` now does with 2030-11-27.
