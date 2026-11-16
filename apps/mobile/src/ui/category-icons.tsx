import React from "react";
import Svg, { Circle, Path, Rect, Ellipse, G } from "react-native-svg";
import { View, StyleSheet, type ViewStyle, type StyleProp } from "react-native";

export type CategoryIconSlug =
  | "everyday-cleaning"
  | "kitchen"
  | "bathroom"
  | "utensils"
  | "laundry-ironing"
  | "cooking"
  | "deep-cleaning"
  | "default";

interface CategoryIconProps {
  slug?: string | undefined;
  name?: string | undefined;
  size?: number | undefined;
  style?: StyleProp<ViewStyle> | undefined;
}

export function ZACategoryIcon({ slug, name, size = 44, style }: CategoryIconProps) {
  const normalized = (slug || name || "").toLowerCase();

  let resolved: CategoryIconSlug = "default";
  if (normalized.includes("everyday") || normalized.includes("housekeeping") || normalized.includes("cleaning")) {
    resolved = "everyday-cleaning";
  } else if (normalized.includes("kitchen") || normalized.includes("appliance")) {
    resolved = "kitchen";
  } else if (normalized.includes("bath") || normalized.includes("washroom") || normalized.includes("sanitiz")) {
    resolved = "bathroom";
  } else if (normalized.includes("utensil") || normalized.includes("dish")) {
    resolved = "utensils";
  } else if (normalized.includes("iron") || normalized.includes("laundry") || normalized.includes("cloth")) {
    resolved = "laundry-ironing";
  } else if (normalized.includes("cook") || normalized.includes("meal")) {
    resolved = "cooking";
  } else if (normalized.includes("deep") || normalized.includes("move")) {
    resolved = "deep-cleaning";
  }

  return (
    <View style={[styles.container, { width: size, height: size }, style]}>
      {renderSvg(resolved, size)}
    </View>
  );
}

function renderSvg(type: CategoryIconSlug, size: number) {
  switch (type) {
    case "everyday-cleaning":
      return (
        <Svg width={size} height={size} viewBox="0 0 48 48" fill="none">
          <Circle cx="24" cy="24" r="22" fill="#E6F5F4" />
          {/* Wooden Broom Handle */}
          <Path d="M16 23L23 13L25 15L19 25" stroke="#8B5A2B" strokeWidth="2.5" strokeLinecap="round" />
          {/* Broom Bristles */}
          <Path
            d="M15 24L12 33C11.5 34.5 13 36 15 36C17 36 18.5 35 19 33L21 26L15 24Z"
            fill="#F4A261"
            stroke="#333333"
            strokeWidth="1.5"
          />
          {/* Teal Bucket */}
          <Path d="M25 22H37L35 34H27L25 22Z" fill="#0D5C58" stroke="#083E3B" strokeWidth="1.5" />
          <Path d="M24 22C24 18 38 18 38 22" stroke="#083E3B" strokeWidth="1.5" strokeDasharray="2 2" />
        </Svg>
      );

    case "kitchen":
      return (
        <Svg width={size} height={size} viewBox="0 0 48 48" fill="none">
          <Circle cx="24" cy="24" r="22" fill="#FEF3C7" />
          {/* Stove Unit */}
          <Rect x="15" y="18" width="18" height="13" rx="2" fill="#4B5563" stroke="#1F2937" strokeWidth="1.5" />
          <Circle cx="19" cy="22" r="1.5" fill="#F87171" />
          <Circle cx="24" cy="22" r="1.5" fill="#FBBF24" />
          <Circle cx="29" cy="22" r="1.5" fill="#60A5FA" />
          {/* Pan */}
          <Ellipse cx="24" cy="29" rx="8" ry="2.5" fill="#E76F51" stroke="#333333" strokeWidth="1.2" />
          <Path d="M31 30L38 33" stroke="#333333" strokeWidth="2" strokeLinecap="round" />
        </Svg>
      );

    case "bathroom":
      return (
        <Svg width={size} height={size} viewBox="0 0 48 48" fill="none">
          <Circle cx="24" cy="24" r="22" fill="#E0F2FE" />
          {/* Spray Bottle */}
          <Path d="M22 19H27V33H21L20 22L22 19Z" fill="#38BDF8" stroke="#0284C7" strokeWidth="1.5" />
          <Path d="M22 19V16H25V19" stroke="#0284C7" strokeWidth="1.5" />
          <Path d="M22 16L18 17" stroke="#0284C7" strokeWidth="1.5" strokeLinecap="round" />
          {/* Yellow Sponge */}
          <Rect x="25" y="28" width="13" height="7" rx="2" fill="#FBBF24" stroke="#D97706" strokeWidth="1.5" />
          {/* Sparkle */}
          <Path d="M34 18L35 15L36 18L39 19L36 20L35 23L34 20L31 19Z" fill="#0284C7" />
        </Svg>
      );

    case "utensils":
      return (
        <Svg width={size} height={size} viewBox="0 0 48 48" fill="none">
          <Circle cx="24" cy="24" r="22" fill="#FEE2E2" />
          {/* Large Plate */}
          <Circle cx="21" cy="25" r="9" fill="#FFFFFF" stroke="#334155" strokeWidth="1.5" />
          <Circle cx="21" cy="25" r="5" stroke="#CBD5E1" strokeWidth="1.2" />
          {/* Glass */}
          <Path d="M28 20L33 20L31.5 32L28.5 32Z" fill="#BAE6FD" stroke="#0284C7" strokeWidth="1.5" />
          <Path d="M19 14L20 16" stroke="#94A3B8" strokeWidth="1.5" strokeLinecap="round" />
        </Svg>
      );

    case "laundry-ironing":
      return (
        <Svg width={size} height={size} viewBox="0 0 48 48" fill="none">
          <Circle cx="24" cy="24" r="22" fill="#EEF2FF" />
          {/* Crisp Folded Shirt */}
          <Path
            d="M15 19L20 15L24 17L28 15L33 19L30 22L28 20V32H20V20L18 22L15 19Z"
            fill="#93C5FD"
            stroke="#2563EB"
            strokeWidth="1.2"
          />
          {/* Steam Iron */}
          <Path d="M24 28H35L33 34H26C24.5 34 24 33 24 28Z" fill="#FCD34D" stroke="#B45309" strokeWidth="1.5" />
          <Path d="M27 28V26H34" stroke="#B45309" strokeWidth="1.5" strokeLinecap="round" />
        </Svg>
      );

    case "cooking":
      return (
        <Svg width={size} height={size} viewBox="0 0 48 48" fill="none">
          <Circle cx="24" cy="24" r="22" fill="#FFEDD5" />
          {/* Steam wisps */}
          <Path d="M21 16C21 14 22 13 22 12" stroke="#9A3412" strokeWidth="1.2" strokeLinecap="round" />
          <Path d="M25 16C25 14 26 13 26 12" stroke="#9A3412" strokeWidth="1.2" strokeLinecap="round" />
          {/* Cooking Pot / Pan */}
          <Ellipse cx="23" cy="26" rx="9" ry="3.5" fill="#EA580C" stroke="#7C2D12" strokeWidth="1.4" />
          <Path d="M15 26C15 30 31 30 31 26" stroke="#7C2D12" strokeWidth="1.4" />
          {/* Spatula */}
          <Path d="M28 24L36 19M36 19L38 21" stroke="#475569" strokeWidth="2" strokeLinecap="round" />
        </Svg>
      );

    case "deep-cleaning":
    default:
      return (
        <Svg width={size} height={size} viewBox="0 0 48 48" fill="none">
          <Circle cx="24" cy="24" r="22" fill="#F3E8FF" />
          {/* Deep cleaning vacuum / sparkles */}
          <Rect x="16" y="22" width="16" height="12" rx="3" fill="#A855F7" stroke="#7E22CE" strokeWidth="1.5" />
          <Circle cx="20" cy="34" r="2" fill="#4B5563" />
          <Circle cx="28" cy="34" r="2" fill="#4B5563" />
          <Path d="M24 22V14L30 16" stroke="#7E22CE" strokeWidth="2" strokeLinecap="round" />
          {/* Sparkle */}
          <Path d="M14 16L15 13L16 16L19 17L16 18L15 21L14 18L11 17Z" fill="#C084FC" />
        </Svg>
      );
  }
}

const styles = StyleSheet.create({
  container: {
    alignItems: "center",
    justifyContent: "center",
  },
});
