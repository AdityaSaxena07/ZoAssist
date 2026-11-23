import React, { useMemo, useState, useEffect } from "react";
import { View, Text, FlatList, TouchableOpacity, StyleSheet } from "react-native";
import { useRouter, useFocusEffect } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { bookingApi, demandPoolsApi } from "@/lib/api";
import { useAuthStore } from "@/store";
import { formatINR } from "@zoassist/shared";
import type { Booking } from "@zoassist/shared";
import { BRAND, INK, MUTED, LINE, SURFACE, ZASkeletonBox, triggerHaptic, errorMessage } from "@/ui";
import {
  formatBookingSchedule,
  getBookingStatusInfo,
  getTodayISTDateString,
  humanizeStatus,
  isBookingExpired,
  isStaleUnfinishedBooking,
  partitionBookings,
} from "@/lib/booking-status";

type BookingSegment = "upcoming" | "past";

function BookingCard({ booking }: { booking: Booking }) {
  const router = useRouter();
  const statusInfo = getBookingStatusInfo(booking);
  const isExpired = isBookingExpired(booking);
  const schedule = formatBookingSchedule(
    booking.scheduledDate,
    booking.scheduledWindowStart,
    booking.scheduledWindowEnd,
  );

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
      accessibilityLabel={`Booking ${bookingRef}, ${statusInfo.label}, ${schedule}, ${formatINR(booking.totalPaise)}`}
      accessibilityHint="Opens booking details"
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
        <View style={styles.dateRow}>
          <Ionicons name="calendar-outline" size={13} color={MUTED} />
          <Text style={styles.cardDate}>{schedule}</Text>
        </View>
      </View>

      {booking.status === "PENDING_PAYMENT" && !isExpired ? (
        <View style={styles.actionHint}>
          <Ionicons name="card-outline" size={14} color="#92400E" />
          <Text style={styles.actionHintText}>Complete payment to confirm this booking</Text>
          <Ionicons name="chevron-forward" size={14} color="#92400E" />
        </View>
      ) : null}

      {isStaleUnfinishedBooking(booking) ? (
        <View style={[styles.actionHint, { backgroundColor: "#FEF3C7", borderColor: "#FDE68A" }]}>
          <Ionicons name="alert-circle-outline" size={14} color="#92400E" />
          <Text style={[styles.actionHintText, { color: "#92400E" }]}>
            Service was not completed • Tap for resolution
          </Text>
          <Ionicons name="chevron-forward" size={14} color="#92400E" />
        </View>
      ) : null}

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

  const [currentDateKey, setCurrentDateKey] = useState(() => getTodayISTDateString());

  useEffect(() => {
    const checkDate = () => {
      const today = getTodayISTDateString();
      setCurrentDateKey((prev) => (prev !== today ? today : prev));
    };
    const timer = setInterval(checkDate, 30_000);
    return () => clearInterval(timer);
  }, []);

  useFocusEffect(
    React.useCallback(() => {
      setCurrentDateKey(getTodayISTDateString());
      if (uid && firebaseToken) {
        void refetch();
        void refetchCommitments();
      }
    }, [uid, firebaseToken, refetch, refetchCommitments])
  );

  const myCommitments = commitmentsData?.data ?? [];
  const { upcoming, past } = useMemo(
    () => partitionBookings(data?.data ?? [], new Date()),
    [data, currentDateKey]
  );
  const [segment, setSegment] = useState<BookingSegment>("upcoming");
  const visible = segment === "upcoming" ? upcoming : past;
  const hasAnyBooking = upcoming.length + past.length > 0;

  // Without a session token the query cannot run; show the sign-in prompt rather
  // than an empty list that looks like "no bookings".
  if (!uid || !firebaseToken) {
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
            accessibilityRole="button"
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
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
        >
          <Text style={styles.bookMore}>+ Book Service</Text>
        </TouchableOpacity>
      </View>

      {!isLoading && !error && hasAnyBooking ? (
        <View style={styles.segmentBar} accessibilityRole="tablist">
          {(["upcoming", "past"] as const).map((key) => {
            const selected = segment === key;
            const count = key === "upcoming" ? upcoming.length : past.length;
            const label = key === "upcoming" ? "Upcoming" : "Past";
            return (
              <TouchableOpacity
                key={key}
                testID={`bookings-segment-${key}`}
                style={[styles.segment, selected && styles.segmentSelected]}
                onPress={() => {
                  if (!selected) triggerHaptic("light");
                  setSegment(key);
                }}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                accessibilityLabel={`${label}, ${count} ${count === 1 ? "booking" : "bookings"}`}
              >
                <Text style={[styles.segmentText, selected && styles.segmentTextSelected]}>
                  {label} · {count}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      ) : null}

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
        <View style={styles.errorBox} accessibilityRole="alert">
          <Ionicons name="cloud-offline-outline" size={40} color={MUTED} />
          <Text style={styles.errorTitle}>Could not load your bookings</Text>
          <Text style={styles.errorText}>{errorMessage(error)}</Text>
          <TouchableOpacity
            style={styles.retryBtn}
            onPress={() => void refetch()}
            accessibilityRole="button"
            accessibilityLabel="Try loading bookings again"
            disabled={isRefetching}
          >
            <Ionicons name="refresh" size={16} color={BRAND} />
            <Text style={styles.retry}>{isRefetching ? "Retrying…" : "Try Again"}</Text>
          </TouchableOpacity>
        </View>
      ) : !hasAnyBooking ? (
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
            accessibilityRole="button"
          >
            <Text style={styles.signInText}>Browse Services</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <FlatList
          data={visible}
          keyExtractor={(item) => item.bookingId || item.id}
          renderItem={({ item }) => <BookingCard booking={item} />}
          ListEmptyComponent={
            <View style={styles.segmentEmpty} testID="bookings-segment-empty">
              <Ionicons
                name={segment === "upcoming" ? "calendar-clear-outline" : "time-outline"}
                size={32}
                color="#94A3B8"
              />
              <Text style={styles.segmentEmptyTitle}>
                {segment === "upcoming" ? "No upcoming bookings" : "No past bookings yet"}
              </Text>
              {segment === "upcoming" ? (
                <TouchableOpacity
                  onPress={() => router.push("/(tabs)/services")}
                  accessibilityRole="button"
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                >
                  <Text style={styles.retry}>Book a service</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          }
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
                    accessibilityRole="button"
                    accessibilityLabel={`Society pool ${c.address?.societyOrBuilding || ""}, ${humanizeStatus(String(c.status ?? ""))}, current rate ${formatINR(c.currentPricePaise)}`}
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
                          {humanizeStatus(String(c.status ?? ""))}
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
                <Text style={[styles.poolSectionTitle, { marginTop: 18 }]}>
                  {segment === "upcoming" ? "UPCOMING BOOKINGS" : "PAST BOOKINGS"}
                </Text>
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
  dateRow: { flexDirection: "row", alignItems: "center", gap: 5 },
  cardDate: { fontSize: 12, fontFamily: "Inter_500Medium", color: MUTED },
  actionHint: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#FFFBEB",
    borderWidth: 1,
    borderColor: "#FDE68A",
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 8,
    marginBottom: 10,
  },
  actionHintText: { flex: 1, fontSize: 12, fontFamily: "Inter_600SemiBold", color: "#92400E" },

  segmentBar: {
    flexDirection: "row",
    marginHorizontal: 16,
    marginBottom: 12,
    padding: 4,
    borderRadius: 12,
    backgroundColor: "#E2E8F0",
  },
  segment: { flex: 1, minHeight: 40, alignItems: "center", justifyContent: "center", borderRadius: 9 },
  segmentSelected: {
    backgroundColor: "#fff",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.08,
    shadowRadius: 3,
    elevation: 2,
  },
  segmentText: { fontSize: 13, fontFamily: "Inter_600SemiBold", color: MUTED },
  segmentTextSelected: { color: INK, fontFamily: "Inter_700Bold" },
  segmentEmpty: { alignItems: "center", gap: 8, paddingTop: 48 },
  segmentEmptyTitle: { fontSize: 15, fontFamily: "Inter_600SemiBold", color: INK },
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

  errorBox: { flex: 1, alignItems: "center", justifyContent: "center", gap: 10, paddingTop: 60, paddingHorizontal: 32 },
  errorTitle: { fontSize: 16, fontFamily: "Inter_700Bold", color: INK, textAlign: "center" },
  errorText: { fontSize: 14, fontFamily: "Inter_400Regular", color: MUTED, textAlign: "center", lineHeight: 20 },
  retryBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 44,
    paddingHorizontal: 20,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: BRAND,
    marginTop: 6,
  },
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
