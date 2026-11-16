import React, { useState, useMemo } from "react";
import {
  View,
  Text,
  Image,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
  Share,
  Dimensions,
  Platform,
  Modal,
  Pressable,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { demandPoolsApi } from "@/lib/api";
import { useAuthStore, useLocationStore, useCheckoutStore } from "@/store";
import { formatINR, type PoolTier, type SavedAddress } from "@zoassist/shared";
import {
  BRAND,
  BRAND_DARK,
  BRAND_LIGHT,
  CARD,
  INK,
  LINE,
  MUTED,
  EMERALD,
  SURFACE,
  FONTS,
  triggerHaptic,
} from "@/ui";

const { width: SCREEN_WIDTH } = Dimensions.get("window");

export default function DemandPoolDetailScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { poolId } = useLocalSearchParams<{ poolId: string }>();

  const { firebaseToken, uid } = useAuthStore();
  const isAuthenticated = Boolean(uid && firebaseToken);
  const token = firebaseToken;
  const { selectedAddress } = useLocationStore();

  const [isPrioritySlot, setIsPrioritySlot] = useState(false);
  const [preferredSlot, setPreferredSlot] = useState("09:00 - 11:00");
  const [confirmationData, setConfirmationData] = useState<{
    commitment: any;
    isWaitlisted: boolean;
    waitlistPosition?: number;
  } | null>(null);

  // Fetch Pool details & live dynamics from backend
  const {
    data: poolDataResponse,
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ["demand-pool-detail", poolId],
    queryFn: () => demandPoolsApi.getPool(poolId!, token || undefined),
    enabled: Boolean(poolId),
    refetchInterval: 15_000, // live refresh participant counters
  });

  const poolDetails = poolDataResponse?.data;
  const pool = poolDetails?.pool;
  const tierStatus = poolDetails?.tierStatus;
  const capacityStatus = poolDetails?.capacityStatus;
  const userCommitment = poolDetails?.userCommitment;

  // Join pool mutation
  const joinMutation = useMutation({
    mutationFn: async () => {
      if (!selectedAddress) {
        throw new Error("Please select a delivery address first.");
      }
      return demandPoolsApi.joinPool(
        poolId!,
        {
          address: selectedAddress,
          isPrioritySlot,
          preferredTimeSlot: isPrioritySlot ? preferredSlot : undefined,
        },
        token!,
      );
    },
    onSuccess: (res) => {
      triggerHaptic("medium");
      queryClient.invalidateQueries({ queryKey: ["demand-pool-detail", poolId] });
      queryClient.invalidateQueries({ queryKey: ["demand-pools"] });
      const data = res.data;
      setConfirmationData(data);
    },
    onError: (err: any) => {
      Alert.alert("Unable to Join Pool", err.message || "Failed to commit to pool.");
    },
  });

  // Share pool with neighbors
  const handleShare = async () => {
    if (!pool) return;
    triggerHaptic("light");
    const shareUrl = `https://zoassist.in/pool/${pool.poolId || pool.id || (pool as any)._id}`;
    const maxDiscount = pool.tiers[pool.tiers.length - 1]?.discountPercent ?? 0;
    const message = `Hi neighbors! Join our society pool for "${pool.title}" on ZoAssist! Already ${pool.currentParticipants} neighbors joined. Unlocking up to ${maxDiscount}% OFF for everyone: ${shareUrl}`;

    try {
      const gNav = (globalThis as any).navigator;
      if (Platform.OS === "web" && gNav?.share) {
        await gNav.share({
          title: pool.title,
          text: message,
          url: shareUrl,
        });
      } else if (Platform.OS === "web" && gNav?.clipboard) {
        await gNav.clipboard.writeText(message);
        Alert.alert("Link Copied!", "Share text copied to clipboard to post in your society WhatsApp group.");
      } else {
        await Share.share({
          message,
          title: pool.title,
        });
      }
    } catch {
      // Ignore dismissed share dialogs
    }
  };

  const handleJoinPress = () => {
    if (userCommitment) {
      const resolvedPoolId = pool?.poolId || pool?.id || (pool as any)?._id;
      const resolvedCommitmentId = userCommitment.id || (userCommitment as any)._id;

      useCheckoutStore.getState().setPoolDetails({
        poolId: resolvedPoolId,
        poolCommitmentId: resolvedCommitmentId,
        isPrioritySlot: Boolean(isPrioritySlot),
      });

      router.push({
        pathname: `/service/${pool?.serviceId}` as any,
        params: {
          poolId: resolvedPoolId,
          isPrioritySlot: isPrioritySlot ? "true" : "false",
          poolCommitmentId: resolvedCommitmentId,
        },
      });
      return;
    }

    if (!isAuthenticated) {
      Alert.alert("Sign In Required", "Please sign in to join your neighborhood pool.", [
        { text: "Sign In", onPress: () => router.push("/(auth)/sign-in" as any) },
        { text: "Cancel", style: "cancel" },
      ]);
      return;
    }

    if (!selectedAddress) {
      Alert.alert("Address Needed", "Please select a service address first.", [
        { text: "Select Address", onPress: () => router.push("/location" as any) },
        { text: "Cancel", style: "cancel" },
      ]);
      return;
    }

    joinMutation.mutate();
  };

  if (isLoading) {
    return (
      <SafeAreaView style={styles.centerContainer}>
        <ActivityIndicator size="large" color={BRAND} />
        <Text style={styles.loadingText}>Loading society pool details...</Text>
      </SafeAreaView>
    );
  }

  if (error || !pool) {
    return (
      <SafeAreaView style={styles.centerContainer}>
        <Ionicons name="alert-circle-outline" size={48} color="#DC2626" />
        <Text style={styles.errorTitle}>Pool Not Found</Text>
        <Text style={styles.errorSub}>The demand pool campaign is either expired or unavailable.</Text>
        <TouchableOpacity style={styles.backBtn} onPress={() => router.back()}>
          <Text style={styles.backBtnText}>Go Back</Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  const currentParticipants = pool.currentParticipants;
  const tiers = pool.tiers;
  const activeTierIndex = poolDetails?.currentTierIndex ?? (tierStatus as any)?.currentTierIndex ?? 0;
  const currentTier = poolDetails?.currentTier ?? (tierStatus as any)?.currentTier ?? tiers[0]!;
  const nextTier = poolDetails?.nextTier ?? (tierStatus as any)?.nextTier ?? null;
  const neededForNext = poolDetails?.neededForNextTier ?? (tierStatus as any)?.participantsNeededForNextTier ?? 0;
  const isFull = poolDetails?.isAtCapacity ?? (capacityStatus as any)?.isFull ?? false;
  const availableSlots = poolDetails?.capacityRemaining ?? (capacityStatus as any)?.availableSlots ?? 0;

  // Deadline calculation
  const deadlineDate = new Date(pool.commitmentDeadline);
  const diffDays = Math.ceil((deadlineDate.getTime() - Date.now()) / (1000 * 60 * 60 * 24));

  return (
    <SafeAreaView style={styles.container} edges={["top", "bottom"]}>
      {/* Top Navigation Bar */}
      <View style={styles.navBar}>
        <TouchableOpacity
          style={styles.navIconBtn}
          onPress={() => {
            triggerHaptic("light");
            router.back();
          }}
          accessibilityLabel="Go back"
        >
          <Ionicons name="arrow-back" size={22} color={INK} />
        </TouchableOpacity>

        <View style={styles.navTitleContainer}>
          <Text style={styles.navTitle} numberOfLines={1}>
            {pool.targetValue}
          </Text>
          <Text style={styles.navSubtitle}>Hyperlocal Demand Pool</Text>
        </View>

        <TouchableOpacity
          style={styles.navIconBtn}
          onPress={handleShare}
          accessibilityLabel="Share with neighbors"
        >
          <Ionicons name="share-social-outline" size={22} color={INK} />
        </TouchableOpacity>
      </View>

      <ScrollView style={styles.scrollView} contentContainerStyle={styles.scrollContent}>
        {/* Hero Visual Card */}
        <View style={styles.heroCard}>
          <Image
            source={{
              uri:
                pool.imageUrl ||
                "https://images.unsplash.com/photo-1581578731548-c64695cc6952?auto=format&fit=crop&w=800&q=80",
            }}
            style={styles.heroImage}
            resizeMode="cover"
          />
          <View style={styles.heroOverlay} />

          <View style={styles.heroBadgesRow}>
            <View style={styles.targetBadge}>
              <Ionicons name="business" size={13} color="#FFFFFF" style={{ marginRight: 4 }} />
              <Text style={styles.targetBadgeText}>{pool.targetValue}</Text>
            </View>

            <View style={styles.deadlinePill}>
              <Ionicons name="alarm-outline" size={13} color="#FFFFFF" style={{ marginRight: 4 }} />
              <Text style={styles.deadlinePillText}>
                {diffDays > 0 ? `${diffDays} days left to join` : "Closing Today"}
              </Text>
            </View>
          </View>

          <View style={styles.heroTextContainer}>
            <Text style={styles.heroServiceName}>{pool.serviceName}</Text>
            <Text style={styles.heroTitle}>{pool.title}</Text>
          </View>
        </View>

        {/* Live Metrics Highlights */}
        <View style={styles.metricsGrid}>
          <View style={styles.metricItem}>
            <View style={styles.metricIconBox}>
              <Ionicons name="people" size={20} color={BRAND} />
            </View>
            <Text style={styles.metricValue}>{currentParticipants}</Text>
            <Text style={styles.metricLabel}>Neighbors Joined</Text>
          </View>

          <View style={styles.metricItem}>
            <View style={[styles.metricIconBox, { backgroundColor: "#FEF3C7" }]}>
              <Ionicons name="trending-down" size={20} color="#D97706" />
            </View>
            <Text style={styles.metricValue}>{currentTier.discountPercent}% OFF</Text>
            <Text style={styles.metricLabel}>Unlocked Savings</Text>
          </View>

          <View style={styles.metricItem}>
            <View style={[styles.metricIconBox, { backgroundColor: isFull ? "#FEE2E2" : "#DCFCE7" }]}>
              <Ionicons
                name={isFull ? "lock-closed" : "calendar"}
                size={20}
                color={isFull ? "#DC2626" : "#166534"}
              />
            </View>
            <Text style={[styles.metricValue, isFull && { color: "#DC2626" }]}>
              {isFull ? "Waitlist" : `${availableSlots} Left`}
            </Text>
            <Text style={styles.metricLabel}>Capacity ({pool.maxCapacity})</Text>
          </View>
        </View>

        {/* User Commitment Status (if already joined) */}
        {userCommitment && (
          <View style={styles.commitmentBanner}>
            <View style={styles.commitmentHeaderRow}>
              <Ionicons name="checkmark-circle" size={22} color="#059669" />
              <Text style={styles.commitmentTitle}>You're in this Society Pool!</Text>
            </View>
            <Text style={styles.commitmentSub}>
              Committed at {formatINR(userCommitment.committedPricePaise)}. Your current rate is{" "}
              <Text style={{ fontWeight: "800", color: "#065F46" }}>
                {formatINR(userCommitment.currentPricePaise)}
              </Text>
              .
            </Text>
            {userCommitment.rebatePaise ? (
              <View style={styles.rebatePill}>
                <Ionicons name="gift" size={14} color="#065F46" style={{ marginRight: 6 }} />
                <Text style={styles.rebateText}>
                  {formatINR(userCommitment.rebatePaise)} retroactive rebate earned!
                </Text>
              </View>
            ) : null}
          </View>
        )}

        {/* Dynamic Pricing Ladder Section */}
        <View style={styles.sectionCard}>
          <View style={styles.sectionHeaderRow}>
            <Text style={styles.sectionTitle}>Dynamic Society Price Ladder</Text>
            <View style={styles.liveTag}>
              <Text style={styles.liveTagText}>LIVE TIERS</Text>
            </View>
          </View>
          <Text style={styles.sectionDesc}>
            As more neighbors in {pool.targetValue} join, the price drops progressively for all
            participants.
          </Text>

          {/* Pricing Ladder Tiers */}
          <View style={styles.ladderList}>
            {tiers.map((t, idx) => {
              const isActive = idx === activeTierIndex;
              const isPast = idx < activeTierIndex;
              const isFuture = idx > activeTierIndex;

              return (
                <View
                  key={idx}
                  style={[
                    styles.ladderItem,
                    isActive && styles.ladderItemActive,
                    isPast && styles.ladderItemPast,
                  ]}
                >
                  <View style={styles.ladderLeft}>
                    <View
                      style={[
                        styles.ladderDot,
                        isActive && styles.ladderDotActive,
                        isPast && styles.ladderDotPast,
                      ]}
                    >
                      {isPast ? (
                        <Ionicons name="checkmark" size={12} color="#FFFFFF" />
                      ) : isActive ? (
                        <View style={styles.activeDotInner} />
                      ) : (
                        <Text style={styles.futureDotText}>{idx + 1}</Text>
                      )}
                    </View>
                    <View style={styles.ladderInfo}>
                      <Text
                        style={[
                          styles.ladderLabel,
                          isActive && styles.ladderLabelActive,
                        ]}
                      >
                        {t.label}
                      </Text>
                      <Text style={styles.ladderRange}>
                        {t.minParticipants}
                        {t.maxParticipants ? `–${t.maxParticipants} homes` : "+ homes"}
                      </Text>
                    </View>
                  </View>

                  <View style={styles.ladderRight}>
                    <Text
                      style={[
                        styles.ladderPrice,
                        isActive && styles.ladderPriceActive,
                      ]}
                    >
                      {formatINR(t.unitPaise)}
                    </Text>
                    {(t.discountPercent ?? 0) > 0 && (
                      <Text
                        style={[
                          styles.ladderDiscount,
                          isActive && styles.ladderDiscountActive,
                        ]}
                      >
                        {t.discountPercent}% OFF
                      </Text>
                    )}
                  </View>
                </View>
              );
            })}
          </View>

          {/* Next Tier Progression Callout */}
          {nextTier && (
            <View style={styles.nextTierCallout}>
              <Ionicons name="sparkles" size={18} color="#D97706" style={{ marginRight: 8 }} />
              <Text style={styles.nextTierCalloutText}>
                Need just <Text style={{ fontWeight: "800" }}>{neededForNext} more neighbors</Text> to
                drop everyone's rate to{" "}
                <Text style={{ fontWeight: "800", color: "#047857" }}>
                  {formatINR(nextTier.unitPaise)}
                </Text>
                !
              </Text>
            </View>
          )}

          {/* Retroactive Price Drop Guarantee */}
          <View style={styles.guaranteeBox}>
            <Ionicons name="shield-checkmark" size={18} color={BRAND} style={{ marginRight: 8 }} />
            <View style={{ flex: 1 }}>
              <Text style={styles.guaranteeTitle}>Retroactive Price Guarantee</Text>
              <Text style={styles.guaranteeText}>
                Lock in your spot today. If additional neighbors join before the deadline and unlock a
                lower tier, you automatically get the cheaper price too!
              </Text>
            </View>
          </View>
        </View>

        {/* Priority Appointment Options */}
        <View style={styles.sectionCard}>
          <Text style={styles.sectionTitle}>Appointment Window</Text>
          <Text style={styles.sectionDesc}>
            Service dates: {pool.serviceWindowStart} to {pool.serviceWindowEnd}
          </Text>

          {/* Option 1: Standard Batched */}
          <TouchableOpacity
            style={[
              styles.slotOptionCard,
              !isPrioritySlot && styles.slotOptionCardSelected,
            ]}
            onPress={() => {
              triggerHaptic("light");
              setIsPrioritySlot(false);
            }}
            activeOpacity={0.8}
          >
            <View style={styles.slotRadio}>
              {!isPrioritySlot && <View style={styles.slotRadioInner} />}
            </View>
            <View style={{ flex: 1 }}>
              <View style={styles.slotOptionHeader}>
                <Text style={styles.slotOptionTitle}>Standard Batched Slot</Text>
                <Text style={styles.slotOptionFree}>FREE (₹0)</Text>
              </View>
              <Text style={styles.slotOptionDesc}>
                Batched with neighbors in {pool.targetValue} during the pool dates for optimized route
                efficiency.
              </Text>
            </View>
          </TouchableOpacity>

          {/* Option 2: Priority Preferred Slot */}
          <TouchableOpacity
            style={[
              styles.slotOptionCard,
              isPrioritySlot && styles.slotOptionCardSelected,
            ]}
            onPress={() => {
              triggerHaptic("light");
              setIsPrioritySlot(true);
            }}
            activeOpacity={0.8}
          >
            <View style={styles.slotRadio}>
              {isPrioritySlot && <View style={styles.slotRadioInner} />}
            </View>
            <View style={{ flex: 1 }}>
              <View style={styles.slotOptionHeader}>
                <View style={{ flexDirection: "row", alignItems: "center" }}>
                  <Ionicons name="flash" size={14} color="#F59E0B" style={{ marginRight: 4 }} />
                  <Text style={styles.slotOptionTitle}>Priority Appointment Window</Text>
                </View>
                <Text style={styles.slotOptionFee}>
                  +{formatINR(pool.prioritySlotFeePaise)}
                </Text>
              </View>
              <Text style={styles.slotOptionDesc}>
                Lock in an early guaranteed morning or preferred time window before festival events.
              </Text>

              {isPrioritySlot && (
                <View style={styles.timePickerRow}>
                  {["09:00 - 11:00", "11:00 - 13:00", "14:00 - 16:00"].map((slot) => (
                    <TouchableOpacity
                      key={slot}
                      style={[
                        styles.timePill,
                        preferredSlot === slot && styles.timePillActive,
                      ]}
                      onPress={() => {
                        triggerHaptic("light");
                        setPreferredSlot(slot);
                      }}
                    >
                      <Text
                        style={[
                          styles.timePillText,
                          preferredSlot === slot && styles.timePillTextActive,
                        ]}
                      >
                        {slot}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              )}
            </View>
          </TouchableOpacity>
        </View>

        {/* Delivery Address Verification */}
        <View style={styles.sectionCard}>
          <View style={styles.sectionHeaderRow}>
            <Text style={styles.sectionTitle}>Your Service Address</Text>
            <TouchableOpacity onPress={() => router.push("/location" as any)}>
              <Text style={styles.changeLink}>Change</Text>
            </TouchableOpacity>
          </View>

          {selectedAddress ? (
            <View style={styles.addressBox}>
              <Ionicons name="location-sharp" size={18} color={BRAND} style={{ marginRight: 8 }} />
              <View style={{ flex: 1 }}>
                <Text style={styles.addressLabel}>{selectedAddress.label || "Saved Address"}</Text>
                <Text style={styles.addressDetails}>
                  {[
                    selectedAddress.flatOrHouse,
                    selectedAddress.societyOrBuilding,
                    selectedAddress.locality,
                    selectedAddress.city,
                  ]
                    .filter(Boolean)
                    .join(", ")}
                </Text>
              </View>
            </View>
          ) : (
            <TouchableOpacity
              style={styles.addAddressBox}
              onPress={() => router.push("/location" as any)}
            >
              <Ionicons name="add-circle-outline" size={20} color={BRAND} style={{ marginRight: 6 }} />
              <Text style={styles.addAddressText}>Select your home address</Text>
            </TouchableOpacity>
          )}
        </View>

        {/* Share Banner */}
        <TouchableOpacity style={styles.shareBanner} onPress={handleShare} activeOpacity={0.85}>
          <Ionicons name="logo-whatsapp" size={24} color="#16A34A" style={{ marginRight: 12 }} />
          <View style={{ flex: 1 }}>
            <Text style={styles.shareBannerTitle}>Invite Society Neighbors</Text>
            <Text style={styles.shareBannerSub}>
              Share this pool to reach the next tier and unlock even bigger discounts!
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={18} color={MUTED} />
        </TouchableOpacity>
      </ScrollView>

      {/* Floating Bottom Action Bar */}
      <View style={styles.bottomBar}>
        <View style={styles.bottomPriceCol}>
          <Text style={styles.bottomPriceLabel}>Current Group Price</Text>
          <View style={{ flexDirection: "row", alignItems: "baseline" }}>
            <Text style={styles.bottomPriceValue}>
              {formatINR(currentTier.unitPaise + (isPrioritySlot ? pool.prioritySlotFeePaise : 0))}
            </Text>
            <Text style={styles.bottomPerHome}>/ home</Text>
          </View>
        </View>

        <TouchableOpacity
          style={[styles.bottomCtaBtn, joinMutation.isPending && { opacity: 0.7 }]}
          onPress={handleJoinPress}
          disabled={joinMutation.isPending}
          activeOpacity={0.85}
        >
          {joinMutation.isPending ? (
            <ActivityIndicator size="small" color="#FFFFFF" />
          ) : (
            <>
              <Text style={styles.bottomCtaText}>
                {userCommitment
                  ? "Book Instant Service"
                  : isFull
                  ? "Join Society Waitlist"
                  : "Commit & Join Pool"}
              </Text>
              <Ionicons name="arrow-forward" size={16} color="#FFFFFF" style={{ marginLeft: 6 }} />
            </>
          )}
        </TouchableOpacity>
      </View>
      {/* Commitment Confirmation / Success Modal */}
      <Modal
        visible={confirmationData !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setConfirmationData(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View
              style={[
                styles.modalIconRing,
                confirmationData?.isWaitlisted
                  ? { backgroundColor: "#FEF3C7" }
                  : { backgroundColor: "#D1FAE5" },
              ]}
            >
              <Ionicons
                name={confirmationData?.isWaitlisted ? "hourglass-outline" : "checkmark-circle"}
                size={38}
                color={confirmationData?.isWaitlisted ? "#D97706" : "#059669"}
              />
            </View>

            <Text style={styles.modalTitle}>
              {confirmationData?.isWaitlisted
                ? "Added to Society Waitlist"
                : "You're in the Society Pool!"}
            </Text>

            <Text style={styles.modalSubtitle}>
              {confirmationData?.isWaitlisted
                ? `You are #${confirmationData.waitlistPosition} on the waitlist. As soon as a neighbor cancels, your slot will confirm automatically!`
                : `You've locked in dynamic group pricing for "${pool?.title}" with your society neighbors.`}
            </Text>

            {!confirmationData?.isWaitlisted && (
              <View style={styles.modalPriceSummary}>
                <View style={styles.modalPriceRow}>
                  <Text style={styles.modalPriceLabel}>Committed Price</Text>
                  <Text style={styles.modalPriceVal}>
                    {formatINR(confirmationData?.commitment?.currentPricePaise || currentTier.unitPaise)}
                  </Text>
                </View>

                {isPrioritySlot && (
                  <View style={styles.modalPriceRow}>
                    <Text style={styles.modalPriceLabel}>Priority Window ({preferredSlot})</Text>
                    <Text style={styles.modalPriceVal}>+{formatINR(pool?.prioritySlotFeePaise || 19900)}</Text>
                  </View>
                )}

                <View style={styles.modalGuaranteeBanner}>
                  <Ionicons name="shield-checkmark" size={16} color={BRAND} style={{ marginRight: 6 }} />
                  <Text style={styles.modalGuaranteeText}>
                    Retroactive Rebate active: If more neighbors join before deadline, your rate automatically drops!
                  </Text>
                </View>
              </View>
            )}

            <TouchableOpacity
              style={styles.modalPrimaryBtn}
              onPress={() => {
                const commId = confirmationData?.commitment?.id;
                setConfirmationData(null);
                router.push({
                  pathname: `/service/${pool?.serviceId}` as any,
                  params: {
                    poolId: pool?.id || (pool as any)?._id || pool?.poolId,
                    isPrioritySlot: isPrioritySlot ? "true" : "false",
                    poolCommitmentId: commId,
                  },
                });
              }}
            >
              <Text style={styles.modalPrimaryBtnText}>
                {confirmationData?.isWaitlisted ? "Explore Services" : "Book Service Slot Now"}
              </Text>
              <Ionicons name="arrow-forward" size={16} color="#FFFFFF" style={{ marginLeft: 6 }} />
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.modalSecondaryBtn}
              onPress={() => {
                setConfirmationData(null);
                router.push("/(tabs)/bookings" as any);
              }}
            >
              <Text style={styles.modalSecondaryBtnText}>View My Commitments</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: SURFACE,
  },
  centerContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: SURFACE,
    padding: 24,
  },
  loadingText: {
    marginTop: 12,
    fontSize: 14,
    color: MUTED,
    fontFamily: FONTS.medium,
  },
  errorTitle: {
    fontSize: 18,
    fontWeight: "700",
    color: INK,
    marginTop: 12,
  },
  errorSub: {
    fontSize: 14,
    color: MUTED,
    textAlign: "center",
    marginTop: 6,
    marginBottom: 16,
  },
  backBtn: {
    backgroundColor: BRAND,
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 8,
  },
  backBtnText: {
    color: "#FFFFFF",
    fontWeight: "600",
  },
  navBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: CARD,
    borderBottomWidth: 1,
    borderBottomColor: LINE,
  },
  navIconBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: "#F1F5F9",
    alignItems: "center",
    justifyContent: "center",
  },
  navTitleContainer: {
    flex: 1,
    alignItems: "center",
    marginHorizontal: 12,
  },
  navTitle: {
    fontSize: 16,
    fontWeight: "700",
    color: INK,
    fontFamily: FONTS.bold,
  },
  navSubtitle: {
    fontSize: 11,
    color: BRAND,
    fontWeight: "600",
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 40,
  },
  heroCard: {
    width: "100%",
    height: 200,
    borderRadius: 20,
    overflow: "hidden",
    position: "relative",
    marginBottom: 16,
    backgroundColor: "#0F172A",
  },
  heroImage: {
    width: "100%",
    height: "100%",
  },
  heroOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(15, 23, 42, 0.5)",
  },
  heroBadgesRow: {
    position: "absolute",
    top: 14,
    left: 14,
    right: 14,
    flexDirection: "row",
    justifyContent: "space-between",
  },
  targetBadge: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "rgba(13, 92, 88, 0.95)",
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 20,
  },
  targetBadgeText: {
    color: "#FFFFFF",
    fontSize: 12,
    fontWeight: "700",
  },
  deadlinePill: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "rgba(15, 23, 42, 0.8)",
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 20,
  },
  deadlinePillText: {
    color: "#FFFFFF",
    fontSize: 11,
    fontWeight: "600",
  },
  heroTextContainer: {
    position: "absolute",
    bottom: 16,
    left: 16,
    right: 16,
  },
  heroServiceName: {
    color: "#99F6E4",
    fontSize: 12,
    fontWeight: "700",
    textTransform: "uppercase",
    letterSpacing: 0.8,
    marginBottom: 4,
  },
  heroTitle: {
    color: "#FFFFFF",
    fontSize: 22,
    fontWeight: "800",
    fontFamily: FONTS.extraBold,
  },
  metricsGrid: {
    flexDirection: "row",
    backgroundColor: CARD,
    borderRadius: 16,
    padding: 14,
    marginBottom: 16,
    borderWidth: 1,
    borderColor: LINE,
  },
  metricItem: {
    flex: 1,
    alignItems: "center",
  },
  metricIconBox: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: BRAND_LIGHT,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 6,
  },
  metricValue: {
    fontSize: 16,
    fontWeight: "800",
    color: INK,
    fontFamily: FONTS.bold,
  },
  metricLabel: {
    fontSize: 11,
    color: MUTED,
    marginTop: 2,
  },
  commitmentBanner: {
    backgroundColor: "#ECFDF5",
    borderWidth: 1,
    borderColor: "#A7F3D0",
    borderRadius: 16,
    padding: 14,
    marginBottom: 16,
  },
  commitmentHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 4,
  },
  commitmentTitle: {
    fontSize: 15,
    fontWeight: "700",
    color: "#065F46",
    marginLeft: 6,
  },
  commitmentSub: {
    fontSize: 13,
    color: "#047857",
  },
  rebatePill: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#D1FAE5",
    alignSelf: "flex-start",
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 12,
    marginTop: 8,
  },
  rebateText: {
    fontSize: 12,
    fontWeight: "700",
    color: "#065F46",
  },
  sectionCard: {
    backgroundColor: CARD,
    borderRadius: 16,
    padding: 16,
    marginBottom: 16,
    borderWidth: 1,
    borderColor: LINE,
  },
  sectionHeaderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 4,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: "700",
    color: INK,
    fontFamily: FONTS.bold,
  },
  liveTag: {
    backgroundColor: "#DCFCE7",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  liveTagText: {
    color: "#166534",
    fontSize: 10,
    fontWeight: "800",
  },
  sectionDesc: {
    fontSize: 13,
    color: MUTED,
    marginBottom: 14,
  },
  ladderList: {
    gap: 8,
    marginBottom: 14,
  },
  ladderItem: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    padding: 12,
    borderRadius: 12,
    backgroundColor: "#F8FAFC",
    borderWidth: 1,
    borderColor: LINE,
  },
  ladderItemActive: {
    backgroundColor: "#F0FDF4",
    borderColor: "#86EFAC",
    borderWidth: 1.5,
  },
  ladderItemPast: {
    opacity: 0.75,
  },
  ladderLeft: {
    flexDirection: "row",
    alignItems: "center",
  },
  ladderDot: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: "#CBD5E1",
    alignItems: "center",
    justifyContent: "center",
    marginRight: 10,
  },
  ladderDotActive: {
    backgroundColor: BRAND,
  },
  ladderDotPast: {
    backgroundColor: "#10B981",
  },
  activeDotInner: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: "#FFFFFF",
  },
  futureDotText: {
    fontSize: 11,
    fontWeight: "700",
    color: "#64748B",
  },
  ladderInfo: {},
  ladderLabel: {
    fontSize: 13,
    fontWeight: "600",
    color: INK,
  },
  ladderLabelActive: {
    color: "#065F46",
    fontWeight: "700",
  },
  ladderRange: {
    fontSize: 11,
    color: MUTED,
  },
  ladderRight: {
    alignItems: "flex-end",
  },
  ladderPrice: {
    fontSize: 15,
    fontWeight: "800",
    color: INK,
  },
  ladderPriceActive: {
    color: "#047857",
    fontSize: 17,
  },
  ladderDiscount: {
    fontSize: 11,
    fontWeight: "700",
    color: MUTED,
  },
  ladderDiscountActive: {
    color: "#16A34A",
  },
  nextTierCallout: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FEF3C7",
    padding: 12,
    borderRadius: 10,
    marginBottom: 12,
  },
  nextTierCalloutText: {
    fontSize: 12,
    color: "#92400E",
    flex: 1,
    lineHeight: 17,
  },
  guaranteeBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    backgroundColor: BRAND_LIGHT,
    padding: 12,
    borderRadius: 12,
  },
  guaranteeTitle: {
    fontSize: 12,
    fontWeight: "700",
    color: BRAND_DARK,
    marginBottom: 2,
  },
  guaranteeText: {
    fontSize: 11,
    color: BRAND_DARK,
    lineHeight: 16,
  },
  slotOptionCard: {
    flexDirection: "row",
    alignItems: "flex-start",
    padding: 14,
    borderRadius: 12,
    backgroundColor: "#F8FAFC",
    borderWidth: 1.5,
    borderColor: LINE,
    marginBottom: 10,
  },
  slotOptionCardSelected: {
    backgroundColor: "#F0FDF4",
    borderColor: BRAND,
  },
  slotRadio: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: BRAND,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 12,
    marginTop: 2,
  },
  slotRadioInner: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: BRAND,
  },
  slotOptionHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 4,
  },
  slotOptionTitle: {
    fontSize: 14,
    fontWeight: "700",
    color: INK,
  },
  slotOptionFree: {
    fontSize: 12,
    fontWeight: "700",
    color: "#059669",
  },
  slotOptionFee: {
    fontSize: 13,
    fontWeight: "700",
    color: "#D97706",
  },
  slotOptionDesc: {
    fontSize: 12,
    color: MUTED,
    lineHeight: 16,
  },
  timePickerRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 10,
  },
  timePill: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: "#E2E8F0",
  },
  timePillActive: {
    backgroundColor: BRAND,
  },
  timePillText: {
    fontSize: 11,
    fontWeight: "600",
    color: INK,
  },
  timePillTextActive: {
    color: "#FFFFFF",
  },
  changeLink: {
    fontSize: 13,
    fontWeight: "700",
    color: BRAND,
  },
  addressBox: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#F8FAFC",
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: LINE,
  },
  addressLabel: {
    fontSize: 13,
    fontWeight: "700",
    color: INK,
    marginBottom: 2,
  },
  addressDetails: {
    fontSize: 12,
    color: MUTED,
  },
  addAddressBox: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    padding: 14,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: BRAND,
    borderStyle: "dashed",
  },
  addAddressText: {
    fontSize: 13,
    fontWeight: "700",
    color: BRAND,
  },
  shareBanner: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: CARD,
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: LINE,
  },
  shareBannerTitle: {
    fontSize: 14,
    fontWeight: "700",
    color: INK,
  },
  shareBannerSub: {
    fontSize: 12,
    color: MUTED,
    marginTop: 2,
  },
  bottomBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: CARD,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderTopWidth: 1,
    borderTopColor: LINE,
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: -3 },
    shadowOpacity: 0.05,
    shadowRadius: 6,
    elevation: 8,
  },
  bottomPriceCol: {
    flex: 1,
  },
  bottomPriceLabel: {
    fontSize: 11,
    color: MUTED,
    marginBottom: 2,
  },
  bottomPriceValue: {
    fontSize: 22,
    fontWeight: "800",
    color: INK,
    fontFamily: FONTS.extraBold,
  },
  bottomPerHome: {
    fontSize: 12,
    color: MUTED,
    marginLeft: 3,
  },
  bottomCtaBtn: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: BRAND,
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderRadius: 14,
    shadowColor: BRAND,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 6,
    elevation: 4,
  },
  bottomCtaText: {
    color: "#FFFFFF",
    fontSize: 15,
    fontWeight: "700",
    fontFamily: FONTS.bold,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(15, 23, 42, 0.65)",
    justifyContent: "center",
    alignItems: "center",
    padding: 20,
  },
  modalCard: {
    backgroundColor: CARD,
    borderRadius: 24,
    padding: 24,
    width: "100%",
    maxWidth: 420,
    alignItems: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.15,
    shadowRadius: 20,
    elevation: 10,
  },
  modalIconRing: {
    width: 72,
    height: 72,
    borderRadius: 36,
    justifyContent: "center",
    alignItems: "center",
    marginBottom: 16,
  },
  modalTitle: {
    fontSize: 20,
    fontWeight: "800",
    color: INK,
    textAlign: "center",
    fontFamily: FONTS.extraBold,
  },
  modalSubtitle: {
    fontSize: 13,
    color: MUTED,
    textAlign: "center",
    marginTop: 8,
    lineHeight: 18,
    fontFamily: FONTS.regular,
  },
  modalPriceSummary: {
    backgroundColor: SURFACE,
    borderRadius: 16,
    padding: 14,
    width: "100%",
    marginTop: 18,
    borderWidth: 1,
    borderColor: LINE,
  },
  modalPriceRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 6,
  },
  modalPriceLabel: {
    fontSize: 13,
    color: MUTED,
    fontFamily: FONTS.medium,
  },
  modalPriceVal: {
    fontSize: 15,
    fontWeight: "800",
    color: INK,
    fontFamily: FONTS.bold,
  },
  modalGuaranteeBanner: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: BRAND_LIGHT,
    borderRadius: 10,
    padding: 8,
    marginTop: 8,
  },
  modalGuaranteeText: {
    flex: 1,
    fontSize: 11,
    color: BRAND_DARK,
    fontWeight: "600",
    lineHeight: 14,
  },
  modalPrimaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: BRAND,
    borderRadius: 14,
    paddingVertical: 14,
    width: "100%",
    marginTop: 20,
  },
  modalPrimaryBtnText: {
    color: "#FFFFFF",
    fontSize: 15,
    fontWeight: "700",
    fontFamily: FONTS.bold,
  },
  modalSecondaryBtn: {
    paddingVertical: 12,
    width: "100%",
    alignItems: "center",
    marginTop: 6,
  },
  modalSecondaryBtnText: {
    color: MUTED,
    fontSize: 13,
    fontWeight: "600",
    fontFamily: FONTS.medium,
  },
});
