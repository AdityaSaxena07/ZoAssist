import React, { useState, useEffect, useCallback } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  ActivityIndicator,
  RefreshControl,
  Platform,
} from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { partnerApi, ApiError } from "@/lib/api";
import { usePartnerStore } from "@/store";
import { useRedirectWhen } from "@/lib/partner-redirect";
import { formatBookingSchedule, humanizeStatus } from "@/lib/booking-status";
import {
  earningsBreakdown,
  formatLocality,
  formatRupees,
  formatTimeWindow,
} from "@/lib/partner-earnings";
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
} from "@/ui/tokens";

type HistoryTab = "UPCOMING" | "COMPLETED" | "CANCELLED";

export default function PartnerHistoryScreen() {
  const router = useRouter();
  const { partnerToken, setActiveJob, clearPartnerSession } = usePartnerStore();
  // Partner calls carry this token explicitly; a missing or blank token fails closed
  // (see the dashboard for why null is not cleared).
  const sessionToken = partnerToken?.trim() || null;
  useRedirectWhen(!sessionToken, "/partner/login");

  const [activeTab, setActiveTab] = useState<HistoryTab>("COMPLETED");
  const [jobs, setJobs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadJobs = useCallback(async (tab: HistoryTab) => {
    if (!sessionToken) {
      // No request without the partner's own token; useRedirectWhen goes to login.
      if (partnerToken != null) clearPartnerSession();
      setLoading(false);
      setRefreshing(false);
      return;
    }
    try {
      setError(null);
      const res = await partnerApi.getJobs({ status: tab, limit: 50 }, sessionToken);
      if (res?.data) {
        setJobs(res.data);
      }
    } catch (err: any) {
      if (err instanceof ApiError && err.status === 401) {
        clearPartnerSession();
        router.replace("/partner/login" as any);
        return;
      }
      setError(err?.message || "Failed to load job history.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
    // Keyed on the token only: store actions and the expo-router router are stable, and
    // re-creating this on every render would reload the list in a loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionToken, partnerToken]);

  useEffect(() => {
    setLoading(true);
    loadJobs(activeTab);
  }, [activeTab, loadJobs]);

  const handleTabSwitch = (tab: HistoryTab) => {
    if (tab === activeTab) return;
    triggerHaptic("light");
    setActiveTab(tab);
  };

  const handleRefresh = () => {
    setRefreshing(true);
    triggerHaptic("light");
    loadJobs(activeTab);
  };

  const handleOpenJob = (job: any) => {
    setActiveJob({
      assignmentId: job.assignmentId,
      bookingId: job.bookingId,
      status: job.status,
      scheduledDate: job.scheduledDate,
      scheduledWindow: job.scheduledWindow,
      locality: job.locality,
      city: job.city,
    });
    router.push("/partner/active-job" as any);
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      {/* Top Header */}
      <View style={styles.header}>
        <TouchableOpacity
          style={styles.backBtn}
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel="Back to Dashboard"
        >
          <Ionicons name="arrow-back" size={20} color={INK} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Job History & Visits</Text>
        <View style={{ width: 38 }} />
      </View>

      {/* Filter Tabs */}
      <View style={styles.tabBar}>
        <TouchableOpacity
          testID="tab-completed"
          style={[styles.tabItem, activeTab === "COMPLETED" && styles.tabItemActive]}
          onPress={() => handleTabSwitch("COMPLETED")}
        >
          <Text
            style={[
              styles.tabText,
              activeTab === "COMPLETED" && styles.tabTextActive,
            ]}
          >
            Completed
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          testID="tab-upcoming"
          style={[styles.tabItem, activeTab === "UPCOMING" && styles.tabItemActive]}
          onPress={() => handleTabSwitch("UPCOMING")}
        >
          <Text
            style={[
              styles.tabText,
              activeTab === "UPCOMING" && styles.tabTextActive,
            ]}
          >
            Upcoming
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          testID="tab-cancelled"
          style={[styles.tabItem, activeTab === "CANCELLED" && styles.tabItemActive]}
          onPress={() => handleTabSwitch("CANCELLED")}
        >
          <Text
            style={[
              styles.tabText,
              activeTab === "CANCELLED" && styles.tabTextActive,
            ]}
          >
            Cancelled
          </Text>
        </TouchableOpacity>
      </View>

      {/* Content List */}
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={styles.scrollContent}
        refreshControl={
          Platform.OS === "web" ? undefined : (
            <RefreshControl
              refreshing={refreshing}
              onRefresh={handleRefresh}
              tintColor={BRAND}
            />
          )
        }
      >
        {loading ? (
          <View style={styles.loaderWrap}>
            <ActivityIndicator size="large" color={BRAND} />
            <Text style={styles.loaderText}>Loading job records...</Text>
          </View>
        ) : error ? (
          <View style={styles.errorBox}>
            <Ionicons name="alert-circle" size={18} color="#DC2626" />
            <Text style={styles.errorText}>{error}</Text>
            <TouchableOpacity
              style={styles.retryBtn}
              onPress={() => loadJobs(activeTab)}
            >
              <Text style={styles.retryBtnText}>Retry</Text>
            </TouchableOpacity>
          </View>
        ) : jobs.length === 0 ? (
          <View style={styles.emptyWrap}>
            <Ionicons
              name={
                activeTab === "COMPLETED"
                  ? "checkmark-done-circle-outline"
                  : activeTab === "UPCOMING"
                  ? "calendar-outline"
                  : "close-circle-outline"
              }
              size={48}
              color={MUTED}
            />
            <Text style={styles.emptyTitle}>
              {activeTab === "COMPLETED"
                ? "No completed jobs yet"
                : activeTab === "UPCOMING"
                ? "No upcoming assignments"
                : "No cancelled assignments"}
            </Text>
            <Text style={styles.emptySub}>
              {activeTab === "COMPLETED"
                ? "Your completed visits and their recorded earnings will appear here."
                : activeTab === "UPCOMING"
                ? "Accepted dispatch assignments scheduled for today or future will appear here."
                : "Reassigned or cancelled customer bookings will appear here for audit."}
            </Text>
          </View>
        ) : (
          jobs.map((job) => {
            const hasEarnings = Boolean(job.partnerEarnings);
            // Never substitute invented values for missing booking data.
            const window = formatTimeWindow(job.scheduledWindow);
            const schedule = job.scheduledDate
              ? `${formatBookingSchedule(job.scheduledDate)}${window ? ` · ${window}` : ""}`
              : "Schedule not available";
            const location = formatLocality(job.locality, job.city) ?? "Address not available";
            // Server flag (2735d99) for bookings missing schedule or address data.
            const dataIncomplete = Boolean(job.dataIncomplete);

            return (
              <View key={job.assignmentId || job.bookingId} style={styles.jobCard}>
                <View style={styles.cardTopRow}>
                  <View style={styles.idBadge}>
                    <Text style={styles.idBadgeText}>#{job.bookingId}</Text>
                  </View>
                  <View
                    style={[
                      styles.statusPill,
                      job.status === "COMPLETED"
                        ? styles.statusCompleted
                        : job.status === "ACCEPTED" || job.status === "ASSIGNED"
                        ? styles.statusUpcoming
                        : styles.statusCancelled,
                    ]}
                  >
                    <Text
                      style={[
                        styles.statusPillText,
                        job.status === "COMPLETED"
                          ? styles.statusCompletedText
                          : job.status === "ACCEPTED" || job.status === "ASSIGNED"
                          ? styles.statusUpcomingText
                          : styles.statusCancelledText,
                      ]}
                    >
                      {humanizeStatus(job.status)}
                    </Text>
                  </View>
                </View>

                <Text style={styles.serviceTitle}>{job.serviceName}</Text>
                {dataIncomplete ? (
                  <Text style={styles.earningsMissing} testID="job-data-incomplete">
                    Some booking details are missing for this visit.
                  </Text>
                ) : null}

                <View style={styles.metaRow}>
                  <Ionicons name="calendar-outline" size={14} color={MUTED} />
                  <Text style={styles.metaText}>{schedule}</Text>
                </View>

                <View style={styles.metaRow}>
                  <Ionicons name="location-outline" size={14} color={MUTED} />
                  <Text style={styles.metaText}>{location}</Text>
                </View>

                {hasEarnings ? (
                  <View style={styles.earningsSummaryRow}>
                    <View style={{ flex: 1, marginRight: 8 }}>
                      <Text style={styles.earningsSubLabel}>
                        Net payout · {humanizeStatus(job.partnerEarnings.status || "PENDING_PAYOUT")}
                      </Text>
                      <Text style={styles.earningsBreakdownText} testID="job-earnings-breakdown">
                        {earningsBreakdown(job.partnerEarnings)
                          .map((l) => `${l.label} ${l.paise < 0 ? "−" : "+"}${formatRupees(Math.abs(l.paise))}`)
                          .join(" • ")}
                      </Text>
                    </View>
                    <View style={styles.earningsBadge}>
                      <Text style={styles.earningsAmount}>{formatRupees(job.partnerEarnings.netEarningsPaise)}</Text>
                    </View>
                  </View>
                ) : job.status === "COMPLETED" ? (
                  <Text style={styles.earningsMissing} testID="job-earnings-missing">
                    No earnings record for this visit. Contact partner support if you expected a payout.
                  </Text>
                ) : null}

                {(job.status === "ACCEPTED" || job.status === "IN_PROGRESS" || job.status === "EN_ROUTE" || job.status === "ARRIVED") && (
                  <TouchableOpacity
                    style={styles.openWorkspaceBtn}
                    onPress={() => handleOpenJob(job)}
                  >
                    <Ionicons name="navigate-outline" size={16} color="#FFFFFF" />
                    <Text style={styles.openWorkspaceBtnText}>Open Job Workspace</Text>
                  </TouchableOpacity>
                )}
              </View>
            );
          })
        )}
      </ScrollView>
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
    borderBottomWidth: 1,
    borderBottomColor: LINE,
    backgroundColor: CARD,
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: SURFACE,
    borderWidth: 1,
    borderColor: LINE,
    alignItems: "center",
    justifyContent: "center",
  },
  headerTitle: {
    fontSize: 16,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  tabBar: {
    flexDirection: "row",
    backgroundColor: CARD,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: LINE,
    gap: 8,
  },
  tabItem: {
    flex: 1,
    paddingVertical: 8,
    alignItems: "center",
    borderRadius: 8,
    backgroundColor: SURFACE,
  },
  tabItemActive: {
    backgroundColor: BRAND_LIGHT,
  },
  tabText: {
    fontSize: 13,
    fontFamily: "Inter_600SemiBold",
    color: MUTED,
  },
  tabTextActive: {
    color: BRAND,
    fontFamily: "Inter_700Bold",
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 40,
  },
  loaderWrap: {
    paddingVertical: 60,
    alignItems: "center",
    gap: 12,
  },
  loaderText: {
    fontSize: 13,
    fontFamily: "Inter_500Medium",
    color: MUTED,
  },
  errorBox: {
    backgroundColor: "#FEF2F2",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#FECACA",
    padding: 16,
    alignItems: "center",
    gap: 8,
    marginVertical: 20,
  },
  errorText: {
    fontSize: 13,
    fontFamily: "Inter_500Medium",
    color: "#DC2626",
    textAlign: "center",
  },
  retryBtn: {
    backgroundColor: BRAND,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 8,
    marginTop: 4,
  },
  retryBtnText: {
    fontSize: 12,
    fontFamily: "Inter_700Bold",
    color: "#FFFFFF",
  },
  emptyWrap: {
    paddingVertical: 60,
    alignItems: "center",
    paddingHorizontal: 32,
    gap: 10,
  },
  emptyTitle: {
    fontSize: 16,
    fontFamily: "Inter_700Bold",
    color: INK,
    marginTop: 8,
  },
  emptySub: {
    fontSize: 12.5,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    textAlign: "center",
    lineHeight: 18,
  },
  jobCard: {
    backgroundColor: CARD,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: LINE,
    padding: 16,
    marginBottom: 12,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 4,
    elevation: 2,
  },
  cardTopRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 10,
  },
  idBadge: {
    backgroundColor: SURFACE,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: LINE,
  },
  idBadgeText: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: MUTED,
  },
  statusPill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  statusCompleted: {
    backgroundColor: "#ECFDF5",
  },
  statusUpcoming: {
    backgroundColor: "#EEF2FF",
  },
  statusCancelled: {
    backgroundColor: "#F1F5F9",
  },
  statusPillText: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
  },
  statusCompletedText: {
    color: "#059669",
  },
  statusUpcomingText: {
    color: "#4F46E5",
  },
  statusCancelledText: {
    color: "#64748B",
  },
  serviceTitle: {
    fontSize: 16,
    fontFamily: "Inter_700Bold",
    color: INK,
    marginBottom: 8,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginBottom: 4,
  },
  metaText: {
    fontSize: 12.5,
    fontFamily: "Inter_400Regular",
    color: MUTED,
  },
  earningsSummaryRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    backgroundColor: "#F0FDF4",
    borderWidth: 1,
    borderColor: "#BBF7D0",
    borderRadius: 10,
    padding: 10,
    marginTop: 10,
  },
  earningsSubLabel: {
    fontSize: 10.5,
    fontFamily: "Inter_700Bold",
    color: "#065F46",
    marginBottom: 2,
  },
  earningsMissing: {
    marginTop: 12,
    fontSize: 12,
    fontFamily: "Inter_500Medium",
    color: "#92400E",
    backgroundColor: "#FFFBEB",
    borderRadius: 8,
    padding: 10,
    overflow: "hidden",
  },
  earningsBreakdownText: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    color: "#047857",
  },
  earningsBadge: {
    backgroundColor: "#059669",
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
  },
  earningsAmount: {
    fontSize: 14,
    fontFamily: "Inter_800ExtraBold",
    color: "#FFFFFF",
  },
  openWorkspaceBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    backgroundColor: BRAND,
    paddingVertical: 10,
    borderRadius: 10,
    marginTop: 12,
  },
  openWorkspaceBtnText: {
    fontSize: 13,
    fontFamily: "Inter_700Bold",
    color: "#FFFFFF",
  },
});
