# ZoAssist Mobile App

Customer-facing React Native application for the ZoAssist home-services platform.

Built with Expo SDK 52, Expo Router, TypeScript, and React Query.

For cross-team architecture, security, customer journeys, and release
procedures, see the [engineering documentation](../../docs/README.md).

## Local development

```bash
# From ZoAssist_App root:
npm install

# Copy environment file:
cp apps/mobile/.env.example apps/mobile/.env.local
# Fill in EXPO_PUBLIC_API_URL with your backend URL (default: http://localhost:4000/v1)

# Start backend:
npm run dev:backend

# Start Expo:
npm run dev:mobile
# or directly:
cd apps/mobile && npx expo start
```

### Worker app and demo accounts

`npm run dev` (repo root) also serves the **worker app on its own origin, http://localhost:8082**. It is a same-origin proxy to the Expo bundler, so worker login, refresh and deep links stay on 8082. Native worker builds can set `EXPO_PUBLIC_APP_ROLE=worker`.

Local-only demo worker and demo customer logins, and the seed command, are in
[docs/engineering/local-demo-accounts.md](../../docs/engineering/local-demo-accounts.md).

## Product and engineering boundaries

- The app is a customer channel; commercial totals and serviceability are
  authoritative on the backend.
- Do not add production credentials to `.env.local`, source control, screenshots,
  or support tickets.
- Customer-facing copy should use customer and service-professional language,
  not internal identifiers, database terms, or implementation details.

## Stack
- **Expo SDK 52** — managed workflow
- **Expo Router** — file-based navigation
- **React Query** — server state and caching
- **Zustand** — auth session and UI state
- **NativeWind** — Tailwind styling for React Native
- **Firebase JS SDK** — authentication
- **react-native-razorpay** — payment checkout
