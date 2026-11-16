# ZOASSIST — DEVICE COMPATIBILITY & MOBILE QA MATRIX [RECONCILED]
**Document Reference:** `ZO-QA-001`  
**Version:** 1.1.0  
**Author:** Device Compatibility & Mobile QA Engineer (Agent 9)  
**Status:** **PROPOSED & AWAITING USER APPROVAL AT GATE 3**  
**Date:** 2026-11-14

---

## 1. Operating System & SDK Baseline

| OS Version | Android API Level | Distribution Target | Support Status | Key System Behaviors & Constraints |
|---|---|---|---|---|
| **Android 15** | API 35 | Primary (Newest) | **Fully Supported** | Target SDK. 16KB page alignment ready, edge-to-edge layout mandatory. |
| **Android 14** | API 34 | Primary | **Fully Supported** | Explicit runtime permissions; background location limitations. |
| **Android 13** | API 33 | Primary | **Fully Supported** | Explicit runtime `POST_NOTIFICATIONS` permission prompt required before push notifications. |
| **Android 12 / 12L** | API 31–32 | Secondary | **Fully Supported** | Approximate vs Precise location permission toggle. Customer app handles coarse location gracefully with banner. |
| **Android 11** | API 30 | Secondary | **Fully Supported** | Package visibility filtering (`<queries>` required for external maps and UPI intent schemes). |
| **Android 10** | API 29 | Minimum (Base) | **Minimum Supported Target** | Scoped storage, dark mode theme support. |

---

## 2. Customer Mobile App Architecture (`apps/mobile/`)

- **React Native Version:** `0.76.5`
- **Expo SDK Version:** `SDK 52`
- **JavaScript Engine:** Hermes (Precompiled Bytecode enabled)
- **Architecture:** React Native New Architecture (Bridgeless mode, TurboModules enabled)
- **Compile SDK:** 35
- **Min SDK:** 24 (Android 7.0)

---

## 3. Location Permissions & Phase Scoping

### 3.1 Customer Mobile App (`apps/mobile/`)
Customer location permission is strictly foreground:
- Requests `ACCESS_FINE_LOCATION` on map/address picker.
- If user grants approximate location (`ACCESS_COARSE_LOCATION`), app renders a warning banner ("Enable precise location for 15-min delivery") and falls back to manual society/pincode selection without crashing.

### 3.2 Partner Tracking Service Scoping (Reconciled with HLD)
- **Phase 1–5 Scope (Existing):** Partner operations are served via Partner Web/PWA or backend REST endpoints (`POST /v1/partner/location`).
- **Future Roadmap Scope:** When a dedicated native Android Partner Mobile App is developed, it must declare `FOREGROUND_SERVICE_LOCATION` and `android.permission.FOREGROUND_SERVICE` for continuous background location transmission while on duty.

---

## 4. OEM Custom Power Management Tiers

| OEM Profile | Threat Level | Failure Mode | Mitigation Strategy |
|---|---|---|---|
| **Samsung (One UI)** | Medium | App placed into "Sleeping apps" after 3 days of non-usage. | Detect `isIgnoringBatteryOptimizations()`; prompt user/partner to whitelist ZoAssist during onboarding. |
| **Xiaomi (MIUI / HyperOS)** | High | Restricts background location updates when screen is locked. | Deep-link to MIUI "Autostart" and "No restrictions" battery settings in partner interface. |
| **Stock (Google Pixel / Motorola)** | Low | Respects standard Android foreground/background contracts. | Standard Android WorkManager implementation. |
