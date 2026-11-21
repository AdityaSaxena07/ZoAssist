// Design tokens and helpers extracted to avoid circular imports
import { Platform, Vibration } from "react-native";

export const FONTS = {
  regular: "Inter_400Regular",
  medium: "Inter_500Medium",
  semiBold: "Inter_600SemiBold",
  bold: "Inter_700Bold",
  extraBold: "Inter_800ExtraBold",
} as const;

export const BRAND = "#0D5C58";          // Deep Oceanic Teal
export const BRAND_DARK = "#083E3B";     // Dark Teal for Gradients & Active States
export const BRAND_LIGHT = "#E6F4F1";    // Mint/Teal Light Badge Surface
export const BRAND_TINT = "#E8F4F3";     // Calming Disclosure Background
export const SURFACE = "#F8F9FA";        // Warm Canvas Base
export const CARD = "#FFFFFF";           // Pure White Elevation
export const LINE = "#E2E8F0";           // Subtle Outline Border
export const LINE_HOVER = "#CBD5E1";     // Active Border
export const INK = "#0F172A";            // Deep Slate Primary Text
export const MUTED = "#64748B";          // Slate Secondary / Helper Text
export const EMERALD = "#10B981";        // Savings / Confirmed Pill Accent
export const WARNING_BG = "#FEF3C7";     // Warning Badge Surface
export const WARNING_TEXT = "#92400E";   // Warning Badge Text

/**
 * Design system scales (TSK-PAYMENT-WORKER-UX-001, P3). Use these instead of ad-hoc numbers so
 * customer, worker and admin surfaces share one rhythm. Existing screens migrate incrementally.
 */
export const SPACE = { xxs: 2, xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;
export const RADIUS = { sm: 8, md: 12, lg: 16, xl: 20, pill: 999 } as const;
export const TYPE = {
  caption: { fontSize: 12, lineHeight: 16 },
  body: { fontSize: 14, lineHeight: 20 },
  bodyLg: { fontSize: 16, lineHeight: 22 },
  title: { fontSize: 18, lineHeight: 24 },
  headline: { fontSize: 22, lineHeight: 28 },
  display: { fontSize: 28, lineHeight: 34 },
} as const;

/** Semantic status tones. All text/background pairs meet WCAG AA (≥ 4.5:1). */
export const TONE = {
  success: { bg: "#ECFDF5", border: "#A7F3D0", text: "#065F46", icon: "#059669" },
  info: { bg: "#EFF6FF", border: "#BFDBFE", text: "#1E3A8A", icon: "#2563EB" },
  warning: { bg: "#FFFBEB", border: "#FDE68A", text: "#92400E", icon: "#D97706" },
  error: { bg: "#FEF2F2", border: "#FECACA", text: "#991B1B", icon: "#DC2626" },
  neutral: { bg: "#F1F5F9", border: "#E2E8F0", text: "#334155", icon: "#64748B" },
} as const;
export type Tone = keyof typeof TONE;

export function triggerHaptic(type: "light" | "medium" | "success" | "selection" = "light") {
  try {
    if (Platform.OS === "web") {
      const nav = typeof navigator !== "undefined" ? (navigator as unknown as { vibrate?: (pattern: number | number[]) => boolean }) : undefined;
      if (nav && typeof nav.vibrate === "function") {
        if (type === "light" || type === "selection") nav.vibrate(8);
        else if (type === "medium") nav.vibrate(15);
        else if (type === "success") nav.vibrate([10, 30, 15]);
      }
    } else {
      // Native iOS & Android tactile haptics via Vibration engine
      if (type === "light" || type === "selection") {
        Vibration.vibrate(10);
      } else if (type === "medium") {
        Vibration.vibrate(20);
      } else if (type === "success") {
        Vibration.vibrate([0, 15, 40, 20]);
      }
    }
  } catch {
    // Non-fatal fallback for environments where vibration is disabled or unsupported
  }
}
