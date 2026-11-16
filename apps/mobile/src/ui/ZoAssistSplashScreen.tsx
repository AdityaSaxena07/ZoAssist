import React, { useEffect, useRef, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  Animated,
  Dimensions,
  ActivityIndicator,
  StatusBar,
  TouchableOpacity,
  Platform,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { BRAND, BRAND_DARK, BRAND_LIGHT, INK, LINE } from "./tokens";
import { ZoAssistBrandIcon } from "./ZoAssistBrandLogo";

const { width } = Dimensions.get("window");

const FONT_EXTRABOLD = "Inter_800ExtraBold";
const FONT_BOLD = "Inter_700Bold";
const FONT_MEDIUM = "Inter_500Medium";
const FONT_REGULAR = "Inter_400Regular";

interface SplashScreenProps {
  onFinish?: () => void;
  durationMs?: number;
}

export function ZoAssistSplashScreen({ onFinish, durationMs = 1800 }: SplashScreenProps) {
  const fadeAnim = useRef(new Animated.Value(0)).current;
  const scaleAnim = useRef(new Animated.Value(0.92)).current;
  const pulseAnim = useRef(new Animated.Value(1)).current;
  const [showRetry, setShowRetry] = useState(false);

  useEffect(() => {
    // 1. Entrance animation: fade in and gentle scale up
    Animated.parallel([
      Animated.timing(fadeAnim, {
        toValue: 1,
        duration: 500,
        useNativeDriver: true,
      }),
      Animated.spring(scaleAnim, {
        toValue: 1,
        friction: 6,
        tension: 40,
        useNativeDriver: true,
      }),
    ]).start();

    // 2. Gentle pulsing effect on the outer emblem ring
    Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, {
          toValue: 1.12,
          duration: 900,
          useNativeDriver: true,
        }),
        Animated.timing(pulseAnim, {
          toValue: 1,
          duration: 900,
          useNativeDriver: true,
        }),
      ]),
    ).start();

    // 3. Normal finish transition
    const timer = setTimeout(() => {
      Animated.timing(fadeAnim, {
        toValue: 0,
        duration: 350,
        useNativeDriver: true,
      }).start(() => {
        if (onFinish) onFinish();
      });
    }, durationMs);

    // 4. Hang prevention fallback: if startup takes longer than 4.5 seconds, offer manual proceed
    const safetyTimer = setTimeout(() => {
      setShowRetry(true);
    }, 4500);

    return () => {
      clearTimeout(timer);
      clearTimeout(safetyTimer);
    };
  }, [durationMs, onFinish, fadeAnim, scaleAnim, pulseAnim]);

  return (
    <View style={styles.outerContainer}>
      <StatusBar barStyle="light-content" backgroundColor={BRAND_DARK} />
      <Animated.View style={[styles.innerContainer, { opacity: fadeAnim }]}>
        {/* Decorative ambient background glows */}
        <View style={styles.topAmbientGlow} />
        <View style={styles.bottomAmbientGlow} />

        <View style={styles.centerContent}>
          {/* Animated Brand Emblem */}
          <Animated.View style={{ transform: [{ scale: scaleAnim }] }}>
            <View style={styles.logoWrapper}>
              <Animated.View
                style={[
                  styles.pulseRing,
                  { transform: [{ scale: pulseAnim }] },
                ]}
              />
              <View style={styles.logoBadge}>
                <ZoAssistBrandIcon size={76} variant="gradient" />
              </View>
            </View>
          </Animated.View>

          {/* Wordmark & Tagline */}
          <Text style={styles.brandTitle}>ZoAssist</Text>
          <Text style={styles.tagline}>Household Care, Elevated</Text>

          {/* Factual Value Prop Badges */}
          <View style={styles.badgeRow}>
            <View style={styles.badgePill}>
              <Ionicons name="checkmark-circle" size={13} color="#5EEAD4" />
              <Text style={styles.badgeText}>Certified Specialists</Text>
            </View>
            <View style={styles.badgePill}>
              <Ionicons name="calendar-outline" size={13} color="#FDE047" />
              <Text style={styles.badgeText}>Flexible Slots</Text>
            </View>
          </View>
        </View>

        {/* Footer loading state & safety recovery */}
        <View style={styles.footer}>
          {showRetry ? (
            <TouchableOpacity
              style={styles.retryBtn}
              onPress={() => onFinish && onFinish()}
              activeOpacity={0.8}
              accessibilityRole="button"
              accessibilityLabel="Continue to application"
            >
              <Text style={styles.retryBtnText}>Continue to App</Text>
              <Ionicons name="arrow-forward" size={14} color="#FFFFFF" />
            </TouchableOpacity>
          ) : (
            <>
              <ActivityIndicator size="small" color="#5EEAD4" style={{ marginBottom: 8 }} />
              <Text style={styles.footerStatus}>Preparing your household care experience...</Text>
            </>
          )}
        </View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  outerContainer: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: BRAND_DARK,
    zIndex: 99999,
  },
  innerContainer: {
    flex: 1,
    width: "100%",
    justifyContent: "space-between",
    alignItems: "center",
  },
  topAmbientGlow: {
    position: "absolute",
    top: -80,
    right: -80,
    width: 260,
    height: 260,
    borderRadius: 130,
    backgroundColor: "rgba(13, 92, 88, 0.3)",
  },
  bottomAmbientGlow: {
    position: "absolute",
    bottom: -100,
    left: -100,
    width: 300,
    height: 300,
    borderRadius: 150,
    backgroundColor: "rgba(20, 184, 166, 0.15)",
  },
  centerContent: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 24,
  },
  logoWrapper: {
    width: 100,
    height: 100,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 20,
  },
  pulseRing: {
    position: "absolute",
    width: 100,
    height: 100,
    borderRadius: 50,
    backgroundColor: "rgba(94, 234, 212, 0.15)",
    borderWidth: 1.5,
    borderColor: "rgba(94, 234, 212, 0.35)",
  },
  logoBadge: {
    width: 76,
    height: 76,
    borderRadius: 22,
    backgroundColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#0D5C58",
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.35,
    shadowRadius: 12,
    elevation: 8,
  },
  brandTitle: {
    fontSize: 32,
    fontFamily: FONT_EXTRABOLD,
    color: "#FFFFFF",
    letterSpacing: -0.6,
  },
  tagline: {
    fontSize: 14,
    fontFamily: FONT_MEDIUM,
    color: "#CCFBF1",
    marginTop: 5,
    letterSpacing: 0.2,
  },
  badgeRow: {
    flexDirection: "row",
    gap: 8,
    marginTop: 20,
  },
  badgePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    backgroundColor: "rgba(255, 255, 255, 0.1)",
    paddingHorizontal: 12,
    paddingVertical: 5.5,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.15)",
  },
  badgeText: {
    fontSize: 11.5,
    fontFamily: FONT_MEDIUM,
    color: "#FFFFFF",
  },
  footer: {
    alignItems: "center",
    paddingBottom: 40,
    paddingHorizontal: 24,
  },
  footerStatus: {
    fontSize: 12,
    fontFamily: FONT_REGULAR,
    color: "#99F6E4",
  },
  retryBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "rgba(255, 255, 255, 0.18)",
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.3)",
    paddingHorizontal: 18,
    paddingVertical: 9,
    borderRadius: 20,
  },
  retryBtnText: {
    fontSize: 13,
    fontFamily: FONT_BOLD,
    color: "#FFFFFF",
  },
});
