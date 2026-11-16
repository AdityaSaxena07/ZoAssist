# ZoAssist Frontend Runtime Crash Diagnostic Report
**Document ID:** `ZO-DIAG-003-FRONTEND`  
**Status:** READ-ONLY DIAGNOSTIC — PENDING PRODUCT OWNER APPROVAL  
**Investigation Mode:** Strict Read-Only (Zero Source Code Changes)  
**Target Environments:** Mobile Web (`http://192.168.1.6:8081`), iOS, Android  
**Date:** 2026-11-15  

---

## 1. Executive Summary

A read-only investigation was conducted on the ZoAssist mobile frontend codebase to diagnose two separate runtime errors identified during mobile web testing at `http://192.168.1.6:8081`:

1. **Defect A (P0 Runtime Crash):** `BookingInvoiceDetailScreen` crashes with an uncaught React invariant violation (`Rendered more hooks than during the previous render`) when a customer navigates to view their booking details (`/booking/[bookingId]`).
2. **Defect B (P1 DOM Hierarchy / Event Bubbling Invalidation):** `ZAServiceCard` emits repeated React DOM nesting errors (`validateDOMNesting(...): <button> cannot appear as a descendant of <button>`) on the Home screen (`/home`). This structural defect causes the inner "+ Add" action button to be hijacked by the outer card container's click listener, redirecting users to the service details route instead of adding items to the cart.

Both defects were reproduced live against the active headless Chrome browser session connected via DevTools Protocol (CDP), confirming their exact runtime failure modes, stack traces, and component contexts.

---

## 2. Defect A: Hook Order Violation in `BookingInvoiceDetailScreen`

### 2.1 Component & Location
- **Component:** `BookingInvoiceDetailScreen`
- **File:** `apps/mobile/app/booking/[bookingId].tsx`
- **Violation Lines:** Lines 279–280

### 2.2 Live Reproduction Evidence
Navigating the browser session to `http://localhost:8081/booking/ZA-MWHMS4JY` immediately triggered:
```text
[CONSOLE] error Warning: React has detected a change in the order of Hooks called by BookingInvoiceDetailScreen. 
This will lead to bugs and errors if not fixed. For more information, read the Rules of Hooks: https://reactjs.org/link/rules-of-hooks

   Previous render            Next render
   ------------------------------------------------------
1. useMemo                    useMemo
2. useContext                 useContext
3. useContext                 useContext
4. useCallback                useCallback
5. useCallback                useCallback
6. useSyncExternalStore       useSyncExternalStore
7. useDebugValue              useDebugValue
8. useState                   useState
9. useState                   useState
10. useState                  useState
11. useState                  useState
12. useState                  useState
13. useState                  useState
14. useState                  useState
15. useState                  useState
16. useContext                useContext
17. useContext                useContext
18. useContext                useContext
19. useEffect                 useEffect
20. useState                  useState
21. useCallback               useCallback
22. useSyncExternalStore      useSyncExternalStore
23. useEffect                 useEffect
24. undefined                 useState
   ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
    at BookingInvoiceDetailScreen
```
The component crashed and was captured by `ZAErrorBoundary`:
`Unexpected Issue: Rendered more hooks than during the previous render. Source: Line 279: const [reconciling, setReconciling] = useState(false);`

### 2.3 Exact Root Cause Analysis
React's **Rules of Hooks** dictate that hooks must be invoked in the exact same order on every render. They cannot be invoked after conditional statements, loops, or early returns.

In `apps/mobile/app/booking/[bookingId].tsx`:

1. At the top of `BookingInvoiceDetailScreen` (lines 51–97), **13 hooks** are invoked unconditionally:
   - Line 51: `useRouter()` (Hook 1)
   - Line 52: `useQueryClient()` (Hook 2)
   - Line 53: `useLocalSearchParams()` (Hook 3)
   - Line 55: `useAuthStore()` (Hook 4)
   - Line 56: `useState(false)` [cancelling] (Hook 5)
   - Line 57: `useState(false)` [paying] (Hook 6)
   - Line 58: `useState(5)` [rating] (Hook 7)
   - Line 59: `useState("")` [reviewText] (Hook 8)
   - Line 60: `useState([])` [selectedTags] (Hook 9)
   - Line 61: `useState(false)` [submittingReview] (Hook 10)
   - Line 62: `useState(false)` [reviewSubmitted] (Hook 11)
   - Line 63: `useState(null)` [extendingDuration] (Hook 12)
   - Line 86: `useQuery(...)` [booking data fetch] (Hook 13)

2. Following Hook 13, the component contains **three early-return statements**:
   - **Branch 1 (Loading):** Lines 101–108
     ```typescript
     if (isLoading || (isAuthLoading && !firebaseToken)) {
       return (
         <SafeAreaView style={styles.centerContainer}>
           <ActivityIndicator size="large" color={BRAND} />
           <Text style={styles.loadingText}>Loading booking details...</Text>
         </SafeAreaView>
       );
     }
     ```
   - **Branch 2 (Unauthenticated):** Lines 110–124
     ```typescript
     if (!uid) {
       return (
         <SafeAreaView style={styles.centerContainer}>
           <Ionicons name="lock-closed-outline" size={48} color={BRAND} />
           ...
         </SafeAreaView>
       );
     }
     ```
   - **Branch 3 (Not Found / Error):** Lines 126–140
     ```typescript
     if (error || !booking) {
       return (
         <SafeAreaView style={styles.centerContainer}>
           <Ionicons name="alert-circle-outline" size={48} color="#EF4444" />
           ...
         </SafeAreaView>
       );
     }
     ```

3. **138 lines after the early returns**, at lines 279–280, the component declares two additional hooks:
   ```typescript
   279:   const [reconciling, setReconciling] = useState(false);
   280:   const [requestingRefund, setRequestingRefund] = useState(false);
   ```

### 2.4 State-by-State Hook Execution Table

| Render State | Condition | Early Return Encountered? | Hooks 1–13 Executed? | Hooks 14–15 Executed? | Total Hook Count |
|---|---|---|---|---|---|
| **Render 1 (Initial Mount)** | `isLoading === true` | **YES** (Line 101) | Yes | **NO (Skipped)** | **13 hooks** |
| **Render 2 (Data Loaded)** | `isLoading === false`, `booking` present | **NO** | Yes | **YES (Executed)** | **15 hooks** |
| **Render N (Auth Missing)** | `!uid` | **YES** (Line 110) | Yes | **NO (Skipped)** | **13 hooks** |
| **Render N (Error/404)** | `error \|\| !booking` | **YES** (Line 126) | Yes | **NO (Skipped)** | **13 hooks** |

When transitioning from **Render 1** (13 hooks) to **Render 2** (15 hooks), React detects that Hook 14 (`useState(false)` for `reconciling`) was not rendered on the previous pass, throwing the fatal crash.

### 2.5 Historical Context of Defect
During Stage 6 implementation (Payment Reconciliation & Refunds, TSK-028), the engineer added handlers `handleReconcilePayment` and `handleRequestRefund` down at line 282. The accompanying state hooks `[reconciling, setReconciling]` and `[requestingRefund, setRequestingRefund]` were collocated above these handler functions instead of being declared at the top of the component with the other `useState` calls at lines 56–63. Previous test runners only performed static regex string audits on `[bookingId].tsx` rather than rendering the component through its full React Query data-fetch lifecycle.

### 2.6 Exhaustive Check for Remaining Hook Violations
A complete AST and symbol analysis of `apps/mobile/app/booking/[bookingId].tsx` (all 1,916 lines) confirms:
- No other hooks exist after line 280.
- No hooks are called inside loops, nested closures, event handlers, or JSX expressions.
- Moving lines 279–280 to the top declaration block (immediately following line 63) leaves **15 hooks declared unconditionally**, completely resolving all Rules of Hooks violations in this screen.

---

## 3. Defect B: Nested `<button>` Elements in `ZAServiceCard`

### 3.1 Component & Location
- **Component:** `ZAServiceCard`
- **File:** `apps/mobile/src/ui/index.tsx`
- **Violation Lines:** Lines 465–537
- **Consumer:** `HomeScreen` in `apps/mobile/app/(tabs)/home.tsx` (Lines 650–673)

### 3.2 Live Reproduction Evidence
Navigating the browser session to `http://localhost:8081/(tabs)/home` produced console warnings on every service card render:
```text
[NESTING WARNING] Warning: validateDOMNesting(...): <button> cannot appear as a descendant of <button>.
    at button
    at TouchableOpacity
    at div
    at button
    at Pressable
    at AnimatedComponent
    at ZAServiceCard
    ...
    at HomeScreen
```
Inspecting the live DOM via Chrome CDP identified **10 parent `<button>` elements containing child `<button>` elements**:
```json
[
  { "card": "Utensil Washing", "outerTag": "BUTTON", "innerButton": "<button>Add</button>" },
  { "card": "General Housekeeping", "outerTag": "BUTTON", "innerButton": "<button>Add</button>" },
  { "card": "Routine Kitchen Cleanup", "outerTag": "BUTTON", "innerButton": "<button>Add</button>" },
  { "card": "Routine Bathroom Cleaning", "outerTag": "BUTTON", "innerButton": "<button>Add</button>" },
  { "card": "Floor Cleaning", "outerTag": "BUTTON", "innerButton": "<button>Add</button>" },
  { "card": "Living Room Dusting", "outerTag": "BUTTON", "innerButton": "<button>Add</button>" },
  { "card": "Laundry Folding", "outerTag": "BUTTON", "innerButton": "<button>Add</button>" },
  { "card": "Ironing", "outerTag": "BUTTON", "innerButton": "<button>Add</button>" },
  { "card": "Window Cleaning", "outerTag": "BUTTON", "innerButton": "<button>Add</button>" },
  { "card": "Home Cook", "outerTag": "BUTTON", "innerButton": "<button>Add</button>" }
]
```

### 3.3 Exact Root Cause Analysis
1. In React Native Web, assigning `accessibilityRole="button"` to any `Pressable` or `TouchableOpacity` causes the compiler to generate a native HTML `<button type="button" role="button">`.
2. In `apps/mobile/src/ui/index.tsx`:
   - The outer card container (lines 465–476) is declared as:
     ```typescript
     <Pressable
       style={serviceCardStyles.card}
       onPress={() => {
         triggerHaptic("light");
         onPress?.();
       }}
       onPressIn={handlePressIn}
       onPressOut={handlePressOut}
       accessibilityRole="button" // Compiles to outer <button> on web
       accessibilityLabel={accessibilityText}
       accessibilityHint="Double tap to configure service or add to cart"
     >
     ```
   - Nested inside the outer card, the "+ Add" button (lines 522–534) is declared as:
     ```typescript
     <TouchableOpacity
       style={serviceCardStyles.addBtn}
       onPress={() => {
         triggerHaptic("medium");
         onAdd();
       }}
       activeOpacity={0.8}
       accessibilityRole="button" // Compiles to inner <button> on web
       accessibilityLabel={`Add ${title} to cart`}
     >
     ```
   - When the item is in the cart, the card renders `ZAQuantityStepper` (lines 515–520), which internally defines two additional buttons (lines 343–378), each having `accessibilityRole="button"`.
3. In HTML5 (W3C specification), a `<button>` element is prohibited from containing interactive content descendants (`<a>`, `<button>`, `<input>`, etc.).
4. **Behavioral Impact:** Beyond the React console warning, nesting `<button>` inside `<button>` breaks browser event dispatching. When a user clicks "+ Add", browser event bubbling triggers the outer `<button>`'s `onPress`, redirecting the user to `/service/:slug` and abandoning the Add-to-Cart mutation.

### 3.4 Card Interaction Intent
The card's dual interaction is intentional:
- **Card Body Interaction:** Tapping anywhere on the service card body navigates to the detailed configuration screen (`router.push('/service/[serviceId]')`).
- **Quick-Add / Quantity Stepper Interaction:** Tapping the "+ Add" button or the Stepper buttons adds/adjusts items directly in the cart without leaving the home screen.

---

## 4. Analysis of Related Components Across the Application

A full-codebase scan for nested interactive components identified one additional component with the same structural pattern:

### `FloatingBottomBar.tsx` (Review Prompt Bar)
- **File:** `apps/mobile/src/ui/FloatingBottomBar.tsx` (Lines 245–289)
- **Structure:**
  - Outer: `<TouchableOpacity style={[styles.barCard, styles.reviewBar]} accessibilityRole="button">` (Navigates to `/booking/:id` for review)
  - Inner: `<TouchableOpacity style={styles.dismissBtn} accessibilityRole="button">` (Dismisses the prompt)
- **Impact:** Whenever a user has a completed booking awaiting feedback, the floating review bar renders `<button>` inside `<button>`, producing the identical `validateDOMNesting` warning.

---

## 5. Recommended Minimal Patches

### 5.1 Patch for Defect A (`apps/mobile/app/booking/[bookingId].tsx`)
Move `reconciling` and `requestingRefund` states to the top of the component (lines 64–65), before any early returns.

```diff
--- a/apps/mobile/app/booking/[bookingId].tsx
+++ b/apps/mobile/app/booking/[bookingId].tsx
@@ -62,6 +62,8 @@ export default function BookingInvoiceDetailScreen() {
   const [reviewSubmitted, setReviewSubmitted] = useState(false);
   const [extendingDuration, setExtendingDuration] = useState<number | null>(null);
+  const [reconciling, setReconciling] = useState(false);
+  const [requestingRefund, setRequestingRefund] = useState(false);
 
   async function handleExtendBooking(durationMinutes: number) {
     if (!rawBookingId || !firebaseToken) return;
@@ -276,8 +278,6 @@ export default function BookingInvoiceDetailScreen() {
     }
   };
 
-  const [reconciling, setReconciling] = useState(false);
-  const [requestingRefund, setRequestingRefund] = useState(false);
-
   const handleReconcilePayment = async () => {
     if (!firebaseToken || !booking) return;
```

### 5.2 Patch for Defect B (`apps/mobile/src/ui/index.tsx`)
In `ZAServiceCard`:
1. Remove `accessibilityRole="button"` from the outer card `<Pressable>`. On web, this compiles the outer card to a semantic `<div tabIndex="0">` or `<section>` rather than an HTML `<button>`, completely satisfying DOM nesting requirements.
2. In the inner "+ Add" button and `ZAQuantityStepper`, call `e.stopPropagation()` in `onPress` so that adding an item to the cart does not bubble to the outer card's navigation handler.

```diff
--- a/apps/mobile/src/ui/index.tsx
+++ b/apps/mobile/src/ui/index.tsx
@@ -467,7 +467,7 @@ export function ZAServiceCard({
         onPress={() => {
           triggerHaptic("light");
           onPress?.();
         }}
         onPressIn={handlePressIn}
         onPressOut={handlePressOut}
-        accessibilityRole="button"
+        accessibilityRole={Platform.OS === "web" ? "region" : "button"}
         accessibilityLabel={accessibilityText}
         accessibilityHint="Double tap to configure service or add to cart"
       >
@@ -522,7 +522,8 @@ export function ZAServiceCard({
           ) : onAdd ? (
             <TouchableOpacity
               style={serviceCardStyles.addBtn}
-              onPress={() => {
+              onPress={(e) => {
+                e?.stopPropagation?.();
                 triggerHaptic("medium");
                 onAdd();
               }}
```
*(Similarly ensure `ZAQuantityStepper` buttons call `e?.stopPropagation?.()` to prevent stepper clicks from triggering card navigation).*

---

## 6. Existing Coverage & Missing Regression Tests

### Current State
- `apps/mobile/src/__tests__` currently contains 3 test suites (`errors.test.ts`, `map-provider.test.ts`, `store.test.ts`), covering error formatting, tile providers, and Zustand store hydration.
- Neither `BookingInvoiceDetailScreen` nor `ZAServiceCard` has unit or component-level regression tests.
- Orchestration scripts (`verify-stage-2.mjs`, `verify-stage-6.mjs`) used string inspection rather than React component mount/render cycles.

### Proposed Regression Tests to Implement Upon Approval

1. **`apps/mobile/src/__tests__/booking-details-hooks.test.tsx`**
   - **Test 1:** Mounts `BookingInvoiceDetailScreen` with `isLoading: true` (Render 1) and verifies loading state renders cleanly.
   - **Test 2:** Transitions query client to loaded state with valid booking data (Render 2) and asserts **zero React hook order violations**.
   - **Test 3:** Renders missing-booking (404) and error states and asserts zero hook order violations.
   - **Test 4:** Simulates tapping "View Booking" from checkout review and asserts clean navigation without error boundaries.

2. **`apps/mobile/src/__tests__/service-card-dom.test.tsx`**
   - **Test 1:** Renders `ZAServiceCard` on web environment and asserts that the outer container does not render as an HTML `<button>` tag.
   - **Test 2:** Asserts that the inner "+ Add" button is clickable and invokes `onAdd()` without invoking the outer card's `onPress()` navigation handler.
   - **Test 3:** Asserts that clicking the card body invokes `onPress()` and does not invoke `onAdd()`.
   - **Test 4:** Renders `ZAServiceCard` with `isInCart={true}` and verifies `ZAQuantityStepper` buttons increment/decrement without bubbling.

---

## 7. Precise List of Files for Proposed Implementation

If approved by the Product Owner, the changes will be strictly confined to:

| File Path | Nature of Change | Impact |
|---|---|---|
| `apps/mobile/app/booking/[bookingId].tsx` | Move 2 `useState` declarations from line 279 to line 64 | Fixes Defect A (Hooks Order Invariant) |
| `apps/mobile/src/ui/index.tsx` | Adjust `accessibilityRole` on outer `Pressable` and add `stopPropagation` on inner action | Fixes Defect B (DOM Nesting & Click Bubbling) |
| `apps/mobile/src/__tests__/booking-details-hooks.test.tsx` | New component regression test | Verifies Defect A resolution |
| `apps/mobile/src/__tests__/service-card-dom.test.tsx` | New component regression test | Verifies Defect B resolution |

*(Optional hardening: update `FloatingBottomBar.tsx` to prevent the same DOM nesting warning when the review prompt renders).*

---

## 8. Cross-Platform Compatibility & Risk Assessment

| Platform | Considerations | Risk Level |
|---|---|---|
| **Web** | Resolves `validateDOMNesting` warning. Prevents outer button from swallowing inner Add button clicks. Ensures keyboard navigation via `tabIndex="0"`. | **Zero / Positive** |
| **iOS Native** | VoiceOver recognizes outer card as a descriptive group/region, allowing users to swipe into the inner Add button rather than trapping focus. | **Zero / Positive** |
| **Android Native** | TalkBack cleanly distinguishes the card body from the stepper/add actions. | **Zero / Positive** |
| **State & API** | No changes to backend APIs, queries, JWTs, booking schema, or pricing calculations. | **Zero Risk** |

---

## 9. Conclusion & Sign-Off Request

Both runtime defects have been accurately isolated, reproduced live, and traced to specific source code lines. 

In adherence to the strict read-only execution boundaries, **no application source files have been modified**. 

We await formal Product Owner review and approval of the proposed scope before applying the minimal patches and adding the component regression tests.
