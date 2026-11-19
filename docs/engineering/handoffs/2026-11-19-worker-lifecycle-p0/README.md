# Handoff: worker lifecycle P0 fixes (privacy, acceptance race, OTP) — ready to apply

**Status:** BLOCKED on file ownership. The patch is verified but not applied.
**Prepared by:** Claude Code, 19 Nov 2026.
**Owner needed:** `apps/backend/src/routes/partner.ts`. Antigravity owns it under `TASK_OWNERSHIP.md` §2, and §5 did not transfer it.

## Why it was not applied
- **Unresolved uncommitted edit:** the working tree holds an uncommitted 16-line edit to `partner.ts`, last modified 19 Nov 07:21. No task register, lock or log entry says who made it or why.
  - It reverts committed TSK-B1 (masking), TSK-B2 (`serverNow`) and TSK-B3 (earnings breakdown).
  - The mobile active-job screen still reads `serverNow`, so the edit breaks that committed contract.
- **The rules:** the remediation brief forbids editing or overwriting another engineer's unfinished work, and requires a stop when ownership is unclear.
- **Applying anyway is unsafe:** the patch applies textually on top of the dirty file (`git apply --check` passes). But the dirty response still spreads the unmasked `sanitizedBooking`, so the result would not compile and would not mask.

## Owner steps
1. **Decide what happens to the uncommitted `partner.ts` edit.** Recommendation: discard it. It leaks the doorstep address and phone, and removes `serverNow`.
2. **Apply the patch to committed `partner.ts`:**
   ```sh
   git apply --check docs/engineering/handoffs/2026-11-19-worker-lifecycle-p0/p0-worker-lifecycle.patch
   git apply docs/engineering/handoffs/2026-11-19-worker-lifecycle-p0/p0-worker-lifecycle.patch
   ```
3. **Run the tests against the isolated database only.** Point a vitest config at `zoassist_e2e`. `partner-lifecycle-integrity.test.ts` refuses to run on any other database.

## What the patch changes (`partner.ts` + 2 test files)

| # | Defect at `0b599a3` (committed code) | Fix |
|---|---|---|
| 1 | **Dashboard privacy leak.** `GET /v1/partner/dashboard` embedded the whole booking in `activeJob.booking` for ACCEPTED and EN_ROUTE jobs: flat/house number, customer phone, service instructions, special instructions. | One masking policy, `maskBookingForWorker`, used by the dashboard and the job detail. |
| 2 | **`specialInstructions` leak.** It was not masked in `GET /v1/partner/jobs/:id` before arrival. | Masked. Revealed from ARRIVED or IN_PROGRESS, matching the existing policy. |
| 3 | **Acceptance revives cancellations.** Acceptance set the booking to PARTNER_ASSIGNED without a status guard, so a cancelled booking with an open offer could be revived. | After claiming the offer, a compare-and-set requires the booking to be CONFIRMED or PARTNER_ASSIGNED **and** name this worker as the offered candidate. If not, the claim is rolled back to CANCELLED and the request gets `409 BOOKING_NOT_ACCEPTABLE`. |
| 4 | **Two workers could both accept** when two offers were open for one booking. | Same booking compare-and-set: only the worker named on the booking wins. |
| 5 | **Status updates revive cancellations.** `POST /jobs/:id/status` wrote the booking without a guard, so EN_ROUTE or ARRIVED could revive a cancelled booking. | Compare-and-set from allowed statuses plus the assigned worker, otherwise `409 BOOKING_NOT_ACTIVE`. |
| 6 | **OTP fail-open.** `POST /jobs/:id/status` allowed IN_PROGRESS and COMPLETED whenever `startOtp`/`endOtp` was null. | IN_PROGRESS and COMPLETED are always refused there (`400 OTP_REQUIRED`). They are reachable only through `/verify-otp`. The worker app already uses `/status` only for EN_ROUTE and ARRIVED. |
| 7 | **Attempt limit bypass.** OTP attempts were counted read-modify-write, so 12 parallel wrong guesses were all compared against the limit of 5. | Each attempt is claimed atomically (`$inc` with the filter `attempts < 5`) before comparing. |
| 8 | **Duplicate transitions.** Concurrent correct START requests recorded 4 transitions. END could overwrite a status that changed meanwhile. | The transition is a compare-and-set on the expected status. Losers get `409`. |
| 9 | **No explicit missing-OTP refusal.** | A missing stored OTP gets an explicit `409 OTP_NOT_ISSUED`, without consuming an attempt. There is no legacy bypass. |

## Evidence

**Database:** `zoassist_e2e` only. The suite asserts `mongoose.connection.name === "zoassist_e2e"`.

| Run | Result |
|---|---|
| New `partner-lifecycle-integrity.test.ts` (24 tests) at `0b599a3` | **12 failed**, 12 passed (`red-run-at-0b599a3.txt`). |
| Same suite with the patch | **24 of 24 passed** (`green-run-patched.txt`). |
| `admin-marketplace-sync.test.ts` | The `it.fails` pin is converted to a normal test, and it passes with the patch. |
| Full backend suite with the patch, on `zoassist_e2e` | **442 of 442 passed.** A first run had 8 `security-r4-quote-binding` failures caused by the separate defect below, not by this patch. |

**Already correct at HEAD (these tests pass before the patch):**
- Retried acceptance does not duplicate.
- Withdrawn and expired offers are refused.
- `/verify-otp` with no stored OTP is refused.
- A wrong OTP changes nothing.
- A consumed OTP cannot be replayed.
- END after a cancellation is refused.

## Not covered
- **OTP expiry:** "expired OTP" cannot be enforced, because `Booking` has no OTP issue or expiry timestamp. Adding one is a model change. Booking OTPs are consumed by the transition: START needs PARTNER_ARRIVED and END needs IN_PROGRESS.
- **ADMIN-role tokens:** an ADMIN-role JWT skips the assignment check in `/verify-otp`, but it still needs the correct OTP. Left unchanged; owner decision.
- **`gateInstructions`:** the `Booking.address` schema has no such field, so it is never stored on bookings. The policy is enforced for the fields that exist.

## Related defect found while investigating (not in this patch)
- **Quote area is chosen by storage order:** `routes/quotes.ts` ignores the requested `serviceAreaId`, and picks the first active area whose bounding box contains the coordinates, in MongoDB natural order.
- **Dev data overlaps:** greater-noida↔noida, noida↔delhi and delhi↔gurgaon. A customer in an overlap is quoted against an arbitrary area's services.
- **Owner:** the owner of `routes/quotes.ts`. Details in `docs/engineering/test-reliability-quote-binding-2026-11-19.md`.
