import React from "react";
import { View, Text, FlatList, TouchableOpacity, StyleSheet, ActivityIndicator } from "react-native";
import { useRouter, useFocusEffect } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { bookingApi, demandPoolsApi } from "@/lib/api";
import { useAuthStore } from "@/store";
import { formatINR } from "@zoassist/shared";
import type { Booking } from "@zoassist/shared";
import { BRAND, INK, MUTED, LINE, SURFACE, ZASkeletonBox, triggerHaptic } from "@/ui";

const STATUS_COLORS: Record<string, { bg: string; text: string; label: string }> = {
  PENDING_PAYMENT:  { bg: "#FEF9C3", text: "#854D0E", label: "Payment Pending" },
  CONFIRMED:        { bg: "#DCFCE7", text: "#166534", label: "Confirmed" },
  PARTNER_ASSIGNED: { bg: "#E0E7FF", text: "#3730A3", label: "Specialist Assigned" },
  PARTNER_EN_ROUTE: { bg: "#FEF3C7", text: "#B45309", label: "On The Way" },
  PARTNER_ARRIVED:  { bg: "#EDE9FE", text: "#6B21A8", label: "Arrived at Doorstep" },
  IN_PROGRESS:      { bg: "#DBEAFE", text: "#1E40AF", label: "In Progress" },
  COMPLETED:        { bg: "#F1F5F9", text: "#334155", label: "Completed" },
  CANCELLED:        { bg: "#FEE2E2", text: "#991B1B", label: "Cancelled" },
  REFUNDED:         { bg: "#EDE9FE", text: "#4C1D95", label: "Refunded" },
};

function BookingCard({ booking }: { booking: Booking }) {
  const router = useRouter();
  const statusInfo = STATUS_COLORS[booking.status] ?? {
    bg: "#F1F5F9",
    text: "#334155",
    label: booking.status.replace(/_/g, " "),
  };

  const bookingRef = booking.bookingId || booking.id || "ZA-ORDER";
  const addressParts = [
    booking.address?.flatOrHouse,
    booking.address?.societyOrBuilding,
    booking.address?.locality,
    booking.address?.city,
  ].filter(Boolean);
  const displayAddress = addressParts.length > 0
    ? addressParts.join(", ")
    : (booking.address?.locality || booking.address?.city || "Service Address");

  return (
    <TouchableOpacity
      style={styles.card}
      onPress={() => {
        triggerHaptic("light");
        router.push(`/booking/${bookingRef}` as any);
      }}
      activeOpacity={0.8}
      accessibilityRole="button"
      accessibilityLabel={`Booking ${bookingRef}, ${statusInfo.label}`}
    >
      <View style={styles.cardTop}>
        <View style={styles.cardTitleRow}>
          <Text style={styles.cardRef}>{bookingRef}</Text>
          <View style={[styles.statusBadge, { backgroundColor: statusInfo.bg }]}>
            <Text style={[styles.statusText, { color: statusInfo.text }]}>
              {statusInfo.label}
            </Text>
          </View>
        </View>
        <Text style={styles.cardDate}>
          {booking.scheduledDate
            ? `${booking.scheduledDate}${booking.scheduledWindowStart ? ` · ${booking.scheduledWindowStart}–${booking.scheduledWindowEnd}` : ""}`
            : "Schedule to be confirmed"}
        </Text>
      </View>

      <View style={styles.cardItems}>
        {(booking.items ?? []).length === 0 ? (
          <Text style={styles.cardItem}>• Scheduled home service task</Text>
        ) : (
          (booking.items ?? []).slice(0, 2).map((item, i) => {
            const label = item.serviceName
              ? `${item.serviceName}${item.taskOptionName && item.taskOptionName !== item.serviceName ? ` (${item.taskOptionName})` : ""}`
              : item.taskOptionName || "Home service task";
            return (
              <Text key={i} style={styles.cardItem} numberOfLines={1}>
                • {label} × {item.qty}
              </Text>
            );
          })
        )}
        {(booking.items ?? []).length > 2 && (
          <Text style={styles.moreItems}>+{(booking.items ?? []).length - 2} more tasks</Text>
        )}
      </View>

      {/* Specialist preview if assigned */}
      {booking.assignedPartner?.name ? (
        <View style={styles.partnerRow}>
          <Ionicons name="person-circle" size={16} color={BRAND} />
          <Text style={styles.partnerText}>
            Specialist: <Text style={{ fontFamily: "Inter_600SemiBold", color: INK }}>{booking.assignedPartner.name}</Text>
          </Text>
        </View>
      ) : null}

      {/* Recipient preview if booked for someone else */}
      {booking.address?.contactName ? (
        <View style={styles.partnerRow}>
          <Ionicons name="person-outline" size={14} color="#0891B2" />
          <Text style={[styles.partnerText, { color: "#0891B2" }]}>
            Booking for: <Text style={{ fontFamily: "Inter_600SemiBold", color: INK }}>{booking.address.contactName}</Text>
          </Text>
        </View>
      ) : null}

      <View style={styles.cardBottom}>
        <View style={{ flexDirection: "row", alignItems: "center", flex: 1, marginRight: 8 }}>
          <Ionicons name="location-outline" size={13} color={MUTED} style={{ marginRight: 4 }} />
          <Text style={styles.addressText} numberOfLines={1}>
            {displayAddress}
          </Text>
        </View>
        <Text style={styles.totalText}>{formatINR(booking.totalPaise)}</Text>
      </View>
    </TouchableOpacity>
  );
}

export default function BookingsScreen() {
  const router = useRouter();
  const { uid, firebaseToken } = useAuthStore();

  const { data, isLoading, error, refetch, isRefetching } = useQuery({
    queryKey: ["bookings", uid],
    queryFn: () => bookingApi.getAll(firebaseToken!),
    enabled: Boolean(uid && firebaseToken),
    staleTime: 5_000,
  });

  const { data: commitmentsData, refetch: refetchCommitments } = useQuery({
    queryKey: ["my-pool-commitments", uid],
    queryFn: () => demandPoolsApi.getMyCommitments(firebaseToken!),
    enabled: Boolean(uid && firebaseToken),
    staleTime: 5_000,
  });

  useFocusEffect(
    React.useCallback(() => {
      if (uid && firebaseToken) {
        void refetch();
        void refetchCommitments();
      }
    }, [uid, firebaseToken, refetch, refetchCommitments])
  );

  const bookings = data?.data ?? [];
  const myCommitments = commitmentsData?.data ?? [];

  if (!uid) {
    return (
      <SafeAreaView style={styles.container} edges={["top"]}>
        <View style={styles.header}>
          <Text style={styles.title}>My Bookings</Text>
        </View>
        <View style={styles.unauthBox}>
          <View style={styles.unauthIconCircle}>
            <Ionicons name="calendar-outline" size={44} color={BRAND} />
          </View>
          <Text style={styles.unauthTitle}>Sign in to view your bookings</Text>
          <Text style={styles.unauthDesc}>
            Log in to view live specialist status, schedules, and official tax invoices.
          </Text>
          <TouchableOpacity
            style={styles.signInBtn}
            onPress={() => router.push("/(auth)/sign-in")}
            activeOpacity={0.8}
          >
            <Text style={styles.signInText}>Sign In / Register</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container} edges={["top"]}>
      <View style={styles.header}>
        <Text style={styles.title} accessibilityRole="header">My Bookings</Text>
        <TouchableOpacity
          onPress={() => router.push("/(tabs)/services")}
          accessibilityRole="button"
          accessibilityLabel="Book a new service"
        >
          <Text style={styles.bookMore}>+ Book Service</Text>
        </TouchableOpacity>
      </View>

      {isLoading ? (
        <View style={{ paddingHorizontal: 16, gap: 14, marginTop: 12 }}>
          {[1, 2, 3].map((k) => (
            <View key={k} style={styles.skeletonCard}>
              <ZASkeletonBox height={16} width="50%" borderRadius={4} />
              <ZASkeletonBox height={14} width="70%" borderRadius={4} style={{ marginTop: 8 }} />
              <ZASkeletonBox height={12} width="90%" borderRadius={4} style={{ marginTop: 8 }} />
              <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 14 }}>
                <ZASkeletonBox height={14} width="40%" borderRadius={4} />
                <ZASkeletonBox height={16} width="20%" borderRadius={4} />
              </View>
            </View>
          ))}
        </View>
      ) : error ? (
        <View style={styles.errorBox}>
          <Ionicons name="cloud-offline-outline" size={40} color={MUTED} />
          <Text style={styles.errorText}>Could not load your bookings.</Text>
          <TouchableOpacity onPress={() => void refetch()} accessibilityRole="button">
            <Text style={styles.retry}>Tap to Retry</Text>
          </TouchableOpacity>
        </View>
      ) : bookings.length === 0 ? (
        <View style={styles.emptyBox}>
          <View style={styles.emptyIconCircle}>
            <Ionicons name="receipt-outline" size={44} color="#94A3B8" />
          </View>
          <Text style={styles.emptyTitle}>No bookings yet</Text>
          <Text style={styles.emptyDesc}>Your scheduled tasks and service history will appear here.</Text>
          <TouchableOpacity
            style={styles.signInBtn}
            onPress={() => router.push("/(tabs)/services")}
            activeOpacity={0.8}
          >
            <Text style={styles.signInText}>Browse Services</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <FlatList
          data={bookings}
          keyExtractor={(item) => item.bookingId || item.id}
          renderItem={({ item }) => <BookingCard booking={item} />}
          contentContainerStyle={styles.list}
          showsVerticalScrollIndicator={false}
          onRefresh={() => {
            void refetch();
            void refetchCommitments();
          }}
          refreshing={isRefetching}
          ListHeaderComponent={
            myCommitments.length > 0 ? (
              <View style={styles.poolSection}>
                <Text style={styles.poolSectionTitle}>ACTIVE SOCIETY POOLS</Text>
                {myCommitments.map((c: any) => (
                  <TouchableOpacity
                    key={c.id || c._id}
                    style={styles.poolCard}
                    onPress={() => router.push(`/demand-pools/${c.poolId}` as any)}
                    activeOpacity={0.85}
                  >
                    <View style={styles.poolCardHeader}>
                      <View style={{ flexDirection: "row", alignItems: "center", flex: 1 }}>
                        <Ionicons name="people" size={16} color={BRAND} style={{ marginRight: 6 }} />
                        <Text style={styles.poolCardTitle} numberOfLines={1}>
                          {c.address?.societyOrBuilding || "Society Pool"}
                        </Text>
                      </View>
                      <View
                        style={[
                          styles.poolStatusBadge,
                          c.status === "WAITLISTED" && { backgroundColor: "#FEF3C7" },
                        ]}
                      >
                        <Text
                          style={[
                            styles.poolStatusBadgeText,
                            c.status === "WAITLISTED" && { color: "#92400E" },
                          ]}
                        >
                          {c.status}
                        </Text>
                      </View>
                    </View>

                    <View style={styles.poolCardBody}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.poolRateLabel}>Current Group Rate</Text>
                        <Text style={styles.poolRateValue}>{formatINR(c.currentPricePaise)}</Text>
                      </View>
                      {c.rebatePaise ? (
                        <View style={styles.rebateBadge}>
                          <Ionicons name="gift" size={13} color="#065F46" style={{ marginRight: 4 }} />
                          <Text style={styles.rebateBadgeText}>
                            {formatINR(c.rebatePaise)} rebate
                          </Text>
                        </View>
                      ) : null}
                    </View>
                  </TouchableOpacity>
                ))}
                <Text style={[styles.poolSectionTitle, { marginTop: 18 }]}>ALL BOOKINGS</Text>
              </View>
            ) : null
          }
          ItemSeparatorComponent={() => <View style={{ height: 12 }} />}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: SURFACE },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
    paddingTop: 10,
    paddingBottom: 14,
  },
  title: { fontSize: 24, fontFamily: "Inter_700Bold", color: INK, letterSpacing: -0.5 },
  bookMore: { fontSize: 14, fontFamily: "Inter_700Bold", color: BRAND },

  list: { paddingHorizontal: 16, paddingBottom: 110 },

  card: {
    backgroundColor: "#fff",
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: LINE,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.03,
    shadowRadius: 5,
    elevation: 2,
  },
  cardTop: { marginBottom: 10 },
  cardTitleRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 4 },
  cardRef: { fontSize: 14, fontFamily: "Inter_700Bold", color: INK },
  statusBadge: { borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3 },
  statusText: { fontSize: 11, fontFamily: "Inter_700Bold" },
  cardDate: { fontSize: 12, fontFamily: "Inter_400Regular", color: MUTED },
  cardItems: { gap: 3, marginBottom: 10 },
  cardItem: { fontSize: 13, fontFamily: "Inter_500Medium", color: "#334155" },
  moreItems: { fontSize: 12, fontFamily: "Inter_400Regular", color: MUTED, marginTop: 2 },

  partnerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#F0FDF4",
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    marginBottom: 10,
  },
  partnerText: { fontSize: 12, fontFamily: "Inter_400Regular", color: "#166534" },

  cardBottom: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    borderTopWidth: 1,
    borderTopColor: "#F1F5F9",
    paddingTop: 10,
  },
  addressText: { flex: 1, fontSize: 12, fontFamily: "Inter_400Regular", color: MUTED, marginRight: 8 },
  totalText: { fontSize: 15, fontFamily: "Inter_700Bold", color: INK },

  skeletonCard: {
    backgroundColor: "#fff",
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: LINE,
  },

  unauthBox: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 36, gap: 14 },
  unauthIconCircle: {
    width: 80,
    height: 80,
    borderRadius: 40,
    backgroundColor: "#E6F4F1",
    alignItems: "center",
    justifyContent: "center",
  },
  unauthTitle: { fontSize: 18, fontFamily: "Inter_700Bold", color: INK, textAlign: "center" },
  unauthDesc: { fontSize: 14, fontFamily: "Inter_400Regular", color: MUTED, textAlign: "center", lineHeight: 20 },

  signInBtn: { backgroundColor: BRAND, paddingHorizontal: 28, paddingVertical: 14, borderRadius: 12, marginTop: 4 },
  signInText: { fontSize: 14, fontFamily: "Inter_700Bold", color: "#fff" },

  emptyBox: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 36, gap: 12, paddingTop: 40 },
  emptyIconCircle: {
    width: 80,
    height: 80,
    borderRadius: 40,
    backgroundColor: "#F1F5F9",
    alignItems: "center",
    justifyContent: "center",
  },
  emptyTitle: { fontSize: 18, fontFamily: "Inter_700Bold", color: INK },
  emptyDesc: { fontSize: 14, fontFamily: "Inter_400Regular", color: MUTED, textAlign: "center", lineHeight: 20 },

  errorBox: { flex: 1, alignItems: "center", justifyContent: "center", gap: 10, paddingTop: 60 },
  errorText: { fontSize: 14, fontFamily: "Inter_400Regular", color: MUTED },
  retry: { fontSize: 14, fontFamily: "Inter_700Bold", color: BRAND },

  poolSection: {
    marginBottom: 16,
  },
  poolSectionTitle: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: MUTED,
    letterSpacing: 1.2,
    marginBottom: 10,
    marginTop: 4,
  },
  poolCard: {
    backgroundColor: "#F0FDF4",
    borderRadius: 16,
    padding: 16,
    borderWidth: 1.5,
    borderColor: "#86EFAC",
    marginBottom: 10,
  },
  poolCardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 8,
  },
  poolCardTitle: {
    fontSize: 15,
    fontWeight: "700",
    color: "#065F46",
    fontFamily: "Inter_700Bold",
  },
  poolStatusBadge: {
    backgroundColor: "#DCFCE7",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  poolStatusBadgeText: {
    fontSize: 10,
    fontWeight: "800",
    color: "#166534",
  },
  poolCardBody: {
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "space-between",
  },
  poolRateLabel: {
    fontSize: 11,
    color: "#047857",
  },
  poolRateValue: {
    fontSize: 18,
    fontWeight: "800",
    color: "#065F46",
    fontFamily: "Inter_700Bold",
  },
  rebateBadge: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#D1FAE5",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  rebateBadgeText: {
    fontSize: 11,
    fontWeight: "700",
    color: "#065F46",
  },
});
