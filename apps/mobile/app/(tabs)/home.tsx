import { useState, useMemo, useEffect, useRef } from "react";
import {
  ActivityIndicator,
  Alert,
  Dimensions,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from "react-native";
import { useRouter, Redirect } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { catalogueApi, serviceAreaApi, promotionsApi, demandPoolsApi } from "@/lib/api";
import { usePublicConfig } from "@/lib/public-config";
import { StatusCard } from "@/ui/StatusCard";
import { detectUserCoordinates, reverseGeocodeCoordinates } from "@/lib/location";
import { useAuthStore, useCartStore, useLocationStore } from "@/store";
import type { SavedAddress, ServiceDefinition, DemandPool } from "@zoassist/shared";
import {
  BRAND,
  BRAND_DARK,
  BRAND_LIGHT,
  CARD,
  INK,
  LINE,
  MUTED,
  SURFACE,
  WARNING_BG,
  WARNING_TEXT,
  ZAServiceCard,
  ZACategoryIcon,
  ZASkeletonCard,
  ZACategorySkeleton,
  ZoAssistLogo,
  DemandPoolCard,
  triggerHaptic,
} from "@/ui";



interface FestiveOffer {
  id: string;
  badge: string;
  badgeBg: string;
  badgeColor: string;
  title: string;
  subtitle: string;
  discountText: string;
  code: string;
  gradientBg: string;
  accentBorder: string;
  ctaText: string;
  targetCategory?: string;
}

const FESTIVE_OFFERS: FestiveOffer[] = [
  {
    id: "festive-1",
    badge: "DIWALI & FESTIVE GLOW",
    badgeBg: "rgba(254, 243, 199, 0.95)",
    badgeColor: "#92400E",
    title: "Festive Home Deep Clean",
    subtitle: "Sanitized rooms, sparkling tiles & guest-ready spaces before celebrations",
    discountText: "FLAT ₹150 OFF",
    code: "FESTIVE150",
    gradientBg: "#831843", // Festive royal crimson
    accentBorder: "#F472B6",
    ctaText: "Book Deep Clean",
    targetCategory: "cleaning",
  },
  {
    id: "festive-2",
    badge: "KITCHEN SPARKLE COMBO",
    badgeBg: "rgba(230, 244, 241, 0.95)",
    badgeColor: "#0D5C58",
    title: "Kitchen & Utensils Revival",
    subtitle: "Countertop degreasing, stovetop shine & sink descaling from ₹249",
    discountText: "20% OFF",
    code: "ZOASSIST20",
    gradientBg: "#0D5C58", // Deep oceanic teal
    accentBorder: "#10B981",
    ctaText: "Explore Kitchen",
    targetCategory: "kitchen",
  },
  {
    id: "festive-3",
    badge: "NEW MEMBER SPECIAL",
    badgeBg: "rgba(237, 233, 254, 0.95)",
    badgeColor: "#5B21B6",
    title: "Flat 50% OFF First Booking",
    subtitle: "Top-rated, verified & background-checked household specialists",
    discountText: "50% OFF (UP TO ₹100)",
    code: "WELCOME50",
    gradientBg: "#312E81", // Royal indigo
    accentBorder: "#818CF8",
    ctaText: "Claim Offer",
    targetCategory: "cleaning",
  },
];

export default function HomeScreen() {
  const router = useRouter();
  const { width: screenWidth } = useWindowDimensions();
  const bannerWidth = Math.min(screenWidth - 32, 420);
  const { uid, isLoading: isAuthLoading } = useAuthStore();
  const { selectedAddress, serviceability, activeServiceArea, setSelectedAddress, setServiceability } =
    useLocationStore();
  const { items, addItem, updateItem, removeItem } = useCartStore();
  const [searchQuery, setSearchQuery] = useState("");
  const [activeBannerIndex, setActiveBannerIndex] = useState(0);
  const [copiedCoupon, setCopiedCoupon] = useState<string | null>(null);
  const publicConfig = usePublicConfig();
  const bannerScrollRef = useRef<ScrollView>(null);

  const handleCopyCoupon = (code: string) => {
    triggerHaptic("medium");
    setCopiedCoupon(code);
    if (Platform.OS === "web") {
      try {
        const nav = typeof navigator !== "undefined" ? (navigator as any) : null;
        if (nav?.clipboard?.writeText) {
          void nav.clipboard.writeText(code);
        }
      } catch {}
    }
    setTimeout(() => setCopiedCoupon(null), 3000);
    Alert.alert("Coupon Code Copied", `Code "${code}" is copied. Paste it at checkout to claim your festive discount!`);
  };

  // Auto-detect user region on first app launch if no address selected yet
  useEffect(() => {
    if (selectedAddress) return;

    let isCancelled = false;
    async function autoDetectInitialRegion() {
      try {
        const loc = await detectUserCoordinates();
        const resolved = await reverseGeocodeCoordinates(loc.latitude, loc.longitude);

        const detectedAddr: SavedAddress = {
          id: `addr-detected-${Date.now()}`,
          label: "Current Location",
          flatOrHouse: "",
          societyOrBuilding: "",
          locality: resolved.locality,
          city: resolved.city,
          state: resolved.state,
          pinCode: resolved.pinCode,
          landmark: "",
          latitude: loc.latitude,
          longitude: loc.longitude,
          isDefault: true,
          serviceInstructions: "",
        };

        if (!isCancelled) {
          setSelectedAddress(detectedAddr);
          const { data } = await serviceAreaApi.check(loc.latitude, loc.longitude);
          setServiceability(data);
        }
      } catch {
        // Geolocation failed — do not inject fake mock address
      }
    }

    void autoDetectInitialRegion();
    return () => {
      isCancelled = true;
    };
  }, []);

  // Backend queries — source of truth for catalogue, categories, and bundles
  const {
    data: servicesData,
    isLoading: isServicesLoading,
    error: servicesError,
    refetch: refetchServices,
    isRefetching: isRefetchingServices,
  } = useQuery({
    queryKey: ["services"],
    queryFn: () => catalogueApi.getServices(),
    staleTime: 5 * 60_000,
  });

  const {
    data: categoriesData,
    isLoading: isCategoriesLoading,
  } = useQuery({
    queryKey: ["categories"],
    queryFn: () => catalogueApi.getCategories(),
    staleTime: 5 * 60_000,
  });

  const {
    data: bundlesData,
    isLoading: isBundlesLoading,
  } = useQuery({
    queryKey: ["bundles"],
    queryFn: () => catalogueApi.getBundles(),
    staleTime: 5 * 60_000,
  });

  const {
    data: poolsData,
    isLoading: isPoolsLoading,
    refetch: refetchPools,
  } = useQuery({
    queryKey: [
      "demand-pools",
      selectedAddress?.societyOrBuilding,
      selectedAddress?.locality,
      selectedAddress?.latitude,
      selectedAddress?.longitude,
    ],
    queryFn: () =>
      demandPoolsApi.getPools({
        society: selectedAddress?.societyOrBuilding,
        locality: selectedAddress?.locality,
        lat: selectedAddress?.latitude,
        lng: selectedAddress?.longitude,
      }),
    staleTime: 30_000,
  });

  const services = servicesData?.data ?? [];
  const categories = categoriesData?.data ?? [];
  const bundles = bundlesData?.data ?? [];
  const demandPools = poolsData?.data ?? [];

  // Filtered and sorted services based on backend sortOrder and search query
  const displayedServices = useMemo(() => {
    let list = services;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      list = services.filter(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          s.description.toLowerCase().includes(q) ||
          s.categoryId.toLowerCase().includes(q),
      );
    }
    return [...list].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  }, [services, searchQuery]);

  // Location title & detailed address formatting (Home, Work, or Locality)
  const locationTitle = useMemo(() => {
    if (selectedAddress?.label && selectedAddress.label.trim()) {
      return selectedAddress.label.trim();
    }
    return selectedAddress?.societyOrBuilding || selectedAddress?.locality || "Select Location";
  }, [selectedAddress]);

  const locationSubtitle = useMemo(() => {
    if (!selectedAddress) return "Tap to set service address";
    const parts = [
      selectedAddress.flatOrHouse,
      selectedAddress.societyOrBuilding && selectedAddress.societyOrBuilding !== locationTitle ? selectedAddress.societyOrBuilding : "",
      selectedAddress.locality,
      selectedAddress.city,
      selectedAddress.pinCode,
    ].filter(Boolean);
    return parts.length > 0 ? parts.join(", ") : "Tap to set service address";
  }, [selectedAddress, locationTitle]);

  const isServiceable = serviceability?.isServiceable ?? true;

  function handleAddToCart(service: ServiceDefinition) {
    if (!serviceability?.isServiceable && serviceability !== null) {
      router.push("/coming-soon");
      return;
    }
    const targetAreaId = activeServiceArea?.cityId ?? "greater-noida";
    const option = service.taskOptions[0];
    if (!option) return;

    addItem(
      {
        serviceId: service.slug,
        taskOptionId: option.id,
        qty: option.minQty || 1,
        addOnIds: [],
      },
      targetAreaId,
    );
  }

  function handleAddBundle(bundle: import("@zoassist/shared").Bundle) {
    if (!serviceability?.isServiceable && serviceability !== null) {
      router.push("/coming-soon");
      return;
    }
    const targetAreaId = activeServiceArea?.cityId ?? "greater-noida";
    let addedCount = 0;

    for (const sId of bundle.serviceIds) {
      const targetService = services.find((s) => s.slug === sId || s.id === sId);
      if (targetService && targetService.taskOptions[0]) {
        addItem(
          {
            serviceId: targetService.slug,
            taskOptionId: targetService.taskOptions[0].id,
            qty: 1,
            addOnIds: [],
          },
          targetAreaId,
        );
        addedCount++;
      }
    }

    if (addedCount > 0) {
      Alert.alert("Bundle Added", `${bundle.name} added to cart!`);
    }
  }

  // Without login, home screen will not open!
  // Placed after all hook invocations to preserve stable hooks execution order.
  if (!isAuthLoading && !uid) {
    return <Redirect href="/(auth)/sign-in" />;
  }

  return (
    <SafeAreaView style={styles.container} edges={["top"]}>
      {/* ── App Header ── */}
      <View style={styles.appHeader}>
        <View style={styles.brandWrapper}>
          <ZoAssistLogo size={28} variant="dark" />
        </View>

        <View style={styles.headerRightActions}>
          {/* Compact Location Pill */}
          <TouchableOpacity
            style={styles.locationSelector}
            onPress={() => router.push("/location")}
            activeOpacity={0.8}
            accessibilityRole="button"
            accessibilityLabel={`Service location: ${locationTitle}`}
          >
            <Ionicons name="location-sharp" size={13} color={BRAND} />
            <Text style={styles.locationTitle} numberOfLines={1}>
              {locationTitle}
            </Text>
            <Ionicons name="chevron-down" size={11} color={INK} />
          </TouchableOpacity>

          {/* Notifications Icon Button */}
          <TouchableOpacity
            style={styles.notifIconButton}
            onPress={() => {
              triggerHaptic("light");
              router.push("/notifications" as any);
            }}
            activeOpacity={0.7}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            accessibilityRole="button"
            accessibilityLabel="Notifications and activity"
          >
            <Ionicons name="notifications-outline" size={18} color={INK} />
          </TouchableOpacity>
        </View>
      </View>

      {/* ── Delivery Sub-bar (Dedicated Full-Width Address Strip) ── */}
      <TouchableOpacity
        style={styles.deliverySubBar}
        onPress={() => router.push("/location")}
        activeOpacity={0.8}
        accessibilityRole="button"
        accessibilityLabel={`Delivering to: ${locationSubtitle}`}
      >
        <Ionicons name="location-outline" size={13} color={BRAND} />
        <Text style={styles.deliverySubBarPrefix}>Delivering to:</Text>
        <Text style={styles.deliverySubBarAddress} numberOfLines={1}>
          {locationSubtitle}
        </Text>
        <Ionicons name="chevron-forward" size={12} color="#94A3B8" />
      </TouchableOpacity>

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        refreshControl={
          Platform.OS === "web" ? undefined : (
            <RefreshControl
              refreshing={isRefetchingServices}
              onRefresh={() => void refetchServices()}
              tintColor={BRAND}
            />
          )
        }
      >
        {publicConfig?.announcement?.enabled ? (
          <StatusCard
            tone={publicConfig.announcement.tone}
            title={publicConfig.announcement.tone === "warning" ? "Service update" : "Good to know"}
            message={publicConfig.announcement.message}
            testID="home-announcement"
          />
        ) : null}
        {/* ── Search Bar ── */}
        <View style={styles.searchBar}>
          <Ionicons name="search" size={16} color="#94A3B8" style={styles.searchIcon} />
          <TextInput
            style={styles.searchInput}
            placeholder="Search household tasks (e.g., utensils, mopping, ironing)..."
            placeholderTextColor="#94A3B8"
            value={searchQuery}
            onChangeText={setSearchQuery}
            clearButtonMode="while-editing"
          />
          {searchQuery.length > 0 && (
            <TouchableOpacity onPress={() => setSearchQuery("")}>
              <Ionicons name="close-circle" size={16} color="#94A3B8" />
            </TouchableOpacity>
          )}
        </View>

        {/* ── Festive Season Theme & Promotion Carousel ── */}
        <View style={styles.festiveSection}>
          <ScrollView
            ref={bannerScrollRef}
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.bannerScrollContent}
            snapToInterval={bannerWidth + 12}
            decelerationRate="fast"
            scrollEventThrottle={16}
            onScroll={(e) => {
              const offsetX = e.nativeEvent.contentOffset.x;
              const idx = Math.round(offsetX / (bannerWidth + 12));
              const boundedIdx = Math.max(0, Math.min(FESTIVE_OFFERS.length - 1, idx));
              if (boundedIdx !== activeBannerIndex) {
                setActiveBannerIndex(boundedIdx);
              }
            }}
            onMomentumScrollEnd={(e) => {
              const offsetX = e.nativeEvent.contentOffset.x;
              const idx = Math.round(offsetX / (bannerWidth + 12));
              setActiveBannerIndex(Math.max(0, Math.min(FESTIVE_OFFERS.length - 1, idx)));
            }}
          >
            {FESTIVE_OFFERS.map((offer) => (
              <TouchableOpacity
                key={offer.id}
                style={[
                  styles.festiveCard,
                  { backgroundColor: offer.gradientBg, width: bannerWidth },
                ]}
                activeOpacity={0.92}
                onPress={() => {
                  triggerHaptic("light");
                  if (offer.targetCategory) {
                    router.push(`/(tabs)/services?category=${offer.targetCategory}` as any);
                  } else {
                    router.push("/(tabs)/services" as any);
                  }
                }}
              >
                {/* Decorative Sparkle Circle */}
                <View style={styles.festiveDecoCircle} />

                {/* Top Badge Row */}
                <View style={styles.festiveCardTopRow}>
                  <View style={[styles.festiveBadge, { backgroundColor: offer.badgeBg }]}>
                    <Text style={[styles.festiveBadgeText, { color: offer.badgeColor }]}>
                      {offer.badge}
                    </Text>
                  </View>
                  <View style={styles.discountPill}>
                    <Text style={styles.discountPillText}>{offer.discountText}</Text>
                  </View>
                </View>

                {/* Main Offer Title & Description */}
                <View style={styles.festiveBody}>
                  <Text style={styles.festiveTitle}>{offer.title}</Text>
                  <Text style={styles.festiveSub}>{offer.subtitle}</Text>
                </View>

                {/* Bottom Row: Coupon Code + Action Button */}
                <View style={styles.festiveBottomRow}>
                  <TouchableOpacity
                    style={styles.couponTag}
                    onPress={(e) => {
                      e.stopPropagation();
                      handleCopyCoupon(offer.code);
                    }}
                    activeOpacity={0.8}
                  >
                    <Ionicons name="pricetag" size={13} color="#FEF08A" />
                    <Text style={styles.couponCodeText}>CODE: {offer.code}</Text>
                    <View style={styles.copyPill}>
                      <Text style={styles.copyPillText}>
                        {copiedCoupon === offer.code ? "COPIED" : "COPY"}
                      </Text>
                    </View>
                  </TouchableOpacity>

                  <View style={styles.festiveCtaBtn}>
                    <Text style={styles.festiveCtaText}>{offer.ctaText}</Text>
                    <Ionicons name="arrow-forward" size={12} color={INK} />
                  </View>
                </View>
              </TouchableOpacity>
            ))}
          </ScrollView>

          {/* Pagination Indicators */}
          <View style={styles.bannerDotsContainer}>
            {FESTIVE_OFFERS.map((_, idx) => (
              <TouchableOpacity
                key={idx}
                onPress={() => {
                  bannerScrollRef.current?.scrollTo({
                    x: idx * (bannerWidth + 12),
                    animated: true,
                  });
                  setActiveBannerIndex(idx);
                }}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                style={[
                  styles.bannerDot,
                  activeBannerIndex === idx && styles.bannerDotActive,
                ]}
              />
            ))}
          </View>
        </View>

        {/* ── Coming Soon / Waitlist Alert if outside active area ── */}
        {!isServiceable && (
          <TouchableOpacity
            style={styles.unsupportedBanner}
            onPress={() => router.push("/coming-soon")}
            activeOpacity={0.85}
          >
            <Ionicons name="time" size={18} color={WARNING_TEXT} />
            <View style={{ flex: 1 }}>
              <Text style={styles.unsupportedTitle}>Coming Soon in Your Area</Text>
              <Text style={styles.unsupportedDesc}>
                We are actively expanding to your neighborhood. Tap to join the waitlist!
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={16} color={WARNING_TEXT} />
          </TouchableOpacity>
        )}

        {/* ── Category Grid: Dynamically Admin-Configured ── */}
        <View style={styles.section}>
          <Text style={styles.sectionHeaderTitle} accessibilityRole="header">What do you need help with?</Text>
          {isCategoriesLoading ? (
            <View style={styles.categoryGrid}>
              {[1, 2, 3, 4, 5, 6].map((k) => (
                <View key={k} style={styles.categoryCard}>
                  <ZACategorySkeleton />
                </View>
              ))}
            </View>
          ) : (
            <View style={styles.categoryGrid}>
              {categories.map((cat) => (
                <TouchableOpacity
                  key={cat.id || cat.slug}
                  style={styles.categoryCard}
                  onPress={() => {
                    triggerHaptic("light");
                    router.push(`/(tabs)/services?category=${cat.slug || cat.id}` as any);
                  }}
                  activeOpacity={0.8}
                  accessibilityRole="button"
                  accessibilityLabel={`${cat.displayName} household category`}
                  accessibilityHint="Double tap to browse services in this category"
                >
                  <View style={styles.categoryIconContainer}>
                    <ZACategoryIcon
                      slug={cat.slug || cat.id}
                      name={cat.displayName}
                      size={36}
                    />
                  </View>
                  <View style={styles.categoryTextWrapper}>
                    <Text style={styles.categoryName} numberOfLines={2}>{cat.displayName}</Text>
                  </View>
                </TouchableOpacity>
              ))}
            </View>
          )}
        </View>

        {/* ── Section: Hyperlocal Demand Pools (More Neighbors, Better Prices) ── */}
        {demandPools.length > 0 && (
          <View style={styles.section}>
            <View style={styles.sectionTitleGroup}>
              <View style={styles.poolSectionTitleRow}>
                <Text style={styles.sectionHeaderTitle} accessibilityRole="header">
                  Society & Neighborhood Pools
                </Text>
                <View style={styles.poolLiveBadge}>
                  <View style={styles.poolLiveDot} />
                  <Text style={styles.poolLiveBadgeText}>GROUP SAVINGS</Text>
                </View>
              </View>
              <Text style={styles.sectionSubtitle}>
                Aggregate demand with neighbors in your society — unlock steep progressive discounts
              </Text>
            </View>

            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.horizontalScroll}
            >
              {demandPools.map((pool) => {
                const targetId = pool.poolId || pool.id || (pool as any)._id;
                return (
                  <DemandPoolCard
                    key={targetId}
                    pool={pool}
                    onPress={() => {
                      triggerHaptic("light");
                      router.push(`/demand-pools/${targetId}` as any);
                    }}
                    onJoinPress={() => {
                      triggerHaptic("medium");
                      router.push(`/demand-pools/${targetId}` as any);
                    }}
                  />
                );
              })}
            </ScrollView>
          </View>
        )}

        {/* ── Section: Popular Household Services ── */}
        <View style={styles.section}>
          <View style={styles.sectionTitleGroup}>
            <Text style={styles.sectionHeaderTitle} accessibilityRole="header">Popular Household Services</Text>
            <Text style={styles.sectionSubtitle}>
              Help with everyday household tasks at upfront rates
            </Text>
          </View>

          {isServicesLoading ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.horizontalScroll}
            >
              <ZASkeletonCard />
              <ZASkeletonCard />
              <ZASkeletonCard />
            </ScrollView>
          ) : servicesError ? (
            <View style={styles.errorBox}>
              <Text style={styles.errorText}>Could not load services.</Text>
              <TouchableOpacity onPress={() => void refetchServices()}>
                <Text style={styles.retryLink}>Retry</Text>
              </TouchableOpacity>
            </View>
          ) : displayedServices.length === 0 ? (
            <Text style={styles.emptyText}>No matching services found.</Text>
          ) : (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.horizontalScroll}
            >
              {displayedServices.map((service) => {
                const opt = service.taskOptions[0];
                const rate = opt ? Math.round(opt.unitPaise / 100) : 0;
                const cartItem = items.find((i) => i.serviceId === service.slug);

                return (
                  <ZAServiceCard
                    key={service.slug}
                    title={service.name}
                    scopeSubtitle={service.scope ? `• ${service.scope}` : `• Defined task scope`}
                    categorySlug={service.categoryId}
                    iconSlug={service.slug}
                    badgeEmoji={service.badgeEmoji}
                    rateInr={rate}
                    pricingModel={service.pricingModel || "FIXED_TASK"}
                    unitLabel={service.unitLabel || "task"}
                    isDraftOnly={service.isDraftOnly}
                    isInCart={Boolean(cartItem)}
                    cartQty={cartItem?.qty ?? 0}
                    onPress={() => router.push(`/service/${service.slug}` as any)}
                    onAdd={() => handleAddToCart(service)}
                    onQtyChange={(newQty) => {
                      if (!opt) return;
                      if (newQty <= 0) {
                        removeItem(service.slug, opt.id);
                      } else {
                        updateItem(service.slug, opt.id, newQty);
                      }
                    }}
                  />
                );
              })}
            </ScrollView>
          )}
        </View>

        {/* ── Section: Fixed-Price Task Bundles (Admin Configured) ── */}
        <View style={styles.section}>
          <View style={styles.sectionTitleGroup}>
            <Text style={styles.sectionHeaderTitle} accessibilityRole="header">Fixed-Price Task Bundles</Text>
          </View>

          {isBundlesLoading ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.horizontalScroll}
            >
              <ZASkeletonCard />
              <ZASkeletonCard />
            </ScrollView>
          ) : bundles.length === 0 ? (
            <Text style={styles.emptyText}>No active bundles configured.</Text>
          ) : (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.horizontalScroll}
            >
              {bundles.map((bundle, index) => {
                const priceInr = Math.round((bundle.pricePaise ?? 0) / 100);
                const isHero = index === 0;

                if (isHero) {
                  return (
                    <TouchableOpacity
                      key={bundle.id || bundle.name}
                      style={styles.heroBundleCard}
                      activeOpacity={0.9}
                      onPress={() => handleAddBundle(bundle)}
                    >
                      <View>
                        <Text style={styles.heroBundleTitle}>{bundle.name}</Text>
                        <Text style={styles.heroBundleDesc}>{bundle.description}</Text>
                      </View>

                      <View style={styles.heroBundleBottom}>
                        <View style={styles.heroPriceRow}>
                          <Text style={styles.heroPrice}>₹{priceInr}</Text>
                          {bundle.badgeText ? (
                            <View style={styles.savingsPill}>
                              <Text style={styles.savingsText}>{bundle.badgeText}</Text>
                            </View>
                          ) : null}
                        </View>

                        <View style={styles.heroAddBtn}>
                          <Text style={styles.heroAddText}>+ Add</Text>
                        </View>
                      </View>
                    </TouchableOpacity>
                  );
                }

                return (
                  <TouchableOpacity
                    key={bundle.id || bundle.name}
                    style={styles.bundleCard}
                    activeOpacity={0.85}
                    onPress={() => handleAddBundle(bundle)}
                  >
                    <View>
                      <View style={styles.cardHeaderRow}>
                        <Text style={styles.cardTitle}>{bundle.name}</Text>
                        <Ionicons name="sparkles" size={15} color={BRAND} />
                      </View>
                      <Text style={styles.cardScope} numberOfLines={1}>
                        {bundle.description}
                      </Text>
                    </View>

                    <View style={styles.cardBottomRow}>
                      <View>
                        <Text style={styles.priceNumber}>₹{priceInr}</Text>
                        <Text style={styles.priceUnit}>
                          {bundle.badgeText || "bundle price"}
                        </Text>
                      </View>
                      <View style={styles.cardAddBtn}>
                        <Text style={styles.cardAddText}>+ Add</Text>
                      </View>
                    </View>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          )}
        </View>

        {/* ── Daily & Monthly Subscription Banner ── */}
        <TouchableOpacity
          style={styles.plansBannerCard}
          onPress={() => router.push("/plans" as any)}
          activeOpacity={0.9}
        >
          <View style={{ flex: 1, paddingRight: 10 }}>
            <View style={styles.plansTagRow}>
              <View style={styles.plansTagBadge}>
                <Text style={styles.plansTagText}>RECURRING CARE</Text>
              </View>
              <Text style={styles.plansSavingsText}>SAVE UP TO 30%</Text>
            </View>
            <Text style={styles.plansBannerTitle}>Daily & Monthly Routine Plans</Text>
            <Text style={styles.plansBannerSubtitle}>
              Continuous assistance with dedicated verified specialists, flexible pause & reschedule.
            </Text>
            <View style={styles.plansCtaRow}>
              <Text style={styles.plansCtaText}>Explore Plans & Passes</Text>
              <Ionicons name="arrow-forward" size={13} color="#0D5C58" />
            </View>
          </View>
          <View style={styles.plansIconDisc}>
            <Ionicons name="repeat" size={26} color="#0D5C58" />
          </View>
        </TouchableOpacity>

        {/* ── Bottom Spacing ── */}
        <View style={{ height: 28 }} />
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: SURFACE },

  // Header matching Stitch B01
  appHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 6,
    backgroundColor: SURFACE,
  },
  brandWrapper: {
    flexShrink: 0,
  },
  headerRightActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  notifIconButton: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: "#F1F5F9",
    borderWidth: 1,
    borderColor: LINE,
    justifyContent: "center",
    alignItems: "center",
  },

  // Compact Location Pill (Swiggy / Zomato Pattern)
  locationSelector: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#F1F5F9",
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 20,
    maxWidth: 150,
    gap: 4,
    borderWidth: 1,
    borderColor: LINE,
  },
  locationTitle: {
    fontSize: 12,
    fontFamily: "Inter_700Bold",
    color: INK,
    maxWidth: 95,
  },

  // Dedicated Full-Width Delivery Sub-bar
  deliverySubBar: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#F8FAFC",
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 10,
    marginHorizontal: 16,
    marginBottom: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    gap: 6,
  },
  deliverySubBarPrefix: {
    fontSize: 11,
    fontFamily: "Inter_600SemiBold",
    color: MUTED,
  },
  deliverySubBarAddress: {
    flex: 1,
    fontSize: 11,
    fontFamily: "Inter_500Medium",
    color: INK,
  },

  scrollContent: {
    paddingBottom: 110,
  },

  // Search input matching Stitch
  searchBar: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: CARD,
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 14,
    marginHorizontal: 16,
    marginVertical: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    shadowColor: "rgba(0, 0, 0, 0.03)",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 1,
    shadowRadius: 4,
    elevation: 1,
  },
  searchIcon: {
    marginRight: 8,
  },
  searchInput: {
    flex: 1,
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: INK,
  },

  // Unsupported location banner
  unsupportedBanner: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: WARNING_BG,
    borderWidth: 1,
    borderColor: "#FDE68A",
    borderRadius: 12,
    marginHorizontal: 16,
    marginBottom: 10,
    padding: 12,
    gap: 10,
  },
  unsupportedTitle: {
    fontSize: 13,
    fontFamily: "Inter_700Bold",
    color: WARNING_TEXT,
  },
  unsupportedDesc: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    color: WARNING_TEXT,
    marginTop: 2,
  },

  // Sections
  section: {
    marginTop: 18,
  },
  sectionTitleGroup: {
    paddingHorizontal: 16,
    marginBottom: 10,
  },
  sectionHeaderTitle: {
    fontSize: 17,
    fontFamily: "Inter_700Bold",
    color: INK,
    letterSpacing: -0.3,
    paddingHorizontal: 16,
    marginBottom: 10,
  },
  poolSectionTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  poolLiveBadge: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#DCFCE7",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#86EFAC",
  },
  poolLiveDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: "#16A34A",
    marginRight: 5,
  },
  poolLiveBadgeText: {
    color: "#166534",
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.4,
  },
  sectionSubtitle: {
    fontSize: 11.5,
    fontFamily: "Inter_500Medium",
    color: MUTED,
    marginTop: 2,
  },

  // 6-Grid Category layout
  categoryGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    paddingHorizontal: 16,
    justifyContent: "space-between",
    rowGap: 10,
  },
  categoryCard: {
    width: "30.8%",
    height: 114,
    backgroundColor: CARD,
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 16,
    paddingVertical: 8,
    paddingHorizontal: 6,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    shadowColor: "rgba(0, 0, 0, 0.03)",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 1,
    shadowRadius: 4,
    elevation: 1,
  },
  categoryIconContainer: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  categoryTextWrapper: {
    minHeight: 34,
    width: "100%",
    alignItems: "center",
    justifyContent: "center",
    marginTop: 4,
    flexShrink: 1,
  },
  categoryIconDisc: {
    width: 46,
    height: 46,
    borderRadius: 23,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 6,
  },
  categoryEmoji: {
    fontSize: 22,
  },
  categoryName: {
    fontSize: 11.5,
    fontFamily: "Inter_700Bold",
    color: INK,
    textAlign: "center",
    lineHeight: 15,
  },

  // Horizontal scroll for popular services
  horizontalScroll: {
    paddingHorizontal: 16,
    paddingVertical: 4,
  },

  // Task Bundles
  heroBundleCard: {
    minWidth: 245,
    width: 245,
    backgroundColor: BRAND_DARK,
    borderRadius: 16,
    padding: 14,
    justifyContent: "space-between",
    marginRight: 12,
    shadowColor: "rgba(13, 92, 88, 0.25)",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 1,
    shadowRadius: 8,
    elevation: 3,
  },
  heroBundleTitle: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    color: "#ffffff",
    letterSpacing: -0.2,
  },
  heroBundleDesc: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    color: "#CCFBF1",
    marginTop: 3,
    lineHeight: 15,
  },
  heroBundleBottom: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 16,
  },
  heroPriceRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  heroPrice: {
    fontSize: 18,
    fontFamily: "Inter_800ExtraBold",
    color: "#ffffff",
  },
  savingsPill: {
    backgroundColor: BRAND_LIGHT,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 100,
  },
  savingsText: {
    fontSize: 10,
    fontFamily: "Inter_700Bold",
    color: BRAND,
  },
  heroAddBtn: {
    backgroundColor: "#ffffff",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
  },
  heroAddText: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: BRAND,
  },

  // Secondary bundle card
  bundleCard: {
    minWidth: 185,
    width: 185,
    backgroundColor: CARD,
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 16,
    padding: 14,
    justifyContent: "space-between",
    marginRight: 12,
    shadowColor: "rgba(15, 23, 42, 0.04)",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 1,
    shadowRadius: 6,
    elevation: 2,
  },
  cardHeaderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
  },
  cardTitle: {
    flex: 1,
    fontSize: 12,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  cardScope: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    marginTop: 4,
  },
  cardBottomRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 14,
  },
  priceNumber: {
    fontSize: 16,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  priceUnit: {
    fontSize: 10,
    fontFamily: "Inter_500Medium",
    color: MUTED,
    marginTop: -2,
  },
  cardAddBtn: {
    backgroundColor: BRAND,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
  },
  cardAddText: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: "#ffffff",
  },

  // Error & empty states
  errorBox: {
    padding: 24,
    alignItems: "center",
    gap: 8,
  },
  errorText: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    color: MUTED,
  },
  retryLink: {
    fontSize: 13,
    fontFamily: "Inter_600SemiBold",
    color: BRAND,
  },
  emptyText: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    textAlign: "center",
    padding: 20,
  },

  // Recurring Plans Banner
  plansBannerCard: {
    marginHorizontal: 16,
    marginTop: 20,
    backgroundColor: "#FFFFFF",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#CCE5DF",
    padding: 16,
    flexDirection: "row",
    alignItems: "center",
    shadowColor: "#0D5C58",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 6,
    elevation: 1,
  },
  plansTagRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 6,
  },
  plansTagBadge: {
    backgroundColor: "#E6F4F1",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  plansTagText: {
    fontSize: 9,
    fontFamily: "Inter_700Bold",
    color: BRAND,
    letterSpacing: 0.5,
  },
  plansSavingsText: {
    fontSize: 10,
    fontFamily: "Inter_700Bold",
    color: "#15803D",
  },
  plansBannerTitle: {
    fontSize: 15,
    fontFamily: "Inter_700Bold",
    color: INK,
    marginBottom: 3,
  },
  plansBannerSubtitle: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    lineHeight: 16,
    marginBottom: 8,
  },
  plansCtaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  plansCtaText: {
    fontSize: 12,
    fontFamily: "Inter_700Bold",
    color: BRAND,
  },
  plansIconDisc: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: "#E6F4F1",
    alignItems: "center",
    justifyContent: "center",
  },

  // ── Festive Season Banner Carousel ──
  festiveSection: {
    marginTop: 4,
    marginBottom: 12,
  },
  bannerScrollContent: {
    paddingHorizontal: 16,
    gap: 12,
  },
  festiveCard: {
    borderRadius: 20,
    padding: 16,
    minHeight: 144,
    justifyContent: "space-between",
    position: "relative",
    overflow: "hidden",
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.16,
    shadowRadius: 10,
    elevation: 4,
  },
  festiveDecoCircle: {
    position: "absolute",
    right: -25,
    top: -25,
    width: 120,
    height: 120,
    borderRadius: 60,
    backgroundColor: "rgba(255, 255, 255, 0.08)",
  },
  festiveCardTopRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  festiveBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
  },
  festiveBadgeText: {
    fontSize: 9.5,
    fontFamily: "Inter_700Bold",
    letterSpacing: 0.4,
  },
  discountPill: {
    backgroundColor: "rgba(255, 255, 255, 0.2)",
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.35)",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  discountPillText: {
    color: "#ffffff",
    fontSize: 10,
    fontFamily: "Inter_700Bold",
  },
  festiveBody: {
    marginTop: 8,
    marginBottom: 8,
  },
  festiveTitle: {
    color: "#ffffff",
    fontSize: 16,
    fontFamily: "Inter_700Bold",
    letterSpacing: -0.3,
  },
  festiveSub: {
    color: "rgba(255, 255, 255, 0.9)",
    fontSize: 11.5,
    fontFamily: "Inter_400Regular",
    marginTop: 3,
    lineHeight: 16,
  },
  festiveBottomRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: 4,
  },
  couponTag: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "rgba(0, 0, 0, 0.28)",
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    gap: 6,
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.2)",
  },
  couponCodeText: {
    color: "#FEF08A",
    fontSize: 10.5,
    fontFamily: "Inter_700Bold",
    letterSpacing: 0.4,
  },
  copyPill: {
    backgroundColor: "rgba(255, 255, 255, 0.22)",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  copyPillText: {
    color: "#ffffff",
    fontSize: 8.5,
    fontFamily: "Inter_700Bold",
  },
  festiveCtaBtn: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#ffffff",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 14,
    gap: 4,
  },
  festiveCtaText: {
    color: INK,
    fontSize: 11,
    fontFamily: "Inter_700Bold",
  },
  bannerDotsContainer: {
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    gap: 6,
    marginTop: 8,
  },
  bannerDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: "#CBD5E1",
  },
  bannerDotActive: {
    width: 18,
    backgroundColor: BRAND,
  },
});
