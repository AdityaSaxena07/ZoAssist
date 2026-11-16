# Antigravity Prompt — ZoAssist UI Implementation

I have provided a `reference-screens` folder containing five Gemini-generated UI reference images and a Markdown handoff specification. Treat those files as the approved visual direction and product requirements.

## First: inspect, do not rebuild blindly
1. Inspect the repository, package manager, existing app/backend, dependencies, and integrations before changing files.
2. Read `zoassist_design_system_and_handoff_spec.md` fully.
3. Inspect every image in `reference-screens/` and map them to their screen IDs.
4. Report a short implementation plan, what can be reused, and any blockers before making major changes.

## Technology direction
Use React Native + Expo + TypeScript for the customer mobile app. Preserve any existing working application and integrations. Do not assume a brand-new empty project if the repository already contains code.

## Visual requirements
- Use the provided images as layout and style references, not as background images.
- Recreate the UI with real responsive React Native components.
- Match the approved colors, typography, spacing, border radii, card proportions, icons, image crops, bottom navigation, and safe-area behaviour as closely as practical.
- Create reusable design tokens and components before duplicating patterns across screens.
- Make the layout work on common Android and iOS screen sizes.
- After implementing each screen, capture a screenshot at a similar logical viewport and compare it with the reference. Fix visible differences before moving on.

## Pricing requirements
The customer app supports backend-configured `FIXED_TASK`, `HOURLY`, `QUANTITY_UNIT`, and `HYBRID` pricing models. The administrator/backend is the source of truth; the mobile UI must not hardcode the sample prices as permanent values.
- Keep fixed, quantity-based, hourly estimate, final billed amount, taxes, and refunds clearly distinguished.
- Never trust a client-submitted price or total.
- Do not hardcode 5% as a universal GST rate; use backend tax configuration.
- Ensure sample hourly rate calculations are internally consistent. For example, ₹149/hour × 2 hours = ₹298.
- Bundle savings must be computed from configured item prices and bundle price.
- If an hourly estimate changes after completion, show the actual final invoice and payment/refund adjustment only when confirmed by payment records.
- Preserve a confirmed booking's agreed pricing snapshot and require customer acceptance for relevant pre-confirmation price changes.

## Location requirements
Greater Noida is the initial operational market, not the permanent geographical limit. Serviceability is controlled by backend configuration at locality/service-area and service level. Unsupported areas must show “Coming Soon in Your Area” and must not be able to proceed to checkout.

## Implementation process
1. Build the five reference screens first: Home, General Housekeeping Details, Task Cart, Booking Review/Checkout, and Booking Details/Invoice.
2. Implement real navigation and functional controls, not static mockups.
3. Use mock data only for integrations not yet configured; label it clearly and keep it behind a development adapter.
4. Once the five screens are reviewed, reuse the same design system for the remaining screens specified in the handoff document.
5. Run TypeScript checks, linting, tests, and available builds. Fix errors instead of suppressing them.
6. Report what was implemented, what remains mocked, what requires credentials, and the real test results. Never claim a feature works unless it has been verified.

Begin by inspecting the repository and these supplied design files. Do not start by generating a different visual design.
