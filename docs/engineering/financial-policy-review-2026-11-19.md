# Financial policy review: what the code computes today

**Status:** documentation only. No formula, policy or financial record was changed.
**Prepared by:** Claude Code, 19 Nov 2026.
**Decisions needed:** the Product Owner; see the end.
**Data note:** figures use dev data read from `zoassist`, and the QA copy `zoassist_e2e`. No production data was used.

## 1. Source fields (`models/Booking.ts`, `models/Payment.ts`, `models/Payout.ts`)

| Concept | Field | Meaning in code |
|---|---|---|
| Item value | `subtotalPaise` | Sum of line items **before** any discount. |
| Discount or coupon | `discountPaise` (`couponCode`) | Subtracted from the customer's price. |
| Service fee | `serviceFeePaise` | Added to the customer's price. |
| Customer price | `totalPaise` | `subtotal − discount + service fee`. |
| Customer paid | `amountPaidPaise` with `paymentStatus: PAID` | Money actually collected by the gateway. |
| Pass redemption | `passAmountRedeemedPaise` with `paymentStatus: PASS_COVERED` | Paid earlier through a pass. |
| Waived | `waivedAmountPaise` with `paymentStatus: WAIVED` | Not charged. **Never counted as paid.** |
| Extension | `extensions[].additionalPaise`, `serviceFeePaise`, `totalAdditionalPaise`, `status`, `paymentStatus` | Extra time requested during service. |
| Gateway money | `Payment.amountPaise`, `status` (`CAPTURED`/`REFUNDED`), `refundStatus` | Payment and refund records. |
| Payout record | `PartnerPayout.grossEarningsPaise`, `incentivesPaise`, `deductionsPaise`, `netPayoutPaise`, `status`, `utr` | Created by "Generate payouts". It is settled only when a UTR is recorded. |

## 2. Worker earnings formula (`calculatePartnerJobEarnings`, `routes/partner.ts`)
The worker app shows this on `/v1/partner/earnings`, and since `c30fd7f` admin payouts use it too.

```
base        = round(subtotalPaise × 0.80)
extensions  = round(Σ additionalPaise of extensions with status APPROVED or COMPLETED × 0.80)
incentive   = 5000 (₹50) if subtotalPaise ≥ 30000 (₹300), else 0
TDS         = round((base + extensions) × 0.01)
net payout  = max(0, base + extensions + incentive − TDS)
```

It is computed on the **pre-discount subtotal**. It ignores `discountPaise`, `paymentStatus` (PAID, WAIVED or PASS_COVERED), whether the extension was paid, and `isTestBooking`.

## 3. Other figures and where they come from

| Figure | Where | Definition |
|---|---|---|
| Cash collected (overview) | `GET /v1/admin/overview` | Σ `amountPaidPaise` over non-test bookings with `paymentStatus = PAID`. |
| Gross booking value | overview and finance summary | Σ `totalPaise` over non-test bookings past PENDING_PAYMENT. |
| Payments captured | finance summary | Σ `Payment.amountPaise` with status CAPTURED or REFUNDED. |
| Refunds completed | finance summary | Payments with `status = REFUNDED`. |
| Refunds requested | finance summary | `refundStatus` REQUESTED or PROCESSING, not yet REFUNDED. |
| Completed service value | finance summary | Σ `totalPaise` over **all** COMPLETED bookings with a partner, **including test bookings**. |
| Worker earnings | finance summary | Σ net payout (section 2) over the same set. |
| Platform commission | finance summary | Completed service value − worker earnings. **Signed:** negative means a loss. |
| Outstanding payouts | finance summary | Σ `netPayoutPaise` of payouts in PENDING or PROCESSING. |
| Payout generation | `POST /v1/admin/payouts/generate` | Every COMPLETED booking with a partner and no earlier payout, test bookings included, using the formula in section 2. |

## 4. Worked examples

### A. ₹500 job (fixture in `admin-marketplace-operations` Test 8)
Subtotal ₹500, discount ₹0, fee ₹0, total ₹500, paid ₹500.

| Line | Amount |
|---|---|
| Base: 80% of ₹500 | ₹400.00 |
| Incentive (subtotal ≥ ₹300) | ₹50.00 |
| TDS: 1% of ₹400 | −₹4.00 |
| **Worker net (worker app and current payout)** | **₹446.00** |
| Platform keeps: ₹500 − ₹446 | ₹54.00 |

**Payout before `c30fd7f`:** 80% of `totalPaise` (₹400) minus 1% TDS (₹4) = **₹396.00**. That was ₹50 less than the worker app told the worker.

### B. ₹731.02 worker earnings against ₹639.82 completed value (finance screen, `zoassist_e2e`, 19 Nov)
**Starting set:** six COMPLETED bookings in the dev data:

| Booking | Test | Payment | Subtotal | Discount | Fee | Customer total | Paid | Worker net |
|---|---|---|---|---|---|---|---|---|
| BK-DEMO-COMPLETED-03 | no | PAID | ₹250.00 | 0 | ₹49.00 | ₹299.00 | ₹299.00 | ₹198.00 |
| ZA-MWHKHVNI | yes | WAIVED | ₹248.00 | 0 | ₹36.82 | ₹284.82 | ₹0 | ₹274.82 ¹ |
| ZA-MWHKHZ79 | yes | PASS_COVERED | ₹149.00 | ₹149.00 | 0 | **₹0.00** | ₹0 | ₹118.01 |
| ZA-MWHKIH4P | yes | WAIVED | ₹149.00 | 0 | ₹19.00 | ₹168.00 | ₹0 | ₹118.01 |
| ZA-MWHKILR5 | yes | WAIVED | ₹149.00 | 0 | ₹19.00 | ₹168.00 | ₹0 | ₹118.01 |
| ZA-MWHMZX73 | yes | WAIVED | ₹129.00 | ₹129.00 | ₹19.00 | **₹19.00** | ₹0 | ₹102.17 |
| **All six** | | | | | | **₹938.82** | **₹299.00** | **₹929.02** |

¹ Includes 80% of an APPROVED ₹99 extension whose `paymentStatus` is still PENDING. The customer has not paid it.

**How the screen got its numbers:**
- During Phase B QA, UI flow B refunded `BK-DEMO-COMPLETED-03` on the QA copy, so it left the COMPLETED set.
- Completed value: ₹938.82 − ₹299.00 = **₹639.82**.
- Worker earnings: ₹929.02 − ₹198.00 = **₹731.02**.
- Commission: **−₹91.20**.

**Why earnings exceed revenue:**
1. **Pre-discount subtotal:** earnings ignore discounts. `ZA-MWHKHZ79` cost the customer ₹0 and earns the worker ₹118.01. `ZA-MWHMZX73` cost ₹19 and earns ₹102.17.
2. **Payment status ignored:** earnings ignore it, so waived and pass-covered jobs earn like paid ones. "Customer total" for a waived job is not money received; ₹0 was collected.
3. **Unpaid extensions count:** approved extensions count before the customer pays for them.
4. **Test bookings included:** five of the six are test bookings. They are excluded from gross booking value and cash collected, but included in completed value, worker earnings and payout generation.

**Liability:** if "Generate payouts" ran on this data, payout records totalling ₹731.02 would be created for jobs that brought in ₹0 of cash (the only paid job has been refunded).

## 5. Inconsistencies (reporting definitions, not changed)
- **Mixed test-booking treatment:** the finance categories exclude test bookings from gross booking value, but include them in completed value, worker earnings and commission. Overview copy says test bookings are excluded from money figures, which is true for the overview only.
- **Two meanings of "revenue":** completed service value uses the customer total (`totalPaise`), while cash collected uses `amountPaidPaise`. For waived jobs the two differ completely.

## 6. Decisions for the Product Owner (nothing changes until approved)
1. **Earnings base:** should worker earnings use the pre-discount subtotal, as today, or the post-discount amount? Who absorbs coupon discounts: the platform or the worker?
2. **Waived and pass-covered jobs:** should they earn the full rate, a reduced rate, or nothing?
3. **Unpaid extensions:** should an approved but unpaid extension earn before the customer pays?
4. **Test bookings:** should they generate payouts? Should finance reports include them?
5. **Incentive:** confirm the ₹50 incentive and the ₹300 threshold, and whether it applies after discounts.
6. **Commission reporting:** report commission on the customer total or on cash collected?
