import React, { useState, useEffect } from "react";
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
import { partnerApi, ApiError, type PartnerEarningsData } from "@/lib/api";
import { usePartnerStore } from "@/store";
import { StatusCard } from "@/ui/StatusCard";
import { useRedirectWhen } from "@/lib/partner-redirect";
import { formatBookingSchedule, humanizeStatus } from "@/lib/booking-status";
import { earningsBreakdown, formatRupees } from "@/lib/partner-earnings";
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

/** Each visit's real payout state from the server (CDE-001). */
const JOB_PAYOUT_LABEL: Record<string, string> = {
  PENDING_PAYOUT: "Awaiting payout",
  IN_PAYOUT: "In payout",
  PAID: "Paid",
  PAYOUT_FAILED: "Payout failed",
  NOT_PAYABLE: "Not payable",
};

export default function PartnerEarningsScreen() {
  const router = useRouter();
  const { partnerToken, clearPartnerSession, partner } = usePartnerStore();
  const isDemo = Boolean(partner?.isDemoAccount);
  // Partner calls carry this token explicitly; a missing or blank token fails closed
  // (see the dashboard for why null is not cleared).
  const sessionToken = partnerToken?.trim() || null;
  useRedirectWhen(!sessionToken, "/partner/login");

  const [earningsData, setEarningsData] = useState<PartnerEarningsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchEarnings();
  }, [sessionToken]);

  const fetchEarnings = async () => {
    if (!sessionToken) {
      // No request without the partner's own token; useRedirectWhen goes to login.
      if (partnerToken != null) clearPartnerSession();
      setLoading(false);
      setRefreshing(false);
      return;
    }
    try {
      setError(null);
      const res = await partnerApi.getEarnings(sessionToken);
      if (res.data) {
        setEarningsData(res.data);
      }
    } catch (err: any) {
      if (err instanceof ApiError && err.status === 401) {
        clearPartnerSession();
        router.replace("/partner/login" as any);
        return;
      }
      setError(err?.message || "Failed to load earnings summary.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  const handleRefresh = () => {
    setRefreshing(true);
    triggerHaptic("light");
    fetchEarnings();
  };

  // Paise-accurate amounts so the per-visit lines add up to the totals shown.
  const totalLabel = formatRupees(earningsData?.totalEarningsPaise || 0);
  const pendingPayoutLabel = formatRupees(earningsData?.pendingPayoutPaise || 0);
  const incentivesLabel = formatRupees(earningsData?.incentivesTotalPaise || 0);
  const deductionsLabel = formatRupees(earningsData?.deductionsTotalPaise || 0);
  // Totals added to /v1/partner/earnings in 2735d99; absent on older servers.
  const baseTotalPaise = (earningsData as any)?.baseTotalPaise as number | undefined;
  const extensionsTotalPaise = (earningsData as any)?.extensionsTotalPaise as number | undefined;

  return (
    <SafeAreaView style={styles.safeArea}>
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
        {/* Header Bar */}
        <View style={styles.navBar}>
          <TouchableOpacity
            style={styles.backBtn}
            onPress={() => router.back()}
          >
            <Ionicons name="arrow-back" size={20} color={INK} />
          </TouchableOpacity>
          <Text style={styles.navTitle}>Earnings & Settlements</Text>
          <View style={{ width: 38 }} />
        </View>

        {isDemo ? (
          <StatusCard
            tone="warning"
            title="Demo account"
            message="These earnings are simulated for demonstration. No money is paid out."
            testID="demo-earnings-notice"
          />
        ) : null}

        {loading ? (
          <View style={styles.loaderWrap}>
            <ActivityIndicator size="large" color={BRAND} />
            <Text style={styles.loaderText}>Calculating specialist payouts...</Text>
          </View>
        ) : error ? (
          <View style={styles.errorBox}>
            <Ionicons name="alert-circle" size={18} color="#DC2626" />
            <Text style={styles.errorText}>{error}</Text>
            <TouchableOpacity style={styles.retryBtn} onPress={fetchEarnings}>
              <Text style={styles.retryBtnText}>Retry</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <>
            {/* Net Payout Hero Card */}
            <View style={styles.heroCard}>
              <Text style={styles.heroSub}>TOTAL NET EARNINGS</Text>
              <Text style={styles.heroAmount}>{totalLabel}</Text>
              <View style={styles.payoutBadge}>
                <Ionicons name="time-outline" size={14} color="#059669" />
                <Text style={styles.payoutBadgeText}>
                  Pending Settlement: {pendingPayoutLabel}
                </Text>
              </View>
            </View>

            {/* Split & Deductions Breakdown Card */}
            <Text style={styles.sectionHeader}>PAYOUT FORMULA & DEDUCTIONS</Text>
            <View style={styles.breakdownCard}>
              <View style={styles.breakdownRow}>
                <View style={styles.rowLabelGroup}>
                  <Text style={styles.rowLabel}>Base Specialist Split</Text>
                  <Text style={styles.rowSub}>80% of customer subtotal</Text>
                </View>
                <Text style={styles.rowValueHighlight}>80%</Text>
              </View>

              {typeof baseTotalPaise === "number" ? (
                <>
                  <View style={styles.divider} />
                  <View style={styles.breakdownRow} testID="earnings-base-total">
                    <View style={styles.rowLabelGroup}>
                      <Text style={styles.rowLabel}>Base Fares</Text>
                      <Text style={styles.rowSub}>Your share of booked visits</Text>
                    </View>
                    <Text style={styles.rowValue}>+{formatRupees(baseTotalPaise)}</Text>
                  </View>
                </>
              ) : null}

              {typeof extensionsTotalPaise === "number" ? (
                <>
                  <View style={styles.divider} />
                  <View style={styles.breakdownRow} testID="earnings-extensions-total">
                    <View style={styles.rowLabelGroup}>
                      <Text style={styles.rowLabel}>Duration Extensions</Text>
                      <Text style={styles.rowSub}>Extra time approved by customers</Text>
                    </View>
                    <Text style={styles.rowValue}>+{formatRupees(extensionsTotalPaise)}</Text>
                  </View>
                </>
              ) : null}

              <View style={styles.divider} />

              <View style={styles.breakdownRow}>
                <View style={styles.rowLabelGroup}>
                  <Text style={styles.rowLabel}>High-value visit bonus</Text>
                  <Text style={styles.rowSub}>₹50 added to each visit of ₹300 or more</Text>
                </View>
                <Text style={[styles.rowValue, { color: "#059669" }]}>
                  +{incentivesLabel}
                </Text>
              </View>

              <View style={styles.divider} />

              <View style={styles.breakdownRow}>
                <View style={styles.rowLabelGroup}>
                  <Text style={styles.rowLabel}>Statutory TDS Withholding</Text>
                  <Text style={styles.rowSub}>Section 194-O e-commerce compliance (1%)</Text>
                </View>
                <Text style={[styles.rowValue, { color: "#DC2626" }]}>
                  −{deductionsLabel}
                </Text>
              </View>

              <View style={styles.divider} />

              <View style={styles.breakdownRow}>
                <View style={styles.rowLabelGroup}>
                  <Text style={styles.rowLabel}>Completed Visits</Text>
                  <Text style={styles.rowSub}>Verified completed service visits</Text>
                </View>
                <Text style={styles.rowValue}>
                  {earningsData?.completedJobsCount || 0}
                </Text>
              </View>
              {(earningsData?.excludedJobsCount ?? 0) > 0 ? (
                <>
                  <View style={styles.divider} />
                  <View style={styles.breakdownRow} testID="earnings-excluded">
                    <View style={styles.rowLabelGroup}>
                      <Text style={styles.rowLabel}>Not paid out</Text>
                      <Text style={styles.rowSub}>
                        {earningsData?.excludedJobsCount} test, waived or refunded visit(s). Not counted in your earnings.
                      </Text>
                    </View>
                    <Text style={styles.rowValue}>{formatRupees(earningsData?.excludedEarningsPaise || 0)}</Text>
                  </View>
                </>
              ) : null}
            </View>

            {/* Weekly Settlement Breakdown */}
            {earningsData?.weeklyBreakdown && earningsData.weeklyBreakdown.length > 0 && (
              <>
                <Text style={styles.sectionHeader}>WEEKLY SETTLEMENTS</Text>
                <View style={styles.card}>
                  {earningsData.weeklyBreakdown.map((item, idx) => (
                    <View key={item.weekLabel}>
                      <View style={styles.weeklyRow}>
                        <View>
                          <Text style={styles.weekLabelText}>
                            Week of {formatBookingSchedule(item.weekLabel)}
                          </Text>
                          <Text style={styles.weekJobsText}>
                            {item.jobsCount} job{item.jobsCount > 1 ? "s" : ""} completed
                          </Text>
                        </View>
                        <Text style={styles.weekAmountText}>
                          {formatRupees(item.earningsPaise)}
                        </Text>
                      </View>
                      {idx < earningsData.weeklyBreakdown.length - 1 && (
                        <View style={styles.divider} />
                      )}
                    </View>
                  ))}
                </View>
              </>
            )}

            {/* Recent Completed Jobs */}
            <Text style={styles.sectionHeader}>RECENT COMPLETED VISITS</Text>
            {earningsData?.recentJobs && earningsData.recentJobs.length > 0 ? (
              <View style={styles.card}>
                {earningsData.recentJobs.map((job, idx) => (
                  <View key={job.bookingId}>
                    <View style={styles.jobRow}>
                      <View style={styles.jobInfo}>
                        <Text style={styles.jobServiceName}>{job.serviceName}</Text>
                        <Text style={styles.jobMetaText}>
                          {job.scheduledDate ? formatBookingSchedule(job.scheduledDate) : "Date not available"} • {job.bookingId}
                        </Text>
                        <Text style={styles.jobMetaText} testID="earnings-job-breakdown">
                          {earningsBreakdown(job)
                            .map((l) => `${l.label} ${l.paise < 0 ? "−" : "+"}${formatRupees(Math.abs(l.paise))}`)
                            .join(" • ")}
                        </Text>
                      </View>
                      <View style={styles.jobEarningWrap}>
                        <Text style={styles.jobEarningAmount}>
                          +{formatRupees(job.netEarningsPaise)}
                        </Text>
                        <Text style={styles.jobStatusPill}>{JOB_PAYOUT_LABEL[job.status] ?? humanizeStatus(job.status)}</Text>
                      </View>
                    </View>
                    {idx < earningsData.recentJobs.length - 1 && (
                      <View style={styles.divider} />
                    )}
                  </View>
                ))}
              </View>
            ) : (
              <View style={styles.emptyCard}>
                <Ionicons name="document-text-outline" size={32} color={MUTED} />
                <Text style={styles.emptyTitle}>No completed jobs yet</Text>
                <Text style={styles.emptySub}>
                  Completed service visits and their recorded earnings will appear here.
                </Text>
              </View>
            )}

            {/* Settlement Info Notice */}
            <View style={styles.settlementNotice}>
              <Ionicons name="information-circle" size={18} color="#047857" />
              <Text style={styles.settlementNoticeText}>
                These amounts are what ZoAssist has recorded for your completed visits. Payout
                dates and the transfer to your registered bank account are confirmed by ZoAssist
                operations.
              </Text>
            </View>
          </>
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
  scrollContent: {
    paddingHorizontal: 16,
    paddingBottom: 36,
  },
  navBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 12,
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: CARD,
    borderWidth: 1,
    borderColor: LINE,
    alignItems: "center",
    justifyContent: "center",
  },
  navTitle: {
    fontSize: 16,
    fontFamily: "Inter_700Bold",
    color: INK,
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
  heroCard: {
    backgroundColor: BRAND_DARK,
    borderRadius: 18,
    padding: 20,
    alignItems: "center",
    marginVertical: 10,
    shadowColor: BRAND_DARK,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.25,
    shadowRadius: 10,
    elevation: 4,
  },
  heroSub: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: "#99F6E4",
    letterSpacing: 1.2,
    marginBottom: 4,
  },
  heroAmount: {
    fontSize: 34,
    fontFamily: "Inter_800ExtraBold",
    color: "#FFFFFF",
    marginBottom: 10,
  },
  payoutBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "rgba(255, 255, 255, 0.12)",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 12,
  },
  payoutBadgeText: {
    fontSize: 12,
    fontFamily: "Inter_600SemiBold",
    color: "#E6F4F1",
  },
  sectionHeader: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: MUTED,
    letterSpacing: 1.2,
    marginTop: 18,
    marginBottom: 8,
  },
  breakdownCard: {
    backgroundColor: CARD,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: LINE,
    padding: 16,
  },
  card: {
    backgroundColor: CARD,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: LINE,
    padding: 16,
  },
  breakdownRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  rowLabelGroup: {
    flex: 1,
  },
  rowLabel: {
    fontSize: 13.5,
    fontFamily: "Inter_600SemiBold",
    color: INK,
  },
  rowSub: {
    fontSize: 11.5,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    marginTop: 2,
  },
  rowValue: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  rowValueHighlight: {
    fontSize: 15,
    fontFamily: "Inter_800ExtraBold",
    color: BRAND,
  },
  divider: {
    height: 1,
    backgroundColor: LINE,
    marginVertical: 12,
  },
  weeklyRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  weekLabelText: {
    fontSize: 13,
    fontFamily: "Inter_600SemiBold",
    color: INK,
  },
  weekJobsText: {
    fontSize: 11.5,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    marginTop: 2,
  },
  weekAmountText: {
    fontSize: 15,
    fontFamily: "Inter_700Bold",
    color: "#059669",
  },
  jobRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  jobInfo: {
    flex: 1,
    marginRight: 12,
  },
  jobServiceName: {
    fontSize: 13.5,
    fontFamily: "Inter_600SemiBold",
    color: INK,
  },
  jobMetaText: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    marginTop: 2,
  },
  jobEarningWrap: {
    alignItems: "flex-end",
  },
  jobEarningAmount: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    color: "#059669",
  },
  jobStatusPill: {
    fontSize: 9.5,
    fontFamily: "Inter_700Bold",
    color: MUTED,
    backgroundColor: SURFACE,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    marginTop: 3,
  },
  emptyCard: {
    backgroundColor: CARD,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: LINE,
    padding: 32,
    alignItems: "center",
    gap: 8,
  },
  emptyTitle: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  emptySub: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    textAlign: "center",
    lineHeight: 16,
  },
  settlementNotice: {
    flexDirection: "row",
    backgroundColor: "#ECFDF5",
    borderWidth: 1,
    borderColor: "#A7F3D0",
    borderRadius: 12,
    padding: 14,
    gap: 10,
    marginTop: 18,
    alignItems: "flex-start",
  },
  settlementNoticeText: {
    flex: 1,
    fontSize: 11.5,
    fontFamily: "Inter_400Regular",
    color: "#065F46",
    lineHeight: 16,
  },
});
