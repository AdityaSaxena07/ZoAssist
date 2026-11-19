# ZOASSIST DESIGN SYSTEM & UI QUALITY CONTROL

**Document ID:** ZA-DS-001  
**Authority:** Product Design & Device Compatibility Lead  
**Related Documents:** [MASTER_SPECIFICATION.md](file:///Users/saxena/Downloads/ZoAssist-main/.zoassist-orchestration/MASTER_SPECIFICATION.md) (Part 9)  
**Status:** **ACTIVE & OPERATIONAL**  

---

## 1. Visual Identity & Color Tokens

ZoAssist employs an emerald-and-mint palette conveying trust, freshness, and reliability:
- **Brand Primary (Dark Emerald):** `#083e3b` (Headers, active navigation, brand surfaces).
- **Brand Accent (Mint Green):** `#10b981` (Action buttons, badges, confirmation states).
- **Surface Dark:** `#062a28` (Card backgrounds, elevated sheets).
- **Background Light:** `#f9fafb` / `#ffffff` (Customer app light canvas).
- **Text Primary:** `#111827` (High-contrast body text, meeting WCAG AA 4.5:1 ratio).
- **Text Muted:** `#6b7280` (Secondary metadata, captions).
- **Error / Destructive:** `#ef4444` (Emergency SOS, cancellation, error toasts).
- **Warning / Alert:** `#f59e0b` (Expiring countdowns, pending reviews).

---

## 2. Typography & Hierarchy

- **Primary Font Family:** Inter (Regular 400, Medium 500, SemiBold 600, Bold 700).
- **Display Headings:** Space Grotesk / Inter Bold with controlled line heights.
- **Font Scaling:** Dynamic font scaling enabled on iOS and Android (`allowFontScaling={true}`).

---

## 3. Layout, Spacing & Accessibility Standards

1. **Touch Bounding Targets:** Minimum bounding box for any interactive element (button, checkbox, tab, pill) is **44 x 44 points** (`ZA-UX-005`).
2. **Screen Reader Support:** All interactive controls provide explicit `accessibilityLabel` and `accessibilityRole`.
3. **Responsive Viewport Support:**
   - iPhone 16 (`393 x 852`)
   - Pixel 9 (`412 x 915`)
   - iPhone SE (`375 x 667`)
   - iPad / Tablet (`768 x 1024` and `834 x 1112`)
   - Zero horizontal overflow (`overflow-x: hidden`) across all viewports.
4. **Haptic Feedback:** Tactile haptic feedback on cart additions and status transitions with graceful no-op on web platforms (`ZA-UX-006`).
