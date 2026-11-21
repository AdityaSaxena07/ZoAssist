# Payments: local Razorpay sandbox setup

Local development only. Never put live keys (`rzp_live_…`) on a development machine: the backend refuses them outside production, and refuses test keys in production.

## How payment works now

1. The customer taps **Confirm & Pay**. Checkout first reads `GET /v1/payments/config`. If online payment is unavailable, the button is disabled and no booking is created.
2. `POST /v1/bookings` creates the booking in **PENDING_PAYMENT** state, at the server-verified quote total. The only booking confirmed at creation is one fully covered by a redeemed pass.
3. `POST /v1/payments/orders` creates (or reuses) a Razorpay order for exactly `booking.totalPaise`. Any amount the client sends is ignored. Double taps and retries reuse the same order.
4. Checkout opens Razorpay Checkout. The customer pays, cancels or is declined.
5. `POST /v1/payments/verify` checks the HMAC signature, that the order is bound to this booking and customer, and the amount and currency. It then moves the booking `PENDING_PAYMENT → CONFIRMED / PAID` with a compare-and-set.
6. The `payment.captured` webhook and `POST /v1/payments/reconcile/:bookingId` go through the same settlement code (`services/payment-settlement.ts`). Duplicates, replays and races confirm exactly once.
7. A worker is offered the booking only after payment is settled. Both auto and admin dispatch check this.

`ZOASSIST_TEST_MODE=true` no longer waives payment anywhere. It only enables the local demo OTP.

## Environment variables (`apps/backend/.env`)

| Variable | Value | Purpose |
|---|---|---|
| `RAZORPAY_KEY_ID` | `rzp_test_…` from Dashboard → Test Mode → API Keys | Public key id, sent to checkout |
| `RAZORPAY_KEY_SECRET` | the matching test secret | Signs orders and verifies payment signatures. Server only. |
| `RAZORPAY_WEBHOOK_SECRET` | any strong string; set the same value on the webhook in the Dashboard | Verifies `x-razorpay-signature` on webhooks |

Set all three, or none. Deployed environments refuse to boot with a partial set.

Without these variables the app still runs. `/v1/payments/config` reports `enabled: false` with code `PAYMENT_GATEWAY_NOT_CONFIGURED`, checkout says online payment isn't available, and every payment endpoint returns HTTP 503. Nothing is ever marked paid.

## Getting test keys

1. Sign in to the Razorpay Dashboard and switch to **Test Mode**.
2. Go to **Account & Settings → API Keys → Generate Test Key**.
3. Put the key id and secret in `apps/backend/.env`, then restart the backend.
4. Check: `curl localhost:4000/v1/payments/config` should return `"enabled":true,"mode":"test"`.

## Test payment methods (Razorpay test mode)

From Razorpay's docs ([test cards](https://razorpay.com/docs/payments/payments/test-card-details), [test UPI](https://razorpay.com/docs/payments/payments/test-upi-details)):

- **UPI success:** `success@razorpay`
- **UPI failure:** `failure@razorpay`
- **Card:** `4100 2800 0000 1007`, any future expiry, any CVV. Enter any 4–10 digit OTP on the bank page.

## Webhooks (optional locally)

Client verification and reconcile confirm bookings without webhooks. To exercise webhooks too:

1. Expose the backend with a tunnel, for example `ngrok http 4000`.
2. In Dashboard → Test Mode → Webhooks, add `https://<tunnel>/v1/payments/webhook`.
3. Set the secret to your `RAZORPAY_WEBHOOK_SECRET` and enable `payment.captured`, `payment.failed`, `order.paid`, `refund.created` and `refund.processed`.

## Browser E2E without Razorpay (stub gateway)

`docs/engineering/evidence/payment-worker-ux-2026-11-21/` contains:

- `stub-gateway.mjs`: a local stand-in for the Razorpay REST API and the hosted checkout.
- `checkout-e2e.mjs`: a CDP driver that pays through the real customer web app and the real backend code against `zoassist_e2e`.

The backend reaches the stub through `RAZORPAY_API_BASE_URL=http://127.0.0.1:4199`. That override is honoured only for loopback hosts and never in production. It is QA tooling, not Razorpay: it proves the ZoAssist client and server integration, not Razorpay's behaviour.

## Troubleshooting

| Symptom | Cause |
|---|---|
| "Online payment isn't available" | Keys missing, or a `rzp_live_` key outside production (`code` in `/v1/payments/config` says which) |
| "Couldn't open payment" on web | `checkout.razorpay.com` blocked by a content blocker or no network |
| "Couldn't open payment" on Android or iOS | Expo Go cannot load `react-native-razorpay`; use a development build (`expo run:android`) |
| Booking stuck in PENDING_PAYMENT after paying | The webhook was not delivered and the app closed before verify. Tap **Check payment status** on the booking (reconcile). |
