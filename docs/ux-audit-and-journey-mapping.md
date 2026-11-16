# ZoAssist — UX Audit, Customer Journeys & Experience Backlog

**Author:** ZoAssist Product Experience & Architecture Team  
**Standards Benchmark:** Urban Company, Zomato, Swiggy, Pronto, Snabbit, Flipkart  
**Target Viewport:** 393 × 852 logical pt/dp (iOS & Android adaptive safe-area layout)
**Status:** Product and engineering working baseline; validate observations on
the current release candidate before implementation

This document uses commercial and customer-experience terminology so it can be
shared across product, design, engineering, operations, and customer support.
The remediation items are recommendations, not evidence that a feature is
absent from the current build. Confirm each item against the app and automated
tests before scheduling work.

---

## 1. Executive UX Audit & Prioritised Problem Matrix

| Screen / Flow | Current Problems Observed | Architectural Root Cause | Expected Consumer Behavior | Recommended Interaction Flow | Required Changes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Location & Address Selection** | • Map pin placement missing.<br>• Unreliable geocoding.<br>• Hardcoded Greater Noida sectors chips.<br>• Selected address does not persist reliably across app restarts. | `useLocationStore` does not store a local `savedAddresses` array. No interactive map view component existed in `app/location`. Reverse geocoding error fallback was unhandled. | User taps location pill → can search, tap "Use Current Location", or move a pin on an interactive map. Resolved address is auto-populated into structured flat/tower fields. | Tap header → Location sheet with: GPS button, Interactive Map button, Saved Addresses list, and Search input. | Add interactive map pin picker (`/location/map`). Wire `savedAddresses` persistence into Zustand + backend sync. |
| **Customer Profile (`account.tsx`)** | • Exposes raw Firebase UID (`User ID: ...`).<br>• Hardcoded build copy (`ZoAssist v1.0.0 · Universal Multi-City Edition`).<br>• Outdated visual list. | Profile view was treating internal authentication object properties as UI copy. | Clean account hub displaying customer display name, verified phone badge, saved addresses, invoices, and privacy settings. Zero internal IDs. | Redesign as modern consumer account hub with quick action cards, verified mobile pill, support tickets, and account deletion request. | Remove UID completely from UI. Redesign `account.tsx` with clear information hierarchy. |
| **Category & Service Discovery (`services.tsx`)** | • Basic flat list of cards.<br>• Generic search filter.<br>• Lack of visual categorization or contextual merchandising. | Route was treated as a secondary dump rather than a primary discovery hub. | Interactive category pills, popular task highlights, visual service cards with inclusions/duration badges, and direct "Add" or "Customize" CTA. | Sticky horizontal category filter bar + grid of rich service cards with real imagery, price tags, and inclusions. | Redesign `(tabs)/services.tsx` with category tabs, search, and rich card layouts. |
| **Cart & Pricing Recalculation (`cart/index.tsx`)** | • Cart state reset on page refresh.<br>• Generic AI copy in price change alerts ("Price updated by admin").<br>• Incomplete address change re-validation. | `useCartStore` was missing `persist()` middleware with AsyncStorage. Copy strings used developer terminology. | Cart preserves items across restarts. Address changes trigger server-side re-validation and clear disclosure. | Persistent cart store + customer-oriented change notices ("The price for this service has changed. Review the updated total before continuing."). | Add `persist` to `useCartStore`. Update copy across cart and modal dialogs. |
| **Customer Language & Microcopy** | • Internal terminology exposed: "Transparent rates — per task, hourly, or per unit", "Universal Multi-City Edition", "Price updated by admin". | Copy strings were written as functional specifications rather than natural consumer messaging. | Natural, helpful, concise language: "Popular household services", "Help with everyday tasks", "Service available at your address". | Systematically audit and replace all internal terminology across every screen. | Clean string audit in `home.tsx`, `account.tsx`, `index.tsx`, and `location/index.tsx`. |

---

## 2. Consumer App Interaction Patterns (Indian Market Benchmark)

### 2.1 Location Selection & Map Pin (Urban Company / Swiggy)
- **Header Pill:** Always displays the active locality and city (e.g., `Sector Alpha 1, Greater Noida`). Tapping it instantly opens the location selector bottom sheet.
- **Three-Tier Location Entry:**
  1. *Use Current Location (GPS):* 1-tap with permission prompt, instantly reverse geocodes.
  2. *Interactive Map with Pin:* Full-screen or large modal map with a fixed center marker pin. Dragging the map updates coordinates in real time. Floating card reveals resolved building/street name with a "Confirm Location" button.
  3. *Saved Addresses:* One-tap selection from "Home", "Work", or "Other".
- **Structured Address Form:** Splits into:
  - *Location Details:* Flat/House/Floor No., Apartment/Building/Society name, Landmark.
  - *Tag:* Home, Work, Friends/Family, Other.
  - *Entry/Service Instructions:* Gate code, elevator instructions, shoe rack preferences.

### 2.2 Category & Service Discovery (Urban Company / Pronto)
- **Top Filter Pills:** Sticky horizontal scroll (`All`, `Everyday Cleaning`, `Kitchen Care`, `Bathroom Care`, `Utensils`, `Laundry & Ironing`, `Deep Cleaning`).
- **Service Card Hierarchy:**
  - Hero imagery or cohesive vector badge.
  - Bold service title (`General Housekeeping`).
  - Duration or scope badge (`Min. 1 hr • Billed hourly`).
  - Price per unit or hourly estimate (`₹149/hour`).
  - Tactile "+ Add" button with instant quantity stepper state transition (`[- 1 +]`).

### 2.3 Customer Account Hub (Flipkart / Zomato / Urban Company)
- **User Banner:** Initials avatar, customer display name, verified phone number with green verified shield badge.
- **Zero Internal Identifiers:** No UUIDs, Firebase UIDs, database primary keys, or token strings.
- **Action Modules:**
  - *Orders & Services:* My Bookings, Recurring Passes, Invoices.
  - *Settings:* Saved Addresses, Notification Preferences.
  - *Trust & Support:* Help Centre, Support Tickets, Privacy Policy, Terms of Service.
  - *Account Lifecycle:* Sign Out, Delete Account Request.

---

## 3. Mandatory Customer Journeys (Mapped)

```
[ Journey A: First-Time Customer ]
App Launch ──► Location Permission ──► Geocode Address ──► Serviceability Check (Active)
     │                                                              │
     ▼                                                              ▼
Browse Categories ◄──────────────────────────────────────── Home Screen
     │
     ▼
Select Task / Duration ──► Add to Cart ──► Cart Review ──► Select Slot
     │
     ▼
Confirm Address ──► HMAC Quote Verification ──► Booking Confirmed ──► Booking Details

─────────────────────────────────────────────────────────────────────────────

[ Journey B: Returning Customer ]
App Launch ──► Persistent Address Restored ──► Home Screen (Refreshed Catalogue)
     │
     ▼
View Past Bookings / Rebook ──► Quick Cart ──► Instant Checkout

─────────────────────────────────────────────────────────────────────────────

[ Journey C: Saved Address Selection ]
Header Pill Tap ──► Location Modal ──► Select "Home" ──► Update Authoritative Location
     │
     ▼
Refresh Dependent Queries (Catalogue, Bundles, Serviceability) ──► Home Screen

─────────────────────────────────────────────────────────────────────────────

[ Journey D: Map Pin Placement ]
Location Screen ──► "Set on Map" ──► Interactive Map ──► Move Pin
     │
     ▼
Reverse Geocode Coordinates ──► "Confirm Location" ──► Complete Address Form
     │
     ▼
Save Address to Store & Backend ──► Re-check Serviceability ──► Return to Flow

─────────────────────────────────────────────────────────────────────────────

[ Journey E: Cart Management ]
Add Items ──► Open Cart ──► Update Stepper / Remove Items ──► Recalculate Subtotal
     │
     ▼
Apply Coupon (e.g. WELCOME50) ──► Review Tax & Fee Breakdown ──► Proceed to Checkout

─────────────────────────────────────────────────────────────────────────────

[ Journey F & G: Booking & Partner Dispatch ]
Confirmed Booking ──► Status: "Finding a Professional" ──► "Professional Assigned"
     │
     ▼
"En Route" (Live Tracking Available) ──► "Arrived" ──► "In Progress" (Start OTP)
     │
     ▼
"Completed" (Completion OTP) ──► GST Invoice Available ──► Submit 5-Star Review
```

---

## 4. Architectural Remediation Plan

1. **State Persistence (`useLocationStore` & `useCartStore`):**
   - Add `savedAddresses: SavedAddress[]` to `useLocationStore` with full CRUD actions (`addSavedAddress`, `updateSavedAddress`, `removeSavedAddress`, `setSavedAddresses`).
   - Add `persist` middleware to `useCartStore` so cart items survive app reloads.
2. **Interactive Map Screen (`apps/mobile/app/location/map.tsx`):**
   - Real interactive map with pan, zoom, central draggable pin, live reverse geocoding, and smooth handoff to the address completion modal.
3. **Customer Profile Hub (`apps/mobile/app/(tabs)/account.tsx`):**
   - Redesign with verified phone badge, profile edit modal, saved addresses shortcut, invoices, support, zero Firebase UID, and natural consumer wording.
4. **Category Discovery Redesign (`apps/mobile/app/(tabs)/services.tsx`):**
   - Category filter pills, popular task highlights, rich service cards with high-res photography, task duration badges, and direct cart interaction.
5. **Customer Copy Audit:**
   - Remove all generic AI copy, developer labels, and internal feature phrasing across all screens.
