import React, { useEffect, useState, type ReactNode } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
  Pressable,
  View,
  Image,
  type StyleProp,
  type ViewStyle,
  type TextStyle,
} from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withRepeat,
  withSequence,
  withTiming,
  withSpring,
  Easing,
} from "react-native-reanimated";

export { ZACategoryIcon, type CategoryIconSlug } from "./category-icons";
import { ZACategoryIcon } from "./category-icons";
export { FloatingBottomBar } from "./FloatingBottomBar";
export {
  ZoAssistBrandIcon,
  ZoAssistLogo,
  type BrandIconProps,
  type BrandLogoProps,
} from "./ZoAssistBrandLogo";
export { ZoAssistSplashScreen } from "./ZoAssistSplashScreen";
export { DemandPoolCard } from "./DemandPoolCard";
export { OfflineBanner } from "./OfflineBanner";

// ─── Design Tokens & Haptics (Decoupled in tokens.ts) ───────────────────────
import {
  FONTS,
  BRAND,
  BRAND_DARK,
  BRAND_LIGHT,
  BRAND_TINT,
  SURFACE,
  CARD,
  LINE,
  LINE_HOVER,
  INK,
  MUTED,
  EMERALD,
  WARNING_BG,
  WARNING_TEXT,
  triggerHaptic,
} from "./tokens";

export {
  FONTS,
  BRAND,
  BRAND_DARK,
  BRAND_LIGHT,
  BRAND_TINT,
  SURFACE,
  CARD,
  LINE,
  LINE_HOVER,
  INK,
  MUTED,
  EMERALD,
  WARNING_BG,
  WARNING_TEXT,
  triggerHaptic,
};

// ─── Accessibility & Reduced Motion Hook ───────────────────────────────────────
export function useReducedMotion(): boolean {
  const [reduceMotion, setReduceMotion] = useState(false);

  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled()
      .then(setReduceMotion)
      .catch(() => {});

    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduceMotion);
    return () => {
      sub.remove();
    };
  }, []);

  return reduceMotion;
}

// ─── Reanimated Skeleton Loaders ───────────────────────────────────────────────
export function ZASkeletonBox({
  width,
  height,
  borderRadius = 8,
  style,
}: {
  width?: number | `${number}%` | "auto";
  height: number | `${number}%`;
  borderRadius?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const reduceMotion = useReducedMotion();
  const opacity = useSharedValue(0.45);

  useEffect(() => {
    if (reduceMotion) {
      opacity.value = 0.55;
      return;
    }
    opacity.value = withRepeat(
      withSequence(
        withTiming(0.85, { duration: 750, easing: Easing.inOut(Easing.ease) }),
        withTiming(0.35, { duration: 750, easing: Easing.inOut(Easing.ease) })
      ),
      -1,
      true
    );
  }, [reduceMotion]);

  const animatedStyle = useAnimatedStyle(() => ({
    opacity: opacity.value,
  }));

  return (
    <Animated.View
      accessibilityRole="progressbar"
      accessibilityLabel="Loading content"
      style={[
        skeletonStyles.base,
        {
          width: width as any,
          height: height as any,
          borderRadius,
        },
        animatedStyle,
        style,
      ]}
    />
  );
}

export function ZASkeletonCard() {
  return (
    <View style={skeletonStyles.cardContainer}>
      <View style={skeletonStyles.cardHeader}>
        <View style={{ flex: 1, gap: 6 }}>
          <ZASkeletonBox height={14} width="75%" borderRadius={4} />
          <ZASkeletonBox height={11} width="50%" borderRadius={4} />
        </View>
        <ZASkeletonBox height={28} width={28} borderRadius={14} />
      </View>
      <View style={skeletonStyles.cardBottom}>
        <View style={{ gap: 4 }}>
          <ZASkeletonBox height={16} width={50} borderRadius={4} />
          <ZASkeletonBox height={10} width={38} borderRadius={3} />
        </View>
        <ZASkeletonBox height={28} width={52} borderRadius={8} />
      </View>
    </View>
  );
}

export function ZACategorySkeleton() {
  return (
    <View style={skeletonStyles.categorySkeletonContainer}>
      <ZASkeletonBox height={44} width={44} borderRadius={22} />
      <ZASkeletonBox height={12} width={52} borderRadius={4} />
    </View>
  );
}

export function ZASkeletonBanner() {
  return (
    <View style={skeletonStyles.bannerContainer}>
      <View style={{ flex: 1, gap: 8 }}>
        <ZASkeletonBox height={18} width="60%" borderRadius={6} />
        <ZASkeletonBox height={12} width="85%" borderRadius={4} />
        <ZASkeletonBox height={12} width="40%" borderRadius={4} />
      </View>
      <ZASkeletonBox height={44} width={44} borderRadius={22} />
    </View>
  );
}

export function ZASkeletonHero() {
  return (
    <View style={skeletonStyles.heroContainer}>
      <ZASkeletonBox height={200} width="100%" borderRadius={0} />
      <View style={{ padding: 16, gap: 12 }}>
        <ZASkeletonBox height={22} width="70%" borderRadius={6} />
        <ZASkeletonBox height={14} width="90%" borderRadius={4} />
        <ZASkeletonBox height={14} width="60%" borderRadius={4} />
        <View style={{ flexDirection: "row", gap: 10, marginTop: 8 }}>
          <ZASkeletonBox height={36} width={80} borderRadius={18} />
          <ZASkeletonBox height={36} width={90} borderRadius={18} />
          <ZASkeletonBox height={36} width={85} borderRadius={18} />
        </View>
      </View>
    </View>
  );
}

const skeletonStyles = StyleSheet.create({
  base: {
    backgroundColor: "#E2E8F0",
  },
  categorySkeletonContainer: {
    width: "100%",
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  cardContainer: {
    minWidth: 172,
    width: 172,
    height: 128,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 16,
    padding: 12,
    justifyContent: "space-between",
    marginRight: 10,
  },
  cardHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
  },
  cardBottom: {
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "space-between",
  },
  bannerContainer: {
    backgroundColor: "#FFFFFF",
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: LINE,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginHorizontal: 16,
    marginVertical: 12,
  },
  heroContainer: {
    backgroundColor: "#FFFFFF",
    borderBottomWidth: 1,
    borderBottomColor: LINE,
  },
});

// ─── ZAPriceDisplay ────────────────────────────────────────────────────────────
export function ZAPriceDisplay({
  pricingModel = "FIXED_TASK",
  rateInr,
  unitLabel = "task",
  baseFeeInr,
  isEstimated = false,
  size = "md",
}: {
  pricingModel?: "FIXED_TASK" | "HOURLY" | "QUANTITY_UNIT" | "HYBRID" | string;
  rateInr: number;
  unitLabel?: string;
  baseFeeInr?: number;
  isEstimated?: boolean;
  size?: "sm" | "md" | "lg";
}) {
  if (pricingModel === "HYBRID" && baseFeeInr !== undefined) {
    return (
      <View style={priceStyles.container} accessibilityRole="text">
        <Text style={[priceStyles.price, size === "lg" && priceStyles.lg, size === "sm" && priceStyles.sm]}>
          ₹{baseFeeInr} + ₹{rateInr}
        </Text>
        <Text style={priceStyles.suffix}>/{unitLabel || "unit"}</Text>
      </View>
    );
  }

  if (pricingModel === "HOURLY") {
    return (
      <View style={priceStyles.inlineRow} accessibilityRole="text">
        <Text style={[priceStyles.price, size === "lg" && priceStyles.lg, size === "sm" && priceStyles.sm]}>
          ₹{rateInr}
        </Text>
        <Text style={priceStyles.inlineSuffix}> /hour{isEstimated ? " (est.)" : ""}</Text>
      </View>
    );
  }

  let suffix = "per task";
  if (pricingModel === "QUANTITY_UNIT") {
    suffix = `per ${unitLabel || "unit"}`;
  }

  return (
    <View style={priceStyles.container} accessibilityRole="text">
      <Text style={[priceStyles.price, size === "lg" && priceStyles.lg, size === "sm" && priceStyles.sm]}>
        ₹{rateInr}
      </Text>
      <Text style={priceStyles.suffix}>{suffix}</Text>
    </View>
  );
}

const priceStyles = StyleSheet.create({
  container: { flexDirection: "column", alignItems: "flex-start" },
  inlineRow: { flexDirection: "row", alignItems: "baseline" },
  price: { fontSize: 16, fontFamily: "Inter_700Bold", color: INK },
  sm: { fontSize: 13 },
  lg: { fontSize: 20 },
  suffix: { fontSize: 10, fontFamily: "Inter_500Medium", color: MUTED, marginTop: 1 },
  inlineSuffix: { fontSize: 11, fontFamily: "Inter_500Medium", color: MUTED, marginLeft: 2 },
});

// ─── ZAQuantityStepper ─────────────────────────────────────────────────────────
export function ZAQuantityStepper({
  value,
  onValueChange,
  min = 0,
  max = 20,
  step = 1,
  mode = "UNIT_COUNT",
}: {
  value: number;
  onValueChange: (val: number) => void;
  min?: number;
  max?: number;
  step?: number;
  mode?: "UNIT_COUNT" | "DURATION_HOURS";
}) {
  const displayValue = mode === "DURATION_HOURS" ? `${value}h` : `${value}`;

  return (
    <View style={stepperStyles.container}>
      <TouchableOpacity
        style={stepperStyles.btn}
        onPress={() => {
          triggerHaptic("light");
          onValueChange(Math.max(min, value - step));
        }}
        disabled={value <= min}
        activeOpacity={0.7}
        accessibilityRole="button"
        accessibilityLabel="Decrease count"
        accessibilityHint={value <= min ? "Disabled at minimum" : `Decreases to ${value - step}`}
      >
        <Ionicons name="remove" size={15} color={value <= min ? "#CBD5E1" : BRAND} />
      </TouchableOpacity>
      <Text
        style={stepperStyles.val}
        accessibilityRole="text"
        accessibilityLabel={`Current count is ${displayValue}`}
      >
        {displayValue}
      </Text>
      <TouchableOpacity
        style={stepperStyles.btn}
        onPress={() => {
          triggerHaptic("light");
          onValueChange(Math.min(max, value + step));
        }}
        disabled={value >= max}
        activeOpacity={0.7}
        accessibilityRole="button"
        accessibilityLabel="Increase count"
        accessibilityHint={value >= max ? "Disabled at maximum" : `Increases to ${value + step}`}
      >
        <Ionicons name="add" size={15} color={value >= max ? "#CBD5E1" : BRAND} />
      </TouchableOpacity>
    </View>
  );
}

const stepperStyles = StyleSheet.create({
  container: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#fff",
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 8,
    overflow: "hidden",
  },
  btn: {
    width: 28,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#F8FAFC",
  },
  val: {
    minWidth: 26,
    textAlign: "center",
    fontSize: 12,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
});

// ─── ZAServiceCard ─────────────────────────────────────────────────────────────
export function ZAServiceCard({
  title,
  scopeSubtitle,
  badgeEmoji,
  categorySlug,
  iconSlug,
  imageUri,
  rateInr,
  pricingModel = "FIXED_TASK",
  unitLabel = "task",
  onPress,
  onAdd,
  isDraftOnly,
  isInCart,
  cartQty = 1,
  onQtyChange,
}: {
  title: string;
  scopeSubtitle?: string | undefined;
  badgeEmoji?: string | undefined;
  categorySlug?: string | undefined;
  iconSlug?: string | undefined;
  imageUri?: string | undefined;
  rateInr: number;
  pricingModel?: string | undefined;
  unitLabel?: string | undefined;
  onPress?: (() => void) | undefined;
  onAdd?: (() => void) | undefined;
  isDraftOnly?: boolean | undefined;
  isInCart?: boolean | undefined;
  cartQty?: number | undefined;
  onQtyChange?: ((qty: number) => void) | undefined;
}) {
  const scale = useSharedValue(1);
  const reduceMotion = useReducedMotion();

  const animatedCardStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));

  const handlePressIn = () => {
    if (!reduceMotion) {
      scale.value = withSpring(0.97, { damping: 15, stiffness: 300 });
    }
  };

  const handlePressOut = () => {
    if (!reduceMotion) {
      scale.value = withSpring(1, { damping: 15, stiffness: 300 });
    }
  };

  const accessibilityText = `${title}, ₹${rateInr} ${pricingModel === "HOURLY" ? "per hour" : unitLabel ? `per ${unitLabel}` : ""}, ${scopeSubtitle || ""}`;

  return (
    <Animated.View style={[serviceCardStyles.card, animatedCardStyle]}>
      {/* 1. Interactive Card Body (Image, Title, Icon, Scope) */}
      <Pressable
        style={serviceCardStyles.cardBody}
        onPress={() => {
          triggerHaptic("light");
          onPress?.();
        }}
        onPressIn={handlePressIn}
        onPressOut={handlePressOut}
        accessibilityRole="button"
        accessibilityLabel={accessibilityText}
        accessibilityHint="Double tap to configure service"
      >
        {imageUri ? (
          <Image source={{ uri: imageUri }} style={serviceCardStyles.imageHeader} />
        ) : null}

        <View style={serviceCardStyles.topRow}>
          <Text style={serviceCardStyles.title} numberOfLines={2}>
            {title}
          </Text>
          {iconSlug || categorySlug ? (
            <ZACategoryIcon
              slug={iconSlug || categorySlug}
              name={title}
              size={28}
              style={serviceCardStyles.vectorIcon}
            />
          ) : badgeEmoji ? (
            <Text style={serviceCardStyles.emoji}>{badgeEmoji}</Text>
          ) : null}
        </View>

        {scopeSubtitle ? (
          <Text style={serviceCardStyles.scope} numberOfLines={1}>
            {scopeSubtitle}
          </Text>
        ) : null}
      </Pressable>

      {/* 2. Sibling Action Row (Price & Add / Stepper) - Eliminates DOM Nesting */}
      <View style={serviceCardStyles.bottomRow}>
        <Pressable
          onPress={() => {
            triggerHaptic("light");
            onPress?.();
          }}
          accessibilityRole="button"
          accessibilityLabel={`Price: ₹${rateInr}`}
        >
          <ZAPriceDisplay
            pricingModel={pricingModel}
            rateInr={rateInr}
            unitLabel={unitLabel}
          />
        </Pressable>

        {isDraftOnly ? (
          <View style={serviceCardStyles.draftPill}>
            <Text style={serviceCardStyles.draftText}>Soon</Text>
          </View>
        ) : isInCart && onQtyChange ? (
          <ZAQuantityStepper
            value={cartQty}
            onValueChange={onQtyChange}
            min={0}
            max={20}
          />
        ) : onAdd ? (
          <TouchableOpacity
            style={serviceCardStyles.addBtn}
            onPress={() => {
              triggerHaptic("medium");
              onAdd();
            }}
            activeOpacity={0.8}
            accessibilityRole="button"
            accessibilityLabel={`Add ${title} to cart`}
          >
            <Ionicons name="add" size={14} color="#fff" />
            <Text style={serviceCardStyles.addText}>Add</Text>
          </TouchableOpacity>
        ) : null}
      </View>
    </Animated.View>
  );
}

const serviceCardStyles = StyleSheet.create({
  card: {
    minWidth: 172,
    width: 172,
    backgroundColor: "#fff",
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 16,
    padding: 12,
    justifyContent: "space-between",
    marginRight: 10,
    shadowColor: "rgba(15, 23, 42, 0.05)",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 1,
    shadowRadius: 6,
    elevation: 2,
    overflow: "hidden",
  },
  cardBody: {
    flex: 1,
  },
  imageHeader: {
    width: "100%",
    height: 72,
    borderRadius: 10,
    marginBottom: 8,
    backgroundColor: "#F1F5F9",
  },
  topRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
  },
  title: {
    flex: 1,
    fontSize: 12,
    fontFamily: "Inter_700Bold",
    color: INK,
    lineHeight: 16,
  },
  vectorIcon: { marginLeft: 4, marginTop: -2 },
  emoji: { fontSize: 16, marginLeft: 4, marginTop: -2 },
  scope: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    marginTop: 4,
    marginBottom: 8,
  },
  bottomRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 10,
  },
  addBtn: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: BRAND,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    gap: 2,
  },
  addText: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: "#fff",
  },
  draftPill: {
    backgroundColor: "#F1F5F9",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  draftText: {
    fontSize: 10,
    fontFamily: "Inter_600SemiBold",
    color: MUTED,
  },
});

// ─── ZAPriceBreakdown ─────────────────────────────────────────────────────────
export function ZAPriceBreakdown({
  confirmedSubtotalInr,
  estimatedHourlySubtotalInr = 0,
  bundleDiscountInr = 0,
  serviceFeeInr = 0,
  taxesInr = 0,
  totalMode = "CONFIRMED_ONLY",
}: {
  confirmedSubtotalInr: number;
  estimatedHourlySubtotalInr?: number;
  bundleDiscountInr?: number;
  serviceFeeInr?: number;
  taxesInr?: number;
  totalMode?: "CONFIRMED_ONLY" | "INCLUDES_ESTIMATE" | "FINAL_INVOICE";
}) {
  const totalInr =
    confirmedSubtotalInr +
    estimatedHourlySubtotalInr -
    bundleDiscountInr +
    serviceFeeInr +
    taxesInr;

  const totalLabel =
    totalMode === "INCLUDES_ESTIMATE"
      ? "Estimated Total Payable"
      : totalMode === "FINAL_INVOICE"
      ? "Final Confirmed Amount Paid"
      : "Confirmed Total Payable";

  return (
    <View style={breakdownStyles.container} accessibilityRole="summary">
      <View style={breakdownStyles.row}>
        <Text style={breakdownStyles.label}>Confirmed Items Subtotal</Text>
        <Text style={breakdownStyles.val}>₹{confirmedSubtotalInr}</Text>
      </View>

      {estimatedHourlySubtotalInr > 0 ? (
        <View style={breakdownStyles.row}>
          <Text style={breakdownStyles.label}>Estimated Hourly Charges</Text>
          <Text style={breakdownStyles.val}>₹{estimatedHourlySubtotalInr} (est.)</Text>
        </View>
      ) : null}

      {bundleDiscountInr > 0 ? (
        <View style={breakdownStyles.row}>
          <Text style={[breakdownStyles.label, { color: EMERALD }]}>Bundle Savings</Text>
          <Text style={[breakdownStyles.val, { color: EMERALD }]}>- ₹{bundleDiscountInr}</Text>
        </View>
      ) : null}

      {serviceFeeInr > 0 ? (
        <View style={breakdownStyles.row}>
          <Text style={breakdownStyles.label}>Service & Safety Fee</Text>
          <Text style={breakdownStyles.val}>₹{serviceFeeInr}</Text>
        </View>
      ) : null}

      {taxesInr > 0 ? (
        <View style={breakdownStyles.row}>
          <Text style={breakdownStyles.label}>Taxes & GST</Text>
          <Text style={breakdownStyles.val}>₹{taxesInr}</Text>
        </View>
      ) : null}

      <View style={[breakdownStyles.row, breakdownStyles.totalRow]}>
        <View>
          <Text style={breakdownStyles.totalLabel}>{totalLabel}</Text>
          {totalMode === "INCLUDES_ESTIMATE" ? (
            <Text style={breakdownStyles.totalHint}>
              Hourly items billed on actual duration
            </Text>
          ) : null}
        </View>
        <Text style={breakdownStyles.totalVal}>₹{totalInr}</Text>
      </View>
    </View>
  );
}

const breakdownStyles = StyleSheet.create({
  container: { gap: 8 },
  row: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  label: { fontSize: 13, fontFamily: "Inter_400Regular", color: MUTED },
  val: { fontSize: 13, fontFamily: "Inter_600SemiBold", color: INK },
  totalRow: { borderTopWidth: 1, borderTopColor: LINE, paddingTop: 10, marginTop: 4 },
  totalLabel: { fontSize: 14, fontFamily: "Inter_700Bold", color: INK },
  totalHint: { fontSize: 10, fontFamily: "Inter_400Regular", color: MUTED, marginTop: 1 },
  totalVal: { fontSize: 18, fontFamily: "Inter_700Bold", color: BRAND },
});

// ─── Standard Layout Components ───────────────────────────────────────────────
export function Screen({
  title,
  children,
  right,
  footer,
}: {
  title: string;
  children: ReactNode;
  right?: ReactNode;
  footer?: ReactNode;
}) {
  const router = useRouter();
  return (
    <SafeAreaView style={styles.screen} edges={["top", "bottom"]}>
      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => (router.canGoBack() ? router.back() : router.replace("/(tabs)/home"))}
          style={styles.backBtn}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <Ionicons name="chevron-back" size={22} color={INK} />
        </TouchableOpacity>
        <Text style={styles.headerTitle} numberOfLines={1}>
          {title}
        </Text>
        <View style={styles.headerRight}>{right}</View>
      </View>
      <View style={styles.body}>{children}</View>
      {footer ? <View style={styles.footer}>{footer}</View> : null}
    </SafeAreaView>
  );
}

export function PrimaryButton({
  label,
  onPress,
  disabled,
  loading,
  style,
  accessibilityHint,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  loading?: boolean;
  style?: StyleProp<ViewStyle>;
  accessibilityHint?: string;
}) {
  const inactive = disabled || loading;
  const scale = useSharedValue(1);
  const reduceMotion = useReducedMotion();

  const animStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));

  const handlePressIn = () => {
    if (!inactive && !reduceMotion) {
      scale.value = withSpring(0.97, { damping: 15, stiffness: 350 });
    }
  };

  const handlePressOut = () => {
    if (!reduceMotion) {
      scale.value = withSpring(1, { damping: 15, stiffness: 350 });
    }
  };

  return (
    <Animated.View style={[animStyle, style]}>
      <Pressable
        style={[styles.primary, inactive && styles.primaryDisabled]}
        onPress={() => {
          if (!inactive) {
            triggerHaptic("light");
            onPress();
          }
        }}
        onPressIn={handlePressIn}
        onPressOut={handlePressOut}
        disabled={Boolean(inactive)}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={accessibilityHint}
        accessibilityState={{ disabled: Boolean(inactive), busy: Boolean(loading) }}
      >
        {loading ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryText}>{label}</Text>}
      </Pressable>
    </Animated.View>
  );
}

export function SecondaryButton({
  label,
  onPress,
  accessibilityHint,
}: {
  label: string;
  onPress: () => void;
  accessibilityHint?: string;
}) {
  const scale = useSharedValue(1);
  const reduceMotion = useReducedMotion();

  const animStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));

  const handlePressIn = () => {
    if (!reduceMotion) {
      scale.value = withSpring(0.97, { damping: 15, stiffness: 350 });
    }
  };

  const handlePressOut = () => {
    if (!reduceMotion) {
      scale.value = withSpring(1, { damping: 15, stiffness: 350 });
    }
  };

  return (
    <Animated.View style={animStyle}>
      <Pressable
        style={styles.secondary}
        onPress={() => {
          triggerHaptic("light");
          onPress();
        }}
        onPressIn={handlePressIn}
        onPressOut={handlePressOut}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={accessibilityHint}
      >
        <Text style={styles.secondaryText}>{label}</Text>
      </Pressable>
    </Animated.View>
  );
}


// ─── ZAPriceChangeModal (C03 / S18) ────────────────────────────────────────────
export function ZAPriceChangeModal({
  visible,
  items,
  updatedTotalInr,
  onAccept,
  onReviewCart,
}: {
  visible: boolean;
  items: Array<{
    serviceName: string;
    previousRate: string;
    newRate: string;
    note?: string;
  }>;
  updatedTotalInr: number;
  onAccept: () => void;
  onReviewCart: () => void;
}) {
  if (!visible) return null;

  return (
    <View style={priceChangeStyles.overlay} accessibilityViewIsModal accessibilityRole="alert">
      <View style={priceChangeStyles.sheet}>
        <View style={priceChangeStyles.badgeRow}>
          <View style={priceChangeStyles.badge}>
            <Ionicons name="pricetag" size={12} color="#B45309" />
            <Text style={priceChangeStyles.badgeText}>PRICE UPDATED</Text>
          </View>
        </View>

        <Text style={priceChangeStyles.title}>Price Updated Before Booking</Text>
        <Text style={priceChangeStyles.desc}>
          The price for one or more services in your cart has changed. Review the updated total before continuing.
        </Text>

        <View style={priceChangeStyles.comparisonBox}>
          {items.map((item, idx) => (
            <View key={idx} style={[priceChangeStyles.comparisonRow, idx > 0 && priceChangeStyles.rowBorder]}>
              <View style={{ flex: 1 }}>
                <Text style={priceChangeStyles.serviceName}>{item.serviceName}</Text>
                {item.note ? <Text style={priceChangeStyles.serviceNote}>{item.note}</Text> : null}
              </View>
              <View style={priceChangeStyles.ratesColumn}>
                <Text style={priceChangeStyles.oldRate}>{item.previousRate}</Text>
                <Ionicons name="arrow-forward" size={12} color={MUTED} style={{ marginHorizontal: 4 }} />
                <Text style={priceChangeStyles.newRate}>{item.newRate}</Text>
              </View>
            </View>
          ))}
          <View style={priceChangeStyles.totalRow}>
            <Text style={priceChangeStyles.totalLabel}>Updated Estimated Total</Text>
            <Text style={priceChangeStyles.totalVal}>₹{updatedTotalInr}</Text>
          </View>
        </View>

        <View style={priceChangeStyles.actions}>
          <TouchableOpacity
            style={priceChangeStyles.primaryBtn}
            onPress={() => {
              triggerHaptic("medium");
              onAccept();
            }}
            accessibilityRole="button"
            accessibilityLabel={`Accept updated price of ₹${updatedTotalInr} and continue`}
          >
            <Text style={priceChangeStyles.primaryText}>
              Accept Updated Price (₹{updatedTotalInr}) & Continue
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={priceChangeStyles.secondaryBtn}
            onPress={() => {
              triggerHaptic("light");
              onReviewCart();
            }}
            accessibilityRole="button"
            accessibilityLabel="Review or remove services in cart"
          >
            <Text style={priceChangeStyles.secondaryText}>Review or Remove Service in Cart</Text>
          </TouchableOpacity>
        </View>
      </View>
    </View>
  );
}

const priceChangeStyles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(15, 23, 42, 0.6)",
    justifyContent: "flex-end",
    zIndex: 9999,
  },
  sheet: {
    backgroundColor: "#FFFFFF",
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 24,
    paddingBottom: 36,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.15,
    shadowRadius: 16,
    elevation: 20,
  },
  badgeRow: { flexDirection: "row", marginBottom: 12 },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FEF3C7",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    gap: 4,
  },
  badgeText: { fontSize: 10, fontFamily: "Inter_700Bold", color: "#92400E", letterSpacing: 0.5 },
  title: { fontSize: 18, fontFamily: "Inter_700Bold", color: INK, marginBottom: 8, lineHeight: 24 },
  desc: { fontSize: 13, fontFamily: "Inter_400Regular", color: MUTED, lineHeight: 18, marginBottom: 16 },
  comparisonBox: {
    backgroundColor: "#F8FAFC",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: LINE,
    padding: 14,
    marginBottom: 20,
  },
  comparisonRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 8 },
  rowBorder: { borderTopWidth: 1, borderTopColor: LINE },
  serviceName: { fontSize: 13, fontFamily: "Inter_600SemiBold", color: INK },
  serviceNote: { fontSize: 11, fontFamily: "Inter_400Regular", color: MUTED, marginTop: 2 },
  ratesColumn: { flexDirection: "row", alignItems: "center" },
  oldRate: { fontSize: 12, fontFamily: "Inter_500Medium", color: "#94A3B8", textDecorationLine: "line-through" },
  newRate: { fontSize: 13, fontFamily: "Inter_700Bold", color: BRAND },
  totalRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    borderTopWidth: 1.5,
    borderTopColor: LINE,
    paddingTop: 10,
    marginTop: 6,
  },
  totalLabel: { fontSize: 13, fontFamily: "Inter_700Bold", color: INK },
  totalVal: { fontSize: 16, fontFamily: "Inter_700Bold", color: BRAND },
  actions: { gap: 10 },
  primaryBtn: {
    backgroundColor: BRAND,
    borderRadius: 12,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryText: { color: "#FFFFFF", fontSize: 14, fontFamily: "Inter_700Bold" },
  secondaryBtn: {
    borderRadius: 12,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: LINE,
  },
  secondaryText: { color: MUTED, fontSize: 13, fontFamily: "Inter_600SemiBold" },
});

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export function Centered({ children }: { children: ReactNode }) {
  return <View style={styles.centered}>{children}</View>;
}

export function ErrorNotice({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <Centered>
      <Ionicons name="alert-circle-outline" size={36} color="#b91c1c" />
      <Text style={styles.errorText}>{message}</Text>
      {onRetry ? <SecondaryButton label="Try again" onPress={onRetry} /> : null}
    </Centered>
  );
}

import {
  AppError,
  normalizeError,
  getSafeErrorMessage,
  type AppErrorCode,
} from "../lib/errors";

export { AppError, normalizeError, getSafeErrorMessage, type AppErrorCode };
export {
  ZAErrorBanner,
  ZAFullScreenError,
  ZAErrorBoundary,
} from "./ErrorHandling";
export { InteractiveTileMap } from "./InteractiveTileMap";

export function errorMessage(err: unknown, fallback = "We couldn't complete that request right now. Please try again."): string {
  return getSafeErrorMessage(err, fallback);
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: SURFACE },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: "#fff",
    borderBottomWidth: 1,
    borderBottomColor: LINE,
  },
  backBtn: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  headerTitle: { flex: 1, fontSize: 17, fontFamily: "Inter_700Bold", color: INK, marginLeft: 4 },
  headerRight: { minWidth: 36, alignItems: "flex-end" },
  body: { flex: 1 },
  footer: { padding: 16, backgroundColor: "#fff", borderTopWidth: 1, borderTopColor: LINE, gap: 8 },
  primary: { backgroundColor: BRAND, borderRadius: 14, minHeight: 52, alignItems: "center", justifyContent: "center" },
  primaryDisabled: { opacity: 0.45 },
  primaryText: { fontSize: 15, fontFamily: "Inter_700Bold", color: "#fff" },
  secondary: { minHeight: 50, borderWidth: 1.5, borderColor: BRAND, borderRadius: 14, paddingHorizontal: 16, alignItems: "center", justifyContent: "center" },
  secondaryText: { fontSize: 14, fontFamily: "Inter_600SemiBold", color: BRAND },
  card: { backgroundColor: "#fff", borderRadius: 16, padding: 16, borderWidth: 1, borderColor: LINE },
  centered: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32, gap: 12 },
  errorText: { fontSize: 14, fontFamily: "Inter_500Medium", color: MUTED, textAlign: "center" },
});

