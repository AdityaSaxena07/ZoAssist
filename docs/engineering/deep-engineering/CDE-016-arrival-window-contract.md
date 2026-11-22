# CDE-016 — Separate arrival promises from worker occupancy

**Started 2026-11-22.** Read-only design; no change to sold availability. This is the highest-priority independent scheduling backlog item after the checkout handoff. The open checkout release gate still takes precedence over rollout.

## Current contract and its failure mode

The catalogue publishes `[windowStart, windowEnd)`; `availableWorkersForWindows()` (`worker-slots.ts:464–486`) checks that entire interval against shift and occupancy. Booking creation passes the same end into `claimSlotReservation()`, where `windowEnd` wins over duration (`worker-slots.ts:641–650`). A 60-minute job sold in `09:00–12:00` therefore occupies all three hours plus buffer. Adjacent arrival windows conflict even when two 60-minute jobs would fit. Conversely, simply checking the shortest duration from a convenient start at preview would overpromise if claim or recovery chooses a different start. `TaskOption.durationMinutes` exists, but the authoritative booking duration is not stored and applied end-to-end.

## Proposed contract for owner review

1. A customer arrival promise stays `[arrivalStart, arrivalEnd)` in IST. Workers get a concrete planned arrival and a server-derived duration. Occupancy is `[plannedStart, plannedStart + workDuration)`, including travel/transition gaps separately. Jobs may finish after the customer arrival window if the shift permits; do not silently reinterpret the customer promise as a completion deadline.
2. Resolve duration in the quote/catalogue flow. Bind a versioned estimate to the signed quote and persist it on the booking. Never accept a fresh duration from the booking caller. Decide first how quantity, add-ons and mixed items compose (conservative sequential sum vs. task-specific rules and exclusions); a missing estimate falls back to the old full-window policy until migrated.
3. Return feasibility, not worker identity, from availability. Propose candidate start times within the promise, honoring min advance notice and shift end. Candidate starts must be revalidated in the existing per-worker/day CAS claim, including daily booking ceiling. Store the chosen occupancy timestamps separately from the arrival promise. Do not change the CAS boundary.
4. Read and preserve all old holds under their original conservative occupancy. New and legacy holds must conflict in both directions. Coordinate with CDE-015 so baseline + travel is counted once, not widened on both intervals.
5. Dispatch, reschedule, paid late-hold recovery and extensions use the same persisted occupancy. Worker display distinguishes customer promise from planned start. No partially migrated path may free a slot that another still treats as reserved.

## Next implementation gate

Agree on duration composition, plan granularity and end-vs-shift semantics with the active quote/booking owner; then add one pure worker-window candidate evaluator behind a new version, with no availability rollout until every writer uses it. Test adjacent windows for 60-minute and 180-minute jobs, a job starting at the exclusive end, shift end and IST cutoff, simultaneous claims for the last feasible start, extension into a hold, mixed old/new holds, and late capture with no feasible reclaim. Verify rate of feasible versus actually claimed appointments before any rollout.

`node --test docs/engineering/deep-engineering/cde-016-window-examples.test.mjs` runs five executable contract examples. The 15-minute grid is illustrative; no route or claim path imports these examples. They do not test concurrency or authorize rollout.
