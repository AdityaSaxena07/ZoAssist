# Local demo accounts (development only)

These accounts exist only on a developer machine. They work only when **all** of these hold:

- `NODE_ENV` is `development`, `dev`, `local` or `test`;
- `ZOASSIST_TEST_MODE=true` is set in `apps/backend/.env`;
- the database is a local (loopback) MongoDB.

Production refuses to boot with `ZOASSIST_TEST_MODE=true`, and the demo seed refuses to run there. Do not copy these details into public or production documentation.

## Apps and ports

| App | Local URL |
|---|---|
| Customer web app | http://localhost:8081 |
| Worker (specialist) web app | http://localhost:8082 (its own origin; it never redirects to :8081) |
| Admin console | http://localhost:4000/admin/ |
| Worker app on a phone (Expo Go) | `exp://<LAN-IP>:8081/--/partner/login` |

Start everything with `npm run dev` from the repo root. Port 8082 is a same-origin proxy to the Expo bundler (`scripts/worker-web-proxy.mjs`), so login, refresh, deep links and logout all stay on 8082.

## Demo worker: "Meera (Demo)"

```bash
npm run seed:demo-worker --workspace=apps/backend
```

The seed is idempotent: running it again resets the demo worker's data to a fresh state. To seed a QA database, pass its URI explicitly, for example:

```bash
MONGODB_URI=mongodb://127.0.0.1:27017/zoassist_e2e MONGODB_DB_NAME=zoassist_e2e NODE_ENV=development \
  npm run seed:demo-worker --workspace=apps/backend
```

**Login:** open http://localhost:8082. In development mode, you can authenticate in two ways:

1. **One-Click "Login as Demo Worker" Button:**
   - A clearly visible **"Login as Demo Worker"** button is displayed inside the "LOCAL DEV TESTING" card.
   - Clicking it calls `POST /v1/partner/auth/demo-login`, establishes a signed partner JWT session, and immediately navigates to `/partner/dashboard` staying on port 8082.
2. **Step-by-Step OTP Flow:**
   - Click **"Autofill Demo Phone (90000 00001)"** or enter phone `90000 00001`.
   - Tap *Send Verification Code* to trigger `POST /v1/partner/auth/request-otp`.
   - In dev mode, a green banner appears: `DEMO worker account (local dev). Code: 123456`.
   - Tap **"Autofill & Verify"** or enter **123456** manually to complete login via `POST /v1/partner/auth/verify-otp`.
   - Includes full support for "Change phone: +91 9000000001", resend cooldown timer, and attempt limits.

### Dev-Only Backend Endpoints

- `GET /v1/partner/auth/demo-config`: Returns `{ enabled: true, phone, formattedPhone, name, otp, isSeeded, seedCommand }` in local dev/test mode. Returns `{ enabled: false }` outside permitted environments.
- `POST /v1/partner/auth/demo-login`: Server-authoritative one-click login endpoint gated by `isLocalDemoPartnerLoginAllowed()`. Rejects with 403 `DEV_DEMO_DISABLED` in production or non-test environments, and 404 `DEMO_WORKER_NOT_SEEDED` if unseeded.

The demo code goes through the normal OTP flow: the challenge expires, allows limited attempts and works once. It applies only to this phone, only to a profile flagged `isDemoAccount` (set only by the seed), and only in local test mode. Real partners always get random codes.

### What you can demo

| Screen | Seeded data |
|---|---|
| Dashboard | On duty, with today's job accepted. The card leads with "Next: start trip". |
| Active job | `BK-DEMOW-TODAY`. The seed prints its start and end codes, so you can walk through en route → arrived → start code → in progress → end code. |
| Upcoming | `BK-DEMOW-TOMORROW` (assigned) |
| History | 4 completed visits, 3 with published demo reviews (rating ≈ 4.7) |
| Earnings | Built from the completed demo visits. Labelled **simulated**. |
| Schedule | Default Mon–Sat 09:00–19:00 shift, editable |
| Profile & documents | Verified synthetic documents. No bank account, so no payout can target the account. |

To show a live job offer, either book as the demo customer near Greater Noida (see below) while Meera is online, or assign a confirmed, paid booking to *Meera (Demo)* from the admin console's Bookings page.

### What the demo data is, and is not

- Everything is labelled. Ids start with `DEMOW`, the name says "(Demo)", and the app shows a DEMO badge.
- Bookings are `isTestBooking` (excluded from admin metrics). Their payment status is `WAIVED`, never `PAID`.
- There are no Payment and no PartnerPayout records. Demo earnings are simulated, and no money moves.
- No other partner is approved or changed.

## Demo customer

Phone **99999 99999**, code **123456**. Uses the same local-only gate (`isLocalDemoOtpAllowed`).

Checkout needs Razorpay **test** keys to take a payment. Without them, checkout explains that online payment is unavailable and creates no booking. See [payments-sandbox-setup.md](payments-sandbox-setup.md).
