import { useMemo, useState, useEffect, useRef } from "react";
import { ActivityIndicator, Alert, ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useQuery } from "@tanstack/react-query";
import { isInsideBoundingBox } from "@zoassist/shared";
import { availabilityApi, serviceAreaApi } from "@/lib/api";
import { offlineManager } from "@/lib/offline-manager";
import { usePublicConfig } from "@/lib/public-config";
import { useCartStore, useCheckoutStore, useLocationStore } from "@/store";
import { BRAND, ErrorNotice, INK, LINE, MUTED, PrimaryButton, Screen, triggerHaptic } from "@/ui";
import { formatBookingSchedule, formatTime12h } from "@/lib/booking-status";

/** Show a scarcity note when this many spots or fewer remain in a slot. */
const LOW_CAPACITY_THRESHOLD = 2;

const DAYS = 7;
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const MEAL1_SLOTS = [
  { id: "m1-early", time: "07:30 AM – 09:00 AM", label: "Early Breakfast & Lunch" },
  { id: "m1-std", time: "08:30 AM – 10:00 AM", label: "Standard Morning" },
  { id: "m1-brunch", time: "10:00 AM – 11:30 AM", label: "Late Brunch Prep" },
  { id: "m1-lunch", time: "12:00 PM – 01:30 PM", label: "Fresh Afternoon Lunch" },
];

const MEAL2_SLOTS = [
  { id: "m2-early", time: "06:30 PM – 08:00 PM", label: "Early Evening Dinner" },
  { id: "m2-std", time: "07:30 PM – 09:00 PM", label: "Standard Dinner" },
  { id: "m2-late", time: "08:30 PM – 10:00 PM", label: "Late Night Dinner" },
];

function localIsoDate(offset: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

function getInstantArrivalWindow(): { date: string; windowStart: string; windowEnd: string } {
  const now = new Date();
  const startHours = String(now.getHours()).padStart(2, "0");
  const startMins = String(now.getMinutes()).padStart(2, "0");
  const windowStart = `${startHours}:${startMins}`;

  const end = new Date(now.getTime() + 45 * 60 * 1000);
  const endHours = String(end.getHours()).padStart(2, "0");
  const endMins = String(end.getMinutes()).padStart(2, "0");
  const windowEnd = `${endHours}:${endMins}`;

  return {
    date: localIsoDate(0),
    windowStart,
    windowEnd,
  };
}

export default function CheckoutScheduleScreen() {
  const router = useRouter();
  const rawServiceAreaId = useCartStore((s) => s.serviceAreaId);
  const activeServiceArea = useLocationStore((s) => s.activeServiceArea);
  const serviceability = useLocationStore((s) => s.serviceability);
  const { slot, setSlot, address, setAddress } = useCheckoutStore();
  const selectedAddress = useLocationStore((s) => s.selectedAddress);
  const cartItems = useCartStore((s) => s.items);

  const effectiveAddress = address || selectedAddress;

  const isAddressCoveredByActiveArea = useMemo(() => {
    if (
      !effectiveAddress ||
      typeof effectiveAddress.latitude !== "number" ||
      typeof effectiveAddress.longitude !== "number" ||
      !activeServiceArea?.boundingBox
    ) {
      return false;
    }
    return isInsideBoundingBox(
      { latitude: Number(effectiveAddress.latitude), longitude: Number(effectiveAddress.longitude) },
      activeServiceArea.boundingBox,
    );
  }, [effectiveAddress, activeServiceArea]);

  useEffect(() => {
    if (
      !effectiveAddress ||
      typeof effectiveAddress.latitude !== "number" ||
      typeof effectiveAddress.longitude !== "number"
    ) {
      return;
    }
    if (isAddressCoveredByActiveArea) {
      if (activeServiceArea?.cityId && rawServiceAreaId !== activeServiceArea.cityId) {
        useCartStore.getState().setServiceAreaId(activeServiceArea.cityId);
      }
      return;
    }
    let mounted = true;
    serviceAreaApi
      .check(Number(effectiveAddress.latitude), Number(effectiveAddress.longitude))
      .then((res) => {
        if (!mounted || !res.data) return;
        useLocationStore.getState().setServiceability(res.data);
        if (res.data.isServiceable && res.data.serviceArea) {
          useCartStore.getState().setServiceAreaId(res.data.serviceArea.cityId);
        }
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [effectiveAddress?.latitude, effectiveAddress?.longitude, isAddressCoveredByActiveArea, activeServiceArea, rawServiceAreaId]);

  const isAddressUnserviceable = Boolean(
    serviceability && (!serviceability.isServiceable || serviceability.comingSoon),
  );

  const serviceAreaId = isAddressCoveredByActiveArea
    ? (activeServiceArea!.cityId || activeServiceArea!.id)
    : (rawServiceAreaId || activeServiceArea?.cityId || activeServiceArea?.id || "greater-noida");

  // Determine if cart has a monthly subscription service (e.g. Cook, Maid subscription)
  const isMonthly = cartItems.some(
    (i) =>
      i.serviceId === "home-cook-service" ||
      i.serviceId.includes("cook") ||
      i.serviceId.includes("monthly") ||
      i.serviceId.includes("subscription"),
  );

  const days = useMemo(
    () =>
      Array.from({ length: DAYS }, (_, i) => {
        const iso = localIsoDate(i + 1); // earliest bookable day is tomorrow
        const d = new Date(`${iso}T00:00:00`);
        return {
          iso,
          dow: DOW[d.getDay()] ?? "",
          dom: d.getDate(),
          label: i === 0 ? "Tomorrow" : `${DOW[d.getDay()]}, ${d.getDate()}`,
          a11yLabel: `${i === 0 ? "Tomorrow, " : ""}${formatBookingSchedule(iso)}`,
        };
      }),
    [],
  );

  // The checkout store is persisted, so a slot saved in an earlier session can be
  // outside this week's picker or belong to the other (monthly / one-time) flow.
  // Only reuse it when it still fits; otherwise start from tomorrow with no slot.
  const savedSlotUsable = Boolean(
    slot &&
      ((slot.isInstant && !isMonthly) ||
        (days.some((d) => d.iso === slot.date) && Boolean(slot.isMonthly) === isMonthly)),
  );
  const [bookingMode, setBookingMode] = useState<"SCHEDULED" | "INSTANT">(
    slot?.isInstant ? "INSTANT" : "SCHEDULED",
  );
  const [date, setDate] = useState(
    savedSlotUsable && !slot?.isInstant ? slot!.date : days[0]!.iso,
  );
  const discardStaleSlot = useRef(Boolean(slot) && !savedSlotUsable);
  useEffect(() => {
    if (discardStaleSlot.current) {
      discardStaleSlot.current = false;
      setSlot(null);
    }
  }, [setSlot]);

  // Monthly subscription specific state
  const [meal1, setMeal1] = useState(slot?.mealSlots?.meal1 || MEAL1_SLOTS[1]!.time);
  const [meal2, setMeal2] = useState(slot?.mealSlots?.meal2 || MEAL2_SLOTS[1]!.time);
  const [frequency, setFrequency] = useState<"DAILY_7_DAYS" | "MON_TO_SAT">(
    slot?.frequency || "DAILY_7_DAYS",
  );

  // Sync monthly slot to store automatically whenever choices change
  useEffect(() => {
    if (isMonthly) {
      setSlot({
        id: `monthly-${date}`,
        date,
        windowStart: meal1,
        windowEnd: meal2,
        isMonthly: true,
        frequency,
        mealSlots: { meal1, meal2 },
      });
    }
  }, [isMonthly, date, meal1, meal2, frequency]);

  // Regular one-time slot query
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["slots", serviceAreaId, date],
    queryFn: () => availabilityApi.getSlots(serviceAreaId, date),
    enabled: Boolean(!isMonthly && serviceAreaId && date),
    staleTime: 60_000,
    retry: 1,
  });
  // Operator switch (admin Settings → Bookings). The server refuses paused instant bookings too.
  const { instantBookingEnabled } = usePublicConfig();
  useEffect(() => {
    if (!instantBookingEnabled && bookingMode === "INSTANT") {
      setBookingMode("SCHEDULED");
      setSlot(null);
    }
  }, [instantBookingEnabled, bookingMode]);
  const slots = data?.data ?? [];

  // Connectivity tracking for truthful cached availability warnings
  const [networkState, setNetworkState] = useState(() => offlineManager.getNetworkState());
  const refetchRef = useRef(refetch);
  refetchRef.current = refetch;

  useEffect(() => {
    return offlineManager.subscribe((state) => {
      setNetworkState((prev) => {
        if (prev.status === state.status && prev.isOnline === state.isOnline) {
          return prev;
        }
        if (state.isOnline && !prev.isOnline) {
          void refetchRef.current();
        }
        return state;
      });
    });
  }, []);

  if (cartItems.length === 0) {
    return (
      <Screen title="Schedule Service">
        <ErrorNotice message="Your cart is empty. Please add services first." />
        <PrimaryButton label="Browse services" onPress={() => router.replace("/(tabs)/services")} style={{ margin: 16 }} />
      </Screen>
    );
  }

  if (!effectiveAddress) {
    return (
      <Screen title="Schedule Service">
        <ErrorNotice message="Please select your service address before choosing a schedule." />
        <PrimaryButton label="Choose address" onPress={() => router.replace("/checkout/address")} style={{ margin: 16 }} />
      </Screen>
    );
  }

  const handleProceedToReview = () => {
    if (isAddressUnserviceable) {
      router.push("/coming-soon");
      return;
    }
    if (!address && selectedAddress) {
      setAddress(selectedAddress);
    }
    router.push("/checkout/review");
  };

  const handleOfflineButtonPress = async () => {
    const reachable = await offlineManager.checkBackendReachability();
    if (!reachable) {
      Alert.alert(
        "Offline Mode",
        "Cannot proceed with cached slots while offline. Please check your internet connection or server reachability.",
        [{ text: "OK" }],
      );
    } else {
      void refetch();
    }
  };

  return (
    <Screen
      title={isMonthly ? "Monthly Service Schedule" : "Choose a time slot"}
      footer={
        <View>
          {!isMonthly ? (
            <Text style={styles.footerSummary} testID="schedule-footer-summary">
              {slot?.isInstant
                ? slot.windowStart && slot.windowEnd
                  ? `⚡ Instant Dispatch · Arrives in 30–45 mins (${formatTime12h(slot.windowStart)} – ${formatTime12h(slot.windowEnd)})`
                  : "⚡ Instant Dispatch · Arrives in 30–45 mins"
                : slot
                ? formatBookingSchedule(slot.date, slot.windowStart, slot.windowEnd)
                : "Pick a time slot to continue"}
            </Text>
          ) : null}
          <PrimaryButton
            label={
              isAddressUnserviceable
                ? "Unsupported Location — Change Address"
                : isMonthly
                ? "Review Monthly Plan"
                : !networkState.isOnline
                ? "Connect to verify availability"
                : "Review order"
            }
            onPress={
              isAddressUnserviceable
                ? () => router.push("/location")
                : !networkState.isOnline
                ? handleOfflineButtonPress
                : handleProceedToReview
            }
            disabled={!isAddressUnserviceable && (!slot || (!networkState.isOnline && slots.length === 0))}
          />
        </View>
      }
    >
      {effectiveAddress && (
        <View style={styles.addressBanner}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, marginRight: 8 }}>
            <Ionicons name="location-sharp" size={15} color={BRAND} />
            <Text style={styles.addressBannerText} numberOfLines={1}>
              <Text style={{ fontFamily: "Inter_700Bold", color: INK }}>{effectiveAddress.label || "Home"}: </Text>
              {[effectiveAddress.flatOrHouse, effectiveAddress.societyOrBuilding, effectiveAddress.locality].filter(Boolean).join(", ")}
            </Text>
          </View>
          <TouchableOpacity onPress={() => router.push("/location")} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
            <Text style={styles.changeLink}>Change</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Unserviceable Warning Banner */}
      {isAddressUnserviceable && (
        <View style={styles.unserviceableScheduleBanner}>
          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
            <Ionicons name="alert-circle" size={18} color="#D97706" />
            <View style={{ flex: 1 }}>
              <Text style={styles.unserviceableScheduleTitle}>
                {serviceability?.isPaused
                  ? "Bookings Temporarily Paused"
                  : serviceability?.comingSoon
                  ? "Coming Soon in This Area"
                  : "Address Not Serviceable"}
              </Text>
              <Text style={styles.unserviceableScheduleDesc}>
                {serviceability?.message || "ZoAssist does not currently serve this address."}
              </Text>
              <View style={{ flexDirection: "row", gap: 12, marginTop: 6 }}>
                <TouchableOpacity onPress={() => router.push("/location")}>
                  <Text style={styles.unserviceableScheduleLink}>Change Address</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() =>
                    router.push({
                      pathname: "/waitlist",
                      params: {
                        locality: effectiveAddress?.locality || "",
                        city: effectiveAddress?.city || "",
                      },
                    })
                  }
                >
                  <Text style={[styles.unserviceableScheduleLink, { color: "#D97706" }]}>
                    Notify Me When Live
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </View>
      )}

      {/* ── Monthly Household Subscription Schedule ── */}
      {isMonthly ? (
        <ScrollView contentContainerStyle={styles.monthlyScroll} showsVerticalScrollIndicator={false}>
          {/* Top Explainer Banner */}
          <View style={styles.monthlyHeroCard}>
            <View style={styles.monthlyHeroIcon}>
              <Ionicons name="restaurant" size={24} color={BRAND} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.monthlyHeroTitle}>Monthly Cooking & Meal Schedule</Text>
              <Text style={styles.monthlyHeroSub}>
                Verified household specialist visits twice daily. Choose when your 30-day service starts and preferred meal arrival times.
              </Text>
            </View>
          </View>

          {/* 1. Subscription Start Date */}
          <Text style={styles.sectionHeader}>1. SELECT START DATE</Text>
          <Text style={styles.sectionSub}>Daily service visits will begin on this day:</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.dayRow}>
            {days.map((d) => {
              const active = d.iso === date;
              return (
                <TouchableOpacity
                  key={d.iso}
                  style={[styles.day, active && styles.dayActive]}
                  onPress={() => {
                    triggerHaptic("light");
                    setDate(d.iso);
                  }}
                  activeOpacity={0.8}
                >
                  <Text style={[styles.dow, active && styles.dayTextActive]}>{d.dow}</Text>
                  <Text style={[styles.dom, active && styles.dayTextActive]}>{d.dom}</Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>

          {/* 2. Meal 1 Arrival Time */}
          <Text style={[styles.sectionHeader, { marginTop: 16 }]}>2. MEAL 1 (LUNCH / MORNING)</Text>
          <Text style={styles.sectionSub}>Specialist daily arrival window for fresh lunch:</Text>
          <View style={styles.slotGrid}>
            {MEAL1_SLOTS.map((s) => {
              const active = meal1 === s.time;
              return (
                <TouchableOpacity
                  key={s.id}
                  style={[styles.customSlotCard, active && styles.customSlotActive]}
                  onPress={() => {
                    triggerHaptic("light");
                    setMeal1(s.time);
                  }}
                  activeOpacity={0.8}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                    <Text style={[styles.customSlotTime, active && { color: BRAND }]}>{s.time}</Text>
                    {active && <Ionicons name="checkmark-circle" size={18} color={BRAND} />}
                  </View>
                  <Text style={styles.customSlotSub}>{s.label}</Text>
                </TouchableOpacity>
              );
            })}
          </View>

          {/* 3. Meal 2 Arrival Time */}
          <Text style={[styles.sectionHeader, { marginTop: 20 }]}>3. MEAL 2 (DINNER / EVENING)</Text>
          <Text style={styles.sectionSub}>Specialist daily arrival window for hot dinner:</Text>
          <View style={styles.slotGrid}>
            {MEAL2_SLOTS.map((s) => {
              const active = meal2 === s.time;
              return (
                <TouchableOpacity
                  key={s.id}
                  style={[styles.customSlotCard, active && styles.customSlotActive]}
                  onPress={() => {
                    triggerHaptic("light");
                    setMeal2(s.time);
                  }}
                  activeOpacity={0.8}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                    <Text style={[styles.customSlotTime, active && { color: BRAND }]}>{s.time}</Text>
                    {active && <Ionicons name="checkmark-circle" size={18} color={BRAND} />}
                  </View>
                  <Text style={styles.customSlotSub}>{s.label}</Text>
                </TouchableOpacity>
              );
            })}
          </View>

          {/* 4. Weekly Rest Day Schedule */}
          <Text style={[styles.sectionHeader, { marginTop: 20 }]}>4. WEEKLY COOKING SCHEDULE</Text>
          <View style={{ gap: 10, marginTop: 6 }}>
            <TouchableOpacity
              style={[styles.frequencyCard, frequency === "DAILY_7_DAYS" && styles.frequencyCardActive]}
              onPress={() => {
                triggerHaptic("light");
                setFrequency("DAILY_7_DAYS");
              }}
              activeOpacity={0.85}
            >
              <View style={{ flex: 1 }}>
                <Text style={[styles.frequencyTitle, frequency === "DAILY_7_DAYS" && { color: BRAND }]}>
                  All 7 Days a Week (Full Monthly Coverage)
                </Text>
                <Text style={styles.frequencySub}>Uninterrupted daily lunch & dinner service every day of the month.</Text>
              </View>
              <Ionicons
                name={frequency === "DAILY_7_DAYS" ? "radio-button-on" : "radio-button-off"}
                size={20}
                color={frequency === "DAILY_7_DAYS" ? BRAND : "#94A3B8"}
              />
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.frequencyCard, frequency === "MON_TO_SAT" && styles.frequencyCardActive]}
              onPress={() => {
                triggerHaptic("light");
                setFrequency("MON_TO_SAT");
              }}
              activeOpacity={0.85}
            >
              <View style={{ flex: 1 }}>
                <Text style={[styles.frequencyTitle, frequency === "MON_TO_SAT" && { color: BRAND }]}>
                  Monday to Saturday (Sunday Rest Day)
                </Text>
                <Text style={styles.frequencySub}>Specialist gets Sundays off. Enjoy family outings or dine out.</Text>
              </View>
              <Ionicons
                name={frequency === "MON_TO_SAT" ? "radio-button-on" : "radio-button-off"}
                size={20}
                color={frequency === "MON_TO_SAT" ? BRAND : "#94A3B8"}
              />
            </TouchableOpacity>
          </View>

          {/* Guarantee Pill */}
          <View style={styles.guaranteeBox}>
            <Ionicons name="shield-checkmark" size={18} color="#0F4A46" />
            <Text style={styles.guaranteeText}>
              Pause or reschedule upcoming dates anytime with 1-tap in the app. Unused days are fully refunded or credited.
            </Text>
          </View>
        </ScrollView>
      ) : (
        /* ── Regular Single-Visit Schedule ── */
        <ScrollView contentContainerStyle={{ paddingBottom: 24 }}>
          {/* Booking Mode Selector: Schedule for Later vs Instant Dispatch */}
          <View style={styles.modeToggleContainer}>
            <TouchableOpacity
              testID="mode-scheduled-btn"
              style={[styles.modeToggleBtn, bookingMode === "SCHEDULED" && styles.modeToggleBtnActive]}
              onPress={() => {
                setBookingMode("SCHEDULED");
                triggerHaptic("light");
                if (slot?.isInstant) setSlot(null);
              }}
              accessibilityRole="button"
              accessibilityState={{ selected: bookingMode === "SCHEDULED" }}
            >
              <Ionicons
                name="calendar-outline"
                size={16}
                color={bookingMode === "SCHEDULED" ? "#FFFFFF" : INK}
              />
              <Text
                style={[
                  styles.modeToggleText,
                  bookingMode === "SCHEDULED" && styles.modeToggleTextActive,
                ]}
              >
                Schedule Visit
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              testID="mode-instant-btn"
              style={[styles.modeToggleBtn, bookingMode === "INSTANT" && styles.modeToggleBtnActive, !instantBookingEnabled && { opacity: 0.5 }]}
              disabled={!instantBookingEnabled}
              onPress={() => {
                const instant = getInstantArrivalWindow();
                setBookingMode("INSTANT");
                triggerHaptic("light");
                setSlot({
                  id: "instant",
                  date: instant.date,
                  windowStart: instant.windowStart,
                  windowEnd: instant.windowEnd,
                  isInstant: true,
                  bookingType: "INSTANT",
                });
              }}
              accessibilityRole="button"
              accessibilityState={{ selected: bookingMode === "INSTANT", disabled: !instantBookingEnabled }}
            >
              <Ionicons
                name="flash"
                size={16}
                color={bookingMode === "INSTANT" ? "#FFFFFF" : BRAND}
              />
              <Text
                style={[
                  styles.modeToggleText,
                  bookingMode === "INSTANT" && styles.modeToggleTextActive,
                ]}
              >
                {instantBookingEnabled ? "⚡ Book Now" : "Instant paused"}
              </Text>
            </TouchableOpacity>
          </View>

          {bookingMode === "INSTANT" ? (
            /* ── Instant Dispatch View ── */
            <View style={styles.instantHeroCard} testID="instant-dispatch-card">
              <View style={styles.instantBadge}>
                <Ionicons name="flash" size={14} color="#92400E" />
                <Text style={styles.instantBadgeText}>EXPRESS DISPATCH</Text>
              </View>
              <Text style={styles.instantHeroTitle}>Arriving in 30–45 Minutes</Text>
              <Text style={styles.instantHeroDesc}>
                We will dispatch the nearest verified specialist in your area immediately upon booking.
                Track arrival in real time with live GPS navigation.
              </Text>

              {slot?.windowStart && slot?.windowEnd && (
                <View style={styles.instantWindowBox}>
                  <Ionicons name="time" size={18} color={BRAND} />
                  <Text style={styles.instantWindowText}>
                    Estimated Arrival Window: {formatTime12h(slot.windowStart)} – {formatTime12h(slot.windowEnd)}
                  </Text>
                </View>
              )}

              <View style={styles.instantFeatureRow}>
                <View style={styles.instantFeatureItem}>
                  <Ionicons name="navigate-outline" size={16} color={BRAND} />
                  <Text style={styles.instantFeatureText}>Live GPS</Text>
                </View>
                <View style={styles.instantFeatureItem}>
                  <Ionicons name="shield-checkmark-outline" size={16} color={BRAND} />
                  <Text style={styles.instantFeatureText}>Verified Specialist</Text>
                </View>
                <View style={styles.instantFeatureItem}>
                  <Ionicons name="refresh-outline" size={16} color={BRAND} />
                  <Text style={styles.instantFeatureText}>Priority Re-route</Text>
                </View>
              </View>
            </View>
          ) : (
            /* ── Scheduled Days and Slots ── */
            <>
              <View>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.dayRow}>
                  {days.map((d) => {
                    const active = d.iso === date;
                    return (
                      <TouchableOpacity
                        key={d.iso}
                        testID={`schedule-day-${d.iso}`}
                        style={[styles.day, active && styles.dayActive]}
                        onPress={() => {
                          if (d.iso === date) return;
                          triggerHaptic("light");
                          setDate(d.iso);
                          setSlot(null);
                        }}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        accessibilityLabel={d.a11yLabel}
                      >
                        <Text style={[styles.dow, active && styles.dayTextActive]}>{d.dow}</Text>
                        <Text style={[styles.dom, active && styles.dayTextActive]}>{d.dom}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
              </View>

              <Text style={styles.slotsHeading} accessibilityRole="header">
                Available slots · {formatBookingSchedule(date)}
              </Text>

              {!networkState.isOnline && slots.length > 0 && (
                <View style={styles.cachedAvailabilityBanner} testID="cached-availability-banner">
                  <Ionicons name="cloud-offline-outline" size={16} color="#D97706" />
                  <Text style={styles.cachedAvailabilityText}>
                    Viewing cached availability · Reconnect to verify live specialist openings before checkout.
                  </Text>
                </View>
              )}

              {isLoading ? (
                <ActivityIndicator color={BRAND} style={{ marginTop: 32 }} accessibilityLabel="Loading time slots" />
              ) : error ? (
                <ErrorNotice message="Could not load time slots." onRetry={() => void refetch()} />
              ) : slots.length === 0 ? (
                <View style={styles.empty}>
                  <Text style={styles.emptyTitle}>No slots available</Text>
                  <Text style={styles.emptyDesc}>Try another day — slots open up as partner capacity is confirmed.</Text>
                </View>
              ) : (
                <View style={{ paddingHorizontal: 16, paddingTop: 4, gap: 10 }}>
                  {slots.map((s) => {
                    const active = slot?.id === s.id;
                    const window = `${formatTime12h(s.windowStart)} – ${formatTime12h(s.windowEnd)}`;
                    const remaining =
                      typeof s.capacity === "number" && typeof s.bookedCount === "number"
                        ? s.capacity - s.bookedCount
                        : null;
                    const lowCapacity = remaining !== null && remaining > 0 && remaining <= LOW_CAPACITY_THRESHOLD;
                    return (
                      <TouchableOpacity
                        key={s.id}
                        testID={`schedule-slot-${s.id}`}
                        style={[styles.slot, active && styles.slotActive]}
                        onPress={() => {
                          triggerHaptic("light");
                          setSlot({
                            id: s.id,
                            date: s.date,
                            windowStart: s.windowStart,
                            windowEnd: s.windowEnd,
                          });
                        }}
                        activeOpacity={0.8}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        accessibilityLabel={`Arrival window ${window}${lowCapacity ? `, only ${remaining} left` : ""}`}
                      >
                        <View style={styles.slotRow}>
                          <Text style={[styles.slotText, active && { color: BRAND }]}>{window}</Text>
                          {active ? <Ionicons name="checkmark-circle" size={20} color={BRAND} /> : null}
                        </View>
                        <Text style={styles.slotNote}>Partner arrives within this window</Text>
                        {lowCapacity ? (
                          <Text style={styles.lowCapacity}>
                            Only {remaining} {remaining === 1 ? "spot" : "spots"} left
                          </Text>
                        ) : null}
                      </TouchableOpacity>
                    );
                  })}
                </View>
              )}
            </>
          )}
        </ScrollView>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  addressBanner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: "#F1F5F9",
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: LINE,
  },
  addressBannerText: {
    fontSize: 12,
    fontFamily: "Inter_500Medium",
    color: MUTED,
  },
  changeLink: {
    fontSize: 12,
    fontFamily: "Inter_700Bold",
    color: BRAND,
  },
  monthlyScroll: {
    padding: 16,
    paddingBottom: 36,
  },
  monthlyHeroCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    backgroundColor: "#E6F4F1",
    padding: 14,
    borderRadius: 14,
    marginBottom: 16,
  },
  monthlyHeroIcon: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "#FFFFFF",
    justifyContent: "center",
    alignItems: "center",
  },
  monthlyHeroTitle: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    color: "#0F4A46",
    marginBottom: 3,
  },
  monthlyHeroSub: {
    fontSize: 11.5,
    fontFamily: "Inter_400Regular",
    color: "#134E48",
    lineHeight: 16,
  },
  sectionHeader: {
    fontSize: 12,
    fontFamily: "Inter_700Bold",
    color: INK,
    letterSpacing: 0.5,
  },
  sectionSub: {
    fontSize: 11.5,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    marginTop: 2,
    marginBottom: 10,
  },
  dayRow: {
    gap: 10,
    paddingBottom: 4,
  },
  day: {
    width: 58,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: "#fff",
    borderWidth: 1.5,
    borderColor: LINE,
    alignItems: "center",
  },
  dayActive: {
    backgroundColor: BRAND,
    borderColor: BRAND,
  },
  dow: {
    fontSize: 11.5,
    fontFamily: "Inter_500Medium",
    color: MUTED,
  },
  dom: {
    marginTop: 2,
    fontSize: 17,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  dayTextActive: {
    color: "#fff",
  },
  slotGrid: {
    gap: 8,
  },
  customSlotCard: {
    backgroundColor: "#FFFFFF",
    borderRadius: 12,
    padding: 12,
    borderWidth: 1.5,
    borderColor: LINE,
  },
  customSlotActive: {
    borderColor: BRAND,
    backgroundColor: "#F0FDF4",
  },
  customSlotTime: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  customSlotSub: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    marginTop: 2,
  },
  frequencyCard: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: "#FFFFFF",
    borderRadius: 12,
    padding: 14,
    borderWidth: 1.5,
    borderColor: LINE,
  },
  frequencyCardActive: {
    borderColor: BRAND,
    backgroundColor: "#F0FDF4",
  },
  frequencyTitle: {
    fontSize: 13,
    fontFamily: "Inter_700Bold",
    color: INK,
    marginBottom: 2,
  },
  frequencySub: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    lineHeight: 15,
  },
  guaranteeBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#F0FDF4",
    borderWidth: 1,
    borderColor: "#BBF7D0",
    padding: 12,
    borderRadius: 12,
    marginTop: 20,
  },
  guaranteeText: {
    flex: 1,
    fontSize: 11.5,
    fontFamily: "Inter_500Medium",
    color: "#166534",
    lineHeight: 16,
  },
  slot: {
    backgroundColor: "#fff",
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: LINE,
    padding: 16,
  },
  slotActive: {
    borderColor: BRAND,
    backgroundColor: "#f1f8f5",
  },
  slotRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  slotText: {
    fontSize: 15,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  slotsHeading: {
    fontSize: 13,
    fontFamily: "Inter_700Bold",
    color: INK,
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 8,
  },
  lowCapacity: {
    marginTop: 6,
    fontSize: 12,
    fontFamily: "Inter_600SemiBold",
    color: "#B45309",
  },
  footerSummary: {
    textAlign: "center",
    fontSize: 13,
    fontFamily: "Inter_600SemiBold",
    color: MUTED,
    marginBottom: 8,
  },
  slotNote: {
    marginTop: 3,
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: MUTED,
  },
  empty: {
    alignItems: "center",
    padding: 32,
    gap: 6,
  },
  emptyTitle: {
    fontSize: 15,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  emptyDesc: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    textAlign: "center",
  },
  modeToggleContainer: {
    flexDirection: "row",
    backgroundColor: "#F1F5F9",
    borderRadius: 12,
    marginHorizontal: 16,
    marginTop: 14,
    marginBottom: 8,
    padding: 4,
    gap: 4,
  },
  modeToggleBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 10,
    borderRadius: 8,
  },
  modeToggleBtnActive: {
    backgroundColor: BRAND,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.1,
    shadowRadius: 2,
    elevation: 2,
  },
  modeToggleText: {
    fontSize: 13,
    fontFamily: "Inter_600SemiBold",
    color: INK,
  },
  modeToggleTextActive: {
    color: "#FFFFFF",
  },
  instantHeroCard: {
    margin: 16,
    backgroundColor: "#FFFFFF",
    borderRadius: 16,
    padding: 20,
    borderWidth: 1,
    borderColor: "#E2E8F0",
    shadowColor: "#0F172A",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 8,
    elevation: 2,
  },
  instantBadge: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    backgroundColor: "#FEF3C7",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    gap: 4,
    marginBottom: 10,
  },
  instantBadgeText: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: "#92400E",
    letterSpacing: 0.5,
  },
  instantHeroTitle: {
    fontSize: 18,
    fontFamily: "Inter_700Bold",
    color: INK,
    marginBottom: 6,
  },
  instantHeroDesc: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    lineHeight: 18,
    marginBottom: 14,
  },
  instantWindowBox: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#E6F4F1",
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 8,
    gap: 8,
    marginBottom: 14,
  },
  instantWindowText: {
    fontSize: 13,
    fontFamily: "Inter_600SemiBold",
    color: BRAND,
  },
  instantFeatureRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    borderTopWidth: 1,
    borderTopColor: LINE,
    paddingTop: 14,
  },
  instantFeatureItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  instantFeatureText: {
    fontSize: 11,
    fontFamily: "Inter_500Medium",
    color: INK,
  },
  unserviceableScheduleBanner: {
    backgroundColor: "#FFFBEB",
    borderWidth: 1,
    borderColor: "#FDE68A",
    borderRadius: 12,
    marginHorizontal: 16,
    marginTop: 8,
    marginBottom: 8,
    padding: 12,
  },
  unserviceableScheduleTitle: {
    fontSize: 13,
    fontFamily: "Inter_700Bold",
    color: "#92400E",
    marginBottom: 2,
  },
  unserviceableScheduleDesc: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: "#78350F",
    lineHeight: 16,
  },
  unserviceableScheduleLink: {
    fontSize: 12,
    fontFamily: "Inter_700Bold",
    color: BRAND,
    textDecorationLine: "underline",
  },
  cachedAvailabilityBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#FEF3C7", // Amber 100
    borderColor: "#F59E0B", // Amber 500
    borderWidth: 1,
    borderRadius: 8,
    paddingVertical: 10,
    paddingHorizontal: 12,
    marginHorizontal: 16,
    marginBottom: 12,
  },
  cachedAvailabilityText: {
    flex: 1,
    fontSize: 12,
    fontFamily: "Inter_500Medium",
    color: "#92400E", // Amber 800
    lineHeight: 16,
  },
});
