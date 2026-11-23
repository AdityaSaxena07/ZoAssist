# Feature gap register

## Cycle findings — 2026-11-23 (unverified gaps, not confirmed defects)

1. **P1 — Customer booking transparency:** Public competitor research recommends exposing mode-specific availability, full price, cancellation consequences, and refund status. ZoAssist's corresponding screens and behavior were not verified; inspect current UI, policy source, and tests before treating this as a confirmed product gap.
2. **P1 — Worker onboarding and safety workflow visibility:** Recommended to expose application/KYC/training progress, earnings/payout state, safety acknowledgement, and escalation status. ZoAssist implementation was not verified; this is a review candidate, not a confirmed defect.
3. **P1 — Operations dispatch and incident observability:** Recommended operational visibility of assignment state, safe reassignment, incident owner/status, and timestamped audit history. ZoAssist operator UI and end-to-end behavior were not verified; review candidate only.
4. **P1 — Cross-app booking and money reconciliation:** Booking lifecycle consistency and payment/refund/invoice/credit-note reconciliation remain unverified. No defect was verified because source bodies and runtime results were unavailable.

Competitor material is public-source research and proposals, not proof of ZoAssist shortcomings. The prior audit raises a possible refund-success/credit-note-failure concern, but it was preliminary and requires end-to-end verification before being recorded as a confirmed defect.
