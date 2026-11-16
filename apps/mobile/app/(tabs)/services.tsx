import React, { useState, useMemo } from "react";
import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  StyleSheet,
  TextInput,
  ScrollView,
} from "react-native";
import { useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { catalogueApi } from "@/lib/api";
import { useCartStore, useLocationStore } from "@/store";
import type { ServiceDefinition, ServiceCategory } from "@zoassist/shared";
import {
  BRAND,
  INK,
  MUTED,
  LINE,
  SURFACE,
  ZACategoryIcon,
  ZAPriceDisplay,
  ZAQuantityStepper,
  ZASkeletonBox,
  triggerHaptic,
} from "@/ui";

const STATIC_CATEGORIES = [
  { id: "all", slug: "all", displayName: "All Services" },
  { id: "everyday-cleaning", slug: "everyday-cleaning", displayName: "Everyday Cleaning" },
  { id: "kitchen-care", slug: "kitchen-care", displayName: "Kitchen Care" },
  { id: "bathroom-care", slug: "bathroom-care", displayName: "Bathroom Care" },
  { id: "utensils", slug: "utensils", displayName: "Utensils" },
  { id: "laundry-ironing", slug: "laundry-ironing", displayName: "Laundry & Ironing" },
  { id: "deep-cleaning", slug: "deep-cleaning", displayName: "Deep Cleaning" },
];

export default function ServicesScreen() {
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("all");

  const { items, addItem, updateItem, removeItem, itemCount } = useCartStore();
  const { selectedAddress, activeServiceArea } = useLocationStore();

  const {
    data: servicesData,
    isLoading: isServicesLoading,
    error: servicesError,
    refetch: refetchServices,
  } = useQuery({
    queryKey: ["services"],
    queryFn: () => catalogueApi.getServices(),
    staleTime: 5 * 60_000,
  });

  const { data: categoriesData } = useQuery({
    queryKey: ["categories"],
    queryFn: () => catalogueApi.getCategories(),
    staleTime: 10 * 60_000,
  });

  const allServices = useMemo(() => servicesData?.data ?? [], [servicesData]);

  // Combine static and dynamic categories
  const categories = useMemo(() => {
    const remote = categoriesData?.data ?? [];
    if (remote.length === 0) return STATIC_CATEGORIES;
    return [{ id: "all", slug: "all", displayName: "All Services" }, ...remote];
  }, [categoriesData]);

  // Filter services by category and search query
  const filteredServices = useMemo(() => {
    return allServices.filter((service) => {
      // Category match
      if (selectedCategory !== "all") {
        const catMatch =
          service.categoryId?.toLowerCase() === selectedCategory.toLowerCase() ||
          service.slug?.toLowerCase().includes(selectedCategory.toLowerCase());
        if (!catMatch) return false;
      }

      // Search match
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const nameMatch = service.name.toLowerCase().includes(q);
        const descMatch = service.description?.toLowerCase().includes(q);
        const categoryMatch = service.categoryId?.toLowerCase().includes(q);
        const inclusionMatch = service.inclusions?.some((inc) => inc.toLowerCase().includes(q));
        return nameMatch || descMatch || categoryMatch || inclusionMatch;
      }

      return true;
    });
  }, [allServices, selectedCategory, search]);

  const handleAddToCart = (service: ServiceDefinition) => {
    triggerHaptic("medium");
    const option = service.taskOptions[0];
    if (!option) {
      router.push(`/service/${service.slug}` as any);
      return;
    }
    const serviceAreaId = activeServiceArea?.cityId ?? activeServiceArea?.id ?? "greater-noida";
    addItem(
      {
        serviceId: service.slug,
        taskOptionId: option.id,
        qty: 1,
        addOnIds: [],
      },
      serviceAreaId,
    );
  };

  const renderServiceCard = ({ item }: { item: ServiceDefinition }) => {
    const primaryOption = item.taskOptions[0];
    const rate = primaryOption ? Math.round(primaryOption.unitPaise / 100) : 0;
    const cartItem = items.find((i) => i.serviceId === item.slug);
    const inCartQty = cartItem?.qty ?? 0;

    return (
      <View style={styles.serviceCard}>
        <TouchableOpacity
          style={styles.cardHeaderArea}
          onPress={() => {
            triggerHaptic("light");
            router.push(`/service/${item.slug}` as any);
          }}
          activeOpacity={0.7}
        >
          <View style={styles.cardIconBox}>
            <ZACategoryIcon slug={item.categoryId || item.slug} name={item.name} size={44} />
          </View>
          <View style={styles.cardHeaderInfo}>
            <View style={styles.categoryBadgeRow}>
              <Text style={styles.categoryPillText}>
                {item.categoryId?.toUpperCase().replace(/-/g, " ") || "HOUSEHOLD"}
              </Text>
              {item.isDraftOnly ? (
                <View style={styles.draftBadge}>
                  <Text style={styles.draftBadgeText}>Coming Soon</Text>
                </View>
              ) : null}
            </View>
            <Text style={styles.serviceTitle}>{item.name}</Text>
            <Text style={styles.serviceDesc} numberOfLines={2}>
              {item.description}
            </Text>
          </View>
        </TouchableOpacity>

        {/* Inclusions bullet preview */}
        {item.inclusions && item.inclusions.length > 0 ? (
          <View style={styles.inclusionsBox}>
            <Ionicons name="checkmark-circle-outline" size={13} color="#0D5C58" />
            <Text style={styles.inclusionsText} numberOfLines={1}>
              {item.inclusions.slice(0, 2).join(" • ")}
            </Text>
          </View>
        ) : null}

        {/* Pricing and Action Row */}
        <View style={styles.cardFooter}>
          <View style={styles.pricingSection}>
            {rate > 0 && !item.isDraftOnly ? (
              <ZAPriceDisplay
                rateInr={rate}
                pricingModel={item.pricingModel ?? "FIXED_TASK"}
                unitLabel={item.unitLabel ?? "task"}
                size="md"
              />
            ) : (
              <Text style={styles.soonPriceLabel}>Price on inspection</Text>
            )}
          </View>

          <View style={styles.actionSection}>
            {item.isDraftOnly ? (
              <View style={styles.unavailablePill}>
                <Text style={styles.unavailableText}>Unavailable</Text>
              </View>
            ) : inCartQty > 0 ? (
              <ZAQuantityStepper
                value={inCartQty}
                onValueChange={(newQty) => {
                  if (!primaryOption) return;
                  if (newQty <= 0) {
                    removeItem(item.slug, primaryOption.id);
                  } else {
                    updateItem(item.slug, primaryOption.id, newQty);
                  }
                }}
                min={0}
                max={primaryOption?.maxQty ?? 10}
              />
            ) : (
              <TouchableOpacity
                style={styles.addBtn}
                onPress={() => handleAddToCart(item)}
                activeOpacity={0.8}
                accessibilityRole="button"
                accessibilityLabel={`Add ${item.name} to cart`}
              >
                <Text style={styles.addBtnText}>+ Add</Text>
              </TouchableOpacity>
            )}
          </View>
        </View>
      </View>
    );
  };

  const locationDisplayText = useMemo(() => {
    if (!selectedAddress) return "Select service address";
    const primary = selectedAddress.societyOrBuilding || selectedAddress.flatOrHouse || selectedAddress.locality || "Selected Location";
    const secondary = selectedAddress.locality && selectedAddress.locality !== primary ? selectedAddress.locality : selectedAddress.city;
    const labelPrefix = selectedAddress.label ? `${selectedAddress.label}: ` : "";
    return `${labelPrefix}${primary}${secondary ? `, ${secondary}` : ""}`;
  }, [selectedAddress]);

  const cartItemCount = useMemo(() => items.reduce((sum, i) => sum + i.qty, 0), [items]);

  return (
    <SafeAreaView style={styles.container} edges={["top"]}>
      {/* App Header & Location Context */}
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.title} accessibilityRole="header">Household Services</Text>
          <TouchableOpacity
            style={styles.locationChip}
            onPress={() => router.push("/location")}
            activeOpacity={0.7}
          >
            <Ionicons name="location-sharp" size={13} color={BRAND} />
            <Text style={styles.locationText} numberOfLines={1}>
              {locationDisplayText}
            </Text>
            <Ionicons name="chevron-down" size={12} color={MUTED} />
          </TouchableOpacity>
        </View>
      </View>

      {/* Search Input */}
      <View style={styles.searchWrapper}>
        <Ionicons name="search-outline" size={18} color={MUTED} style={{ marginRight: 8 }} />
        <TextInput
          style={styles.searchInput}
          placeholder="Search cleaning, kitchen, laundry..."
          placeholderTextColor={MUTED}
          value={search}
          onChangeText={setSearch}
          returnKeyType="search"
          accessibilityRole="search"
          accessibilityLabel="Search services"
        />
        {search.length > 0 ? (
          <TouchableOpacity
            onPress={() => setSearch("")}
            accessibilityRole="button"
            accessibilityLabel="Clear search"
          >
            <Ionicons name="close-circle" size={18} color={MUTED} />
          </TouchableOpacity>
        ) : null}
      </View>

      {/* Horizontal Category Filter Pills */}
      <View style={styles.categoryPillsWrapper}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.categoryPillsScroll}
        >
          {categories.map((cat) => {
            const isSelected = selectedCategory === cat.slug;
            return (
              <TouchableOpacity
                key={cat.id || cat.slug}
                style={[styles.categoryPill, isSelected && styles.categoryPillActive]}
                onPress={() => {
                  triggerHaptic("light");
                  setSelectedCategory(cat.slug);
                }}
                activeOpacity={0.7}
              >
                <Text
                  style={[
                    styles.categoryPillLabel,
                    isSelected && styles.categoryPillLabelActive,
                  ]}
                >
                  {cat.displayName}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      </View>

      {/* Service List */}
      {isServicesLoading ? (
        <View style={styles.loadingContainer}>
          {[1, 2, 3, 4].map((k) => (
            <View key={k} style={styles.skeletonCard}>
              <View style={{ flexDirection: "row", gap: 12 }}>
                <ZASkeletonBox height={48} width={48} borderRadius={12} />
                <View style={{ flex: 1, gap: 8 }}>
                  <ZASkeletonBox height={16} width="60%" borderRadius={4} />
                  <ZASkeletonBox height={12} width="85%" borderRadius={4} />
                </View>
              </View>
              <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 12 }}>
                <ZASkeletonBox height={20} width={80} borderRadius={4} />
                <ZASkeletonBox height={32} width={70} borderRadius={8} />
              </View>
            </View>
          ))}
        </View>
      ) : servicesError ? (
        <View style={styles.errorBox}>
          <Ionicons name="cloud-offline-outline" size={36} color={MUTED} />
          <Text style={styles.errorText}>Could not load available services.</Text>
          <TouchableOpacity onPress={() => void refetchServices()} accessibilityRole="button">
            <Text style={styles.retryBtn}>Tap to Retry</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <FlatList
          data={filteredServices}
          keyExtractor={(item) => item.slug}
          renderItem={renderServiceCard}
          contentContainerStyle={[
            styles.list,
            cartItemCount > 0 && { paddingBottom: 88 },
          ]}
          showsVerticalScrollIndicator={false}
          ListHeaderComponent={
            <View style={styles.merchandisingBanner}>
              <Ionicons name="shield-checkmark" size={16} color="#0D5C58" />
              <Text style={styles.bannerText}>
                Verified & background-checked professionals with standardized equipment.
              </Text>
            </View>
          }
          ListEmptyComponent={
            <View style={styles.emptyContainer}>
              <Ionicons name="search-outline" size={44} color="#CBD5E1" />
              <Text style={styles.emptyTitle}>No matching services found</Text>
              <Text style={styles.emptySubtitle}>
                {search
                  ? `We couldn't find any services matching "${search}".`
                  : "No services are available in this category currently."}
              </Text>
              {search ? (
                <TouchableOpacity
                  style={styles.clearSearchBtn}
                  onPress={() => setSearch("")}
                >
                  <Text style={styles.clearSearchText}>Clear Search</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          }
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: SURFACE },
  header: {
    paddingHorizontal: 20,
    paddingTop: 10,
    paddingBottom: 14,
    flexDirection: "row",
    alignItems: "center",
  },
  title: { fontSize: 24, fontFamily: "Inter_700Bold", color: INK, letterSpacing: -0.5 },
  locationChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginTop: 3,
  },
  locationText: {
    fontSize: 12,
    fontFamily: "Inter_500Medium",
    color: BRAND,
    maxWidth: 240,
  },

  searchWrapper: {
    flexDirection: "row",
    alignItems: "center",
    marginHorizontal: 16,
    marginBottom: 10,
    backgroundColor: "#fff",
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: LINE,
  },
  searchInput: { flex: 1, fontSize: 14, fontFamily: "Inter_400Regular", color: INK },

  categoryPillsWrapper: { marginBottom: 10 },
  categoryPillsScroll: { paddingHorizontal: 16, gap: 8, alignItems: "center" },
  categoryPill: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 22,
    backgroundColor: "#fff",
    borderWidth: 1,
    borderColor: LINE,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 42,
  },
  categoryPillActive: {
    backgroundColor: BRAND,
    borderColor: BRAND,
  },
  categoryPillLabel: {
    fontSize: 12,
    fontFamily: "Inter_600SemiBold",
    color: "#64748B",
    textAlign: "center",
    textAlignVertical: "center",
    lineHeight: 16,
  },
  categoryPillLabelActive: {
    color: "#fff",
  },

  merchandisingBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#E6F4F1",
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 10,
    marginBottom: 14,
  },
  bannerText: {
    flex: 1,
    fontSize: 12,
    fontFamily: "Inter_500Medium",
    color: "#0D5C58",
    lineHeight: 16,
  },

  list: { paddingHorizontal: 16, paddingBottom: 110 },

  serviceCard: {
    backgroundColor: "#fff",
    borderRadius: 14,
    padding: 14,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: LINE,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.03,
    shadowRadius: 4,
    elevation: 1,
  },
  cardHeaderArea: {
    flexDirection: "row",
    gap: 12,
  },
  cardIconBox: {
    width: 48,
    height: 48,
    borderRadius: 12,
    backgroundColor: "#F8FAFC",
    justifyContent: "center",
    alignItems: "center",
  },
  cardHeaderInfo: { flex: 1 },
  categoryBadgeRow: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 2 },
  categoryPillText: {
    fontSize: 10,
    fontFamily: "Inter_700Bold",
    color: "#94A3B8",
    letterSpacing: 0.5,
  },
  draftBadge: {
    backgroundColor: "#FEF3C7",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  draftBadgeText: { fontSize: 10, fontFamily: "Inter_600SemiBold", color: "#B45309" },
  serviceTitle: { fontSize: 15, fontFamily: "Inter_700Bold", color: INK },
  serviceDesc: { fontSize: 12, fontFamily: "Inter_400Regular", color: MUTED, marginTop: 3, lineHeight: 17 },

  inclusionsBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    backgroundColor: "#F0FDF4",
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    marginTop: 10,
  },
  inclusionsText: { fontSize: 11, fontFamily: "Inter_500Medium", color: "#166534", flex: 1 },

  cardFooter: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 12,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: "#F1F5F9",
  },
  pricingSection: { flex: 1 },
  soonPriceLabel: { fontSize: 12, fontFamily: "Inter_500Medium", color: MUTED },
  actionSection: {},
  addBtn: {
    backgroundColor: "#E6F4F1",
    paddingHorizontal: 18,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#CCEAE5",
  },
  addBtnText: { fontSize: 13, fontFamily: "Inter_700Bold", color: BRAND },
  unavailablePill: {
    backgroundColor: "#F1F5F9",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
  },
  unavailableText: { fontSize: 12, fontFamily: "Inter_500Medium", color: "#94A3B8" },

  loadingContainer: { paddingHorizontal: 16, gap: 12, marginTop: 8 },
  skeletonCard: {
    backgroundColor: "#fff",
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: LINE,
  },

  errorBox: { alignItems: "center", paddingTop: 56, gap: 10 },
  errorText: { fontSize: 14, fontFamily: "Inter_400Regular", color: MUTED },
  retryBtn: { fontSize: 14, fontFamily: "Inter_700Bold", color: BRAND },

  emptyContainer: { alignItems: "center", paddingTop: 48, paddingHorizontal: 24, gap: 8 },
  emptyTitle: { fontSize: 16, fontFamily: "Inter_700Bold", color: INK },
  emptySubtitle: { fontSize: 13, fontFamily: "Inter_400Regular", color: MUTED, textAlign: "center", lineHeight: 19 },
  clearSearchBtn: { marginTop: 12, backgroundColor: "#E6F4F1", paddingHorizontal: 16, paddingVertical: 8, borderRadius: 8 },
  clearSearchText: { fontSize: 13, fontFamily: "Inter_600SemiBold", color: BRAND },
});
