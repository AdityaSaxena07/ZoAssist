# Test reliability: intermittent `security-r4-quote-binding` failures

**Status:** cause established and reproduced deterministically. The fix needs the owners of `routes/quotes.ts` and the two tests.

## Symptom
- **Failures:** the same 8 of the 9 tests in `security-r4-quote-binding.test.ts` failed on some full runs against `zoassist_e2e`. The first failure is `POST /v1/quotes` returning 400 where 200 is expected, and the other 7 cascade from it.
- **Passing runs:** the same file passed alone and on a rerun.
- **Earlier explanation, now disproven:** the Phase E log blamed "probably the QA server's sweepers sharing the database". On 19 Nov the failure recurred with **no** QA server attached to `zoassist_e2e`. The only running backend, on :4000, uses `zoassist`. The file order was identical in failing and passing runs.

## Cause (two defects together)
1. **Product: quote area resolution ignores the requested area and depends on storage order.**
   - `routes/quotes.ts` calls `ServiceArea.find({})` with no sort.
   - It takes the **first** active area whose bounding box contains the coordinates. The request's `serviceAreaId` is validated by the schema and then never used.
   - The test's point (12.9716, 77.5946) lies inside both its own area `bengaluru-central` (with `cleaning-regular`) and the cloned dev area `bengaluru` (without `cleaning-regular`).
   - `bengaluru` is stored first, so the quote resolves to it and fails with `Service "cleaning-regular" is not available in your area`.
2. **Test: `security-r3-pass-integrity` corrupts the shared `bengaluru` area.**
   - It "updates" `bengaluru` with a bounding box keyed `minLat/maxLat/minLng/maxLng`, but the schema keys are `swLat/neLat/swLng/neLng`.
   - Mongoose strips the unknown keys and saves `boundingBox: {}`. After any run of r3, `bengaluru` matches no coordinates, and r4 passes from then on.

**Why it looked intermittent:**
- On a fresh clone of dev data, `bengaluru` has its real box. r4 runs before r3 in the suite, so the first full run fails.
- r3 then wipes the box, so every later run passes.
- `zoassist_test` had its `bengaluru` box wiped long ago, which hid defect 1 there.

## Reproduction (writes only to `zoassist_e2e`)
1. Restore the real box on the e2e copy:
   ```sh
   mongosh --eval 'const s=db.getSiblingDB("zoassist").serviceareas.findOne({cityId:"bengaluru"}); db.getSiblingDB("zoassist_e2e").serviceareas.updateOne({cityId:"bengaluru"},{$set:{boundingBox:s.boundingBox}})'
   ```
2. Run `security-r4-quote-binding.test.ts` alone on `zoassist_e2e`. **8 fail.**
3. Run `security-r3-pass-integrity.test.ts` alone. The e2e `bengaluru` box becomes `{}`.
4. Run r4 alone again. **9 of 9 pass.**

**Result:** repeated twice on 19 Nov, with identical results both times.

## Customer impact (defect 1)
- **Real overlaps:** the dev service areas overlap: greater-noida↔noida, noida↔delhi, delhi↔gurgaon.
- **Effect:** a customer in an overlap is priced and checked against whichever area MongoDB returns first, not the one they chose. That area's service list, pause or active state, and anything else area-scoped come from the wrong area.

## Proposed fixes (owners: `routes/quotes.ts` and the R3/R4 tests — not applied)
1. **`quotes.ts`:**
   - Resolve the requested `serviceAreaId` first, and accept it if it is active, not paused, and contains the point.
   - Otherwise choose deterministically, for example the smallest bounding box, with `cityId` as the tie-break, and return the resolved `serviceAreaId` in the quote.
   - Add a test with two overlapping areas.
2. **`security-r3-pass-integrity.test.ts`:** use the schema keys (`swLat/neLat/swLng/neLng`) and its own fixture area id, not the real `bengaluru`.
3. **`security-r4-quote-binding.test.ts`:** do not depend on there being no overlapping real areas. Once fix 1 lands, the requested `serviceAreaId` decides.

**Result after correction:** not run. These fixes are outside the ownership transfer, so nothing was changed. The reproduction above is the acceptance check for them.
