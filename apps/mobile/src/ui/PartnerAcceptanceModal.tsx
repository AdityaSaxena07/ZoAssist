import React, { useEffect, useRef, useState } from "react";
import {
  Modal,
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  Platform,
} from "react-native";
import Svg, { Circle } from "react-native-svg";
import { Ionicons } from "@expo/vector-icons";
import {
  BRAND,
  CARD,
  INK,
  LINE,
  MUTED,
  SURFACE,
  triggerHaptic,
} from "@/ui/tokens";
import type { PartnerPendingOffer } from "@/store";
import { offerKey, useOfferCountdown } from "@/lib/offer-countdown";

interface PartnerAcceptanceModalProps {
  offer: PartnerPendingOffer | null;
  visible: boolean;
  onAccept: (bookingId: string) => Promise<void>;
  onReject: (bookingId: string) => Promise<void>;
  onExpired: () => void;
}

const TOTAL_COUNTDOWN_SECONDS = 45;
const RADIUS = 40;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

export const PartnerAcceptanceModal: React.FC<PartnerAcceptanceModalProps> = ({
  offer,
  visible,
  onAccept,
  onReject,
  onExpired,
}) => {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  // Server-anchored countdown (see lib/offer-countdown): immune to device clock
  // skew and correct after the app was backgrounded; expiry fires once per offer.
  const remainingSeconds = useOfferCountdown(offer, {
    active: visible,
    onExpired: () => {
      triggerHaptic("medium");
      onExpired();
    },
  });

  // Alert once per new offer. Dashboard polls replace the offer object every few
  // seconds; keying on the offer's identity avoids a buzz and error reset per poll.
  const currentOfferKey = offerKey(offer);
  useEffect(() => {
    if (!currentOfferKey) return;
    setActionError(null);
    triggerHaptic("medium");
  }, [currentOfferKey]);

  // Urgency nudges at 10 s and 5 s.
  const lastNudgeRef = useRef<number | null>(null);
  useEffect(() => {
    if (!visible) return;
    if ((remainingSeconds === 10 || remainingSeconds === 5) && lastNudgeRef.current !== remainingSeconds) {
      lastNudgeRef.current = remainingSeconds;
      triggerHaptic("light");
    }
  }, [visible, remainingSeconds]);

  if (!offer || !visible) return null;

  const progressFraction = Math.max(0, Math.min(1, remainingSeconds / TOTAL_COUNTDOWN_SECONDS));
  const strokeDashoffset = CIRCUMFERENCE * (1 - progressFraction);

  // Dynamic urgency color
  const timerColor =
    remainingSeconds > 20
      ? "#059669" // Emerald
      : remainingSeconds > 10
      ? "#D97706" // Amber
      : "#DC2626"; // Crimson

  const handleAcceptPress = async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    setActionError(null);
    triggerHaptic("success");
    try {
      await onAccept(offer.bookingId);
    } catch (err: any) {
      setActionError(err?.message || "Failed to accept offer. It may have expired.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRejectPress = async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    setActionError(null);
    triggerHaptic("medium");
    try {
      await onReject(offer.bookingId);
    } catch (err: any) {
      setActionError(err?.message || "Failed to decline offer.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const estimatedEarningsRupees = Math.round(offer.estimatedEarningsPaise / 100);

  return (
    <Modal
      transparent
      animationType="fade"
      visible={visible}
      onRequestClose={() => {
        if (!isSubmitting) onReject(offer.bookingId);
      }}
    >
      <View style={styles.overlay}>
        <View style={styles.cardContainer}>
          {/* Header Badge */}
          <View style={styles.headerBadgeRow}>
            <View style={styles.badgePill}>
              <Ionicons name="flash" size={13} color="#B45309" />
              <Text style={styles.badgePillText}>DISPATCH OFFER</Text>
            </View>
            <Text style={styles.expiryNote}>45s Window</Text>
          </View>

          {/* Circular Countdown Timer */}
          <View style={styles.timerWrap}>
            <Svg width={96} height={96} style={styles.svgRotate}>
              {/* Background Track */}
              <Circle
                cx={48}
                cy={48}
                r={RADIUS}
                stroke="#E2E8F0"
                strokeWidth={7}
                fill="none"
              />
              {/* Animated Progress Circle */}
              <Circle
                cx={48}
                cy={48}
                r={RADIUS}
                stroke={timerColor}
                strokeWidth={7}
                strokeDasharray={`${CIRCUMFERENCE} ${CIRCUMFERENCE}`}
                strokeDashoffset={strokeDashoffset}
                strokeLinecap="round"
                fill="none"
              />
            </Svg>
            <View style={styles.timerCenterContent}>
              <Text style={[styles.timerDigits, { color: timerColor }]}>
                {remainingSeconds}
              </Text>
              <Text style={styles.timerSecLabel}>sec</Text>
            </View>
          </View>

          {/* Service Title */}
          <Text style={styles.serviceTitle}>{offer.serviceName}</Text>
          <Text style={styles.serviceMeta}>
            {offer.itemsCount} service task{offer.itemsCount > 1 ? "s" : ""} •{" "}
            {offer.scheduledWindow}
          </Text>

          {/* Masked Locality Badge (Master Spec §4.4) */}
          <View style={styles.locationPill}>
            <Ionicons name="location-sharp" size={16} color={BRAND} />
            <Text style={styles.locationPillText}>
              {offer.address.locality}, {offer.address.city}
            </Text>
          </View>

          {/* Estimated Earnings Card */}
          <View style={styles.earningsBox}>
            <Text style={styles.earningsLabel}>ESTIMATED PAYOUT (80%)</Text>
            <Text style={styles.earningsValue}>₹{estimatedEarningsRupees}</Text>
            <Text style={styles.earningsHint}>
              Directly credited upon customer completion OTP verification
            </Text>
          </View>

          {actionError && (
            <View style={styles.errorBox}>
              <Ionicons name="alert-circle" size={16} color="#DC2626" />
              <Text style={styles.errorText}>{actionError}</Text>
            </View>
          )}

          {/* Action Buttons */}
          <View style={styles.actionRow}>
            <TouchableOpacity
              style={styles.declineBtn}
              onPress={handleRejectPress}
              disabled={isSubmitting}
              activeOpacity={0.7}
            >
              <Text style={styles.declineBtnText}>Decline</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.acceptBtn, isSubmitting && styles.acceptBtnDisabled]}
              onPress={handleAcceptPress}
              disabled={isSubmitting}
              activeOpacity={0.8}
            >
              {isSubmitting ? (
                <ActivityIndicator color="#FFFFFF" size="small" />
              ) : (
                <>
                  <Ionicons name="checkmark-circle" size={18} color="#FFFFFF" />
                  <Text style={styles.acceptBtnText}>Accept Job</Text>
                </>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: "rgba(15, 23, 42, 0.7)",
    justifyContent: "center",
    alignItems: "center",
    padding: 20,
  },
  cardContainer: {
    width: "100%",
    maxWidth: 380,
    backgroundColor: CARD,
    borderRadius: 24,
    padding: 24,
    alignItems: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.25,
    shadowRadius: 20,
    elevation: 10,
  },
  headerBadgeRow: {
    width: "100%",
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 16,
  },
  badgePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 12,
    backgroundColor: "#FEF3C7",
    borderWidth: 1,
    borderColor: "#FDE68A",
  },
  badgePillText: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: "#B45309",
    letterSpacing: 0.5,
  },
  expiryNote: {
    fontSize: 12,
    fontFamily: "Inter_600SemiBold",
    color: MUTED,
  },
  timerWrap: {
    position: "relative",
    width: 96,
    height: 96,
    justifyContent: "center",
    alignItems: "center",
    marginBottom: 16,
  },
  svgRotate: {
    transform: [{ rotate: "-90deg" }],
  },
  timerCenterContent: {
    position: "absolute",
    alignItems: "center",
    justifyContent: "center",
  },
  timerDigits: {
    fontSize: 28,
    fontFamily: "Inter_800ExtraBold",
    lineHeight: 32,
  },
  timerSecLabel: {
    fontSize: 10,
    fontFamily: "Inter_600SemiBold",
    color: MUTED,
    textTransform: "uppercase",
  },
  serviceTitle: {
    fontSize: 18,
    fontFamily: "Inter_700Bold",
    color: INK,
    textAlign: "center",
    marginBottom: 4,
  },
  serviceMeta: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    textAlign: "center",
    marginBottom: 14,
  },
  locationPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: SURFACE,
    borderWidth: 1,
    borderColor: LINE,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    marginBottom: 16,
    width: "100%",
    justifyContent: "center",
  },
  locationPillText: {
    fontSize: 13,
    fontFamily: "Inter_600SemiBold",
    color: INK,
  },
  earningsBox: {
    width: "100%",
    backgroundColor: "#ECFDF5",
    borderWidth: 1,
    borderColor: "#A7F3D0",
    borderRadius: 12,
    padding: 14,
    alignItems: "center",
    marginBottom: 18,
  },
  earningsLabel: {
    fontSize: 10,
    fontFamily: "Inter_700Bold",
    color: "#047857",
    letterSpacing: 0.8,
    marginBottom: 4,
  },
  earningsValue: {
    fontSize: 26,
    fontFamily: "Inter_800ExtraBold",
    color: "#065F46",
    marginBottom: 4,
  },
  earningsHint: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    color: "#059669",
    textAlign: "center",
  },
  errorBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#FEF2F2",
    borderWidth: 1,
    borderColor: "#FECACA",
    padding: 10,
    borderRadius: 8,
    marginBottom: 14,
    width: "100%",
  },
  errorText: {
    flex: 1,
    fontSize: 12,
    fontFamily: "Inter_500Medium",
    color: "#DC2626",
  },
  actionRow: {
    flexDirection: "row",
    gap: 12,
    width: "100%",
  },
  declineBtn: {
    flex: 1,
    height: 48,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: LINE,
    backgroundColor: SURFACE,
    justifyContent: "center",
    alignItems: "center",
  },
  declineBtnText: {
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
    color: MUTED,
  },
  acceptBtn: {
    flex: 2,
    height: 48,
    borderRadius: 12,
    backgroundColor: BRAND,
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    gap: 8,
    shadowColor: BRAND,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2,
    shadowRadius: 6,
    elevation: 3,
  },
  acceptBtnDisabled: {
    backgroundColor: "#94A3B8",
    shadowOpacity: 0,
    elevation: 0,
  },
  acceptBtnText: {
    fontSize: 15,
    fontFamily: "Inter_700Bold",
    color: "#FFFFFF",
  },
});
