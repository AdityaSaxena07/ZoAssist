import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { useQuery } from "@tanstack/react-query";
import { formatINR } from "@zoassist/shared";
import { bookingApi } from "@/lib/api";
import { useAuthStore } from "@/store";
import { BRAND, Card, INK, MUTED, PrimaryButton, SecondaryButton } from "@/ui";
import { formatBookingSchedule, getBookingStatusInfo, isUpcomingBooking } from "@/lib/booking-status";

/** How often to re-check a booking whose payment is still being confirmed. */
const PENDING_POLL_MS = 5_000;

type Headline = {
  icon:
    | "checkmark-circle"
    | "hourglass-outline"
    | "information-circle-outline"
    | "receipt-outline"
    | "search-outline"
    | "flash"
    | "calendar-outline";
  iconColor: string;
  iconBg: string;
  title: string;
  subtitle: string;
};

/**
 * The headline follows the server's booking status. We only reach this screen
 * after a successful checkout step, but "Confirmed" is shown only once the
 * server says so.
 */
function headlineFor(booking: import("@zoassist/shared").Booking | null | undefined, loadFailed: boolean): Headline {
  const status = booking?.status;
  const paymentStatus = (booking as any)?.paymentStatus;
  const isPaid = paymentStatus === "PAID" || paymentStatus === "PASS_COVERED";
  const isInstant = Boolean(booking?.isInstant || booking?.bookingType === "INSTANT");
  // The API may return an empty assignedPartner object; only a real identity means "assigned".
  const partner = booking?.assignedPartner as { partnerUid?: string | null; name?: string | null } | null | undefined;
  const hasPartner = Boolean(partner?.partnerUid || partner?.name);
  const partnerName = partner?.name?.trim() || null;

  if (status === "PENDING_PAYMENT") {
    return {
      icon: "hourglass-outline",
      iconColor: "#B45309",
      iconBg: "#FEF3C7",
      title: "Confirming your payment",
      subtitle: "We'll confirm your booking as soon as the payment gateway confirms your payment. You can track it in My Bookings.",
    };
  }
  if (status === "ASSIGNMENT_FAILED" && isPaid) {
    return {
      icon: "calendar-outline",
      iconColor: BRAND,
      iconBg: "#e8f5ef",
      title: "Payment received – please choose a new time",
      subtitle: "Your payment is secure. All specialists in your area are currently booked for this time window. Please pick another convenient slot or request a refund.",
    };
  }
  if (isInstant && status === "CONFIRMED" && !hasPartner) {
    return {
      icon: "search-outline",
      iconColor: "#B45309",
      iconBg: "#FEF3C7",
      title: "Finding Nearest Specialist…",
      subtitle: "We're matching you with the nearest available verified specialist in your area for immediate dispatch.",
    };
  }
  if (isInstant && status === "PARTNER_ASSIGNED" && hasPartner) {
    return {
      icon: "flash",
      iconColor: BRAND,
      iconBg: "#e8f5ef",
      title: "Specialist Assigned!",
      subtitle: `${partnerName ?? "Your specialist"} is getting ready to come over. You can follow their arrival live.`,
    };
  }
  if (status && isUpcomingBooking(status) && status !== "ASSIGNMENT_FAILED") {
    return {
      icon: "checkmark-circle",
      iconColor: BRAND,
      iconBg: "#e8f5ef",
      title: "Booking Confirmed!",
      subtitle: "Thank you for choosing ZoAssist. We're assigning a verified specialist for your visit.",
    };
  }
  if (status) {
    return {
      icon: "information-circle-outline",
      iconColor: "#475569",
      iconBg: "#F1F5F9",
      title: getBookingStatusInfo(status).label,
      subtitle: "Open the booking for details and next steps.",
    };
  }
  return {
    icon: "receipt-outline",
    iconColor: BRAND,
    iconBg: "#e8f5ef",
    title: "Booking received",
    subtitle: loadFailed
      ? "We couldn't load the latest status right now. Check My Bookings for live updates."
      : "Thank you for choosing ZoAssist.",
  };
}

export default function CheckoutConfirmationScreen() {
  const router = useRouter();
  const { bookingId } = useLocalSearchParams<{ bookingId: string }>();
  const firebaseToken = useAuthStore((s) => s.firebaseToken);

  const { data, isLoading, error } = useQuery({
    queryKey: ["booking", bookingId],
    queryFn: () => bookingApi.getById(bookingId!, firebaseToken ?? undefined),
    enabled: Boolean(bookingId && firebaseToken),
    // Keep checking while the payment is still being confirmed or instant specialist is being assigned.
    refetchInterval: (query) => {
      const b = (query.state.data as any)?.data;
      if (!b) return false;
      if (b.status === "PENDING_PAYMENT") return PENDING_POLL_MS;
      if (Boolean(b.isInstant || b.bookingType === "INSTANT") && b.status === "CONFIRMED" && !(b.assignedPartner?.partnerUid || b.assignedPartner?.name)) {
        return 3_000;
      }
      return false;
    },
  });

  const booking = data?.data;
  const isPaid = (booking as any)?.paymentStatus === "PAID" || (booking as any)?.paymentStatus === "PASS_COVERED";
  const headline = headlineFor(booking, Boolean(error));

  return (
    <SafeAreaView style={styles.container} edges={["top", "bottom"]}>
      <View style={styles.content}>
        {isLoading ? (
          <View style={styles.loading} accessibilityLabel="Loading your booking">
            <ActivityIndicator color={BRAND} size="large" />
            <Text style={styles.subtitle}>Finalising your booking…</Text>
          </View>
        ) : (
          <>
            <View style={[styles.iconCircle, { backgroundColor: headline.iconBg }]}>
              <Ionicons name={headline.icon} size={72} color={headline.iconColor} />
            </View>

            <Text style={styles.title} accessibilityRole="header" accessibilityLiveRegion="polite">
              {headline.title}
            </Text>
            <Text style={styles.subtitle}>{headline.subtitle}</Text>
          </>
        )}

        {bookingId ? (
          <Card style={styles.refCard}>
            <Text style={styles.refLabel}>BOOKING REFERENCE</Text>
            <Text style={styles.refValue} selectable>
              {bookingId}
            </Text>
            {booking ? (
              <View style={styles.summary}>
                <View style={styles.summaryRow}>
                  <Ionicons name="calendar-outline" size={16} color={MUTED} />
                  <Text style={styles.summaryText}>
                    {formatBookingSchedule(booking.scheduledDate, booking.scheduledWindowStart, booking.scheduledWindowEnd)}
                  </Text>
                </View>
                <View style={styles.summaryRow}>
                  <Ionicons name="wallet-outline" size={16} color={MUTED} />
                  <Text style={styles.summaryText}>{formatINR(booking.totalPaise)}</Text>
                </View>
              </View>
            ) : null}
          </Card>
        ) : null}

        <View style={styles.infoBox}>
          <Ionicons name="notifications-outline" size={20} color={BRAND} />
          <Text style={styles.infoText}>
            You'll see live updates in My Bookings as your specialist is assigned and arrives at your address.
          </Text>
        </View>
      </View>

      <View style={styles.footer}>
        {bookingId ? (
          <PrimaryButton
            label={
              booking?.status === "ASSIGNMENT_FAILED"
                ? isPaid
                  ? "Choose New Time Slot"
                  : "View Booking & Retry"
                : (booking?.isInstant || booking?.bookingType === "INSTANT") &&
                    ((booking?.assignedPartner as any)?.partnerUid || (booking?.assignedPartner as any)?.name)
                ? "Track Specialist Live"
                : "View Booking Details"
            }
            onPress={() => {
              if (booking?.status === "ASSIGNMENT_FAILED" && isPaid) {
                router.replace(`/booking/${bookingId}?action=reschedule`);
              } else {
                router.replace(`/booking/${bookingId}`);
              }
            }}
          />
        ) : null}
        <SecondaryButton
          label="Back to Home"
          onPress={() => router.replace("/(tabs)/home")}
        />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#f8faf9" },
  content: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
    gap: 16,
  },
  loading: { alignItems: "center", gap: 14, minHeight: 180, justifyContent: "center" },
  iconCircle: {
    width: 100,
    height: 100,
    borderRadius: 50,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 8,
  },
  title: {
    fontSize: 26,
    fontFamily: "Inter_700Bold",
    color: INK,
    textAlign: "center",
  },
  subtitle: {
    fontSize: 14,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    textAlign: "center",
    lineHeight: 22,
    maxWidth: 320,
  },
  refCard: {
    width: "100%",
    alignItems: "center",
    paddingVertical: 18,
    marginTop: 8,
  },
  refLabel: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: MUTED,
    letterSpacing: 1.2,
  },
  refValue: {
    marginTop: 6,
    fontSize: 18,
    fontFamily: "Inter_700Bold",
    color: INK,
    letterSpacing: 0.5,
  },
  summary: {
    marginTop: 14,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: "#e4ece8",
    alignSelf: "stretch",
    gap: 8,
    paddingHorizontal: 16,
  },
  summaryRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  summaryText: { fontSize: 14, fontFamily: "Inter_600SemiBold", color: INK },
  infoBox: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#fff",
    borderRadius: 12,
    padding: 16,
    gap: 12,
    borderWidth: 1,
    borderColor: "#e4ece8",
    marginTop: 8,
  },
  infoText: {
    flex: 1,
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    color: INK,
    lineHeight: 18,
  },
  footer: {
    padding: 20,
    gap: 8,
    backgroundColor: "#fff",
    borderTopWidth: 1,
    borderTopColor: "#e4ece8",
  },
});
