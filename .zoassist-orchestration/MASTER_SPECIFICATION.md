# ZOASSIST
# PRODUCT, UX, FUNCTIONAL & TECHNICAL MASTER SPECIFICATION

**Document ID:** ZA-PEMS-001  
**Version:** 1.0  
**Status:** Master Product and Engineering Source of Truth  
**Product:** ZoAssist  
**Product Category:** Hyperlocal Home Services Marketplace  
**Primary Platforms:** iOS, Android, Web  
**Primary Market:** India  
**Document Owner:** Chief Orchestrator  
**Implementation Owner:** Ten-Agent Engineering Team  
**Review Authority:** Product Owner / Human Project Owner

---

# PART 1 — THE PRODUCT VISION

## 1.1 What ZoAssist must become

ZoAssist is a premium, reliable, technology-driven home-services marketplace that connects households with trained, verified and available home-service professionals.

The product should make booking everyday home assistance as simple as ordering food.

Customers should be able to discover services, select what they need, choose a convenient time, book a professional, monitor the service journey, communicate relevant instructions, manage payments and obtain support.

Service professionals should have an equally well-designed experience to manage availability, receive jobs, navigate to customers, perform assigned services, verify customer handovers and manage earnings.

The operations team should have the tools to manage the entire marketplace reliably.

ZoAssist must not feel like a prototype, generic template, unfinished React Native application or simple booking form.

It must feel like a mature consumer technology product.

## 1.2 Product principles

Every design and engineering decision must follow these principles:

1. Customer convenience comes first.
2. Trust and safety are fundamental.
3. Pricing must be transparent.
4. Booking confirmation must be reliable.
5. Professionals must be treated as important users, not secondary accounts.
6. Every important operation must have a clear state.
7. Customers must never be left wondering what happens next.
8. The application must be fast and responsive.
9. The interface must be visually consistent across devices.
10. Security must be built into the architecture.
11. Operations must have visibility and control.
12. Critical workflows must be recoverable after failures.
13. No feature is complete until it has been tested in its actual user interface.
14. No feature is production-ready merely because its API returns HTTP 200.

## 1.3 Product success definition

ZoAssist will be considered functionally complete when:

- A customer can independently complete the entire booking journey.
- A professional can independently receive and complete an assigned job.
- Booking and payment states remain consistent.
- The customer can follow the service journey.
- Operations can intervene in exceptional situations.
- The application works across supported mobile devices and browsers.
- Security, reliability, performance and accessibility standards are met.
- All mandatory requirements have independently verified acceptance evidence.

---

# PART 2 — PRODUCT SURFACES AND USER ROLES

ZoAssist must consist of four connected product surfaces.

## 2.1 Customer application

Platforms:
- iOS.
- Android.
- Responsive web.

Primary responsibilities:
- Discover services.
- Manage household addresses.
- Schedule services.
- Make bookings.
- Pay for services.
- Track assigned professionals.
- Manage subscriptions and visit packs.
- Obtain support.

## 2.2 Partner application

Platforms:
- iOS.
- Android.
- Responsive partner web interface where appropriate.

Primary responsibilities:
- Professional registration.
- Identity and document verification.
- Availability management.
- Job discovery and assignment.
- Job acceptance.
- Navigation.
- Customer arrival.
- Start and completion OTP verification.
- Duration extensions.
- Earnings and payout visibility.
- Support and incident reporting.

A partner experience must be implemented as a proper role-specific interface. It must not merely expose customer screens with a different role flag.

## 2.3 Admin and operations dashboard

Platform:
- Responsive web dashboard.

Primary responsibilities:
- Marketplace management.
- Customer management.
- Professional management.
- Service catalogue management.
- Pricing and availability.
- Booking operations.
- Partner dispatch.
- Payments and refunds.
- Coupons and subscriptions.
- Society and service-area management.
- Support and complaints.
- Analytics and financial reporting.
- Audit logs and security administration.

## 2.4 Backend and platform services

Responsibilities:
- Authentication.
- Authorization.
- Catalogue.
- Pricing.
- Availability.
- Booking lifecycle.
- Dispatch.
- Geolocation.
- Payments.
- Notifications.
- Subscriptions.
- Visit packs.
- Invoicing.
- Support.
- Administration.
- Auditability.

All product surfaces must use consistent, server-authoritative business rules.

---

# PART 3 — CUSTOMER APPLICATION: COMPLETE UX SPECIFICATION

## 3.1 Overall visual direction

ZoAssist should use a premium, modern, warm and trustworthy visual identity.

The interface should feel:
- Clean.
- Spacious.
- Friendly.
- Premium but approachable.
- Easy to understand.
- Consistent.
- Mobile-first.

Avoid:
- Overcrowded screens.
- Excessive gradients.
- Too many competing accent colours.
- Tiny text.
- Unnecessary decorative elements.
- Generic dashboard templates.
- Inconsistent card designs.
- Excessive modal dialogs.
- Long forms when information can be collected progressively.

## 3.2 Proposed design system

The following is the initial design direction. The visual system must be consolidated into reusable design tokens before broad UI implementation.

| Element | Target |
|---|---|
| Primary brand colour | Deep teal |
| Secondary colour | Soft mint |
| Main background | Warm off-white |
| Surface | White |
| Main text | Dark charcoal |
| Secondary text | Muted slate |
| Success | Green |
| Warning | Amber |
| Error | Red |
| Primary buttons | Strong teal |
| Cards | Rounded, subtle borders |
| Typography | Modern, highly readable sans-serif |

Recommended design characteristics:

- Rounded cards with consistent corner radii.
- Consistent 8-point spacing scale.
- Clear visual hierarchy.
- Large service imagery.
- Strong primary actions.
- Accessible touch targets.
- Smooth, restrained transitions.
- Consistent icons.
- Proper loading skeletons.

Typography must support English and Indian-language expansion.

## 3.3 Customer navigation

Primary navigation should provide:

1. Home.
2. Explore / Categories.
3. Cart.
4. Bookings.
5. Profile.

The navigation structure must remain consistent across mobile screen sizes.

## 3.4 Splash and onboarding

Required screens:

- Branded splash screen.
- Initial loading state.
- Welcome screen where appropriate.
- Phone number entry.
- OTP verification.
- Permissions explanation.
- Location selection.
- Basic profile completion.

Requirements:

- Fast initial rendering.
- No indefinite splash screen.
- Clear permission explanations.
- No permission request before it is needed.
- Ability to continue if optional location permissions are declined.
- Persistent authentication state.
- Proper logout and session expiry behavior.

## 3.5 Authentication

Support:

- Phone-number login.
- OTP request.
- OTP verification.
- OTP resend.
- Countdown timer.
- Invalid OTP handling.
- Attempt limits.
- Abuse prevention.
- Device/session management.
- Logout.
- Session renewal.
- Account recovery.
- Account deletion request.

Requirements:

- Indian phone numbers with country-code support.
- E.164 normalization.
- Secure OTP storage and comparison.
- Server-enforced expiry and attempt limits.
- Rate limiting.
- Production OTP must never be a hardcoded universal value.
- Development bypass must be restricted to local development.
- Autofill support on iOS and Android.
- Manual OTP entry must always remain possible.

## 3.6 Home screen

The home screen must immediately communicate what the customer can book.

Required elements:

1. Delivery/home address header.
2. Change-address action.
3. Search services.
4. Promotional banner carousel.
5. Service category grid.
6. Recommended services.
7. Frequently booked services.
8. Popular packages.
9. Routine service plans.
10. Active booking status, when applicable.
11. Relevant offers.
12. Customer support access.

The home screen must be data-driven.

Do not hardcode services, prices, promotions, addresses or availability in production UI components.

## 3.7 Service categories

Initial categories may include:

- Everyday Cleaning.
- Kitchen Care.
- Bathroom Cleaning.
- Utensil Washing.
- Laundry and Ironing.
- Home Cooking.
- Deep Cleaning.
- Other approved household services.

The service catalogue must support future category expansion without redesigning the application.

Category cards must have:

- Image or icon.
- Category name.
- Short description.
- Relevant service count.
- Navigation to the category page.

## 3.8 Search and discovery

Provide:

- Service search.
- Category filters.
- Price filters.
- Duration filters.
- Popularity sorting.
- Relevant recommendations.
- Search suggestions.
- Empty states.
- Recent searches.

Search must be debounced and should not generate an API request for every keystroke.

## 3.9 Service details

Every service page must contain:

- Service title.
- Service imagery.
- Description.
- Pricing basis.
- Expected duration.
- Included tasks.
- Excluded tasks.
- Add-on tasks.
- Preparation instructions.
- Service availability.
- Cancellation policy.
- Relevant customer reviews where available.
- Booking action.

Pricing must clearly distinguish fixed pricing, hourly pricing, duration-based pricing and package pricing.

## 3.10 Cart

The cart must support:

- Multiple eligible services.
- Quantity where applicable.
- Duration selection.
- Add-ons.
- Service removal.
- Price breakdown.
- Coupon application.
- Address validation.
- Schedule selection.
- Quote refresh.

The backend must validate cart contents and pricing.

A client-calculated total must never be accepted as authoritative.

## 3.11 Address management

Support:

- Current location.
- Manual address entry.
- Search and autocomplete.
- Map-based pin selection.
- Saved addresses.
- Home, Work and Other labels.
- Flat/house number.
- Building and society.
- Street and locality.
- Landmark.
- City.
- State.
- Postal code.
- Country.
- Gate and access instructions.
- Tower, wing and floor where applicable.

Address validation must be service-area aware.

Customers must receive a clear explanation if their location is outside the service area.

## 3.12 Society management

Support:

- Society search.
- Society details.
- Society geofencing.
- Tower selection.
- Wing selection.
- Gate information.
- Access instructions.
- Manual location correction where justified.

Geofencing must be validated on the backend.

GPS uncertainty must be handled gracefully.

## 3.13 Availability and scheduling

Required functionality:

- Date selection.
- Time-slot selection.
- Slot availability.
- Duration compatibility.
- Partner capacity validation.
- Slot expiry handling.
- Slot refresh.
- Rescheduling.

The application must distinguish:

- Loading.
- Available.
- Fully booked.
- Temporarily unavailable.
- Outside service hours.
- Service area unavailable.
- Network error.

Never display an endless spinner.

## 3.14 Quotes and pricing

Every booking quote must be generated and verified by the backend.

Quote breakdown should include, as applicable:

- Base service price.
- Duration charge.
- Add-on charges.
- Travel or service fee.
- Discounts.
- Coupon.
- Visit-pack deduction.
- Applicable taxes.
- Final payable amount.

Requirements:

- Server-authoritative calculations.
- Quote expiry.
- Quote integrity verification.
- Price-change confirmation.
- Clear refund and cancellation implications.
- No hidden charges.

All monetary values should use integer paise internally.

## 3.15 Checkout

Checkout stages:

1. Address.
2. Schedule.
3. Service configuration.
4. Quote review.
5. Coupon or pass application.
6. Payment method.
7. Final confirmation.

Prevent duplicate booking creation.

Use idempotency keys and server-side validation.

## 3.16 Booking confirmation

Display:

- Booking reference.
- Service summary.
- Date and time.
- Address.
- Payment status.
- Booking status.
- Assigned professional when available.
- Next action.
- Support link.

Provide clear confirmation even when partner assignment is pending.

## 3.17 Booking details

The booking screen must show:

- Service details.
- Address.
- Schedule.
- Assigned partner.
- Booking lifecycle.
- Payment and invoice.
- Start and end OTP status.
- Extension information.
- Cancellation and rescheduling options.
- Support and complaint options.

## 3.18 Live tracking

Required experience:

- Partner location.
- Customer location.
- Partner name and profile.
- Arrival estimate.
- Job status.
- Last location update.
- Call or approved contact action.
- Map and route display.

Location must be permission-aware and privacy-controlled.

Do not show stale GPS information as live information.

Show an explicit stale or unavailable state.

## 3.19 Service delivery and dual OTP

Support:

- Partner dispatch.
- En route.
- Arrival.
- Start OTP.
- Service in progress.
- Duration extension.
- Completion OTP.
- Service completed.

Start and completion must be verified server-side.

OTP values must not be exposed through partner APIs.

Unauthorized state transitions must be rejected.

## 3.20 Duration extensions

Support the existing proposed increments:

- 15 minutes.
- 30 minutes.
- 45 minutes.
- 60 minutes.

Requirements:

- Preview revised pricing.
- Display customer approval.
- Display partner approval where required.
- Check schedule conflicts.
- Calculate additional charges server-side.
- Update invoice.
- Collect additional payment where applicable.
- Maintain an audit trail.

Do not mark additional payment as completed without actual collection or an explicitly supported development simulation.

## 3.21 Payments

Support:

- Razorpay integration.
- Test mode.
- Production mode.
- Order creation.
- Payment verification.
- Webhooks.
- Failed payments.
- Retry.
- Refunds.
- Reconciliation.
- Payment history.
- Invoices.

Possible future methods:

- UPI.
- Cards.
- Net banking.
- Wallets.
- Other approved methods.

Payment status must be server-authoritative.

A client success callback is not sufficient evidence of payment.

## 3.22 Visit packs

Support:

- Pack discovery.
- Pack details.
- Validity.
- Eligible services.
- Visit balance.
- Purchase.
- Redemption.
- Refund rules.
- Expiry.
- Cancellation restitution.

Redemption and restitution must be atomic or safely idempotent.

## 3.23 Subscriptions

Support:

- Plan discovery.
- Plan comparison.
- Frequency.
- Number of visits.
- Validity.
- Recurring schedules.
- Pause.
- Resume.
- Cancellation.
- Renewal.
- Billing history.
- Upcoming visit reminders.

Recurring payment mandates must be implemented only when supported by the payment provider and explicitly configured.

## 3.24 Customer profile

Required:

- Name.
- Phone number.
- Email.
- Profile image.
- Saved addresses.
- Household information.
- Preferred language.
- Notifications.
- Payment history.
- Booking history.
- Visit packs.
- Subscriptions.
- Support tickets.
- Privacy settings.
- Logout.
- Account deletion request.

## 3.25 Support and complaints

Support should include:

- FAQs.
- Booking-related support.
- Payment support.
- Partner-related complaints.
- Missing-service complaints.
- Safety incidents.
- Cancellation disputes.
- Ticket status.
- Support history.
- Escalation.

Critical safety incidents must have a distinct escalation process.

---

# PART 4 — PARTNER APPLICATION

## 4.1 Partner onboarding

Support:

- Phone authentication.
- Personal details.
- Identity verification.
- Address.
- Profile image.
- Skills.
- Experience.
- Service areas.
- Bank/payout details.
- Document submission.
- Background verification status.
- Approval or rejection.

Sensitive documents and financial information require restricted access.

## 4.2 Partner home dashboard

Display:

- Online/offline status.
- Today's jobs.
- Upcoming jobs.
- Earnings.
- Completed jobs.
- Pending actions.
- Notifications.
- Support.

## 4.3 Availability management

Partners must be able to:

- Go online.
- Go offline.
- Select available days.
- Set time windows.
- Block unavailable dates.
- Manage capacity.
- View assigned jobs.

The backend must enforce availability and prevent double assignment.

## 4.4 Job assignment

Support:

- New job notifications.
- Job details.
- Service requirements.
- Estimated earnings.
- Distance.
- Customer location.
- Accept/reject.
- Assignment expiry.
- Reassignment.
- Cancellation.

All assignment decisions must be auditable.

## 4.5 Job execution

Required lifecycle:

1. Assigned.
2. Accepted.
3. En route.
4. Arrived.
5. Customer start OTP verified.
6. In progress.
7. Extension requested, if applicable.
8. Customer completion OTP verified.
9. Completed.

Use an explicit backend state machine.

Do not permit arbitrary status jumps.

## 4.6 Navigation

Support:

- Customer address.
- Map view.
- Route.
- External navigation handoff.
- Distance and ETA.
- Arrival status.

Location updates must respect consent, operational necessity and privacy requirements.

## 4.7 Earnings and payouts

Display:

- Job earnings.
- Incentives.
- Adjustments.
- Deductions.
- Payout history.
- Pending amounts.
- Completed payouts.
- Settlement status.

Partner earnings must be reconcilable against completed bookings.

## 4.8 Partner support and safety

Support:

- Customer access problems.
- Unsafe work situations.
- Booking disputes.
- Payment disputes.
- Emergency reporting.
- Customer misconduct reports.
- Support tickets.

---

# PART 5 — ADMIN AND OPERATIONS DASHBOARD

## 5.1 Admin home

Display:

- Total bookings.
- Active bookings.
- Completed bookings.
- Cancellations.
- Revenue.
- Refunds.
- Active customers.
- Active partners.
- Unassigned bookings.
- Operational alerts.
- Service-area performance.

## 5.2 Role-based access control

Create separate permissions for:

- Super Admin.
- Operations Manager.
- Dispatch Operator.
- Customer Support.
- Finance.
- Partner Manager.
- Catalogue Manager.
- Read-only Analyst.

Use least-privilege access.

Admin actions must be recorded in audit logs.

## 5.3 Customer management

- Search.
- Customer details.
- Account status.
- Booking history.
- Payments.
- Support history.
- Account suspension.
- Approved account corrections.

## 5.4 Partner management

- Search.
- Onboarding.
- Verification.
- Documents.
- Skills.
- Service areas.
- Availability.
- Ratings.
- Job history.
- Earnings.
- Payouts.
- Suspension.
- Reinstatement.

## 5.5 Catalogue management

- Categories.
- Services.
- Descriptions.
- Images.
- Pricing.
- Duration.
- Add-ons.
- Inclusions.
- Exclusions.
- Availability rules.
- Service status.

## 5.6 Booking operations

- Search bookings.
- Filter by status.
- View booking details.
- Assign and reassign partners.
- Monitor active jobs.
- Reschedule.
- Cancel.
- Escalate.
- Review status history.

Manual overrides must require authorization and create audit records.

## 5.7 Dispatch management

Display:

- Unassigned bookings.
- Available partners.
- Partner location where permitted.
- Distance.
- Skills.
- Availability.
- Assignment attempts.
- Dispatch radius.
- Assignment failures.

## 5.8 Finance and payment operations

- Orders.
- Payments.
- Refunds.
- Failed transactions.
- Orphan orders.
- Reconciliation.
- Settlement.
- Invoices.
- Tax reports.
- Financial exports.

## 5.9 Marketing and promotions

- Coupons.
- Offers.
- Campaigns.
- Referral codes.
- Promotional banners.
- Eligibility rules.
- Usage limits.

## 5.10 Service areas and societies

- Cities.
- Zones.
- Localities.
- Societies.
- Polygon boundaries.
- Active/inactive status.
- Partner coverage.
- Service coverage.

## 5.11 Support management

- Ticket queue.
- Priority.
- Assignment.
- Escalation.
- Resolution.
- Refund recommendation.
- Customer communication.
- Resolution history.

---

# PART 6 — MAPS AND LOCATION ARCHITECTURE

## 6.1 Strategic direction

Recommended long-term architecture:

- MapLibre for map rendering.
- OpenStreetMap-derived geographic data.
- A reliable hosted vector tile provider.
- A separate routing engine/provider.
- A geocoding provider.
- Backend-controlled geofencing.

MapLibre and OpenStreetMap are separate technologies and must not be treated as interchangeable products.

## 6.2 Supported map functions

- Address pin selection.
- Reverse geocoding.
- Address search.
- Society boundaries.
- Service-area polygons.
- Customer location.
- Partner location.
- Route visualization.
- ETA.
- Partner arrival.
- Location update timestamps.

## 6.3 Cross-platform requirements

Web, iOS and Android must have consistent map capabilities.

If different SDKs are required, they must implement a shared application-level map interface.

Do not allow separate map implementations to create inconsistent booking or geofencing logic.

## 6.4 Map provider abstraction

The application must not depend directly on a single tile provider throughout its business logic.

Allow provider changes without rewriting booking and dispatch systems.

## 6.5 Location privacy

- Ask for permission at the relevant moment.
- Explain why location is needed.
- Do not collect unnecessary background location.
- Stop location collection when operationally unnecessary.
- Restrict partner/customer location visibility.
- Retain location history only for an approved period.
- Apply access controls to location data.

---

# PART 7 — BACKEND AND SYSTEM ARCHITECTURE

## 7.1 Existing architectural baseline

The current project is an npm workspace monorepo.

Known components include:

- `apps/mobile`
- `apps/backend`
- `packages/shared`

Existing technologies include:

- React Native.
- Expo Router.
- TypeScript.
- Express.
- MongoDB/Mongoose.
- Firebase Admin.
- Razorpay.
- React Query.
- Zustand.
- AsyncStorage.

The implementation team must verify the actual current repository before changing architecture.

Do not replace functioning infrastructure merely because another framework is fashionable.

## 7.2 Backend architecture

Organize backend responsibilities into clear modules:

- Authentication.
- Users.
- Partners.
- Services.
- Service areas.
- Addresses.
- Societies.
- Availability.
- Quotes.
- Bookings.
- Dispatch.
- Assignments.
- Payments.
- Refunds.
- Invoices.
- Subscriptions.
- Visit packs.
- Notifications.
- Support.
- Administration.
- Analytics.

Business logic must not be duplicated across route handlers.

## 7.3 API requirements

Every API must have:

- Defined request schema.
- Defined response schema.
- Authentication requirements.
- Authorization requirements.
- Validation.
- Error semantics.
- Logging.
- Rate limits where appropriate.
- Automated tests.

Use consistent response conventions.

Use correct HTTP methods and status codes.

## 7.4 Data architecture

Core entities include:

- User.
- Partner.
- Device session.
- Address.
- Society.
- Service area.
- Service category.
- Service.
- Service option.
- Availability slot.
- Quote.
- Booking.
- Assignment.
- Payment.
- Refund.
- Invoice.
- Coupon.
- Visit pack.
- User pass.
- Subscription.
- Support ticket.
- Notification.
- Audit event.

Relationships, indexes, unique constraints and lifecycle rules must be documented.

## 7.5 State machines

Define explicit state machines for:

- Authentication sessions.
- Bookings.
- Partner assignments.
- Payments.
- Refunds.
- Subscriptions.
- Visit-pack balances.
- Support tickets.

Every state transition must specify:

- Allowed previous state.
- New state.
- Authorized actor.
- Required validation.
- Side effects.
- Failure handling.
- Audit event.

## 7.6 Concurrency and consistency

Critical operations must be safe against:

- Duplicate requests.
- Network retries.
- Simultaneous booking.
- Double assignment.
- Double payment processing.
- Duplicate refunds.
- Double pass redemption.
- Duplicate notifications.

Use database transactions where supported or properly designed idempotent workflows and compensating actions where they are not.

Never assume two API calls will execute only once.

## 7.7 Background processing

Provide reliable processing for:

- OTP expiry.
- Booking reminders.
- Partner dispatch.
- Assignment expiry.
- Availability refresh.
- Subscription renewals.
- Recurring visit creation.
- Payment reconciliation.
- Refund reconciliation.
- Notification delivery.
- Expired quote cleanup.

Jobs must be retryable and idempotent.

Critical jobs must be observable.

---

# PART 8 — NON-FUNCTIONAL REQUIREMENTS

All targets below are proposed engineering acceptance targets. Where external infrastructure prevents a target from being met, the deviation must be measured and approved.

## 8.1 Performance

Initial targets:

| Metric | Target |
|---|---|
| Warm app screen transition | Under 300 ms for typical local transitions |
| Cached catalogue display | Under 1 second |
| Typical API response | p95 under 500 ms |
| Authentication API | p95 under 1 second, excluding external SMS delivery |
| Availability query | p95 under 1 second |
| Initial interactive screen | Under 3 seconds on supported devices under defined test conditions |
| UI responsiveness | No avoidable blocking operations |
| Loading states | No indefinite spinners |

Measure cold start and warm start separately.

## 8.2 Reliability

- Booking creation must be idempotent.
- Payment state must be reconcilable.
- Critical data must not disappear on application restart.
- Failed requests must be recoverable.
- Critical background jobs must be retryable.
- Service interruptions must produce meaningful UI states.
- No silent booking or payment failure.

## 8.3 Security

Use OWASP MASVS and OWASP ASVS as relevant security reference frameworks.

Required controls:

- Secure authentication.
- Role-based authorization.
- Object-level access checks.
- Secure session lifecycle.
- Rate limiting.
- Input validation.
- Secure secret management.
- Sensitive-data protection.
- Audit logs.
- Secure webhook verification.
- Protection against replay and duplicate requests.
- No secrets in client bundles.
- No sensitive tokens in logs.
- Secure file uploads.
- Dependency vulnerability assessment.

Production must fail safely if mandatory security secrets are absent or weak.

## 8.4 Privacy

- Collect only necessary personal information.
- Obtain appropriate permissions.
- Restrict access to identity documents.
- Protect financial information.
- Establish retention and deletion policies.
- Provide account deletion workflows.
- Restrict location history.
- Record consent where required.
- Follow applicable Indian privacy and data-protection obligations.

Legal compliance must be reviewed by qualified professionals.

## 8.5 Accessibility

Target WCAG 2.2 AA for web interfaces and equivalent native accessibility practices.

Requirements:

- Accessible labels.
- Screen-reader support.
- Sufficient contrast.
- Scalable text.
- Keyboard navigation on web.
- Visible focus indicators.
- Accessible error messages.
- Adequate touch targets.
- No colour-only communication.

## 8.6 Device compatibility

Test:

- Supported iPhones.
- Supported Android devices.
- Small and large screen sizes.
- Different display densities.
- Notch and safe-area layouts.
- Network changes.
- App background and resume.
- Low-memory behavior.
- Permission denial.
- Poor connectivity.

Define an explicit minimum supported OS matrix.

## 8.7 Network resilience

Handle:

- Slow networks.
- Intermittent connectivity.
- Offline states.
- Request timeouts.
- Retry.
- Cancellation.
- Stale responses.
- Duplicate submissions.
- App restart during checkout.

Do not automatically retry non-idempotent operations without safeguards.

## 8.8 Scalability

Design for future growth in:

- Customers.
- Partners.
- Service areas.
- Bookings.
- Concurrent requests.
- Location updates.
- Payment volume.
- Notifications.

Do not introduce unnecessary distributed infrastructure prematurely.

## 8.9 Observability

Provide:

- Structured logs.
- Request IDs.
- Error monitoring.
- API latency measurements.
- Job processing metrics.
- Payment reconciliation visibility.
- Booking lifecycle monitoring.
- Service health endpoints.
- Operational alerts.

Sensitive values must be redacted.

## 8.10 Maintainability

- Strict TypeScript.
- Reusable UI components.
- Consistent architecture.
- Clear module ownership.
- Documented APIs.
- Automated regression tests.
- Dependency version control.
- Reproducible local development.
- Documented recovery procedures.

---

# PART 9 — DESIGN SYSTEM AND UI QUALITY CONTROL

## 9.1 Component library

Create reusable components for:

- Buttons.
- Text fields.
- OTP inputs.
- Search fields.
- Service cards.
- Category cards.
- Price breakdowns.
- Booking cards.
- Address cards.
- Partner cards.
- Status badges.
- Bottom sheets.
- Dialogs.
- Navigation bars.
- Loading skeletons.
- Empty states.
- Error states.
- Toasts.
- Date selectors.
- Time-slot selectors.

## 9.2 Component states

Every interactive component must define:

- Default.
- Pressed.
- Focused.
- Disabled.
- Loading.
- Error.
- Success, where applicable.

## 9.3 Screen completeness

Every screen must have:

1. Loading state.
2. Success state.
3. Empty state.
4. Error state.
5. Retry behavior where appropriate.
6. Permission-denied state where relevant.
7. Responsive layout.

## 9.4 Visual QA

Every major screen must be compared against the approved design specification.

Check:

- Spacing.
- Typography.
- Alignment.
- Colour.
- Card consistency.
- Navigation.
- Keyboard behavior.
- Scroll behavior.
- Safe areas.
- Responsive behavior.
- Loading transitions.

A technically functional but visibly broken interface is a failed requirement.

---

# PART 10 — TESTING AND ACCEPTANCE FRAMEWORK

## 10.1 Testing layers

Required:

1. Unit tests.
2. API tests.
3. Integration tests.
4. Database tests.
5. State-machine tests.
6. Authentication and authorization tests.
7. Payment contract tests.
8. Webhook tests.
9. Mobile UI tests.
10. Web UI tests.
11. End-to-end tests.
12. Device compatibility tests.
13. Accessibility tests.
14. Security tests.
15. Performance tests.
16. Regression tests.

## 10.2 Mandatory customer journey

A real browser and device test must complete:

Customer opens app → Signs in → Selects address → Browses services → Opens service → Configures duration → Adds to cart → Selects schedule → Generates quote → Applies coupon/pass where eligible → Reviews order → Completes approved payment test → Receives booking confirmation → Views partner assignment → Tracks partner → Verifies start OTP → Reviews service progress → Requests extension → Verifies completion OTP → Views invoice → Views booking history.

Every step must be verified in the actual interface.

## 10.3 Mandatory partner journey

Partner opens app → Signs in → Views dashboard → Goes online → Receives job → Reviews job → Accepts assignment → Views customer location → Navigates → Marks en route → Marks arrived → Performs start OTP handshake → Starts service → Requests extension if necessary → Completes service → Performs completion OTP handshake → Views earnings.

## 10.4 Mandatory admin journey

Admin signs in → Views dashboard → Searches customer → Searches partner → Views booking → Reviews assignment → Intervenes in a test booking → Reviews payment status → Processes an authorized test refund → Reviews audit log.

## 10.5 Negative tests

Test:

- Invalid OTP.
- Expired OTP.
- Excessive OTP attempts.
- Unauthorized customer.
- Unauthorized partner.
- Cross-customer booking access.
- Invalid service ID.
- Out-of-area booking.
- Unavailable slot.
- Expired quote.
- Tampered quote.
- Duplicate booking.
- Duplicate payment webhook.
- Duplicate refund.
- Insufficient visit balance.
- Concurrent pass redemption.
- Unauthorized status transition.
- Expired session.
- Network interruption.
- Partner cancellation.
- Customer cancellation.

## 10.6 Evidence requirements

Every requirement must have:

- Requirement ID.
- Implementation reference.
- Test reference.
- Test execution result.
- Evidence location.
- Reviewer.
- Acceptance status.

Allowed statuses:

- NOT STARTED.
- IN PROGRESS.
- IMPLEMENTED.
- TESTING.
- VERIFIED.
- BLOCKED.
- WAIVED.

Only VERIFIED counts as complete.

A test script that merely exits with code zero is not automatically proof of end-to-end user functionality.

---

# PART 11 — RELEASE AND OPERATIONS

## 11.1 Environments

Maintain separate:

- Local development.
- Automated testing.
- Staging.
- Production.

Never mix credentials or databases.

## 11.2 Release requirements

Before release:

- All critical requirements verified.
- No unresolved critical/high security issues.
- Payment reconciliation validated.
- Backup and recovery validated.
- Monitoring configured.
- Production secrets configured securely.
- Privacy and legal reviews completed.
- Rollback plan tested.
- Store assets and metadata prepared.
- Device acceptance completed.

## 11.3 Production monitoring

Monitor:

- Application crashes.
- API errors.
- Latency.
- Booking failures.
- Payment failures.
- Refund failures.
- Dispatch failures.
- Partner availability.
- Customer complaints.
- Notification delivery.

---

# PART 12 — AGENT ORCHESTRATION AND GOVERNANCE

This part is mandatory and takes precedence over informal completion claims.

## 12.1 Chief Orchestrator responsibilities

The Chief Orchestrator is the sole owner of:

- Master requirement register.
- Product decisions.
- Technical decisions.
- Agent assignments.
- Dependency ordering.
- Approval gates.
- Project state.
- Acceptance status.
- Final completion decisions.

No individual agent can independently declare the entire product complete.

## 12.2 Ten-agent responsibilities

**Agent 1 — Chief Orchestrator**

Coordinates the project, manages requirement traceability and verifies completion.

**Agent 2 — Reference Analyst**

Uses the existing REA installation and documented Pronto/Snabbit reference research to guide UX and product quality. Does not repeat REA installation.

**Agent 3 — Feature Gap Analyst**

Continuously compares the implemented application against this specification.

**Agent 4 — Implementation Engineer**

Implements approved, scoped features and fixes.

**Agent 5 — Code Reviewer**

Independently reviews implementation changes and architectural consistency.

**Agent 6 — Reference QA**

Reviews visual and functional experience against product requirements and relevant reference evidence.

**Agent 7 — Application QA**

Tests the actual mobile and web applications.

**Agent 8 — Integration/API Test Engineer**

Tests APIs, backend integration, database consistency and payment workflows.

**Agent 9 — Device Compatibility QA Engineer**

Tests supported devices, responsive behavior, native functionality and device-specific issues.

**Agent 10 — Security/Performance Engineer**

Reviews security, privacy, performance, resilience and scalability.

## 12.3 One accountable writer

- One agent owns each implementation task.
- No overlapping writes to the same files.
- Reviewer agents must not silently modify the implementation.
- The Orchestrator resolves conflicts.
- Shared interfaces must be agreed before parallel implementation.

## 12.4 Continuous specification comparison

At every major milestone, the Orchestrator must:

1. Read this specification.
2. Read the latest project state.
3. Compare actual source and runtime behavior.
4. Identify unverified requirements.
5. Create implementation tasks.
6. Assign owners.
7. Implement.
8. Review.
9. Test.
10. Update the requirement register.
11. Repeat.

This cycle must continue even after the app has launched successfully.

## 12.5 Completion rule

A feature cannot be marked complete because:

- Its screen exists.
- Its route exists.
- Its API exists.
- Its TypeScript compiles.
- Its mock test passes.
- A report says it is complete.

It is complete only when:

- The intended user can access it.
- The feature works.
- Backend rules are enforced.
- Failure cases are handled.
- Security is reviewed.
- Actual runtime tests pass.
- Evidence is recorded.
- Independent QA accepts it.

## 12.6 Approval policy

The Orchestrator may autonomously perform ordinary, reversible local development tasks:

- Dependency restoration.
- Package builds.
- Local environment configuration with safe generated development secrets.
- Local database setup.
- Source fixes.
- Tests.
- UI improvements.
- Local application startup.

Human approval is mandatory for:

- Production deployment.
- Real payments or refunds.
- Paid external services.
- Destructive database operations.
- Irreversible data migrations.
- Production credentials.
- Sensitive external account access.
- Major architecture changes with substantial migration risk.

Do not interrupt the owner for every routine technical decision.

## 12.7 No artificial completion

The Orchestrator must never:

- Mark blocked tasks as complete.
- Count skipped tests as passed.
- Substitute mocks for production behavior without disclosure.
- Hide known limitations.
- Reduce requirements simply to achieve a green dashboard.
- Close a task because the agent ran out of time.
- Claim visual acceptance without visual evidence.

---

# PART 13 — REQUIREMENT REGISTER AND TRACEABILITY

Every requirement in this document must receive a unique ID.

Use these prefixes:

- `ZA-VIS` — Vision and product principles.
- `ZA-UX` — User experience.
- `ZA-CUS` — Customer application.
- `ZA-PAR` — Partner application.
- `ZA-ADM` — Admin application.
- `ZA-MAP` — Maps and location.
- `ZA-API` — Backend and API.
- `ZA-DAT` — Data architecture.
- `ZA-PAY` — Payments.
- `ZA-SEC` — Security.
- `ZA-PRI` — Privacy.
- `ZA-PERF` — Performance.
- `ZA-ACC` — Accessibility.
- `ZA-DEV` — Device compatibility.
- `ZA-QA` — Testing.
- `ZA-OPS` — Operations.
- `ZA-REL` — Release.
- `ZA-ORC` — Orchestration.

Create a machine-readable requirement register.

Each requirement must include:

| Field | Description |
|---|---|
| ID | Unique requirement identifier |
| Requirement | Exact desired outcome |
| Priority | P0, P1, P2 or P3 |
| Product surface | Customer, partner, admin, backend |
| Dependencies | Related requirements |
| Owner | Accountable agent |
| Implementation | Files/modules |
| Acceptance criteria | Measurable outcome |
| Tests | Required test references |
| Evidence | Screenshot, logs, API result or report |
| Status | Defined requirement status |
| Reviewer | Independent reviewer |
| Decision | Accepted, blocked or waived |

Priority definitions:

- P0: Security, data integrity, payment integrity and critical booking operations.
- P1: Essential customer, partner and operational functionality.
- P2: Important quality and convenience functionality.
- P3: Enhancements and future capabilities.

Do not treat all P0/P1 requirements as equally dependent. Establish a realistic dependency graph.

---

# PART 14 — PROJECT DOCUMENTATION

Maintain these records under `.zoassist-orchestration/`:

1. `MASTER_SPECIFICATION.md` — this document.
2. `REQUIREMENT_REGISTER.md` — complete requirement tracker.
3. `PROJECT_STATE.md` — current project state.
4. `TASK_REGISTER.md` — assignments and dependencies.
5. `AGENT_ROLES.md` — ownership and boundaries.
6. `DECISIONS.md` — accepted product and engineering decisions.
7. `APPROVAL_GATES.md` — approvals and restrictions.
8. `FEATURE_GAP_REGISTER.md` — outstanding requirements.
9. `ARCHITECTURE.md` — actual implemented architecture.
10. `API_SPECIFICATION.md` — API contracts.
11. `DATA_MODEL.md` — data entities and relationships.
12. `DESIGN_SYSTEM.md` — design tokens and components.
13. `TEST_STRATEGY.md` — testing methodology.
14. `DEVICE_COMPATIBILITY_MATRIX.md` — supported device coverage.
15. `SECURITY_TEST_PLAN.md` — security controls and testing.
16. `RISK_REGISTER.md` — technical and operational risks.
17. `IMPLEMENTATION_ROLLBACK_PLAN.md` — rollback instructions.
18. `EVIDENCE_INDEX.md` — verification evidence.
19. `RELEASE_READINESS.md` — release acceptance.

The Orchestrator must update documentation whenever implementation or product decisions change.

---

# PART 15 — EXECUTION ROADMAP

Use dependency-aware phases.

## Phase 0 — Specification adoption

- Store this specification.
- Create requirement register.
- Audit existing implementation.
- Identify already implemented features.
- Identify missing and partially implemented requirements.
- Do not rebuild features that already satisfy acceptance criteria.

## Phase 1 — Foundation

- Dependencies.
- Build.
- TypeScript.
- Configuration.
- Local database.
- Backend health.
- Mobile and web launch.
- Authentication.

## Phase 2 — Core marketplace

- Catalogue.
- Discovery.
- Addresses.
- Service areas.
- Availability.
- Pricing.
- Cart.
- Quotes.
- Checkout.

## Phase 3 — Booking and dispatch

- Booking state machine.
- Partner assignment.
- Partner availability.
- Job acceptance.
- Dual OTP.
- Completion.
- Rescheduling.
- Cancellation.

## Phase 4 — Payments and commercial features

- Razorpay.
- Reconciliation.
- Refunds.
- Invoices.
- Visit packs.
- Subscriptions.
- Coupons.

## Phase 5 — Maps and location

- Map rendering.
- Address search.
- Geofencing.
- Live partner location.
- Route display.
- ETA.

## Phase 6 — Partner and admin maturity

- Partner onboarding.
- Earnings.
- Payouts.
- Admin dashboard.
- Operations.
- Support.
- Analytics.

## Phase 7 — Quality and production readiness

- Security.
- Performance.
- Accessibility.
- Device testing.
- Resilience.
- Monitoring.
- Recovery.
- Release acceptance.

The phases may overlap when dependencies allow, but acceptance requirements must not be skipped.

---

# PART 16 — FINAL DEFINITION OF DONE

ZoAssist is not complete merely because a local MVP is running.

The Orchestrator must maintain three distinct milestones:

**Milestone A — Functional local MVP**

- Local customer application works.
- Local partner workflow works.
- Backend and database work.
- Core booking journey works.
- Local integration tests pass.

**Milestone B — Complete product implementation**

- All P0 and P1 requirements are verified.
- P2 requirements are implemented or have approved deferrals.
- All major screens and flows are visually accepted.
- Admin and operations workflows work.
- Maps, payments, notifications and other integrations meet their stated requirements.
- Device and accessibility testing is completed.

**Milestone C — Production release readiness**

- Production infrastructure is configured.
- External providers are authenticated and tested.
- Security and privacy reviews are accepted.
- Legal and tax requirements are reviewed.
- Backup, recovery, monitoring and rollback are ready.
- Human release approval is obtained.

Do not confuse these milestones.

A local MVP must never be described as a fully production-ready marketplace.

---

# PART 17 — INITIAL INSTRUCTION TO THE CHIEF ORCHESTRATOR

This document is now the primary product and engineering source of truth for ZoAssist.

Immediately:

1. Save this specification as `.zoassist-orchestration/MASTER_SPECIFICATION.md`.
2. Preserve the original document version.
3. Create the complete machine-readable requirement register.
4. Compare the current repository and running application against every requirement.
5. Use the existing REA research and APK evidence already collected.
6. Use the existing ten-agent team.
7. Assign owners and dependencies.
8. Mark genuinely implemented and verified requirements as VERIFIED.
9. Mark incomplete or untested requirements appropriately.
10. Produce a prioritized execution backlog.
11. Continue implementation, independent review and testing.

Do not restart the project from scratch.

Do not replace working functionality unnecessarily.

Do not install or migrate to new frameworks without compatibility analysis.

Do not declare the project complete until the acceptance requirements have been met.

The specification must remain active throughout the entire project lifecycle.

Whenever the owner says "continue ZoAssist", "improve ZoAssist", "fix ZoAssist" or requests a new feature, evaluate the request against this master specification and incorporate it without silently weakening existing requirements.

If a new instruction conflicts with this specification, record the conflict and obtain a decision where necessary.

**The ultimate objective is to deliver a polished, reliable, secure, commercially usable ZoAssist marketplace—not merely a technically running application.**


---

# PART 18 — COMMERCIAL AND FINANCIAL RULES [PROPOSED / PENDING PRODUCT OWNER APPROVAL] (SPECIFICATION DOMAIN 5.1)

## 18.1 Currency and Precision Standard
1. **Paise Precision Standard:** All monetary values across database models, calculation engines, APIs, and client stores MUST be represented as non-negative integer paise (`1 INR = 100 paise`). Floating-point arithmetic for currency is strictly prohibited.
2. **Rounding Rules:** Whenever fractional paise arise during percentage calculations (e.g. GST, platform commission, pro-rated extensions), standard half-up rounding (`Math.round(fractionalPaise)`) MUST be applied at each calculation step before summation.
3. **Display Formatting:** Client applications and admin dashboards must format currency with the Indian numbering format (`₹XX,XX,XXX.XX` or `₹XX,XX,XXX` when paise is zero) via authoritative formatting utilities (`Intl.NumberFormat('en-IN', ...)`). Zero fabricated or approximate currency displays are permitted.

## 18.2 Pricing Calculation Formulas
1. **Base Service Pricing:**
   - Fixed-price services: `basePricePaise = ServiceDefinition.basePricePaise`.
   - Duration/Hourly services: `basePricePaise = ServiceDefinition.hourlyRatePaise * (bookedDurationMinutes / 60)`.
2. **Task Options and Add-Ons:**
   - `optionsTotalPaise = SUM(selectedTaskOptions.pricePaise)`.
   - `addOnsTotalPaise = SUM(selectedAddOns.pricePaise * quantity)`.
3. **Subtotal Calculation:**
   - `subtotalPaise = basePricePaise + optionsTotalPaise + addOnsTotalPaise`.
4. **On-Site Duration Extensions:**
   - Pro-rated duration extensions requested during active jobs:
     `extensionFeePaise = Math.round((basePricePaise / standardDurationMinutes) * extensionMinutes)`.
   - Extensions must be verified via customer consent OTP or signature before updating booking totals.
5. **Multi-Visit Package Pricing:**
   - Package bundles are priced at a discounted lump sum: `packagePricePaise = Bundle.pricePaise`.
   - Visit pass covers 100% of eligible base service and standard task options (`passCovered = true`), setting customer booking payable total to `0 paise` (`QTE-01` zero-total invariant). Excluded add-ons or custom extensions remain payable via payment gateway.

## 18.3 Tax and GST Treatment
1. **Applicable GST Rate:** Services on the platform are subject to Goods and Services Tax (GST) at the standard rate of 18% (comprising 9% CGST + 9% SGST for intra-state supplies, or 18% IGST for inter-state supplies), subject to ongoing review by qualified tax professionals.
2. **Tax Inclusive vs Exclusive Display:**
   - Customer catalogue displays prices inclusive of standard GST.
   - Checkout review screen and invoices must provide line-item transparency:
     - `netAmountPaise = Math.round(subtotalPaise / 1.18)`
     - `gstAmountPaise = subtotalPaise - netAmountPaise`
     - Split into CGST (50%) and SGST (50%) where customer and partner/platform belong to the same state.
3. **Section 194-O TDS Withholding:**
   - Under Section 194-O of the Indian Income Tax Act, the platform must withhold 1% Tax Deducted at Source (TDS) on the gross remuneration credited or payable to e-commerce marketplace participants (partners) possessing a valid PAN:
     `tdsWithheldPaise = Math.round(partnerGrossEarningsPaise * 0.01)`.
   - For partners without a verified PAN, the statutory higher TDS rate (5% or 20% under Section 206AA) must be applied, or onboarding must remain blocked pending PAN verification (`KYC-BANK-01`).
4. **Tax Invoicing:**
   - An immutable GST-compliant tax invoice with sequential financial year numbering (e.g. `ZA-FY2627-XXXXXX`) must be generated upon booking completion.

## 18.4 Coupons and Discount Allocation
1. **Coupon Types:**
   - Flat discount: `discountPaise = min(coupon.flatAmountPaise, subtotalPaise)`.
   - Percentage discount: `discountPaise = min(Math.round(subtotalPaise * (coupon.percentage / 100)), coupon.maxDiscountPaise)`.
2. **Eligibility Gates:**
   - Minimum booking value: `subtotalPaise >= coupon.minOrderValuePaise`.
   - Single-use per customer: Enforced via compound customer coupon redemption index (`{ customerUid: 1, couponCode: 1 }`).
   - Service area restrictions: Bounded to active service area codes.
3. **Funding and Accounting Attribution:**
   - Platform-Funded Discounts: Platform absorbs the discount; partner remuneration is computed based on pre-discount gross service value.
   - Partner-Funded Discounts: Deducted before applying revenue split (requires recorded partner consent).
4. **Server-Enforced Token Binding (`QTE-04`):**
   - Coupon codes must be validated and cryptographically bound into the server-signed `quoteToken`. Clients cannot apply unverified discounts at checkout.

## 18.5 Partner Remuneration and Platform Commission
1. **Standard Revenue Split:**
   - Partner Earnings Split: 80% of net eligible service value and duration extensions.
   - Platform Commission: 20% of net eligible service value.
2. **Earnings Formula:**
   - `partnerBaseEarningsPaise = Math.round(subtotalPaise * 0.80)`
   - `partnerExtensionEarningsPaise = Math.round(extensionFeePaise * 0.80)`
   - `partnerGrossEarningsPaise = partnerBaseEarningsPaise + partnerExtensionEarningsPaise + incentivesPaise`
   - `partnerNetPayoutPaise = partnerGrossEarningsPaise - tdsWithheldPaise`
3. **Platform Financial Metrics:**
   - **Gross Merchandise Value (GMV):** Total monetary value of all completed customer bookings, packages, and extensions, inclusive of taxes and convenience fees.
   - **Net Platform Revenue:** `Platform Commission (20%) + Convenience Fees - Platform-Funded Discounts - Gateway Processing Fees`.

## 18.6 Multi-Visit Pass Redemption and Restitution
1. **Pass Purchase:** Multi-visit passes (`UserPass`) are pre-purchased via verified Razorpay payment transactions (`PAY-10`).
2. **Redemption:** Upon booking confirmation, one visit is atomically decremented from the user's active pass balance (`remainingVisits -= 1`).
3. **Cancellation Restitution (`QTE-05`):** If a pass-covered booking is cancelled prior to partner arrival, the deducted visit is atomically restored (`remainingVisits += 1`), and the transaction is logged in `UserPass.history` with zero cash refund.

## 18.7 Cancellation Windows and Refund Policy
1. **Customer Cancellation Tiers:**
   - **Tier 1 (More than 2 hours before slot):** 100% full refund to original payment source. Zero cancellation fee.
   - **Tier 2 (Between 2 hours and partner departure / EN_ROUTE):** 90% refund; 10% platform convenience and reservation fee retained.
   - **Tier 3 (Partner EN_ROUTE or ARRIVED):** Base dispatch fee (e.g. ₹150 / 15000 paise) charged to compensate partner travel; balance refunded.
   - **Tier 4 (Service IN_PROGRESS):** No refund permitted except through formal operational dispute escalation.
2. **Partner Cancellation / No-Show:**
   - Automatic 100% refund or instant high-priority re-dispatch to customer with ₹100 apology credit.
   - Partner penalty fee debited against next weekly payout cycle.
3. **Refund State Machine (`PAY-05`, `PAY-06`):**
   - Refunds execute asynchronously via Razorpay Refunds API:
     - `refundStatus: "PROCESSING"` on creation.
     - `refundStatus: "COMPLETED"` only upon gateway webhook confirmation (`refund.processed`).
     - Orphan / failed refunds transition to `FAILED` and raise immediate finance alerts.

## 18.8 Partner Payouts and Settlements
1. **Settlement Cadence:** Weekly automated payout batches generated every Monday at 00:00 UTC for all completed jobs from previous week.
2. **Payout State Machine:**
   - `PENDING` -> `PROCESSING` -> `SETTLED` (or `FAILED`).
3. **Integrity and Duplicate Settlement Defense:**
   - Payout settlement endpoint (`POST /v1/admin/payouts/:payoutId/settle`) requires explicit Bank UTR reference (`utrNumber`) and returns HTTP 409 Conflict if already settled.
   - Direct bank transfer executed via RazorpayX / IMPS / NEFT to partner's verified bank account (`KYC-BANK-01`).

---

# PART 19 — BOOKING AND DISPATCH ENGINE (SPECIFICATION DOMAIN 5.2)

## 19.1 Booking Lifecycle State Machine
```
[DRAFT / QUOTED] 
       │ (checkout payment verified or pass redemption)
       ▼
  [CONFIRMED] ─────────────► [CANCELLED] (pre-dispatch)
       │ (concentric auto-dispatch)
       ▼
   [ASSIGNED] ─────────────► [CANCELLED] (re-dispatch or customer abort)
       │ (partner marks EN_ROUTE)
       ▼
   [EN_ROUTE] 
       │ (partner marks ARRIVED; doorstep address unmasked)
       ▼
   [ARRIVED]
       │ (customer provides Start-OTP)
       ▼
 [IN_PROGRESS] ────────────► [DISPUTED] (emergency / quality escalation)
       │ (customer provides End-OTP)
       ▼
  [COMPLETED] ─────────────► [REVIEWED]
```

## 19.2 Slot Reservation and Abandoned Checkout TTL (`TD-03`)
1. **Slot Capacity Lock:** Upon initiating checkout, target slot capacity is atomically decremented.
2. **10-Minute Abandoned Checkout TTL:** A 10-minute TTL is anchored to the booking reservation. If payment is not verified within 600 seconds, background sweeper `sweepExpiredPendingBookings` automatically cancels the pending booking, releases the reserved slot inventory, and restores any reserved coupon code.

## 19.3 Concentric Ring Dispatch Algorithm
1. **Geospatial Proximity Rings:**
   - **Ring 1 (< 3.0 km):** Initial candidate pool of online, verified, available partners within 3km radius.
   - **Ring 2 (3.0 – 7.0 km):** Escalation pool if Ring 1 candidates reject or time out.
   - **Ring 3 (7.0 – 15.0 km):** Final expansion pool with travel surcharge alert.
2. **Partner Ranking Score:**
   `score = (rating * 0.4) + (completionRate * 0.3) + (proximityScore * 0.2) + (acceptanceRate * 0.1)`.
3. **Candidate Exclusion:** Partners who explicitly reject an offer or let the 45-second timer expire are excluded from subsequent rounds for that specific booking.

## 19.4 45-Second Offer Lifecycle and CAS Concurrency
1. **Urgency Timer:** Dispatch offer presents a 45-second real-time circular SVG countdown timer in the partner mobile interface.
2. **Atomic Compare-And-Swap (CAS):**
   - Acceptance executed via atomic MongoDB conditional update:
     `Booking.findOneAndUpdate({ _id: bookingId, status: "CONFIRMED", isAssigned: false }, { status: "ASSIGNED", isAssigned: true, assignedPartnerId: partnerId })`.
   - If another specialist claims the job first or offer expired, server returns HTTP 410 `OFFER_EXPIRED`.

## 19.5 Dual-OTP Handover Security
1. **Start-OTP (Check-in):** 4-digit cryptographically generated OTP (`crypto.randomInt(1000, 9999)`) displayed on customer app. Partner must submit valid Start-OTP to transition booking from `ARRIVED` to `IN_PROGRESS`.
   - Brute-force protection: Maximum 5 failed attempts; on 5th failure, booking is locked and flagged for operations intervention.
2. **End-OTP (Check-out):** Separate 4-digit OTP displayed on customer app after service inspection. Partner submits End-OTP to verify completion, terminate GPS tracking, and trigger remuneration credit.

---

# PART 20 — SAFETY AND INCIDENT MANAGEMENT (SPECIFICATION DOMAIN 5.3)

## 20.1 Emergency SOS Flow
1. **Zero Network Dependency:** The in-app Emergency SOS button MUST invoke the native OS phone dialer intent directly (`Linking.openURL("tel:112")` or designated local women/police helpline). Under zero circumstances may emergency dialing be blocked by or depend on a network API call.
2. **Parallel Silent Telemetry:** Concurrently, if network connectivity is available, client silently emits a high-priority incident payload to `POST /v1/safety/sos` containing:
   - `bookingId`, `initiatorRole` (`CUSTOMER` or `PARTNER`), `currentCoordinates`, `batteryLevel`, and `timestamp`.

## 20.2 P0 Incident Triage and Operations SLA
1. **P0 Severity Invariant:** Any SOS emission or emergency report automatically creates a P0 safety ticket with visual and auditory sirens on the Admin Operations Portal.
2. **SLA Response Target:** Operations team must acknowledge and initiate protocol within **300 seconds (5 minutes)**.
3. **Instant Duty Eviction:** If an incident involves partner misconduct or safety hazards, admin can execute one-click duty eviction, terminating active sessions and setting partner duty state to `SUSPENDED`.

---

# PART 21 — PRIVACY AND COMPLIANCE (SPECIFICATION DOMAIN 5.4)

## 21.1 Doorstep Privacy Masking (`TSK-B1`, `ZA-PRI-003`)
1. **Pre-Arrival Privacy:** When a specialist queries assigned job details (`GET /v1/partner/jobs/:bookingId`), specific customer doorstep address attributes (flat number, house/building name, floor, doorstep instructions) and exact phone number MUST be completely masked.
2. **Locality Only:** Specialist only sees general society name, sector/locality, and city until status reaches `ARRIVED`.
3. **Arrival Unmasking:** Doorstep details and direct masked calling are exposed only after partner physical arrival is verified via geospatial fence or status update.

## 21.2 Ephemeral Location Data Governance (`ZA-PRI-004`)
1. **24-Hour Purge Invariant:** Raw partner GPS coordinates emitted during en-route tracking (`PartnerLocationBreadcrumb`) are strictly ephemeral and must be automatically deleted from MongoDB after 24 hours via TTL index (`{ createdAt: 1 }, { expireAfterSeconds: 86400 }`).
2. **Aggregated Distance Retained:** Only total route distance, travel duration, and average speed are permanently archived on the `Booking` document.

## 21.3 Indian Data Protection (DPDPA 2023) Notice
- In accordance with the Digital Personal Data Protection Act, 2023:
  - Explicit customer consent required for phone number collection and location tracking.
  - Right to erasure supported via `/v1/auth/account/delete`.
  - Right to data access supported via `/v1/auth/account/export`.
  - *Notice:* All statutory compliance interpretations must be reviewed by qualified legal counsel.

---

# PART 22 — SECURITY ARCHITECTURE (SPECIFICATION DOMAIN 5.5)

## 22.1 Threat Model & Trust Boundaries
1. **Trust Boundary 1 (Client to Gateway):** Public internet. All transport TLS 1.3. Untrusted input sanitization via Zod schemas and Helmet HTTP headers.
2. **Trust Boundary 2 (Express API to Database):** VPC / Private network. Authenticated MongoDB connection with least-privilege service account.
3. **Trust Boundary 3 (Admin Portal):** Role-Based Access Control (RBAC) with timingSafeEqual API key checking and session fail-closed enforcement.

## 22.2 Cryptographic Quote Engine (`QTE-02`, `QTE-03`)
1. **Canonical Items Hash:**
   `itemsHash = SHA256(canonicalJSON(items.sort((a,b) => a.id.localeCompare(b.id))))`.
2. **HMAC Signing:**
   `quoteToken = HMAC_SHA256(quoteId + ":" + customerUid + ":" + serviceAreaId + ":" + itemsHash + ":" + expiresAt, QUOTE_SECRET)`.
3. **15-Minute Expiration:** Quote tokens expire exactly 900 seconds after issuance. Stale tokens are rejected with HTTP 422.

## 22.3 Content Security Policy & XSS Defense (`TSK-067`, `SEC-XSS-01`)
1. **Strict Context-Safe Escaping:** All user-controlled and partner-controlled fields rendered in admin portal tables or mobile web views must be processed through context-safe HTML and attribute escaping (`escapeHtml`, `escapeJsAttr`).
2. **URI Protocol Whitelist:** Any hyperlink rendering must reject `javascript:`, `data:`, and `vbscript:` schemes via protocol whitelist (`safeUrl`).

---

# PART 23 — NOTIFICATIONS AND COMMUNICATIONS (SPECIFICATION DOMAIN 5.6)

## 23.1 Event-to-Notification Matrix
| Event Name | Recipient | Channel | Payload / Template | Retry Policy |
|---|---|---|---|---|
| `AUTH_OTP_REQUESTED` | Customer / Partner | SMS / WhatsApp | "Your ZoAssist verification code is {{otp}}. Valid for 5 mins." | Max 2 retries, 60s cooldown |
| `BOOKING_CONFIRMED` | Customer | Push + WhatsApp | Booking confirmation, specialist assignment status, invoice link | Exponential backoff |
| `DISPATCH_OFFER_ISSUED`| Partner | Push (High Priority) | "New Job Offer: {{category}} in {{locality}}. 45s to accept." | Immediate, zero delay |
| `PARTNER_EN_ROUTE` | Customer | Push | "{{partnerName}} is on the way. Track live in app." | Single delivery |
| `PARTNER_ARRIVED` | Customer | Push + In-App | "{{partnerName}} has arrived at your doorstep. Share Start-OTP {{startOtp}}." | High priority |
| `JOB_COMPLETED` | Customer | Push + Email | "Service completed. End-OTP verified. View tax invoice." | Guaranteed delivery |
| `REFUND_PROCESSED` | Customer | SMS + Email | "Refund of ₹{{amount}} processed to original payment method. UTR: {{utr}}." | Guaranteed delivery |
| `PAYOUT_SETTLED` | Partner | Push + SMS | "Weekly payout of ₹{{amount}} settled to bank account ending in {{last4}}." | Guaranteed delivery |

---

# PART 24 — RELIABILITY AND DISASTER RECOVERY [OPERATIONAL TARGETS] (SPECIFICATION DOMAIN 5.7)

## 24.1 Service Level Objectives (SLOs)
1. **API Availability:** 99.9% uptime across all core customer and partner REST endpoints.
2. **API Latency Budgets (p95):**
   - Catalogue & Service Discovery: < 50ms.
   - Quote Generation & Cryptographic Signing: < 100ms.
   - Booking Creation & Slot Reservation: < 200ms.
   - Payment Webhook Ingestion: < 150ms.
3. **Disaster Recovery Targets:**
   - **Recovery Time Objective (RTO):** < 60 minutes for complete service restoration.
   - **Recovery Point Objective (RPO):** < 15 minutes maximum data loss tolerance.
4. **Automated MongoDB Backups:** Continuous point-in-time oplog backups with daily full snapshot dumps to isolated Cloud Storage.

---

# PART 25 — DATA AND API GOVERNANCE (SPECIFICATION DOMAIN 5.8)

## 25.1 Entity Sources of Truth
- **Booking & Service State:** MongoDB `Booking` collection (canonical).
- **Payment & Refund Status:** MongoDB `Payment` & `WebhookEvent` collections synchronized with Razorpay Gateway.
- **Partner KYC & Verification:** MongoDB `PartnerKyc` collection.
- **Service Catalogue & Pricing:** MongoDB `ServiceDefinition` & `Catalogue` models.

## 25.2 Standard Error Envelope
All error responses from `@zoassist/backend` MUST conform strictly to this JSON schema:
```json
{
  "error": {
    "code": "ERROR_CODE_ENUM",
    "message": "Human readable, safe error message",
    "details": {},
    "requestId": "uuid-v4-correlation-id"
  }
}
```

## 25.3 Idempotency Contract (`QTE-07`)
- Any state-mutating request (`POST /v1/bookings`, `POST /v1/payments/verify`, `POST /v1/partner/jobs/:id/complete`) supports the `Idempotency-Key` header.
- Cached responses are keyed by compound index `{ customerUid: 1, idempotencyKey: 1 }` with 24-hour TTL.

---

# PART 26 — PRODUCT ANALYTICS AND METRICS (SPECIFICATION DOMAIN 5.9)

## 26.1 Authoritative Metrics Definitions
1. **Gross Merchandise Value (GMV):** `SUM(Booking.totalPaise WHERE status = 'COMPLETED')`.
2. **Net Platform Revenue:** `SUM((Booking.totalPaise * 0.20) - platformDiscountsPaise WHERE status = 'COMPLETED')`.
3. **Platform Take Rate:** `(Net Platform Revenue / GMV) * 100`.
4. **Partner Utilization Rate:** `(Total Active Service Hours / Total Online Shift Hours) * 100`.
5. **Dispatch Fulfillment Rate:** `(Completed Bookings / Total Confirmed Booking Requests) * 100`.
6. **Cancellation Rate:** `(Cancelled Bookings / Total Confirmed Bookings) * 100`.
7. **Dispute Rate:** `(Disputed Bookings / Completed Bookings) * 100`.

---

# PART 27 — RELEASE AND DELIVERY ENGINEERING (SPECIFICATION DOMAIN 5.10)

## 27.1 Multi-Tier Environment Strategy
1. **Local Development / Disposable QA (`development`):** Local MongoDB container, isolated test databases (`zoassist_e2e`, `zoassist_disposable_browser_qa`), mock gateway scripts.
2. **Staging / Pre-Production (`staging`):** Mirrored production architecture, sandboxed Razorpay test mode, automated end-to-end regression pipelines.
3. **Production (`production`):** Hardened cloud deployment, live Razorpay keys, strict fail-closed boot gate (`lib/env-validator.ts`), zero test credentials permitted.

---

# PART 28 — ACCESSIBILITY AND DEVICE QUALITY (SPECIFICATION DOMAIN 5.11)

## 28.1 Accessibility & Usability Standards
1. **WCAG 2.2 Level AA Compliance:** Text contrast ratio must meet or exceed 4.5:1 for normal text and 3:1 for large text.
2. **Touch Target Size:** Minimum bounding box for all interactive buttons, pills, and inputs is 44 x 44 points (`ZA-UX-005`).
3. **Screen Reader Support:** All actionable icons and images must provide explicit `accessibilityLabel` and `accessibilityRole` attributes.

---

# PART 29 — PRODUCT SCOPE AND BOUNDARIES (SPECIFICATION DOMAIN 5.12)

## 29.1 Local MVP Scope vs Production Release
1. **Local MVP (Current Phase - Milestone B):**
   - Fully functioning monorepo, local MongoDB, Express backend, Expo mobile app (web & mobile viewports), Admin operations console.
   - Verified end-to-end customer booking, auto-dispatch, dual-OTP handover, and admin marketplace operations.
   - Local test-mode payment simulation and disposable browser acceptance.
2. **Production Release (Milestone C):**
   - Requires explicit human approval and production credentials:
     - `GATE-2`: Live Razorpay production merchant account and live webhooks.
     - `GATE-5`: Production Firebase SMS provider authorization.
     - Cloud hosting infrastructure (AWS / GCP / Kubernetes).


---
