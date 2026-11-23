import React, { useState, useMemo } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Platform,
} from "react-native";
import { useRouter, usePathname } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAuthStore, useCartStore } from "@/store";
import { bookingApi, catalogueApi } from "@/lib/api";
import { formatINR } from "@zoassist/shared";
import type { Booking } from "@zoassist/shared";
import { isBookingExpired, isLiveActiveBooking } from "@/lib/booking-status";

const BRAND = "#0D5C58";

function triggerHaptic(type: "light" | "medium" | "success" = "light") {
  if (Platform.OS === "web") return;
  try {
    const Haptics = require("expo-haptics");
    if (type === "medium") void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    else if (type === "success") void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    else void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  } catch {}
}

export function FloatingBottomBar() {
  const router = useRouter();
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  const { uid, firebaseToken } = useAuthStore();
  const cartItems = useCartStore((s) => s.items);
  const [dismissedReviewIds, setDismissedReviewIds] = useState<string[]>([]);

  const bottomInset = Math.max(insets.bottom, Platform.OS === "android" ? 8 : 16);
  const floatingBottom = 54 + bottomInset + 10;

  // Services for cart pricing
  const { data: servicesData } = useQuery({
    queryKey: ["services"],
    queryFn: () => catalogueApi.getServices(),
    staleTime: 5 * 60_000,
  });
  const services = servicesData?.data ?? [];

  const itemCount = useMemo(
    () =>
      cartItems.reduce((acc, item) => {
        const svc = services.find((s) => s.slug === item.serviceId || s.id === item.serviceId);
        return acc + (svc?.pricingModel === "HOURLY" ? 1 : item.qty);
      }, 0),
    [cartItems, services]
  );

  // Fetch bookings for tracking and review detection
  const { data: bookingsData } = useQuery({
    queryKey: ["bookings", uid],
    queryFn: () => bookingApi.getAll(firebaseToken!),
    enabled: Boolean(uid && firebaseToken),
    staleTime: 10_000,
    refetchInterval: (query) => {
      const active = query.state.data?.data?.some((b: Booking) =>
        ["CONFIRMED", "PARTNER_ASSIGNED", "PARTNER_EN_ROUTE", "PARTNER_ARRIVED", "IN_PROGRESS"].includes(b.status)
      );
      return active ? 5000 : false;
    },
  });
  const bookings = bookingsData?.data ?? [];

  const cartEstimatedTotalPaise = useMemo(() => {
    let total = 0;
    cartItems.forEach((item) => {
      const svc = services.find((s) => s.slug === item.serviceId || s.id === item.serviceId);
      const opt = svc?.taskOptions.find((t) => t.id === item.taskOptionId);
      const isHourly = svc?.pricingModel === "HOURLY";
      const effectiveQty = isHourly ? 1 : Math.min(item.qty, opt?.maxQty ?? 50);
      const addOns = svc?.addOns.filter((a) => item.addOnIds.includes(a.id)) ?? [];
      const itemPrice = (opt ? opt.unitPaise * effectiveQty : 0) + addOns.reduce((sum, a) => sum + a.unitPaise, 0);
      total += itemPrice;
    });
    return total;
  }, [cartItems, services]);

  // Priority 1: Ongoing active booking (must be genuinely live today, not expired or past)
  const activeBooking = useMemo(() => {
    return bookings.find(
      (b: Booking) =>
        ["IN_PROGRESS", "PARTNER_ARRIVED", "PARTNER_EN_ROUTE", "PARTNER_ASSIGNED", "CONFIRMED"].includes(b.status) &&
        isLiveActiveBooking(b)
    );
  }, [bookings]);

  // Priority 2: Pending payment booking (must not be expired)
  const pendingPaymentBooking = useMemo(() => {
    return bookings.find((b: Booking) => b.status === "PENDING_PAYMENT" && !isBookingExpired(b));
  }, [bookings]);

  // Priority 3: Completed booking needing review
  const pendingReviewBooking = useMemo(() => {
    return bookings.find(
      (b: Booking) =>
        b.status === "COMPLETED" &&
        !b.hasReview &&
        !dismissedReviewIds.includes(b.bookingId || b.id)
    );
  }, [bookings, dismissedReviewIds]);

  const hasCart = cartItems.length > 0;
  const isCartScreen = pathname?.includes("cart");
  const isBookingsScreen = pathname?.includes("bookings");

  // Suppress all floating bars on the cart screen
  if (isCartScreen) {
    return null;
  }

  // Priority 1: Active Cart bar (same design as booking confirmed)
  if (hasCart) {
    return (
      <View style={[styles.floatingContainer, { bottom: floatingBottom }]} pointerEvents="box-none">
        <TouchableOpacity
          style={[styles.barCard, styles.activeBookingBar]}
          onPress={() => {
            triggerHaptic("medium");
            router.push("/(tabs)/cart" as any);
          }}
          activeOpacity={0.92}
          accessibilityRole="button"
          accessibilityLabel={`View cart with ${itemCount} items, total ${formatINR(cartEstimatedTotalPaise)}`}
        >
          <View style={styles.leftGroup}>
            <View style={styles.pulseIconContainer}>
              <Ionicons name="cart" size={18} color="#FFFFFF" />
              <View style={styles.livePulseDot} />
            </View>
            <View style={styles.textContainer}>
              <View style={styles.titleRow}>
                <Text style={styles.barTitleText} numberOfLines={1}>
                  {itemCount} {itemCount === 1 ? "Task" : "Tasks"} Added
                </Text>
                <View style={styles.livePill}>
                  <Text style={styles.livePillText}>CART</Text>
                </View>
              </View>
              <Text style={styles.barSubtitleText} numberOfLines={1}>
                {cartEstimatedTotalPaise > 0
                  ? `Subtotal: ${formatINR(cartEstimatedTotalPaise)}`
                  : "Tap to review order"}
              </Text>
            </View>
          </View>
          <View style={styles.actionBtn}>
            <Text style={styles.actionBtnText}>View Cart</Text>
            <Ionicons name="chevron-forward" size={14} color="#FFFFFF" />
          </View>
        </TouchableOpacity>
      </View>
    );
  }

  // Priority 2: Ongoing active booking
  if (activeBooking && !isBookingsScreen && isLiveActiveBooking(activeBooking)) {
    const bookingRef = activeBooking.bookingId || activeBooking.id;
    let title = "Service Scheduled";
    let iconName: "construct" | "location" | "bicycle" | "person" | "checkmark-circle" = "checkmark-circle";
    let subtitle = `Slot: ${activeBooking.scheduledDate || "Upcoming"}`;

    if (activeBooking.status === "IN_PROGRESS") {
      title = "Service in Progress";
      iconName = "construct";
      subtitle = activeBooking.assignedPartner?.name
        ? `${activeBooking.assignedPartner.name} is working`
        : "Specialist is completing your tasks";
    } else if (activeBooking.status === "PARTNER_ARRIVED") {
      title = "Specialist Arrived";
      iconName = "location";
      subtitle = activeBooking.assignedPartner?.name
        ? `${activeBooking.assignedPartner.name} is at your doorstep`
        : "Specialist has arrived at your address";
    } else if (activeBooking.status === "PARTNER_EN_ROUTE") {
      title = "Specialist On The Way";
      iconName = "bicycle";
      subtitle = activeBooking.assignedPartner?.name
        ? `${activeBooking.assignedPartner.name} is heading over`
        : "En route to your address";
    } else if (activeBooking.status === "PARTNER_ASSIGNED") {
      title = "Specialist Assigned";
      iconName = "person";
      subtitle = activeBooking.assignedPartner?.name
        ? `${activeBooking.assignedPartner.name} confirmed`
        : "Specialist allocated to your booking";
    } else if (activeBooking.status === "CONFIRMED") {
      title = "Booking Confirmed";
      iconName = "checkmark-circle";
      subtitle = `${bookingRef} • ${activeBooking.scheduledDate || "Confirmed"}`;
    }

    return (
      <View style={[styles.floatingContainer, { bottom: floatingBottom }]} pointerEvents="box-none">
        <TouchableOpacity
          style={[styles.barCard, styles.activeBookingBar]}
          onPress={() => {
            triggerHaptic("medium");
            router.push(`/booking/${bookingRef}` as any);
          }}
          activeOpacity={0.92}
          accessibilityRole="button"
          accessibilityLabel={`${title}, ${subtitle}, Track service`}
        >
          <View style={styles.leftGroup}>
            <View style={styles.pulseIconContainer}>
              <Ionicons name={iconName} size={18} color="#FFFFFF" />
              <View style={styles.livePulseDot} />
            </View>
            <View style={styles.textContainer}>
              <View style={styles.titleRow}>
                <Text style={styles.barTitleText} numberOfLines={1}>
                  {title}
                </Text>
                <View style={styles.livePill}>
                  <Text style={styles.livePillText}>LIVE</Text>
                </View>
              </View>
              <Text style={styles.barSubtitleText} numberOfLines={1}>
                {subtitle}
              </Text>
            </View>
          </View>
          <View style={styles.actionBtn}>
            <Text style={styles.actionBtnText}>Track</Text>
            <Ionicons name="chevron-forward" size={15} color="#FFFFFF" />
          </View>
        </TouchableOpacity>
      </View>
    );
  }

  // Completed booking review prompt
  if (pendingReviewBooking && !isBookingsScreen) {
    const bookingRef = pendingReviewBooking.bookingId || pendingReviewBooking.id;
    const specialistName = pendingReviewBooking.assignedPartner?.name;
    return (
      <View style={[styles.floatingContainer, { bottom: floatingBottom }]} pointerEvents="box-none">
        <TouchableOpacity
          style={[styles.barCard, styles.reviewBar]}
          onPress={() => {
            triggerHaptic("light");
            router.push(`/booking/${bookingRef}` as any);
          }}
          activeOpacity={0.92}
          accessibilityRole="button"
          accessibilityLabel="Rate your recent service"
        >
          <View style={styles.leftGroup}>
            <View style={[styles.pulseIconContainer, { backgroundColor: "#475569" }]}>
              <Ionicons name="star" size={17} color="#FBBF24" />
            </View>
            <View style={styles.textContainer}>
              <Text style={styles.barTitleText} numberOfLines={1}>
                Rate your recent service
              </Text>
              <Text style={styles.barSubtitleText} numberOfLines={1}>
                {specialistName ? `How was ${specialistName}?` : "Help us improve with quick feedback"}
              </Text>
            </View>
          </View>
          <View style={styles.reviewRightGroup}>
            <View style={[styles.actionBtn, { backgroundColor: "#F59E0B", flexDirection: "row", alignItems: "center", gap: 4 }]}>
              <Ionicons name="star" size={13} color="#0F172A" />
              <Text style={[styles.actionBtnText, { color: "#0F172A", fontFamily: "Inter_700Bold" }]}>
                Review
              </Text>
            </View>
            <TouchableOpacity
              style={styles.dismissBtn}
              onPress={(e) => {
                e.stopPropagation();
                triggerHaptic("light");
                setDismissedReviewIds((prev) => [...prev, bookingRef]);
              }}
              accessibilityRole="button"
              accessibilityLabel="Dismiss review prompt"
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            >
              <Ionicons name="close" size={18} color="#94A3B8" />
            </TouchableOpacity>
          </View>
        </TouchableOpacity>
      </View>
    );
  }

  return null;
}

const styles = StyleSheet.create({
  floatingContainer: {
    position: "absolute",
    left: 12,
    right: 12,
    zIndex: 999,
    elevation: 9,
  },
  barCard: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 16,
    backgroundColor: "#0D5C58",
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.28,
    shadowRadius: 12,
    elevation: 12,
  },
  activeBookingBar: {
    backgroundColor: "#064E3B", // Dark emerald
    borderWidth: 1,
    borderColor: "#10B981",
  },
  paymentBar: {
    backgroundColor: "#78350F", // Dark amber
    borderWidth: 1,
    borderColor: "#F59E0B",
  },
  cartBar: {
    backgroundColor: "#0D5C58", // Deep oceanic teal (SOLID OPAQUE)
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.25)",
  },
  reviewBar: {
    backgroundColor: "#0F172A", // Deep slate
    borderWidth: 1,
    borderColor: "#334155",
  },
  leftGroup: {
    flexDirection: "row",
    alignItems: "center",
    flex: 1,
    marginRight: 10,
  },
  pulseIconContainer: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "rgba(255, 255, 255, 0.18)",
    alignItems: "center",
    justifyContent: "center",
    marginRight: 12,
    position: "relative",
  },
  livePulseDot: {
    position: "absolute",
    top: 2,
    right: 2,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: "#22C55E",
    borderWidth: 1.5,
    borderColor: "#064E3B",
  },
  cartBadgeCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
    marginRight: 12,
  },
  cartBadgeText: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    color: BRAND,
  },
  textContainer: {
    flex: 1,
    justifyContent: "center",
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  barTitleText: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    color: "#FFFFFF",
    letterSpacing: -0.2,
  },
  livePill: {
    backgroundColor: "#22C55E",
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 6,
  },
  livePillText: {
    fontSize: 9,
    fontFamily: "Inter_700Bold",
    color: "#064E3B",
    letterSpacing: 0.5,
  },
  barSubtitleText: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: "rgba(255, 255, 255, 0.8)",
    marginTop: 1,
  },
  actionBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "rgba(255, 255, 255, 0.2)",
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 10,
  },
  actionBtnText: {
    fontSize: 13,
    fontFamily: "Inter_600SemiBold",
    color: "#FFFFFF",
  },
  reviewRightGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  dismissBtn: {
    padding: 4,
  },
});
