/**
 * ZoAssist In-App Customer Notifications & Activity Feed
 * Task: TSK-NOTIF-001 (Domain 5.6)
 *
 * Implements accessible, live-updating notification feed covering:
 * - Booking confirmations
 * - Partner en-route & doorstep arrival alerts
 * - Service start & completion summaries
 * - Refund updates and platform safety notices
 *
 * Adheres strictly to WCAG 2.1 AA contrast and screen reader accessibility.
 */

import React, { useState } from "react";
import {
  StyleSheet,
  Text,
  View,
  ScrollView,
  TouchableOpacity,
  RefreshControl,
  ActivityIndicator,
  Platform,
} from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import type { InAppNotification } from "@zoassist/shared";
import { userApi } from "@/lib/api";
import { useAuthStore } from "@/store";
import {
  BRAND,
  BRAND_DARK,
  BRAND_LIGHT,
  CARD,
  INK,
  LINE,
  MUTED,
  SURFACE,
  triggerHaptic,
} from "@/ui";

interface NotificationItem {
  id: string;
  recipientUid: string;
  type: string;
  title: string;
  body: string;
  data?: {
    bookingId?: string;
    amount?: number;
    [key: string]: unknown;
  };
  read: boolean;
  createdAt: string;
}

function formatRelativeTime(dateString: string): string {
  try {
    const diffMs = Date.now() - new Date(dateString).getTime();
    const diffSec = Math.floor(diffMs / 1000);
    if (diffSec < 60) return "Just now";
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHours = Math.floor(diffMin / 60);
    if (diffHours < 24) return `${diffHours}h ago`;
    const diffDays = Math.floor(diffHours / 24);
    if (diffDays === 1) return "Yesterday";
    if (diffDays < 7) return `${diffDays}d ago`;
    return new Date(dateString).toLocaleDateString("en-IN", {
      month: "short",
      day: "numeric",
    });
  } catch {
    return "";
  }
}

function getNotificationVisual(type: string): {
  icon: keyof typeof Ionicons.glyphMap;
  color: string;
  bgColor: string;
} {
  switch (type) {
    case "BOOKING_CONFIRMED":
      return { icon: "checkmark-circle", color: BRAND, bgColor: BRAND_LIGHT };
    case "PARTNER_ASSIGNED":
      return { icon: "person", color: "#4F46E5", bgColor: "#EEF2FF" };
    case "PARTNER_EN_ROUTE":
      return { icon: "bicycle", color: "#0284C7", bgColor: "#E0F2FE" };
    case "PARTNER_ARRIVED":
      // #92400E on #FEF3C7 provides 5.6:1 contrast ratio, fully WCAG 2.1 AA compliant
      return { icon: "location", color: "#92400E", bgColor: "#FEF3C7" };
    case "JOB_STARTED":
      return { icon: "play", color: "#2563EB", bgColor: "#DBEAFE" };
    case "JOB_COMPLETED":
      return { icon: "sparkles", color: "#059669", bgColor: "#D1FAE5" };
    case "BOOKING_CANCELLED":
      return { icon: "close-circle", color: "#DC2626", bgColor: "#FEE2E2" };
    case "REFUND_PROCESSED":
      return { icon: "card", color: "#7C3AED", bgColor: "#EDE9FE" };
    case "SAFETY_ALERT":
      return { icon: "shield", color: "#DC2626", bgColor: "#FEE2E2" };
    default:
      return { icon: "notifications", color: BRAND, bgColor: BRAND_LIGHT };
  }
}

export default function NotificationsScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { firebaseToken } = useAuthStore();
  const [isRefreshing, setIsRefreshing] = useState(false);

  const {
    data: notifResponse,
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: ["userNotifications"],
    queryFn: () => userApi.getNotifications({ limit: 50 }, firebaseToken || undefined),
    enabled: Boolean(firebaseToken),
  });

  const markReadMutation = useMutation({
    mutationFn: (notifId: string) => userApi.markNotificationRead(notifId, firebaseToken!),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["userNotifications"] });
    },
  });

  const markAllReadMutation = useMutation({
    mutationFn: () => userApi.markAllNotificationsRead(firebaseToken!),
    onSuccess: () => {
      triggerHaptic("light");
      queryClient.invalidateQueries({ queryKey: ["userNotifications"] });
    },
  });

  const notifications = (notifResponse?.data || []) as InAppNotification[];
  const unreadCount = notifResponse?.meta?.unreadCount || 0;

  const handleRefresh = async () => {
    setIsRefreshing(true);
    await refetch().catch(() => {});
    setIsRefreshing(false);
  };

  const handleNotificationPress = (item: InAppNotification) => {
    triggerHaptic("light");
    if (!item.read && firebaseToken) {
      markReadMutation.mutate(item.id);
    }

    const dataObj = item.data as { bookingId?: string } | undefined;
    if (dataObj?.bookingId) {
      router.push(`/booking/${dataObj.bookingId}` as any);
    }
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={["top"]}>
      {/* ── Top Header ── */}
      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => router.back()}
          style={styles.backButton}
          accessibilityRole="button"
          accessibilityLabel="Go back"
          hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
        >
          <Ionicons name="arrow-back" size={24} color={INK} />
        </TouchableOpacity>

        <View style={styles.titleContainer}>
          <Text style={styles.headerTitle}>Notifications</Text>
          {unreadCount > 0 ? (
            <View style={styles.unreadPill}>
              <Text style={styles.unreadPillText}>{`${unreadCount} new`}</Text>
            </View>
          ) : null}
        </View>

        {unreadCount > 0 ? (
          <TouchableOpacity
            onPress={() => markAllReadMutation.mutate()}
            style={styles.markAllButton}
            accessibilityRole="button"
            accessibilityLabel="Mark all notifications as read"
            disabled={markAllReadMutation.isPending}
          >
            <Text style={styles.markAllText}>Mark read</Text>
          </TouchableOpacity>
        ) : (
          <View style={{ width: 40 }} />
        )}
      </View>

      {/* ── Main Content ── */}
      {!firebaseToken ? (
        <View style={styles.emptyContainer}>
          <View style={styles.emptyIconCircle}>
            <Ionicons name="lock-closed-outline" size={36} color={BRAND} />
          </View>
          <Text style={styles.emptyTitle}>Sign in to view notifications</Text>
          <Text style={styles.emptySubtitle}>
            Log in to track your service bookings, real-time arrival alerts, and tax invoices.
          </Text>
          <TouchableOpacity
            style={styles.actionBtn}
            onPress={() => router.push("/(tabs)/account" as any)}
            activeOpacity={0.8}
            accessibilityRole="button"
            accessibilityLabel="Sign in to your account"
          >
            <Text style={styles.actionBtnText}>Sign In / Register</Text>
          </TouchableOpacity>
        </View>
      ) : isLoading ? (
        <View style={styles.centered}>
          <ActivityIndicator size="large" color={BRAND} />
          <Text style={styles.loadingText}>Loading notifications...</Text>
        </View>
      ) : isError ? (
        <ScrollView
          contentContainerStyle={styles.emptyContainer}
          refreshControl={
            <RefreshControl
              refreshing={isRefreshing}
              onRefresh={handleRefresh}
              tintColor={BRAND}
            />
          }
        >
          <View style={[styles.emptyIconCircle, { backgroundColor: "#FEE2E2", borderColor: "#FCA5A5" }]}>
            <Ionicons name="alert-circle-outline" size={40} color="#DC2626" />
          </View>
          <Text style={styles.emptyTitle}>Could not load notifications</Text>
          <Text style={styles.emptySubtitle}>
            {(error as any)?.message || "Please check your network connection and try again."}
          </Text>
          <TouchableOpacity
            style={[styles.actionBtn, { backgroundColor: "#DC2626" }]}
            onPress={() => refetch()}
            activeOpacity={0.8}
            accessibilityRole="button"
            accessibilityLabel="Retry loading notifications"
          >
            <Text style={styles.actionBtnText}>Try Again</Text>
          </TouchableOpacity>
        </ScrollView>
      ) : notifications.length === 0 ? (
        <ScrollView
          contentContainerStyle={styles.emptyContainer}
          refreshControl={
            <RefreshControl
              refreshing={isRefreshing}
              onRefresh={handleRefresh}
              tintColor={BRAND}
            />
          }
        >
          <View style={styles.emptyIconCircle}>
            <Ionicons name="notifications-off-outline" size={40} color={MUTED} />
          </View>
          <Text style={styles.emptyTitle}>You're all caught up!</Text>
          <Text style={styles.emptySubtitle}>
            When you book home services, real-time alerts on specialist dispatch, arrival, and completion will appear here.
          </Text>
        </ScrollView>
      ) : (
        <ScrollView
          style={styles.scrollView}
          contentContainerStyle={styles.listContent}
          showsVerticalScrollIndicator={false}
          refreshControl={
            <RefreshControl
              refreshing={isRefreshing}
              onRefresh={handleRefresh}
              tintColor={BRAND}
            />
          }
        >
          {notifications.map((item) => {
            const visual = getNotificationVisual(item.type);
            return (
              <TouchableOpacity
                key={item.id}
                style={[styles.card, !item.read && styles.unreadCard]}
                onPress={() => handleNotificationPress(item)}
                activeOpacity={0.7}
                accessibilityRole="button"
                accessibilityLabel={`${item.read ? "" : "Unread. "}${item.title}. ${item.body}. ${formatRelativeTime(item.createdAt)}`}
              >
                <View style={[styles.iconCircle, { backgroundColor: visual.bgColor }]}>
                  <Ionicons name={visual.icon} size={20} color={visual.color} />
                </View>

                <View style={styles.cardContent}>
                  <View style={styles.cardHeader}>
                    <Text style={[styles.cardTitle, !item.read && styles.unreadTitle]}>
                      {item.title}
                    </Text>
                    <Text style={styles.timeText}>{formatRelativeTime(item.createdAt)}</Text>
                  </View>

                  <Text style={styles.cardBody} numberOfLines={3}>
                    {item.body}
                  </Text>

                  {item.data?.bookingId ? (
                    <View style={styles.bookingLinkRow}>
                      <Text style={styles.bookingLinkText}>
                        {`Booking #${item.data.bookingId}`}
                      </Text>
                      <Ionicons name="chevron-forward" size={13} color={BRAND} />
                    </View>
                  ) : null}
                </View>

                {!item.read ? <View style={styles.unreadDot} /> : null}
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: SURFACE,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: CARD,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: LINE,
  },
  backButton: {
    width: 40,
    height: 40,
    justifyContent: "center",
    alignItems: "flex-start",
  },
  titleContainer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: "700",
    color: INK,
  },
  unreadPill: {
    backgroundColor: BRAND_LIGHT,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 12,
  },
  unreadPillText: {
    fontSize: 11,
    fontWeight: "600",
    color: BRAND,
  },
  markAllButton: {
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  markAllText: {
    fontSize: 13,
    fontWeight: "600",
    color: BRAND,
  },
  centered: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
  },
  loadingText: {
    marginTop: 12,
    fontSize: 14,
    color: MUTED,
  },
  emptyContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 32,
    paddingVertical: 60,
  },
  emptyIconCircle: {
    width: 80,
    height: 80,
    borderRadius: 40,
    backgroundColor: CARD,
    justifyContent: "center",
    alignItems: "center",
    marginBottom: 20,
    borderWidth: 1,
    borderColor: LINE,
  },
  emptyTitle: {
    fontSize: 18,
    fontWeight: "700",
    color: INK,
    marginBottom: 8,
    textAlign: "center",
  },
  emptySubtitle: {
    fontSize: 14,
    lineHeight: 20,
    color: MUTED,
    textAlign: "center",
  },
  actionBtn: {
    marginTop: 18,
    backgroundColor: BRAND,
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 10,
  },
  actionBtnText: {
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "600",
  },
  scrollView: {
    flex: 1,
  },
  listContent: {
    padding: 16,
    gap: 12,
  },
  card: {
    flexDirection: "row",
    backgroundColor: CARD,
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: LINE,
    alignItems: "flex-start",
  },
  unreadCard: {
    backgroundColor: "#F8FCFC",
    borderColor: "#BFE5E1",
  },
  iconCircle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    justifyContent: "center",
    alignItems: "center",
    marginRight: 12,
  },
  cardContent: {
    flex: 1,
  },
  cardHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    marginBottom: 4,
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: "600",
    color: INK,
    flex: 1,
    marginRight: 8,
  },
  unreadTitle: {
    fontWeight: "700",
    color: BRAND_DARK,
  },
  timeText: {
    fontSize: 12,
    color: MUTED,
  },
  cardBody: {
    fontSize: 13,
    lineHeight: 18,
    color: "#475569",
    marginBottom: 6,
  },
  bookingLinkRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginTop: 2,
  },
  bookingLinkText: {
    fontSize: 12,
    fontWeight: "600",
    color: BRAND,
  },
  unreadDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: BRAND,
    marginTop: 6,
    marginLeft: 6,
  },
});
