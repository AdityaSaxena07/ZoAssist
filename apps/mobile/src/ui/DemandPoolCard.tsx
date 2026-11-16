import {
  View,
  Text,
  Image,
  StyleSheet,
  TouchableOpacity,
  useWindowDimensions,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import type { DemandPool } from "@zoassist/shared";
import { formatINR } from "@zoassist/shared";
import {
  BRAND,
  BRAND_DARK,
  BRAND_LIGHT,
  CARD,
  INK,
  LINE,
  MUTED,
  EMERALD,
  FONTS,
  triggerHaptic,
} from "./tokens";

interface DemandPoolCardProps {
  pool: DemandPool;
  onPress: () => void;
  onJoinPress?: () => void;
}

export function DemandPoolCard({ pool, onPress, onJoinPress }: DemandPoolCardProps) {
  const { width: screenWidth } = useWindowDimensions();
  const cardWidth = Math.min(screenWidth - 32, 380);
  // Derive tier status
  const currentParticipants = pool.currentParticipants || 0;
  const tiers = pool.tiers || [];

  // Find active tier
  let activeTierIndex = 0;
  for (let i = 0; i < tiers.length; i++) {
    const tier = tiers[i]!;
    if (currentParticipants >= tier.minParticipants) {
      if (tier.maxParticipants == null || currentParticipants <= tier.maxParticipants) {
        activeTierIndex = i;
        break;
      }
      activeTierIndex = i;
    }
  }

  const currentTier = tiers[activeTierIndex] || {
    minParticipants: 1,
    maxParticipants: null,
    unitPaise: pool.baseUnitPaise,
    discountPercent: 0,
    label: "Base Tier",
  };

  const nextTier = activeTierIndex < tiers.length - 1 ? tiers[activeTierIndex + 1] : null;
  const neededForNext = nextTier ? Math.max(0, nextTier.minParticipants - currentParticipants) : 0;

  // Calculate progress percent to next tier
  let progressPercent = 100;
  if (nextTier) {
    const prevMin = currentTier.minParticipants;
    const nextMin = nextTier.minParticipants;
    const progress = Math.max(0, currentParticipants - prevMin);
    const range = Math.max(1, nextMin - prevMin);
    progressPercent = Math.min(100, Math.max(10, Math.round((progress / range) * 100)));
  }

  const currentPrice = currentTier.unitPaise;
  const basePrice = pool.baseUnitPaise;
  const hasDiscount = currentPrice < basePrice;
  const discountPercent = hasDiscount
    ? Math.round(((basePrice - currentPrice) / basePrice) * 100)
    : 0;

  // Remaining capacity
  const availableSlots = Math.max(0, pool.maxCapacity - currentParticipants);
  const isFull = availableSlots === 0;

  // Deadline formatting
  const deadlineDate = new Date(pool.commitmentDeadline);
  const diffDays = Math.ceil((deadlineDate.getTime() - Date.now()) / (1000 * 60 * 60 * 24));
  const deadlineLabel =
    diffDays > 1 ? `${diffDays} days left` : diffDays === 1 ? "Ends today!" : "Closing soon";

  return (
    <TouchableOpacity
      style={[styles.container, { width: cardWidth }]}
      onPress={() => {
        triggerHaptic("light");
        onPress();
      }}
      activeOpacity={0.88}
      accessibilityRole="button"
      accessibilityLabel={`${pool.title}, ${pool.targetValue}`}
    >
      {/* Top Banner & Image */}
      <View style={styles.imageContainer}>
        <Image
          source={{
            uri:
              pool.imageUrl ||
              "https://images.unsplash.com/photo-1581578731548-c64695cc6952?auto=format&fit=crop&w=800&q=80",
          }}
          style={styles.image}
          resizeMode="cover"
        />
        <View style={styles.imageOverlay} />

        {/* Top Badges */}
        <View style={styles.topBadgeRow}>
          <View style={styles.societyBadge}>
            <Ionicons name="location" size={13} color="#FFFFFF" style={{ marginRight: 4 }} />
            <Text style={styles.societyBadgeText} numberOfLines={1}>
              {pool.targetValue}
            </Text>
          </View>

          <View style={[styles.deadlineBadge, diffDays <= 2 && styles.deadlineUrgent]}>
            <Ionicons
              name="time-outline"
              size={12}
              color={diffDays <= 2 ? "#EF4444" : "#FFFFFF"}
              style={{ marginRight: 3 }}
            />
            <Text
              style={[
                styles.deadlineBadgeText,
                diffDays <= 2 && { color: "#EF4444", fontWeight: "700" },
              ]}
            >
              {deadlineLabel}
            </Text>
          </View>
        </View>

        {/* Floating Pool Title on Image */}
        <View style={styles.titleOverlayContainer}>
          <Text style={styles.serviceName}>{pool.serviceName}</Text>
          <Text style={styles.poolTitle} numberOfLines={1}>
            {pool.title}
          </Text>
        </View>
      </View>

      {/* Card Content Body */}
      <View style={styles.contentBody}>
        {/* Live Participation Counter & Capacity Status */}
        <View style={styles.liveMetricsRow}>
          <View style={styles.participantCountPill}>
            <View style={styles.pulseDot} />
            <Text style={styles.participantCountText}>
              <Text style={{ fontWeight: "800", color: BRAND_DARK }}>{currentParticipants}</Text> neighbors joined
            </Text>
          </View>

          <View style={styles.capacityBadge}>
            <Ionicons
              name={isFull ? "lock-closed" : "people-outline"}
              size={13}
              color={isFull ? "#DC2626" : MUTED}
              style={{ marginRight: 4 }}
            />
            <Text style={[styles.capacityText, isFull && { color: "#DC2626", fontWeight: "700" }]}>
              {isFull ? "Waitlist Only" : `${availableSlots} spots left`}
            </Text>
          </View>
        </View>

        {/* Dynamic Pricing Ladder Status */}
        <View style={styles.priceContainer}>
          <View style={styles.priceMainCol}>
            <View style={styles.priceRow}>
              <Text style={styles.currentPriceText}>{formatINR(currentPrice)}</Text>
              <Text style={styles.perHomeLabel}>/ home</Text>
              {hasDiscount && (
                <Text style={styles.basePriceText}>{formatINR(basePrice)}</Text>
              )}
            </View>
            <Text style={styles.tierStatusLabel}>
              Current: <Text style={{ color: BRAND, fontWeight: "700" }}>{currentTier.label}</Text>
            </Text>
          </View>

          {hasDiscount && (
            <View style={styles.savingsPill}>
              <Text style={styles.savingsPillText}>{discountPercent}% GROUP OFF</Text>
            </View>
          )}
        </View>

        {/* Next Tier Progression Bar */}
        {nextTier ? (
          <View style={styles.progressionBox}>
            <View style={styles.progressHeaderRow}>
              <Text style={styles.progressHintText}>
                <Text style={{ fontWeight: "800", color: BRAND_DARK }}>{neededForNext}</Text> more neighbors to unlock{" "}
                <Text style={{ fontWeight: "700", color: "#047857" }}>
                  {formatINR(nextTier.unitPaise)}
                </Text>
              </Text>
              <Text style={styles.nextTierBadge}>{nextTier.discountPercent}% OFF</Text>
            </View>
            <View style={styles.progressBarTrack}>
              <View style={[styles.progressBarFill, { width: `${progressPercent}%` }]} />
            </View>
          </View>
        ) : (
          <View style={styles.maxTierBox}>
            <Ionicons name="trophy" size={15} color="#D97706" style={{ marginRight: 6 }} />
            <Text style={styles.maxTierText}>
              Maximum Group Discount Unlocked for all neighbors!
            </Text>
          </View>
        )}

        {/* Priority Appointment Availability Notice */}
        <View style={styles.perkRow}>
          <View style={styles.perkItem}>
            <Ionicons name="flash" size={13} color="#F59E0B" style={{ marginRight: 4 }} />
            <Text style={styles.perkText}>Priority Slot Available (+₹{Math.round(pool.prioritySlotFeePaise / 100)})</Text>
          </View>
          <View style={styles.perkItem}>
            <Ionicons name="shield-checkmark" size={13} color="#10B981" style={{ marginRight: 4 }} />
            <Text style={styles.perkText}>Retroactive Price Drop Guarantee</Text>
          </View>
        </View>

        {/* Action Button */}
        <View style={styles.actionRow}>
          <TouchableOpacity
            style={styles.joinButton}
            onPress={() => {
              triggerHaptic("medium");
              if (onJoinPress) onJoinPress();
              else onPress();
            }}
            activeOpacity={0.85}
          >
            <Text style={styles.joinButtonText}>
              {isFull ? "Join Pool Waitlist" : "Join Society Pool"}
            </Text>
            <Ionicons name="arrow-forward" size={16} color="#FFFFFF" style={{ marginLeft: 6 }} />
          </TouchableOpacity>
        </View>
      </View>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  container: {
    maxWidth: 380,
    backgroundColor: CARD,
    borderRadius: 18,
    borderWidth: 1.5,
    borderColor: "#E2E8F0",
    overflow: "hidden",
    marginRight: 16,
    shadowColor: "#0F172A",
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.08,
    shadowRadius: 12,
    elevation: 4,
  },
  imageContainer: {
    width: "100%",
    height: 140,
    position: "relative",
    backgroundColor: "#1E293B",
  },
  image: {
    width: "100%",
    height: "100%",
  },
  imageOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(15, 23, 42, 0.45)",
  },
  topBadgeRow: {
    position: "absolute",
    top: 12,
    left: 12,
    right: 12,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  societyBadge: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "rgba(13, 92, 88, 0.92)",
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 20,
    maxWidth: "65%",
  },
  societyBadgeText: {
    color: "#FFFFFF",
    fontSize: 12,
    fontWeight: "700",
    fontFamily: FONTS.semiBold,
  },
  deadlineBadge: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "rgba(15, 23, 42, 0.75)",
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 20,
  },
  deadlineUrgent: {
    backgroundColor: "rgba(254, 242, 242, 0.95)",
  },
  deadlineBadgeText: {
    color: "#FFFFFF",
    fontSize: 11,
    fontWeight: "600",
    fontFamily: FONTS.medium,
  },
  titleOverlayContainer: {
    position: "absolute",
    bottom: 12,
    left: 14,
    right: 14,
  },
  serviceName: {
    color: "#99F6E4",
    fontSize: 11,
    fontWeight: "700",
    textTransform: "uppercase",
    letterSpacing: 0.6,
    marginBottom: 2,
  },
  poolTitle: {
    color: "#FFFFFF",
    fontSize: 16,
    fontWeight: "800",
    fontFamily: FONTS.bold,
    textShadowColor: "rgba(0, 0, 0, 0.5)",
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  contentBody: {
    padding: 16,
  },
  liveMetricsRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 12,
  },
  participantCountPill: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: BRAND_LIGHT,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 14,
  },
  pulseDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: EMERALD,
    marginRight: 6,
  },
  participantCountText: {
    fontSize: 12,
    color: BRAND_DARK,
    fontFamily: FONTS.medium,
  },
  capacityBadge: {
    flexDirection: "row",
    alignItems: "center",
  },
  capacityText: {
    fontSize: 12,
    color: MUTED,
    fontFamily: FONTS.medium,
  },
  priceContainer: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 12,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#F1F5F9",
  },
  priceMainCol: {
    flex: 1,
  },
  priceRow: {
    flexDirection: "row",
    alignItems: "baseline",
  },
  currentPriceText: {
    fontSize: 22,
    fontWeight: "800",
    color: INK,
    fontFamily: FONTS.extraBold,
  },
  perHomeLabel: {
    fontSize: 12,
    color: MUTED,
    marginLeft: 3,
    marginRight: 8,
    fontFamily: FONTS.regular,
  },
  basePriceText: {
    fontSize: 14,
    color: MUTED,
    textDecorationLine: "line-through",
    fontFamily: FONTS.regular,
  },
  tierStatusLabel: {
    fontSize: 11,
    color: MUTED,
    marginTop: 2,
    fontFamily: FONTS.regular,
  },
  savingsPill: {
    backgroundColor: "#DCFCE7",
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#86EFAC",
  },
  savingsPillText: {
    color: "#166534",
    fontSize: 11,
    fontWeight: "800",
    fontFamily: FONTS.bold,
  },
  progressionBox: {
    backgroundColor: "#F8FAFC",
    borderRadius: 12,
    padding: 10,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: "#E2E8F0",
  },
  progressHeaderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 6,
  },
  progressHintText: {
    fontSize: 12,
    color: INK,
    fontFamily: FONTS.medium,
    flex: 1,
    marginRight: 6,
  },
  nextTierBadge: {
    fontSize: 11,
    fontWeight: "700",
    color: "#047857",
  },
  progressBarTrack: {
    height: 6,
    backgroundColor: "#E2E8F0",
    borderRadius: 3,
    overflow: "hidden",
  },
  progressBarFill: {
    height: "100%",
    backgroundColor: BRAND,
    borderRadius: 3,
  },
  maxTierBox: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FEF3C7",
    padding: 10,
    borderRadius: 10,
    marginBottom: 12,
  },
  maxTierText: {
    fontSize: 12,
    color: "#92400E",
    fontWeight: "700",
    fontFamily: FONTS.semiBold,
    flex: 1,
  },
  perkRow: {
    marginBottom: 14,
    gap: 4,
  },
  perkItem: {
    flexDirection: "row",
    alignItems: "center",
  },
  perkText: {
    fontSize: 11,
    color: MUTED,
    fontFamily: FONTS.regular,
  },
  actionRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  joinButton: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: BRAND,
    paddingVertical: 12,
    borderRadius: 12,
    shadowColor: BRAND,
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.25,
    shadowRadius: 5,
    elevation: 3,
  },
  joinButtonText: {
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "700",
    fontFamily: FONTS.bold,
  },
});
