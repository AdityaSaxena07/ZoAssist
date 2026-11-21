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

// Design system scales live in ./scale (no React Native imports) and are re-exported here.
export * from "./scale";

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
