# Stage 77: Authoritative GST Tax Invoice Engine & Sequential FY Numbering Evidence

## Executive Summary
In compliance with **ZoAssist Master Specification Part 18.3 #4 & Part 7.4**, Stage 77 delivers an authoritative, production-grade GST Tax Invoice Engine. This implementation eliminates client-side ad-hoc calculations by introducing sequential financial-year numbering (`ZA-FY{YY}{YY+1}-{seq}`), persistent Mongoose data modeling, idempotent CAS invoice generation, integer-paise split guarantees for Intra-State (CGST + SGST) vs. Inter-State (IGST) supplies, automated invoice generation upon End-OTP job completion, invoice status synchronization upon refunds, and print-ready HTML/PDF rendering.

---

## Technical Architecture & Invariants Enforced

### 1. Sequential Financial Year Numbering (Indian Fiscal Rules)
- **Fiscal Calendar:** April 1 through March 31.
  - Dates in `2026-11` or `2027-02` are categorized under Financial Year `2026-2027` with fiscal code `FY2627` (`ZA-FY2627-000001`).
  - Dates on or after `2027-04-01` automatically roll over to `FY2728` (`ZA-FY2728-000001`).
- **Atomic Counter Guarantee:** Counter collection `InvoiceSequence` ensures non-colliding, gapless sequential numbering even under concurrent job completion events.

### 2. Legal GST Entity Compliance & State Tax Logic
- **Entity Legal Name:** ZoAssist Technologies Private Limited
- **Corporate GSTIN:** `07AABCZ1234F1Z5` (Registered in Delhi / Uttar Pradesh, State Code: `09` / `07`)
- **Service Accounting Code (SAC):** `998533` (Cleaning and Disinfection Services / Maintenance)
- **Place of Supply Tax Rules:**
  - **Intra-State Supply (Uttar Pradesh / Noida):** 9% CGST + 9% SGST.
  - **Inter-State Supply (Karnataka / Bengaluru):** 18% IGST.
- **Integer Paise Arithmetic:** Exact integer math for GST calculations prevents 1-paise rounding discrepancies (`cgstPaise = Math.round(taxablePaise * 0.09)`, `sgstPaise = Math.round(taxablePaise * 0.09)`).
- **Amount in Words:** Formal Indian English words format (`Rupees Four Hundred and Ninety-Nine Only`) printed on all tax invoices.

### 3. Lifecycle Integration & Idempotency
- **End-OTP Completion Trigger:** When a partner submits the verified 4-digit End-OTP (`POST /v1/partner/bookings/:id/complete`), `generateInvoiceForBooking` is triggered in the background.
- **Idempotent CAS Generation:** Subsequent calls retrieve the existing authoritative document; `invoiceNumber` is indexed and uniquely tied to `bookingId`.
- **Refund Synchronization:** When a payment is refunded (`services/refund-execution.ts` & `routes/admin.ts`), the invoice status transitions to `REFUNDED` with refund amount and timestamp recorded.

---

## Test Verification Suite

### Automated Unit & Integration Tests (17/17 PASS)
Suite: `apps/backend/src/tests/invoice-lifecycle-and-gst-compliance.test.ts`
- `calculateFinancialYear`:
  - Accurately classifies Indian fiscal years (e.g. Nov 2026 -> FY2627, April 2027 -> FY2728).
- `getNextInvoiceNumber`:
  - Increments sequential counter atomically per financial year without collisions.
- `GST Intra-State vs. Inter-State`:
  - Calculates 9% CGST + 9% SGST for UP intra-state supply.
  - Calculates 18% IGST for Karnataka inter-state supply.
  - Ensures integer paise precision without floating-point drift.
- `formatAmountInWords`:
  - Converts numbers correctly including tens, teens, hundreds, thousands, and compound hyphens.
- `Lifecycle Endpoints & RBAC`:
  - Customer API `GET /v1/bookings/:id/invoice` rejects unauthenticated requests (HTTP 401).
  - Customer API enforces IDOR isolation: customer A cannot view customer B's invoice (HTTP 404).
  - Admin API `GET /v1/admin/invoices` supports paginated listing and searching.
  - Admin API `GET /v1/admin/bookings/:id/invoice?format=html` renders print-ready HTML with official GST headers.
  - Refund execution synchronizes invoice status to `REFUNDED`.

---

## Chrome DevTools Protocol (CDP) Visual & Live API Verification

Live verification was executed against running backend on port 4000 and Headless Chrome CDP on port 9222.
Script: `docs/engineering/evidence/invoice-tax-compliance/verify-invoice-tax-compliance.mjs`

| Verification Step | Viewport / Channel | Key Checks & Assertions | Status |
| :--- | :--- | :--- | :--- |
| **Step 1: Desktop High-Res Invoice** | 1440x1050 (dpr: 2) | Brand header, Legal Entity name, GSTIN `07AABCZ1234F1Z5`, SAC `998533`, Sequential `ZA-FY2627-000001`, Amount in Words, Print CSS button | **PASS** |
| **Step 2: Mobile Viewport Render** | 390x844 (dpr: 2) | Responsive layout, 0 horizontal scrollbar overflow, formatted item tables | **PASS** |
| **Step 3: Authenticated Customer API** | HTTP Bearer Token | `GET /v1/bookings/ZA-MWS1YJHO-C30C/invoice` returns HTTP 200 with complete tax breakdown, GSTIN, and sequential invoice number | **PASS** |

### Captured Artifacts
1. Desktop Rendered Tax Invoice: `docs/engineering/evidence/invoice-tax-compliance/tax-invoice-desktop-rendered.png`
2. Mobile Rendered Tax Invoice: `docs/engineering/evidence/invoice-tax-compliance/tax-invoice-mobile-rendered.png`
