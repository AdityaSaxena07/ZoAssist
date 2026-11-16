import React, { useState } from "react";
import {
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  Image,
  ActivityIndicator,
  Alert,
  Share,
  Platform,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { formatINR } from "@zoassist/shared";
import { catalogueApi } from "@/lib/api";
import { useCartStore, useLocationStore, useCheckoutStore } from "@/store";
import { ZASkeletonHero, triggerHaptic } from "@/ui";

const BRAND = "#0D5C58";
const INK = "#0F172A";
const MUTED = "#64748B";
const LINE = "#E2E8F0";
const SURFACE = "#F8FAF9";

const DEFAULT_HERO = "https://images.unsplash.com/photo-1581578731548-c64695cc6952?w=800&auto=format&fit=crop&q=80";

export default function ServiceDetailScreen() {
  const router = useRouter();
  const { serviceId, poolId, poolCommitmentId, isPrioritySlot } = useLocalSearchParams<{
    serviceId: string;
    poolId?: string;
    poolCommitmentId?: string;
    isPrioritySlot?: string;
  }>();
  const { serviceability, activeServiceArea } = useLocationStore();
  const addItem = useCartStore((s) => s.addItem);

  React.useEffect(() => {
    if (poolId) {
      useCheckoutStore.getState().setPoolDetails({
        poolId: String(poolId),
        poolCommitmentId: poolCommitmentId ? String(poolCommitmentId) : null,
        isPrioritySlot: isPrioritySlot === "true",
      });
    }
  }, [poolId, poolCommitmentId, isPrioritySlot]);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["service", serviceId],
    queryFn: () => catalogueApi.getService(String(serviceId)),
    enabled: Boolean(serviceId),
  });

  const service = data?.data;
  const [optionId, setOptionId] = useState<string | null>(null);
  const [qty, setQty] = useState(1);
  const [addOnIds, setAddOnIds] = useState<string[]>([]);

  if (isLoading) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: SURFACE }}>
        <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: LINE, backgroundColor: "#fff" }}>
          <TouchableOpacity
            style={styles.floatingCircleBtn}
            onPress={() => router.back()}
            accessibilityRole="button"
            accessibilityLabel="Go back"
          >
            <Ionicons name="arrow-back" size={20} color={INK} />
          </TouchableOpacity>
          <Text style={{ fontSize: 17, fontFamily: "Inter_700Bold", color: INK, marginLeft: 12 }}>
            Service Details
          </Text>
        </View>
        <ZASkeletonHero />
      </SafeAreaView>
    );
  }

  if (error || !service) {
    return (
      <SafeAreaView style={styles.errorContainer}>
        <Ionicons name="alert-circle-outline" size={48} color="#EF4444" />
        <Text style={styles.errorTitle}>Service Not Available</Text>
        <Text style={styles.errorDesc}>We couldn't load the requested service details.</Text>
        <TouchableOpacity style={styles.retryBtn} onPress={() => void refetch()}>
          <Text style={styles.retryBtnText}>Retry</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.backLink} onPress={() => router.back()}>
          <Text style={styles.backLinkText}>Go Back</Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  // Active option (default to first or 2nd if "Recommended")
  const defaultOption = service.taskOptions.find((t) => t.name.toLowerCase().includes("recommended") || t.name === "2 Hours") ?? service.taskOptions[0];
  const selected = service.taskOptions.find((t) => t.id === (optionId ?? defaultOption?.id));
  const maxQty = selected?.maxQty ?? 1;
  const minQty = selected?.minQty ?? 1;
  const effectiveQty = Math.min(Math.max(qty, minQty), maxQty);

  const addOnTotal = service.addOns
    .filter((a) => addOnIds.includes(a.id))
    .reduce((sum, a) => sum + a.unitPaise, 0);

  const estimate = selected ? selected.unitPaise * effectiveQty + addOnTotal : 0;
  const bookable = !service.isDraftOnly;

  const handleShare = async () => {
    try {
      await Share.share({
        title: service.name,
        message: `Book ${service.name} on ZoAssist: ${service.description}`,
      });
    } catch {}
  };

  const handleAddToCart = () => {
    if (!selected) return;

    if (!serviceability?.isServiceable || !activeServiceArea) {
      if (Platform.OS === "web") {
        router.push("/location");
      } else {
        Alert.alert("Set your location", "Choose your address so we can confirm service availability.", [
          { text: "Choose location", onPress: () => router.push("/location") },
          { text: "Cancel", style: "cancel" },
        ]);
      }
      return;
    }

    if (!activeServiceArea.serviceIds.includes(service.slug)) {
      Alert.alert("Service Coming Soon", `We are expanding to your area soon! ${service.name} is not yet available in your region.`);
      return;
    }

    if (service.pricingModel === "HOURLY" || selected.maxQty === 1) {
      useCartStore.getState().removeItem(service.slug, selected.id);
    }

    addItem(
      { serviceId: service.slug, taskOptionId: selected.id, qty: effectiveQty, addOnIds },
      activeServiceArea.cityId,
    );
    router.push("/(tabs)/cart" as any);
  };

  // Derive duration/estimate text for the bottom bar
  const durationText = selected?.name.includes("Hour")
    ? `Est. ${selected.name.replace("Hours", "hrs").replace("Hour", "hr")}`
    : `Est. ${effectiveQty} unit${effectiveQty > 1 ? "s" : ""}`;

  return (
    <View style={styles.container}>
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.scrollContent}
      >
        {/* Hero Image Section */}
        <View style={styles.heroWrapper}>
          <Image
            source={{ uri: service.imageUrl || DEFAULT_HERO }}
            style={styles.heroImage}
            resizeMode="cover"
          />

          {/* Floating Navigation Controls */}
          <SafeAreaView style={styles.floatingNav} edges={["top"]}>
            <TouchableOpacity
              style={styles.floatingCircleBtn}
              onPress={() => router.back()}
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
            >
              <Ionicons name="chevron-back" size={20} color={INK} />
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.floatingCircleBtn}
              onPress={handleShare}
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
            >
              <Ionicons name="share-outline" size={18} color={INK} />
            </TouchableOpacity>
          </SafeAreaView>
        </View>

        {/* Content Card (overlapping hero) */}
        <View style={styles.sheetCard}>
          {/* Header Row: Title & Rate */}
          <View style={styles.headerRow}>
            <View style={{ flex: 1, paddingRight: 12 }}>
              <Text style={styles.serviceTitle}>{service.name}</Text>
            </View>

            <View style={styles.rateBlock}>
              <Text style={styles.ratePrice}>
                {formatINR(service.taskOptions[0]?.unitPaise ?? 14900)}
                <Text style={styles.rateUnit}>{service.unitLabel || "/hour"}</Text>
              </Text>
              <Text style={styles.rateSub}>Hourly rate • Min. 1 hr</Text>
              <Text style={styles.rateSub}>• 30-min billing increments</Text>
            </View>
          </View>

          {/* Coming Soon Notice if Draft */}
          {!bookable && (
            <View style={styles.noticeBox}>
              <Ionicons name="time-outline" size={16} color="#92400E" />
              <Text style={styles.noticeText}>
                This service is in pilot rollout and will open for bookings shortly.
              </Text>
            </View>
          )}

          {/* Select Estimated Duration / Task Option */}
          <View style={styles.sectionBlock}>
            <Text style={styles.sectionTitle}>Select Estimated Duration</Text>
            <View style={styles.optionsRow}>
              {service.taskOptions.map((opt) => {
                const isActive = opt.id === selected?.id;
                return (
                  <TouchableOpacity
                    key={opt.id}
                    style={[styles.durationCard, isActive && styles.durationCardActive]}
                    onPress={() => {
                      setOptionId(opt.id);
                      setQty(opt.minQty);
                    }}
                    activeOpacity={0.8}
                  >
                    {isActive && (
                      <View style={styles.activeCheckBadge}>
                        <Ionicons name="checkmark-circle" size={16} color={BRAND} />
                      </View>
                    )}
                    <Text style={[styles.durationTitle, isActive && styles.durationTitleActive]}>
                      {opt.name}
                    </Text>
                    <Text style={[styles.durationSub, isActive && styles.durationSubActive]}>
                      {opt.description || "Defined scope"}
                    </Text>
                    <Text style={styles.durationPrice}>
                      {formatINR(opt.unitPaise)} est.
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>

          {/* Stepper for quantity if allowed */}
          {selected && maxQty > 1 && (
            <View style={styles.stepperCard}>
              <Text style={styles.stepperLabel}>Adjust Quantity</Text>
              <View style={styles.stepperControls}>
                <TouchableOpacity
                  style={styles.stepperBtn}
                  onPress={() => setQty(Math.max(minQty, effectiveQty - 1))}
                  disabled={effectiveQty <= minQty}
                >
                  <Ionicons name="remove" size={16} color={effectiveQty <= minQty ? "#CBD5E1" : BRAND} />
                </TouchableOpacity>
                <Text style={styles.stepperVal}>{effectiveQty}</Text>
                <TouchableOpacity
                  style={styles.stepperBtn}
                  onPress={() => setQty(Math.min(maxQty, effectiveQty + 1))}
                  disabled={effectiveQty >= maxQty}
                >
                  <Ionicons name="add" size={16} color={effectiveQty >= maxQty ? "#CBD5E1" : BRAND} />
                </TouchableOpacity>
              </View>
            </View>
          )}

          {/* What's Included */}
          {service.inclusions && service.inclusions.length > 0 && (
            <View style={styles.sectionBlock}>
              <Text style={styles.sectionTitle}>What's Included</Text>
              {service.inclusions.map((item, idx) => (
                <View key={idx} style={styles.bulletRow}>
                  <Ionicons name="checkmark-sharp" size={16} color="#10B981" style={{ marginTop: 2 }} />
                  <Text style={styles.bulletText}>{item}</Text>
                </View>
              ))}
            </View>
          )}

          {/* Exclusions */}
          {service.exclusions && service.exclusions.length > 0 && (
            <View style={styles.sectionBlock}>
              <Text style={styles.sectionTitle}>Exclusions</Text>
              {service.exclusions.map((item, idx) => (
                <View key={idx} style={styles.bulletRow}>
                  <Ionicons name="remove-circle" size={16} color="#94A3B8" style={{ marginTop: 2 }} />
                  <Text style={styles.bulletText}>{item}</Text>
                </View>
              ))}
            </View>
          )}

          {/* Optional Add-ons */}
          {service.addOns && service.addOns.length > 0 && (
            <View style={styles.sectionBlock}>
              <Text style={styles.sectionTitle}>Optional Add-ons (Fixed & Quantity Rates)</Text>
              {service.addOns.map((addOn) => {
                const isSelected = addOnIds.includes(addOn.id);
                return (
                  <TouchableOpacity
                    key={addOn.id}
                    style={[styles.addOnRow, isSelected && styles.addOnRowSelected]}
                    onPress={() =>
                      setAddOnIds((prev) =>
                        isSelected ? prev.filter((id) => id !== addOn.id) : [...prev, addOn.id]
                      )
                    }
                    activeOpacity={0.7}
                  >
                    <Ionicons
                      name={isSelected ? "checkbox" : "square-outline"}
                      size={20}
                      color={isSelected ? BRAND : "#94A3B8"}
                    />
                    <View style={{ flex: 1, marginLeft: 10 }}>
                      <Text style={styles.addOnName}>{addOn.name}</Text>
                      {addOn.description ? (
                        <Text style={styles.addOnDesc}>{addOn.description}</Text>
                      ) : null}
                    </View>
                    <Text style={styles.addOnPrice}>
                      {addOn.name.includes("Fixed") ? `+${formatINR(addOn.unitPaise)} per task` : `${formatINR(addOn.unitPaise)} per garment`}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          )}

          {/* Supplies and Cancellation Notes */}
          {service.supplyInfo ? (
            <View style={styles.infoBox}>
              <Text style={styles.infoBoxTitle}>Supplies & Equipment</Text>
              <Text style={styles.infoBoxBody}>{service.supplyInfo}</Text>
            </View>
          ) : null}

          {service.cancellationPolicy ? (
            <View style={styles.infoBox}>
              <Text style={styles.infoBoxTitle}>Cancellation Policy</Text>
              <Text style={styles.infoBoxBody}>{service.cancellationPolicy}</Text>
            </View>
          ) : null}

          <View style={{ height: 100 }} />
        </View>
      </ScrollView>

      {/* Fixed Bottom Action Bar */}
      <SafeAreaView style={styles.bottomBar} edges={["bottom"]}>
        <View style={styles.bottomBarContent}>
          <View>
            <Text style={styles.bottomEstimate}>
              {durationText} • <Text style={{ color: BRAND }}>{formatINR(estimate)}</Text>
            </Text>
            <Text style={styles.bottomEstimateSub}>Final price confirmed at checkout</Text>
          </View>

          <TouchableOpacity
            style={[styles.addToCartBtn, !bookable && styles.addToCartBtnDisabled]}
            onPress={handleAddToCart}
            disabled={!bookable || !selected}
            activeOpacity={0.85}
          >
            <Text style={styles.addToCartBtnText}>
              {bookable ? "Add to Cart" : "Coming Soon"}
            </Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#fff" },
  scrollContent: { paddingBottom: 20 },
  loadingContainer: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: "#fff" },
  loadingText: { marginTop: 12, fontSize: 14, fontFamily: "Inter_500Medium", color: MUTED },
  errorContainer: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, backgroundColor: "#fff" },
  errorTitle: { fontSize: 18, fontFamily: "Inter_700Bold", color: INK, marginTop: 12 },
  errorDesc: { fontSize: 13, fontFamily: "Inter_400Regular", color: MUTED, textAlign: "center", marginTop: 6 },
  retryBtn: { marginTop: 18, backgroundColor: BRAND, paddingHorizontal: 20, paddingVertical: 10, borderRadius: 8 },
  retryBtnText: { color: "#fff", fontFamily: "Inter_600SemiBold", fontSize: 13 },
  backLink: { marginTop: 12 },
  backLinkText: { color: MUTED, fontSize: 13, fontFamily: "Inter_500Medium" },

  /* Hero */
  heroWrapper: { width: "100%", height: 260, backgroundColor: "#E2E8F0", position: "relative" },
  heroImage: { width: "100%", height: "100%" },
  floatingNav: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    flexDirection: "row",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingTop: 10,
  },
  floatingCircleBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "rgba(255, 255, 255, 0.9)",
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.12,
    shadowRadius: 4,
    elevation: 3,
  },

  /* Content Sheet */
  sheetCard: {
    marginTop: -24,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    backgroundColor: "#fff",
    paddingHorizontal: 20,
    paddingTop: 22,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    paddingBottom: 16,
    borderBottomWidth: 1,
    borderBottomColor: "#F1F5F9",
  },
  serviceTitle: {
    fontSize: 22,
    fontFamily: "Inter_800ExtraBold",
    color: INK,
    lineHeight: 28,
    letterSpacing: -0.4,
  },
  rateBlock: { alignItems: "flex-end" },
  ratePrice: {
    fontSize: 20,
    fontFamily: "Inter_800ExtraBold",
    color: BRAND,
    letterSpacing: -0.3,
  },
  rateUnit: { fontSize: 14, fontFamily: "Inter_600SemiBold", color: BRAND },
  rateSub: { fontSize: 11, fontFamily: "Inter_400Regular", color: MUTED, marginTop: 1 },

  noticeBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#FEF3C7",
    padding: 12,
    borderRadius: 10,
    marginTop: 14,
  },
  noticeText: { flex: 1, fontSize: 12, fontFamily: "Inter_500Medium", color: "#92400E" },

  sectionBlock: { marginTop: 22 },
  sectionTitle: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    color: INK,
    marginBottom: 12,
    letterSpacing: -0.2,
  },

  /* Duration Options Cards */
  optionsRow: { flexDirection: "row", gap: 10 },
  durationCard: {
    flex: 1,
    backgroundColor: "#fff",
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 14,
    padding: 12,
    position: "relative",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.03,
    shadowRadius: 3,
  },
  durationCardActive: {
    borderColor: BRAND,
    backgroundColor: "#EBF5F3",
    borderWidth: 1.5,
  },
  activeCheckBadge: {
    position: "absolute",
    top: 8,
    right: 8,
  },
  durationTitle: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  durationTitleActive: {
    color: BRAND,
  },
  durationSub: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    marginTop: 2,
    marginBottom: 8,
  },
  durationSubActive: {
    color: BRAND,
    fontFamily: "Inter_500Medium",
  },
  durationPrice: {
    fontSize: 13,
    fontFamily: "Inter_700Bold",
    color: INK,
  },

  /* Stepper */
  stepperCard: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 12,
    padding: 12,
    backgroundColor: SURFACE,
    borderRadius: 12,
  },
  stepperLabel: { fontSize: 13, fontFamily: "Inter_600SemiBold", color: INK },
  stepperControls: { flexDirection: "row", alignItems: "center", gap: 12 },
  stepperBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: LINE,
    backgroundColor: "#fff",
    alignItems: "center",
    justifyContent: "center",
  },
  stepperVal: { fontSize: 15, fontFamily: "Inter_700Bold", color: INK, minWidth: 20, textAlign: "center" },

  /* Bullet Rows */
  bulletRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    marginBottom: 8,
  },
  bulletText: {
    flex: 1,
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    color: "#334155",
    lineHeight: 18,
  },

  /* Add-ons */
  addOnRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 10,
    paddingHorizontal: 8,
    borderBottomWidth: 1,
    borderBottomColor: "#F1F5F9",
  },
  addOnRowSelected: {
    backgroundColor: "#F8FAFC",
    borderRadius: 8,
  },
  addOnName: { fontSize: 13, fontFamily: "Inter_600SemiBold", color: INK },
  addOnDesc: { fontSize: 11, fontFamily: "Inter_400Regular", color: MUTED, marginTop: 1 },
  addOnPrice: { fontSize: 12, fontFamily: "Inter_600SemiBold", color: BRAND },

  /* Info Boxes */
  infoBox: {
    marginTop: 16,
    padding: 12,
    backgroundColor: SURFACE,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: LINE,
  },
  infoBoxTitle: { fontSize: 12, fontFamily: "Inter_600SemiBold", color: INK, marginBottom: 4 },
  infoBoxBody: { fontSize: 12, fontFamily: "Inter_400Regular", color: MUTED, lineHeight: 17 },

  /* Fixed Bottom Bar */
  bottomBar: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: "#fff",
    borderTopWidth: 1,
    borderTopColor: LINE,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: -3 },
    shadowOpacity: 0.05,
    shadowRadius: 8,
    elevation: 8,
  },
  bottomBarContent: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
    paddingVertical: 12,
  },
  bottomEstimate: {
    fontSize: 16,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  bottomEstimateSub: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    marginTop: 2,
  },
  addToCartBtn: {
    backgroundColor: BRAND,
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 24,
  },
  addToCartBtnDisabled: {
    backgroundColor: "#94A3B8",
  },
  addToCartBtnText: {
    color: "#fff",
    fontFamily: "Inter_700Bold",
    fontSize: 14,
  },
});
