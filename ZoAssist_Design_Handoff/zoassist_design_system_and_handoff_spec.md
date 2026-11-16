# ZoAssist — Complete Mobile App UI/UX Design System & Google Antigravity Implementation Handoff Specification (Admin-Configurable Pricing Edition)

**Product:** ZoAssist Customer Mobile Application (Android & iOS — React Native / Expo)  
**Initial Operational Market:** Configured Active Localities in Greater Noida, Uttar Pradesh, India (e.g., Alpha 1, Alpha 2, Beta 1, Sector Pi-1/2, Pari Chowk; PIN 201310 / 201308)  
**Target Reference Viewport:** 393 × 852 logical pt/dp (iOS & Android adaptive safe-area layout)  
**Core Commercial Rule (Updated for Admin-Configurable Pricing):** Service pricing models, rates, units, minimum durations, billing increments, and compatibility rules are **dynamically configured per service by the administrator via the backend/admin portal**. The customer app supports four admin-configurable pricing models—`FIXED_TASK`, `HOURLY`, `QUANTITY_UNIT`, and `HYBRID`—without hardcoding permanent rates or assuming a single billing model across all services.

## 1. Screen Impact Audit: Which Screens Change vs. Remain Unchanged

### 1.1 Screens Updated for Admin-Configurable Pricing (24 Screen IDs + 1 Edge State)
| Screen Category | Updated Screen IDs | Summary of Minimum Required Changes |
| :--- | :--- | :--- |
| **1. Service Catalogue & Cards** | `B01`, `B02`, `B03`, `B04` (+ `A02` value-prop copy & `F01` recurring preview) | `ZAServiceCard` and `ZAPriceDisplay` dynamically format the admin-configured model: `₹149 per task` (`FIXED_TASK`), `₹149/hour` (`HOURLY`), `₹20 per garment` (`QUANTITY_UNIT`), or `₹99 base + ₹20/unit` (`HYBRID`). Replaces fixed-only subtitles with *"Transparent rates — per task, hourly, or per unit"*. |
| **2. Service Details** | `B05`, `B06`, `B07`, `B08`, `B09`, `B10`, `B11` (+ `F02`) | `B05` adapts its selector and pricing header to `service.pricingModel`: Fixed-price services show task/variant price; Hourly services show hourly rate (`₹149/hour`), configured duration selector (`1 hr`, `2 hrs`, `3 hrs`), minimum duration, and billing increment rules (`30-min increments`); Quantity-based services show unit price (`₹20 per garment`) and `ZAQuantityStepper`; Hybrid services show base charge + variable unit/hourly rate. |
| **3. Cart** | `C01` | Supports mixed pricing models in the same cart when compatible (`canCombineInCart: true`). Clearly itemizes each charge (`Fixed Price`, `Hourly Rate × Est. Duration`, `Quantity Rate × Units`) and separates `Confirmed Fixed & Quantity Subtotal` from `Estimated Hourly Subtotal`. |
| **4. Checkout & Scheduling** | `C08` (+ `C07` slot helper note & `F04`) | `C08` displays the complete price breakdown and explicitly distinguishes **Confirmed Charges** (fixed & quantity items) from **Estimated Hourly Charges** (where final amount depends on actual billable duration), culminating in **Estimated Total Payable** (when hourly items are present) or **Confirmed Total Payable** (when all items are fixed/quantity). |
| **5. Booking Details & Invoice** | `C12`, `C14`, `C17`, `D01`, `D02`, `D08` | Displays each booked service's applicable admin rate (`₹169/task`, `₹149/hour`, `₹20/garment`), booked quantity or actual billable duration (`1 hr 30 mins actual billable duration`), and the finalized invoice amount (`D08`). |
| **6. Price Changes** | `C03` (`State S18`) | When an administrator updates a service's rate, pricing model, or billing rule prior to booking confirmation, `C03` displays the previous vs. updated rate/estimate and requires explicit customer acceptance before continuing. |

### 1.2 Screens Remaining 100% Unchanged (39 Screen IDs + 17 Edge States)
- **Phase A (Location, Waitlist & Auth):** `A01` (Splash), `A03` (Location Permission), `A04` (Location Search), `A05` (Serviceability Active), `A06` (Coming Soon in Your Area), `A07` (Waitlist Registration), `A08` (Mobile Auth), `A09` (OTP Verification), `A10` (Basic Profile Setup).
- **Phase C (Empty Cart, Addresses, Date, Payment & Post-Booking Actions):** `C02` (Empty Cart), `C04` (Address Selection), `C05` (Add/Edit Address), `C06` (Date Selection), `C09` (Payment Method), `C10` (Payment Pending), `C11` (Payment Failed), `C13` (Booking Request Awaiting Confirmation), `C15` (Booking Cancellation), `C16` (Rescheduling).
- **Phase D (Cancelled/Empty Bookings, Profile & Settings):** `D03` (Cancelled Bookings), `D04` (No Bookings), `D05` (Profile & Account), `D06` (Saved Addresses), `D07` (Notification Preferences).
- **Phase E & F (Support, Feedback & Recurring Schedule/Management):** `E01` (Help Centre), `E02` (Contact Support), `E03` (Report a Service Issue), `E04` (Support Ticket Status), `E05` (Rating & Feedback), `F03` (Recurring Schedule Selection), `F05` (Manage Recurring Plan), plus Reusable States `S01`–`S17`.

## 2. Updated Reusable Components for Admin-Configurable Pricing

Only **5 existing components** require prop extensions to support admin-configured pricing models; all other 20 components remain unchanged:

| Component ID | Updated Props & Variants | Admin-Configurable Rendering Behavior |
| :--- | :--- | :--- |
| **`ZAPriceDisplay`** | `pricingModel: 'FIXED_TASK' \| 'HOURLY' \| 'QUANTITY_UNIT' \| 'HYBRID'`, `rateAmountInr`, `unitLabel` (`'task'`, `'hour'`, `'garment'`, `'sink-load'`), `baseFeeInr`, `isEstimated: boolean` | Formats dynamically from backend config: `₹149 per task`, `₹149/hour`, `₹20 per garment`, or `₹99 base + ₹20/garment`. Appends `est.` when `isEstimated === true`. |
| **`ZAServiceCard`** | `pricingConfig` object from backend catalogue | Renders the formatted rate (`ZAPriceDisplay`) and admin-configured billing rule subtitle (e.g., `• One sink-load`, `• Min. 1 hr • Billed hourly`, or `• Per garment rate`). |
| **`ZAQuantityStepper`** | `mode: 'UNIT_COUNT' \| 'DURATION_HOURS'`, `stepIncrement` (e.g., `1` unit or `0.5` hr), `minVal`, `maxVal`, `unitSuffix` (`''` or `'h'`) | Supports both integer unit stepping (`1, 2, 3...` garments/tasks) and admin-configured duration stepping (`1h, 1.5h, 2h...`) in `B05` and `C01`. |
| **`ZAPriceBreakdown`** | `confirmedSubtotalInr`, `estimatedHourlySubtotalInr`, `actualHourlySubtotalInr`, `bundleDiscountInr`, `taxesInr`, `totalMode: 'CONFIRMED_ONLY' \| 'INCLUDES_ESTIMATE' \| 'FINAL_INVOICE'` | In `C01`/`C08`: separates **Confirmed Charges (Fixed & Quantity)** from **Estimated Hourly Charges** when hourly services are in the cart, and labels the grand total **Estimated Total Payable**. In `D08`: shows actual billable duration and **Final Confirmed Amount Paid**. |
| **`ZAConfirmationDialog` (`C03`)** | `priceDiffItems[]` supporting rate, model, or unit changes | Displays previous vs. updated rate/model (e.g., `Previous: ₹139/hour → Updated: ₹149/hour`) and requires explicit tap on *"Accept Updated Price & Continue"*. |

## 3. Revised Screen Specifications (Only Affected Screens)

### 3.1 Service Catalogue & Service Cards (`B01`, `B02`, `B03`, `B04`)
- **Visual & Copy Changes:**
  - On `B01 Home`, section header reads **"Popular Household Services"** with subtitle **"Transparent rates — per task, hourly, or per unit"** (replacing the hardcoded fixed-only subtitle).
  - Each `ZAServiceCard` across `B01` (Home), `B02` (Search), `B03` (Category Listing), and `B04` (Complete Catalogue) dynamically renders the price format returned by the admin configuration:
    - **Fixed-Price Example:** *Utensil Washing* • `One sink-load` • **`₹149 per task`**
    - **Hourly Example:** *General Housekeeping* • `Min. 1 hr • Billed hourly` • **`₹149/hour`**
    - **Quantity-Based Example:** *Steam Ironing* • `Clothes / fabric` • **`₹20 per garment`**
    - **Hybrid Example (when configured):** *Appliance & Kitchen Care* • `₹99 base visit + ₹50/appliance`
    - **Bundle Example:** *Kitchen Reset Bundle* • **`₹249`** (`Save ₹29`)

### 3.2 Service Details (`B05`–`B10`)
- **Dynamic Template Behavior (`B05`):** The screen header, selector control, billing rules callout, and sticky bottom bar adapt to the service's `pricingModel` returned by `GET /v1/catalogue/services/:id`:
  1. **When `pricingModel === 'FIXED_TASK'` (`B06`, `B07`, `B08`):** Displays task price (`₹149 per task`) or property-size variant selector (`1BHK ₹129`, `2BHK ₹169`, `3BHK ₹219`), scope inclusions/exclusions, and sticky bar `"Selected: 2BHK • ₹169"`.
  2. **When `pricingModel === 'HOURLY'` (`B05` Hourly Variant):**
     - Top-right price displays **`₹149/hour`** with admin-configured billing rule subtitle: *"Hourly rate • Min. 1 hr • 30-min billing increments"*.
     - Selector section **"Select Estimated Duration"** displays configured duration cards (`1 Hour — Base minimum — ₹149 est.`, `2 Hours — Recommended — ₹298 est.`, `3 Hours — Extended — ₹447 est.`).
     - Billing Rules Callout explains how actual billable time is recorded and how overtime/increments are billed.
     - Sticky bottom bar shows **`Est. 2 hrs • ₹298`** alongside `"Add to Cart"`.
  3. **When `pricingModel === 'QUANTITY_UNIT'` (`B09`):** Displays unit rate (`₹20 per garment` or `₹79 per basket`), `ZAQuantityStepper` with configured min/max limits, and calculated unit subtotal (`5 garments × ₹20 = ₹100`).
  4. **When `pricingModel === 'HYBRID'`:** Displays base task fee + unit/duration selector (`Base ₹99 + 2 hrs @ ₹100/hr = ₹299 est.`).
  5. **Add-ons (`B10`):** Each eligible add-on row displays its own admin-configured pricing model (`Steam Ironing • ₹20 per garment` or `Balcony Cleaning • +₹59 per task`).

### 3.3 Cart — Mixed Pricing Models (`C01`)
- **Purpose:** Support combining services with different admin-configured pricing models in the same cart whenever the backend marks them compatible (`compatibilityGroup` rules), while itemizing every charge transparently.
- **Main UI Components:**
  - **Itemized Service Cards:**
    - *Floor Cleaning — 2BHK:* `Fixed Price • ₹169 per task` • Stepper `[- 1 +]` • **`₹169`**
    - *General Housekeeping:* `Hourly Rate • ₹149/hour × 2 hrs (Est.)` • Stepper `[- 2h +]` • **`₹298 est.`**
    - *Steam Ironing:* `Quantity Rate • ₹20 per garment × 5 garments` • Stepper `[- 5 +]` • **`₹100`**
  - **Mixed-Pricing Disclosure Banner (`#E8F4F3`):** *"Mixed Pricing Cart: Fixed & quantity items are confirmed; hourly items are billed on actual duration."*
  - **Updated `ZAPriceBreakdown` Card:**
    - Confirmed Fixed & Quantity Subtotal: `₹269`
    - Estimated Hourly Subtotal (`2 hrs @ ₹149/hr`): `₹298`
    - Estimated Taxes & GST (`5%`): `₹28`
    - **Estimated Total:** **`₹595`**
  - **Sticky Bottom Action Bar:** Left displays **`₹595 (Est.)`** (`Estimated Total`) — or **`₹269`** (`Confirmed Total`) if the cart contains only fixed/quantity items; right CTA `"Select Address & Slot >"`.

### 3.4 Checkout — Order Review (`C08`)
- **Purpose:** Present the complete pre-payment price breakdown and unmistakably distinguish an **Estimated Total** from a **Confirmed Total** whenever the final amount depends on actual billable time.
- **Main UI Components:**
  - **Date & Arrival Window Card (`C07`/`C08`):** Displays the selected arrival window (`10:00 AM – 11:30 AM`) and clarifying note: *"Arrival window: 10:00 AM – 11:30 AM. Hourly services are billed per configured rate & actual duration."*
  - **Booked Services Card:** Lists each service with its rate formula:
    - *Floor Cleaning — 2BHK* (`Fixed: ₹169 per task`) — **`₹169`**
    - *Steam Ironing* (`5 garments × ₹20 per garment`) — **`₹100`**
    - *General Housekeeping* (`2 hrs est. × ₹149/hour`) — **`₹298 est.`**
  - **Distinguished Price Breakdown Card:**
    - Confirmed Charges (Fixed & Quantity): `₹269`
    - Estimated Hourly Charges (`2 hrs @ ₹149/hr`): `₹298`
    - Estimated Taxes & Fees: `₹28`
    - **Estimated Total Payable:** **`₹595`** *(Subtext: "Includes ₹269 confirmed + ₹298 est. hourly based on actual billable time")*.
    - *(Note: When a cart contains zero hourly items, the row for Estimated Hourly Charges is omitted and the total header reads **"Confirmed Final Payable Amount"**).*
  - **Sticky Bottom CTA:** `"Continue to Payment • ₹595 (Est.) >"`.

### 3.5 Booking Details & Final Invoice (`C12`, `C14`, `C17`, `D01`, `D02`, `D08`)
- **Purpose:** Show the applicable admin-configured rate, the booked quantity or actual billable duration recorded upon completion, and the final invoice amount.
- **Main UI Components (`C14` / `D08` Final Invoice View):**
  - **Header Card:** Status badge `FINAL INVOICE`, `Booking ID: #ZA-2026-8492 • Invoice #INV-8492`.
  - **Itemized Rate, Quantity & Billable Duration Card:**
    - *Floor Cleaning — 2BHK:* `Rate: ₹169 per task × 1 task` → **`₹169`**
    - *Steam Ironing:* `Rate: ₹20 per garment × 5 garments` → **`₹100`**
    - *General Housekeeping:* `Rate: ₹149/hour × 1 hr 30 mins actual billable duration` → **`₹224`**
  - **Final Invoice Summary Card:**
    - Confirmed Subtotal: `₹493`
    - Taxes & GST (`5%`): `₹25`
    - **Final Confirmed Amount Paid:** **`₹518`** *(Subtext: "Paid via UPI • Adjusted from ₹595 estimate based on 1.5 hrs actual time")*.
  - **Bottom Actions:** Primary `"Download Invoice PDF"`, Secondary `"Report a Billing or Service Issue"` (`E03`).

### 3.6 Price Change Confirmation (`C03` / `State S18`)
- **Purpose:** If an administrator updates a service's rate, unit price, minimum duration, or pricing model while items are in the customer's cart prior to booking confirmation, block silent charges and require explicit customer acceptance.
- **Main UI Components:**
  - Modal bottom sheet overlaid on `C01 Cart` or `C08 Checkout` with warm amber badge `PRICE UPDATED` and heading **"Service Price Updated Before Confirmation"**.
  - Explanation: *"The administrator-configured rate for one or more services in your cart has been updated. Please review and accept the updated pricing to continue."*
  - **Rate Comparison Box:**
    - *General Housekeeping (Hourly Rate):* `Previous: ₹139/hour → Updated: ₹149/hour (2 hrs est. = ₹298)`
    - *Steam Ironing (Quantity Rate):* `₹20 per garment × 5 = ₹100 (Unchanged)`
    - **Updated Estimated Cart Total:** **`₹595`**
  - **Actions:** Primary `"Accept Updated Price (₹595 Est.) & Continue"`, Secondary `"Review or Remove Service in Cart"`.

## 4. Updated Admin-Configurable Catalogue JSON Schema (`GET /v1/catalogue`)

All prices, models, units, and billing rules are driven dynamically from the backend response—never hardcoded in the mobile client:

```json
{
  "zone": {
    "zoneId": "gn_alpha_1",
    "localityName": "Alpha 1, Greater Noida",
    "pinCodes": ["201310", "201308"],
    "serviceable": true,
    "taxRatePercent": 5.0,
    "currency": "INR",
    "currencySymbol": "₹"
  },
  "services": [
    {
      "serviceId": "srv_utensil_wash",
      "name": "Utensil Washing",
      "pricingModel": "FIXED_TASK",
      "rateInr": 149,
      "unitLabel": "task",
      "priceDisplay": "₹149 per task",
      "scopeSubtitle": "One defined sink-load",
      "canCombineInCart": true
    },
    {
      "serviceId": "srv_general_housekeeping",
      "name": "General Housekeeping & Cleaning",
      "pricingModel": "HOURLY",
      "rateInr": 149,
      "unitLabel": "hour",
      "priceDisplay": "₹149/hour",
      "billingRules": {
        "minDurationMinutes": 60,
        "incrementMinutes": 30,
        "maxDurationMinutes": 240,
        "isEstimatedUntilCompletion": true,
        "ruleSummary": "Hourly rate • Min. 1 hr • 30-min billing increments"
      },
      "canCombineInCart": true
    },
    {
      "serviceId": "srv_steam_ironing",
      "name": "Steam Ironing",
      "pricingModel": "QUANTITY_UNIT",
      "rateInr": 20,
      "unitLabel": "garment",
      "priceDisplay": "₹20 per garment",
      "minQuantity": 1,
      "maxQuantity": 25,
      "canCombineInCart": true
    },
    {
      "serviceId": "srv_appliance_care_hybrid",
      "name": "Kitchen & Appliance Care",
      "pricingModel": "HYBRID",
      "baseFeeInr": 99,
      "variableModel": "QUANTITY_UNIT",
      "rateInr": 50,
      "unitLabel": "appliance",
      "priceDisplay": "₹99 base + ₹50/appliance",
      "canCombineInCart": true
    }
  ]
}
```
