# CDE-008 · Worker buffer semantics: investigation and recommendation

Status: investigation complete, **no behaviour changed** (owner decision, 2026-11-22).
Evidence: `apps/backend/src/tests/buffer-semantics.test.ts` (S1–S8 pin today's behaviour; all pass).

## Short answer

Yes, the buffer is double-counted, so two jobs need **30 minutes** between them, not 15.
But **this does not reduce capacity for any window ZoAssist sells today.** The real capacity limiter is
different: adjacent sold windows have a *zero* gap. So any buffer above 0 minutes, single or double,
stops one worker taking two adjacent windows.

## Exact semantics today

There are four separate rules in four places:

| # | Where | Rule | Gap required between two jobs (default buffer 15) |
|---|---|---|---|
| 1 | Slot engine vs another hold (`worker-slots.ts` `evaluateWindow`) | The new window is widened by the worker's *current* buffer. Each hold stores its own window, widened by the buffer it was *created* with. Overlap is strict. | **buffer(new) + buffer(stored) = 30 min** (S1). If the worker changes their buffer, old holds keep the old one (S2). |
| 2 | Slot engine vs an assigned booking with no hold | Both windows are widened by the worker's current buffer. | **2 × buffer = 30 min** (S3) |
| 3 | Dispatch (`partner-assignment.ts` around line 248) | A hold's stored window is compared with the booking widened by a fixed 15. The booking's duration is fixed at 120 min (it ignores the real window end). Other bookings count as "busy" only when they have the *same* start time. | 30 min against holds. Overlapping bookings with different start times are not detected unless they have a hold. |
| 4 | Extension check (`routes/bookings.ts` `checkPartnerAvailability`) | `newEnd + 15 > nextStart` checks only *assigned* bookings. It ignores holds for jobs not yet assigned. | **15 min** (S6). It can extend a job into the worker's next *held* job (S7). |

Sold windows:

- **Catalogue (seed):** 09–12, 12–15, 15–18 (3 h, back-to-back).
- **Slot-engine grid:** 09, 11, 13, 15, 17 (2 h, back-to-back).

The engine treats the whole window as time the worker is busy.

## Impact

1. **Double counting (rules 1–2) has no effect on sold windows.**
   - Adjacent windows have a 0-minute gap, so they conflict under any buffer above 0, even 1 minute (S4).
   - Non-adjacent windows are at least 2 h apart, so they never conflict.
   - Double counting matters only for off-grid windows with a gap of 15–29 min: custom durations, or catalogue windows at other times.
2. **The real capacity limit.** Because a 3 h window is treated as 3 h of work, one worker serves at most **2 of the 3** catalogue windows a day (S5), or 3 of the 5 grid slots.
   - If these are *arrival* windows ("specialist arrives between 9 and 12") rather than job lengths, roughly a third of capacity is being withheld.
   - If they are job lengths, the limit is correct.
3. **Rule 4 is inconsistent with rules 1–3.**
   - Extensions allow a 15-minute gap where the engine requires 30.
   - Extensions ignore holds, so an approved extension can overrun the worker's next held job (S7). This is a real conflict, not just a policy difference.
4. **`maxDailyBookings` is not enforced.** It is stored and editable through the worker schedule API (default 6), but nothing checks it (S8).

## Recommendation

1. **Decide the intended rule (owner):** "a worker needs *B* minutes between the end of one job and the start of the next, where *B* = their buffer (default 15)". If that is the intent:
   - replace rules 1–4 with **one shared predicate**, counted once: the new window `[s, e]` against each existing job widened by `B`;
   - use it in the slot engine, dispatch and extensions;
   - make extensions also see holds.

   Per S4/S5 this changes no capacity on today's sold windows. It removes the 30-vs-15 inconsistency and fixes the extension overrun (S7). Risk is low; it needs red→green tests (S1–S3, S6, S7 updated to the new rule).
2. **Decide what a window is (owner):** an arrival window or the job's length?
   - **Arrival window:** the hold should cover the job's estimated duration from the quote, not the whole window. That needs a per-booking duration, plus a rule for where the arrival falls inside the window. This is a product decision with a large capacity effect. Do not change it without it.
   - **Job length:** today's behaviour is correct. Consider grid starts that leave room for the buffer (for example 09:00 / 11:15 / 13:30) if back-to-back jobs are wanted.
3. **Enforce or remove `maxDailyBookings`.** Showing workers a setting that does nothing is misleading. Enforcing it means counting the worker's live holds and active bookings that day in `evaluateWindow`. That is one cheap extra condition using data `loadDayOccupancy` already loads.
4. **Fix dispatch's duration and busy check** (rule 3): use the booking's real window, and detect overlap rather than an equal start time. That file is Antigravity's (`partner-assignment.ts`, currently in flight), so this is a handoff.

## What was not changed

Nothing in this investigation changes behaviour. The S-tests describe today's behaviour. If the owner approves recommendation 1, the S-tests that encode the double count (S1, S3, S6) are the ones to flip red→green.
