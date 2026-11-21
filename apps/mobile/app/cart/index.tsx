import React from "react";
import {
  ActivityIndicator,
  FlatList,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { Ionicons } from "@expo/vector-icons";
import { formatINR, SERVICE_FEE_PAISE } from "@zoassist/shared";
import { catalogueApi, serviceAreaApi } from "@/lib/api";
import { useAuthStore, useCartStore, useCheckoutStore, useLocationStore } from "@/store";

const BRAND = "#0D5C58";
const INK = "#0F172A";
const MUTED = "#64748B";
const LINE = "#E2E8F0";
const SURFACE = "#F8FAF9";

export default function CartScreen() {
  const router = useRouter();
  const { items, updateItem, updateItemOption, removeItem, specialInstructions, setInstructions } = useCartStore();
  const uid = useAuthStore((s) => s.uid);
  const { selectedAddress, serviceability, activeServiceArea } = useLocationStore();
  const resetCheckout = useCheckoutStore((s) => s.reset);

  const { data, isLoading: isServicesLoading } = useQuery({
    queryKey: ["services"],
    queryFn: () => catalogueApi.getServices(),
    staleTime: 5 * 60_000,
  });
  const services = data?.data ?? [];

  // Auto-normalize any items that exceed valid bounds (e.g. from repeated additions)
  // MUST be called unconditionally at top of component before any early returns
  React.useEffect(() => {
    if (services.length === 0 || items.length === 0) return;
    items.forEach((item) => {
      const svc = services.find((s) => s.slug === item.serviceId);
      const opt = svc?.taskOptions.find((t) => t.id === item.taskOptionId);
      const isHourly = svc?.pricingModel === "HOURLY";
      const maxLimit = isHourly ? 1 : (opt?.maxQty ?? 50);
      if (item.qty > maxLimit) {
        updateItem(item.serviceId, item.taskOptionId, maxLimit);
      }
    });
  }, [services, items, updateItem]);

  // Dynamically verify serviceability for the selected address
  // MUST be called unconditionally at top of component before any early returns
  React.useEffect(() => {
    if (
      !selectedAddress ||
      typeof selectedAddress.latitude !== "number" ||
      typeof selectedAddress.longitude !== "number"
    ) {
      useLocationStore.getState().setServiceability(null);
      return;
    }
    let mounted = true;
    serviceAreaApi
      .check(
        Number(selectedAddress.latitude),
        Number(selectedAddress.longitude),
      )
      .then((res) => {
        if (!mounted || !res.data) return;
        useLocationStore.getState().setServiceability(res.data);
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [selectedAddress?.id, selectedAddress?.latitude, selectedAddress?.longitude]);

  if (items.length > 0 && isServicesLoading && services.length === 0) {
    return (
      <SafeAreaView style={styles.container} edges={["top"]}>
        <View style={styles.header}>
          <Text style={styles.title} accessibilityRole="header">My Cart</Text>
          <TouchableOpacity
            onPress={() => router.push("/(tabs)/services")}
            accessibilityRole="button"
            accessibilityLabel="Add more services"
          >
            <Text style={styles.bookMore}>+ Add Services</Text>
          </TouchableOpacity>
        </View>
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 12 }}>
          <ActivityIndicator size="large" color={BRAND} />
          <Text style={{ fontSize: 13, fontFamily: "Inter_400Regular", color: MUTED }}>
            Updating prices from catalogue...
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  if (items.length === 0) {
    return (
      <SafeAreaView style={styles.container} edges={["top"]}>
        <View style={styles.header}>
          <Text style={styles.title} accessibilityRole="header">My Cart</Text>
          <TouchableOpacity
            onPress={() => router.push("/(tabs)/services")}
            accessibilityRole="button"
            accessibilityLabel="Add more services"
          >
            <Text style={styles.bookMore}>+ Add Services</Text>
          </TouchableOpacity>
        </View>
        <View style={styles.emptyBody}>
          <View style={styles.emptyIconCircle}>
            <Ionicons name="cart-outline" size={44} color="#94A3B8" />
          </View>
          <Text style={styles.emptyTitle}>Your cart is empty</Text>
          <Text style={styles.emptySub}>Add services to build your customized home care package.</Text>
          <TouchableOpacity
            style={styles.browseBtn}
            onPress={() => router.replace("/(tabs)/services")}
          >
            <Text style={styles.browseBtnText}>Browse Services</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  // Calculate Fixed vs Hourly Breakdown
  let fixedSubtotalPaise = 0;
  let hourlySubtotalPaise = 0;
  let hasHourly = false;
  let hasFixedOrQuantity = false;

  items.forEach((item) => {
    const svc = services.find((s) => s.slug === item.serviceId);
    const opt = svc?.taskOptions.find((t) => t.id === item.taskOptionId);
    const isHourly = svc?.pricingModel === "HOURLY";
    const effectiveQty = isHourly ? 1 : Math.min(item.qty, opt?.maxQty ?? 50);
    const addOns = svc?.addOns.filter((a) => item.addOnIds.includes(a.id)) ?? [];
    const itemTotal = (opt ? opt.unitPaise * effectiveQty : 0) + addOns.reduce((s, a) => s + a.unitPaise, 0);

    if (isHourly) {
      hourlySubtotalPaise += itemTotal;
      hasHourly = true;
    } else {
      fixedSubtotalPaise += itemTotal;
      hasFixedOrQuantity = true;
    }
  });

  const isMixedCart = hasHourly && hasFixedOrQuantity;
  const subtotalPaise = fixedSubtotalPaise + hourlySubtotalPaise;
  const platformFeePaise = SERVICE_FEE_PAISE;
  const estimatedTotalPaise = subtotalPaise + platformFeePaise;

  const isAddressUnserviceable = Boolean(
    selectedAddress &&
      serviceability &&
      (!serviceability.isServiceable || serviceability.comingSoon),
  );

  const activeLocality = selectedAddress
    ? `${selectedAddress.locality}, ${selectedAddress.city}`
    : "Select service address";

  function proceed() {
    if (!selectedAddress) {
      router.push("/location");
      return;
    }
    if (isAddressUnserviceable) {
      router.push("/coming-soon");
      return;
    }
    if (!uid) {
      router.push("/(auth)/sign-in");
      return;
    }
    const currentPoolId = useCheckoutStore.getState().poolId;
    const currentPoolCommitmentId = useCheckoutStore.getState().poolCommitmentId;
    const currentIsPrioritySlot = useCheckoutStore.getState().isPrioritySlot;

    useCheckoutStore.getState().setAddress(selectedAddress);
    useCheckoutStore.getState().setSlot(null);
    useCheckoutStore.getState().setQuote(null);
    if (currentPoolId) {
      useCheckoutStore.getState().setPoolDetails({
        poolId: currentPoolId,
        poolCommitmentId: currentPoolCommitmentId,
        isPrioritySlot: currentIsPrioritySlot,
      });
    }
    if (activeServiceArea?.cityId) {
      useCartStore.getState().setServiceAreaId(activeServiceArea.cityId);
    }
    // Location is already selected — proceed directly to slot scheduling
    router.push("/checkout/schedule");
  }

  return (
    <SafeAreaView style={styles.container} edges={["top"]}>
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.title} accessibilityRole="header">
            My Cart
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, marginTop: 2 }}>
            <Ionicons name="location-sharp" size={12} color={BRAND} />
            <Text style={styles.navLocation}>
              {items.length} {items.length === 1 ? "task" : "tasks"} · {activeLocality}
            </Text>
          </View>
        </View>
        <TouchableOpacity
          style={{ paddingLeft: 12, paddingTop: 4 }}
          onPress={() => router.push("/(tabs)/services")}
          accessibilityRole="button"
          accessibilityLabel="Add more services"
        >
          <Text style={styles.bookMore}>+ Add Services</Text>
        </TouchableOpacity>
      </View>

      <FlatList
        data={items}
        keyExtractor={(i) => `${i.serviceId}:${i.taskOptionId}`}
        contentContainerStyle={styles.listContent}
        showsVerticalScrollIndicator={false}
        renderItem={({ item }) => {
          const svc = services.find((s) => s.slug === item.serviceId);
          const opt = svc?.taskOptions.find((t) => t.id === item.taskOptionId);
          const addOns = svc?.addOns.filter((a) => item.addOnIds.includes(a.id)) ?? [];

          const isHourly = svc?.pricingModel === "HOURLY";
          const isHourlyMultiOption = isHourly && (svc?.taskOptions?.length ?? 0) > 1;
          const currentOptIndex = svc?.taskOptions ? svc.taskOptions.findIndex((t) => t.id === item.taskOptionId) : -1;

          const durationName = opt?.name || (isHourly ? `${item.qty} hrs` : "1 unit");
          const qtyLabel = isHourly ? durationName : `${item.qty}`;
          const isTaskUnit = svc?.pricingModel === "QUANTITY_UNIT";

          let rateSubtitle = `Fixed Price • ${formatINR(opt?.unitPaise ?? 0)} per task`;
          if (isHourly) {
            rateSubtitle = `Hourly Rate • ${durationName} (Est.)`;
          } else if (isTaskUnit) {
            rateSubtitle = `${opt?.name || "Unit"} • ${formatINR(opt?.unitPaise ?? 0)} each`;
          }

          const effectiveItemQty = isHourlyMultiOption ? 1 : item.qty;
          const itemTotal = (opt ? opt.unitPaise * effectiveItemQty : 0) + addOns.reduce((s, a) => s + a.unitPaise, 0);

          const canIncrement = isHourlyMultiOption
            ? currentOptIndex !== -1 && currentOptIndex < svc!.taskOptions.length - 1
            : item.qty < (opt?.maxQty ?? 50);

          return (
            <View style={styles.itemCard}>
              <View style={styles.itemHeader}>
                <View style={{ flex: 1, paddingRight: 8 }}>
                  <Text style={styles.itemName}>
                    {svc?.name || item.serviceId.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())}
                  </Text>
                  <Text style={styles.itemSub}>{rateSubtitle}</Text>
                  {addOns.map((a) => (
                    <Text key={a.id} style={styles.itemAddOn}>+ {a.name} ({formatINR(a.unitPaise)})</Text>
                  ))}
                </View>

                {/* Stepper Pill */}
                <View style={styles.stepperPill}>
                  <TouchableOpacity
                    style={styles.pillBtn}
                    onPress={() => {
                      if (isHourlyMultiOption) {
                        if (currentOptIndex > 0) {
                          const prevOpt = svc!.taskOptions[currentOptIndex - 1]!;
                          updateItemOption(item.serviceId, item.taskOptionId, prevOpt.id);
                        } else {
                          removeItem(item.serviceId, item.taskOptionId);
                        }
                      } else {
                        updateItem(item.serviceId, item.taskOptionId, item.qty - 1);
                      }
                    }}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <Ionicons name="remove" size={14} color={BRAND} />
                  </TouchableOpacity>
                  <Text style={styles.pillQty}>{qtyLabel}</Text>
                  <TouchableOpacity
                    style={[styles.pillBtn, !canIncrement && { opacity: 0.35 }]}
                    disabled={!canIncrement}
                    onPress={() => {
                      if (isHourlyMultiOption) {
                        if (currentOptIndex !== -1 && currentOptIndex < svc!.taskOptions.length - 1) {
                          const nextOpt = svc!.taskOptions[currentOptIndex + 1]!;
                          updateItemOption(item.serviceId, item.taskOptionId, nextOpt.id);
                        }
                      } else {
                        const maxLimit = opt?.maxQty ?? 50;
                        if (item.qty < maxLimit) {
                          updateItem(item.serviceId, item.taskOptionId, item.qty + 1);
                        }
                      }
                    }}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <Ionicons name="add" size={14} color={canIncrement ? BRAND : MUTED} />
                  </TouchableOpacity>
                </View>
              </View>

              <View style={styles.itemFooter}>
                <TouchableOpacity
                  onPress={() => removeItem(item.serviceId, item.taskOptionId)}
                  style={styles.removeRow}
                >
                  <Ionicons name="trash-outline" size={14} color="#EF4444" />
                  <Text style={styles.removeText}>Remove</Text>
                </TouchableOpacity>

                <Text style={styles.itemPrice}>
                  {formatINR(itemTotal)} {isHourly ? "est." : ""}
                </Text>
              </View>
            </View>
          );
        }}
        ListFooterComponent={
          <View style={styles.footerDetails}>
            {/* Mixed Pricing Notice */}
            {isMixedCart && (
              <View style={styles.mixedNoticeBox}>
                <Ionicons name="information-circle-outline" size={20} color="#0D5C58" />
                <Text style={styles.mixedNoticeText}>
                  <Text style={{ fontFamily: "Inter_700Bold" }}>Mixed Pricing Cart:</Text> Fixed & quantity items are confirmed; hourly items are billed on actual duration.
                </Text>
              </View>
            )}

            {/* Unserviceable Address Warning Banner */}
            {isAddressUnserviceable && (
              <View style={styles.unserviceableAlertCard}>
                <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
                  <Ionicons name="alert-circle" size={22} color="#D97706" />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.unserviceableAlertTitle}>
                      {serviceability?.isPaused
                        ? "Service Temporarily Paused in this Area"
                        : serviceability?.comingSoon
                        ? `Coming Soon to ${selectedAddress?.locality || selectedAddress?.city || "Your Area"}`
                        : "Area Outside Current Service Coverage"}
                    </Text>
                    <Text style={styles.unserviceableAlertDesc}>
                      {serviceability?.message ||
                        "ZoAssist does not currently serve this location. Change to a supported address to schedule your service, or get notified when we launch here."}
                    </Text>

                    <View style={styles.unserviceableActionRow}>
                      <TouchableOpacity
                        style={styles.alertChangeBtn}
                        onPress={() => router.push("/location")}
                        activeOpacity={0.85}
                        accessibilityRole="button"
                        accessibilityLabel="Change address"
                      >
                        <Ionicons name="location-outline" size={14} color="#0D5C58" />
                        <Text style={styles.alertChangeBtnText}>Change Address</Text>
                      </TouchableOpacity>

                      <TouchableOpacity
                        style={styles.alertNotifyBtn}
                        onPress={() =>
                          router.push({
                            pathname: "/waitlist",
                            params: {
                              locality: selectedAddress?.locality || selectedAddress?.societyOrBuilding || "",
                              city: selectedAddress?.city || "",
                              pinCode: selectedAddress?.pinCode || "",
                            },
                          })
                        }
                        activeOpacity={0.85}
                        accessibilityRole="button"
                        accessibilityLabel="Notify me when available"
                      >
                        <Ionicons name="notifications-outline" size={14} color="#fff" />
                        <Text style={styles.alertNotifyBtnText}>Notify Me When Live</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                </View>
              </View>
            )}

            {/* Service Address Card */}
            <View style={styles.addressSummaryCard}>
              <View style={styles.addressHeaderRow}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
                  <Ionicons name="location-sharp" size={15} color={BRAND} />
                  <Text style={styles.addressTitle}>
                    Service Address: <Text style={{ fontFamily: "Inter_700Bold", color: INK }}>{selectedAddress?.label || "Home"}</Text>
                  </Text>
                </View>
                <TouchableOpacity
                  onPress={() => router.push("/location")}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                >
                  <Text style={styles.changeAddressLink}>Change</Text>
                </TouchableOpacity>
              </View>

              <Text style={styles.addressDetailsText} numberOfLines={2}>
                {[
                  selectedAddress?.flatOrHouse,
                  selectedAddress?.societyOrBuilding,
                  selectedAddress?.locality,
                  selectedAddress?.city,
                  selectedAddress?.pinCode,
                ].filter(Boolean).join(", ") || activeLocality}
              </Text>

              {selectedAddress?.contactName ? (
                <View style={{ flexDirection: "row", alignItems: "center", marginTop: 6, gap: 4 }}>
                  <Ionicons name="person-outline" size={13} color="#0891B2" />
                  <Text style={styles.recipientSubText}>
                    Booking for: <Text style={{ fontFamily: "Inter_600SemiBold", color: INK }}>{selectedAddress.contactName}</Text>
                    {selectedAddress.contactPhone ? ` • ${selectedAddress.contactPhone}` : ""}
                  </Text>
                </View>
              ) : null}
            </View>

            {/* Price Breakdown Card */}
            <View style={styles.breakdownCard}>
              <Text style={styles.breakdownTitle}>Price Breakdown</Text>

              {fixedSubtotalPaise > 0 && (
                <View style={styles.breakdownRow}>
                  <Text style={styles.breakdownLabel}>Confirmed Fixed & Quantity Subtotal</Text>
                  <Text style={styles.breakdownVal}>{formatINR(fixedSubtotalPaise)}</Text>
                </View>
              )}

              {hourlySubtotalPaise > 0 && (
                <View style={styles.breakdownRow}>
                  <Text style={styles.breakdownLabel}>Estimated Hourly Subtotal</Text>
                  <Text style={styles.breakdownVal}>{formatINR(hourlySubtotalPaise)}</Text>
                </View>
              )}

              <View style={styles.breakdownRow}>
                <Text style={styles.breakdownLabel}>Platform & Safety Fee</Text>
                <Text style={styles.breakdownVal}>{formatINR(platformFeePaise)}</Text>
              </View>

              <View style={styles.breakdownDivider} />

              <View style={styles.breakdownRow}>
                <Text style={styles.totalRowLabel}>Estimated Total</Text>
                <Text style={styles.totalRowVal}>{formatINR(estimatedTotalPaise)}</Text>
              </View>

              <View style={styles.lockRow}>
                <Ionicons name="lock-closed-outline" size={13} color="#94A3B8" />
                <Text style={styles.lockText}>
                  Final hourly charge is calculated from actual billable time.
                </Text>
              </View>
            </View>

            {/* Special Instructions */}
            <View style={styles.instructionsBox}>
              <Text style={styles.instructionsTitle}>Special Instructions (Optional)</Text>
              <TextInput
                style={styles.instructionsInput}
                value={specialInstructions}
                onChangeText={setInstructions}
                placeholder="Any special requests or instructions for our service partner..."
                placeholderTextColor="#94A3B8"
                multiline
                maxLength={500}
              />
            </View>

            <View style={{ height: 130 }} />
          </View>
        }
      />

      {/* Fixed Bottom Action Bar */}
      <SafeAreaView style={styles.bottomBar} edges={["bottom"]}>
        <View style={styles.bottomBarContent}>
          <View>
            <Text style={styles.bottomTotal}>
              {formatINR(estimatedTotalPaise)} <Text style={styles.bottomTotalEst}>(Est.)</Text>
            </Text>
            <Text style={styles.bottomSub}>Estimated Total</Text>
          </View>

          <TouchableOpacity
            style={[
              styles.checkoutBtn,
              isAddressUnserviceable && styles.checkoutBtnUnserviceable,
            ]}
            onPress={isAddressUnserviceable ? () => router.push("/location") : proceed}
            activeOpacity={0.85}
          >
            <Text
              style={[
                styles.checkoutBtnText,
                isAddressUnserviceable && styles.checkoutBtnTextUnserviceable,
              ]}
            >
              {!selectedAddress
                ? "Select Service Address"
                : isAddressUnserviceable
                ? "Unsupported Location — Change Address"
                : "Select Time Slot"}
            </Text>
            <Ionicons
              name={isAddressUnserviceable ? "location-outline" : "chevron-forward"}
              size={16}
              color={isAddressUnserviceable ? "#92400E" : "#fff"}
            />
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: SURFACE },
  emptyContainer: { flex: 1, backgroundColor: "#fff" },
  emptyBody: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32 },
  emptyIconCircle: {
    width: 80,
    height: 80,
    borderRadius: 40,
    backgroundColor: "#F1F5F9",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 16,
  },
  emptyTitle: { fontSize: 18, fontFamily: "Inter_700Bold", color: INK },
  emptySub: { fontSize: 13, fontFamily: "Inter_400Regular", color: MUTED, textAlign: "center", marginTop: 6, lineHeight: 18 },
  browseBtn: { marginTop: 20, backgroundColor: BRAND, paddingHorizontal: 24, paddingVertical: 12, borderRadius: 24 },
  browseBtnText: { color: "#fff", fontFamily: "Inter_700Bold", fontSize: 14 },

  /* Header matching Bookings Screen */
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
    paddingTop: 10,
    paddingBottom: 14,
    backgroundColor: SURFACE,
  },
  title: { fontSize: 24, fontFamily: "Inter_700Bold", color: INK, letterSpacing: -0.5 },
  bookMore: { fontSize: 14, fontFamily: "Inter_700Bold", color: BRAND },
  navLocation: { fontSize: 12, fontFamily: "Inter_500Medium", color: MUTED, marginTop: 1 },

  listContent: { padding: 16, paddingBottom: 20 },

  /* Item Card */
  itemCard: {
    backgroundColor: "#fff",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: LINE,
    padding: 16,
    marginBottom: 12,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.03,
    shadowRadius: 3,
  },
  itemHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
  },
  itemName: { fontSize: 15, fontFamily: "Inter_700Bold", color: INK },
  itemSub: { fontSize: 12, fontFamily: "Inter_400Regular", color: MUTED, marginTop: 3 },
  itemAddOn: { fontSize: 11, fontFamily: "Inter_500Medium", color: BRAND, marginTop: 2 },

  /* Stepper Pill */
  stepperPill: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1.5,
    borderColor: BRAND,
    borderRadius: 8,
    paddingHorizontal: 8,
    height: 32,
    gap: 10,
  },
  pillBtn: { alignItems: "center", justifyContent: "center" },
  pillQty: { fontSize: 13, fontFamily: "Inter_700Bold", color: INK, minWidth: 18, textAlign: "center" },

  itemFooter: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 14,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: "#F8FAFC",
  },
  removeRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  removeText: { fontSize: 11, fontFamily: "Inter_500Medium", color: "#EF4444" },
  itemPrice: { fontSize: 15, fontFamily: "Inter_700Bold", color: INK },

  /* Footer Details */
  footerDetails: { marginTop: 4 },
  mixedNoticeBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: "#E6F4F1",
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#BDE2D9",
    marginBottom: 16,
  },
  mixedNoticeText: { flex: 1, fontSize: 12, fontFamily: "Inter_400Regular", color: "#0A4638", lineHeight: 17 },

  /* Service Address Card */
  addressSummaryCard: {
    backgroundColor: "#fff",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: LINE,
    padding: 14,
    marginBottom: 16,
  },
  addressHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 6,
  },
  addressTitle: {
    fontSize: 13,
    fontFamily: "Inter_500Medium",
    color: MUTED,
  },
  changeAddressLink: {
    fontSize: 13,
    fontFamily: "Inter_700Bold",
    color: BRAND,
  },
  addressDetailsText: {
    fontSize: 13,
    fontFamily: "Inter_600SemiBold",
    color: INK,
    lineHeight: 18,
  },
  recipientSubText: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: "#0891B2",
  },

  /* Breakdown Card */
  breakdownCard: {
    backgroundColor: "#fff",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: LINE,
    padding: 16,
    marginBottom: 16,
  },
  breakdownTitle: { fontSize: 15, fontFamily: "Inter_700Bold", color: INK, marginBottom: 12 },
  breakdownRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 8,
  },
  breakdownLabel: { fontSize: 13, fontFamily: "Inter_400Regular", color: MUTED },
  breakdownVal: { fontSize: 13, fontFamily: "Inter_600SemiBold", color: INK },
  breakdownDivider: { height: 1, backgroundColor: LINE, marginVertical: 8 },
  totalRowLabel: { fontSize: 15, fontFamily: "Inter_700Bold", color: INK },
  totalRowVal: { fontSize: 18, fontFamily: "Inter_800ExtraBold", color: INK },
  lockRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 10 },
  lockText: { fontSize: 11, fontFamily: "Inter_400Regular", color: "#94A3B8" },

  /* Instructions */
  instructionsBox: {
    backgroundColor: "#fff",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: LINE,
    padding: 14,
  },
  instructionsTitle: { fontSize: 13, fontFamily: "Inter_600SemiBold", color: INK, marginBottom: 8 },
  instructionsInput: {
    minHeight: 64,
    backgroundColor: SURFACE,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: LINE,
    padding: 10,
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    color: INK,
    textAlignVertical: "top",
  },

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
  bottomTotal: { fontSize: 18, fontFamily: "Inter_800ExtraBold", color: INK },
  bottomTotalEst: { fontSize: 12, fontFamily: "Inter_500Medium", color: MUTED },
  bottomSub: { fontSize: 11, fontFamily: "Inter_400Regular", color: MUTED, marginTop: 1 },
  checkoutBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: BRAND,
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 24,
  },
  checkoutBtnText: { color: "#fff", fontFamily: "Inter_700Bold", fontSize: 14 },
  checkoutBtnUnserviceable: {
    backgroundColor: "#FEF3C7",
    borderWidth: 1,
    borderColor: "#F59E0B",
  },
  checkoutBtnTextUnserviceable: {
    color: "#92400E",
  },

  /* Unserviceable Warning Card */
  unserviceableAlertCard: {
    backgroundColor: "#FFFBEB",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#FDE68A",
    padding: 14,
    marginBottom: 16,
  },
  unserviceableAlertTitle: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    color: "#92400E",
    marginBottom: 4,
  },
  unserviceableAlertDesc: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: "#78350F",
    lineHeight: 18,
  },
  unserviceableActionRow: {
    flexDirection: "row",
    gap: 10,
    marginTop: 12,
  },
  alertChangeBtn: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#fff",
    borderWidth: 1,
    borderColor: "#CBD5E1",
    paddingVertical: 7,
    paddingHorizontal: 12,
    borderRadius: 8,
    gap: 4,
  },
  alertChangeBtnText: {
    fontSize: 12,
    fontFamily: "Inter_600SemiBold",
    color: "#0F172A",
  },
  alertNotifyBtn: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#D97706",
    paddingVertical: 7,
    paddingHorizontal: 12,
    borderRadius: 8,
    gap: 4,
  },
  alertNotifyBtnText: {
    fontSize: 12,
    fontFamily: "Inter_700Bold",
    color: "#fff",
  },
});
