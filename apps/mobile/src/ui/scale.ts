/**
 * Design system scales (TSK-PAYMENT-WORKER-UX-001, P3). Dependency-free so any component can use
 * them. Use these instead of ad-hoc numbers so customer and worker surfaces share one rhythm;
 * existing screens migrate incrementally. Re-exported from ./tokens.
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
export const FONT_FAMILY = {
  regular: "Inter_400Regular",
  medium: "Inter_500Medium",
  semiBold: "Inter_600SemiBold",
  bold: "Inter_700Bold",
  extraBold: "Inter_800ExtraBold",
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
