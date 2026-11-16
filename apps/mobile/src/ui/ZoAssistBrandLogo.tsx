import React from "react";
import { View, Text, StyleSheet, TouchableOpacity, type StyleProp, type ViewStyle } from "react-native";
import Svg, { Path, Rect, Circle, G, Defs, LinearGradient, Stop } from "react-native-svg";
import { BRAND, BRAND_DARK, INK } from "./tokens";

export interface BrandIconProps {
  size?: number;
  variant?: "teal" | "white" | "gradient" | "badge";
  style?: StyleProp<ViewStyle>;
}

/**
 * Official ZoAssist Vector SVG Brand Icon.
 * Features a refined geometric "Z" care monogram with an upward vitality arc
 * and a 4-point elevated-service sparkle.
 */
export function ZoAssistBrandIcon({
  size = 32,
  variant = "gradient",
  style,
}: BrandIconProps) {
  const isWhite = variant === "white";
  const isTeal = variant === "teal";
  const isBadge = variant === "badge";

  // If badge variant, wrap the SVG in a polished rounded container
  if (isBadge) {
    const badgeSize = size;
    const iconSize = Math.round(badgeSize * 0.6);
    return (
      <View
        style={[
          styles.badgeContainer,
          {
            width: badgeSize,
            height: badgeSize,
            borderRadius: Math.round(badgeSize * 0.28),
          },
          style,
        ]}
      >
        <ZoAssistBrandIcon size={iconSize} variant="white" />
      </View>
    );
  }

  return (
    <View style={[{ width: size, height: size }, style]}>
      <Svg width={size} height={size} viewBox="0 0 100 100" fill="none">
        <Defs>
          {/* Main Brand Teal-to-Mint Gradient */}
          <LinearGradient id="zaTealGrad" x1="0%" y1="0%" x2="100%" y2="100%">
            <Stop offset="0%" stopColor="#083E3B" />
            <Stop offset="50%" stopColor="#0D5C58" />
            <Stop offset="100%" stopColor="#14B8A6" />
          </LinearGradient>

          {/* Sparkle Highlight Gradient */}
          <LinearGradient id="zaSparkleGrad" x1="0%" y1="0%" x2="100%" y2="100%">
            <Stop offset="0%" stopColor="#5EEAD4" />
            <Stop offset="100%" stopColor="#2DD4BF" />
          </LinearGradient>

          {/* Subtle Shadow Filter for Badge depth */}
          <LinearGradient id="zaBadgeGrad" x1="0%" y1="0%" x2="0%" y2="100%">
            <Stop offset="0%" stopColor="#0D5C58" />
            <Stop offset="100%" stopColor="#083E3B" />
          </LinearGradient>
        </Defs>

        {/* ── Background Shield / Squircle for standalone emblem ── */}
        <Rect
          x="4"
          y="4"
          width="92"
          height="92"
          rx="26"
          fill={
            isWhite
              ? "transparent"
              : isTeal
                ? "#0D5C58"
                : "url(#zaTealGrad)"
          }
        />

        {/* ── Outer Subtle Ambient Ring ── */}
        <Rect
          x="4"
          y="4"
          width="92"
          height="92"
          rx="26"
          stroke={isWhite ? "rgba(255, 255, 255, 0.4)" : "rgba(255, 255, 255, 0.16)"}
          strokeWidth="3"
        />

        {/* ── Modern "Z" Ribbon + Care Loop Monogram ── */}
        {/* Top Horizontal Bar of "Z" with organic sheltering curve */}
        <Path
          d="M 28 32 C 28 29.8 29.8 28 32 28 L 62 28 C 65 28 66.8 31 65.2 33.5 L 36.5 66 C 35.2 67.5 33 67.5 31.8 66 L 31.8 66 C 30.5 64.5 30.8 62.5 32.2 61 L 53 38 L 32 38 C 29.8 38 28 36.2 28 34 Z"
          fill={isWhite ? "#FFFFFF" : "#FFFFFF"}
        />

        {/* Bottom Horizontal Bar of "Z" with sweeping protective care base */}
        <Path
          d="M 38 72 C 35.8 72 34 70.2 34 68 C 34 65.8 35.8 64 38 64 L 68 64 C 70.2 64 72 65.8 72 68 C 72 70.2 70.2 72 68 72 Z"
          fill={isWhite ? "#FFFFFF" : "#FFFFFF"}
        />

        {/* Dynamic diagonal connection ribbon */}
        <Path
          d="M 59 34 L 38 67 C 36.8 68.8 38.2 72 40.5 72 L 68 72 C 70.2 72 72 70.2 72 68 C 72 65.8 70.2 64 68 64 L 51 64 L 65.5 41 C 67 38.5 65.2 35 62.2 35 L 59 34 Z"
          fill={isWhite ? "rgba(255, 255, 255, 0.95)" : "#5EEAD4"}
        />

        {/* ── Signature "Elevated Service" 4-Point Sparkle ── */}
        <Path
          d="M 72 20 Q 72 26 78 26 Q 72 26 72 32 Q 72 26 66 26 Q 72 26 72 20 Z"
          fill={isWhite ? "#FFFFFF" : "url(#zaSparkleGrad)"}
        />

        {/* Mini Accent Dot / Starlet */}
        <Circle
          cx="28"
          cy="70"
          r="3"
          fill={isWhite ? "rgba(255, 255, 255, 0.75)" : "#5EEAD4"}
        />
      </Svg>
    </View>
  );
}

export interface BrandLogoProps {
  size?: number;
  variant?: "dark" | "light";
  showTagline?: boolean;
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
}

/**
 * Full ZoAssist Brand Logo combining the official vector SVG brand icon
 * with the standardized "ZoAssist" typographic wordmark and optional tagline.
 */
export function ZoAssistLogo({
  size = 30,
  variant = "dark",
  showTagline = false,
  onPress,
  style,
}: BrandLogoProps) {
  const isLight = variant === "light";
  const iconSize = size;
  const titleSize = Math.round(size * 0.72);
  const tagSize = Math.max(9, Math.round(size * 0.35));

  const content = (
    <View style={[styles.logoContainer, style]}>
      <ZoAssistBrandIcon
        size={iconSize}
        variant={isLight ? "white" : "gradient"}
      />
      <View style={styles.textColumn}>
        <View style={styles.wordmarkRow}>
          <Text
            style={[
              styles.wordmark,
              {
                fontSize: titleSize,
                color: isLight ? "#FFFFFF" : INK,
                letterSpacing: -0.5,
              },
            ]}
          >
            ZoAssist
          </Text>
        </View>
        {showTagline && (
          <Text
            style={[
              styles.tagline,
              {
                fontSize: tagSize,
                color: isLight ? "#A7F3D0" : "#64748B",
              },
            ]}
          >
            Household Care, Elevated
          </Text>
        )}
      </View>
    </View>
  );

  if (onPress) {
    return (
      <TouchableOpacity onPress={onPress} activeOpacity={0.8} accessibilityRole="button">
        {content}
      </TouchableOpacity>
    );
  }

  return content;
}

const styles = StyleSheet.create({
  logoContainer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  textColumn: {
    justifyContent: "center",
  },
  wordmarkRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  wordmark: {
    fontFamily: "Inter_800ExtraBold",
    lineHeight: 26,
  },
  tagline: {
    fontFamily: "Inter_500Medium",
    marginTop: -1,
    letterSpacing: 0.1,
  },
  badgeContainer: {
    backgroundColor: BRAND,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: BRAND_DARK,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 4,
    elevation: 3,
  },
});
