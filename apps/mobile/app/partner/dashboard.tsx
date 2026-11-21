import React, { useRef, useState, useEffect, useCallback } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  Switch,
  ActivityIndicator,
  RefreshControl,
  Platform,
  AppState,
} from "react-native";
import { useRouter } from "expo-router";
import { openCustomerApp } from "@/lib/app-role";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { partnerApi, ApiError } from "@/lib/api";
import { usePartnerStore } from "@/store";
import { useRedirectWhen } from "@/lib/partner-redirect";
import { offerGoneMessage } from "@/lib/partner-job";
import { formatRating } from "@/lib/partner-profile";
import { useIsScreenFocused } from "@/lib/partner-focus";
import { formatLocality, formatRupees, formatTimeWindow, humanizeSlug } from "@/lib/partner-earnings";
import { PartnerAcceptanceModal } from "@/ui/PartnerAcceptanceModal";
import { useOfferCountdown } from "@/lib/offer-countdown";
import { humanizeStatus } from "@/lib/booking-status";
import { nextJobAction } from "@/lib/partner-next-action";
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

function isUnauthorized(err: unknown): boolean {
  return err instanceof ApiError && err.status === 401;
}

/**
 * The rating chip shows only a rating the server says is established
 * (`performance.hasEstablishedRating`, a finite `rating`). It never falls back to
 * the login-time store value or a default, and never derives one. A partner with
 * no reviews is shown as a new specialist. Before the first sync it shows a dash.
 */
function describeDashboardRating(dashboardData: any): {
  value: string;
  label: string;
  isNew: boolean;
  accessibilityLabel: string;
} {
  const performance = dashboardData?.performance;
  if (!performance) {
    return { value: "—", label: "Rating", isNew: false, accessibilityLabel: "Rating loading" };
  }
  const rating = performance.rating;
  const reviewCount = performance.reviewCount;
  const established =
    performance.hasEstablishedRating !== false &&
    typeof rating === "number" &&
    Number.isFinite(rating) &&
    rating > 0 &&
    !(typeof reviewCount === "number" && reviewCount <= 0);
  if (!established) {
    return {
      value: "New Specialist",
      label: "No ratings yet",
      isNew: true,
      accessibilityLabel: "New Specialist, no customer ratings yet",
    };
  }
  const formatted = formatRating(rating, reviewCount);
  return {
    value: formatted.value,
    label: formatted.label,
    isNew: false,
    accessibilityLabel: `Rating ${formatted.value}${typeof reviewCount === "number" ? ` from ${reviewCount} reviews` : ""}`,
  };
}

export default function PartnerDashboardScreen() {
  const router = useRouter();
  const {
    partnerToken,
    partner,
    isOnline,
    pendingOffer,
    activeJob,
    todayEarningsPaise,
    todayCompletedCount,
    setOnlineStatus,
    setPendingOffer,
    setActiveJob,
    setTodayStats,
    clearPartnerSession,
  } = usePartnerStore();

  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isTogglingShift, setIsTogglingShift] = useState(false);
  const [shiftError, setShiftError] = useState<string | null>(null);
  const [isOfferModalOpen, setIsOfferModalOpen] = useState(false);
  const [dashboardData, setDashboardData] = useState<any>(null);
  // Set when a dashboard sync fails for any reason other than an expired session,
  // so an on-duty partner knows offers may be delayed instead of seeing stale data.
  const [connectionIssue, setConnectionIssue] = useState(false);
  // Why an offer disappeared (expired, taken, withdrawn); the server decides.
  const [offerNotice, setOfferNotice] = useState<string | null>(null);
  const offerSecondsLeft = useOfferCountdown(pendingOffer, { active: Boolean(pendingOffer) });

  // Every partner call carries this token explicitly. Without one, api.ts falls back
  // to other stored credentials (a customer session on the same device), so a
  // missing or blank token fails closed: no request, session cleared, partner login.
  const sessionToken = partnerToken?.trim() || null;

  // If no partner session, redirect to partner login (once navigation is ready)
  useRedirectWhen(!sessionToken, "/partner/login");

  // Returns the partner token, or null so the caller makes no request; the redirect
  // above then runs. A blank stored token is a broken session and is cleared. A null
  // token is not cleared: there is nothing to clear, and clearing before the
  // persisted store rehydrates on a cold start could overwrite a valid session.
  const requirePartnerToken = useCallback((): string | null => {
    if (sessionToken) return sessionToken;
    if (partnerToken != null) clearPartnerSession();
    return null;
  }, [sessionToken, partnerToken, clearPartnerSession]);

  // The server rejected the partner session: clear it and go to partner login.
  const endExpiredSession = useCallback(() => {
    clearPartnerSession();
    router.replace("/partner/login" as any);
  }, [clearPartnerSession, router]);

  // Sync dashboard from backend
  const fetchDashboard = useCallback(async () => {
    const token = requirePartnerToken();
    if (!token) return;
    try {
      const res = await partnerApi.getDashboard(token);
      setConnectionIssue(false);
      if (res.data) {
        setDashboardData(res.data);
        if (res.data.partner) {
          setOnlineStatus(res.data.partner.isOnline);
        }
        if (res.data.todayStats) {
          const stats = res.data.todayStats;
          const earnings = Number(stats.earningsPaise ?? stats.earnedTodayPaise ?? 0);
          const count = Number(stats.completedCount ?? stats.completedJobsCount ?? 0);
          setTodayStats({ earnedTodayPaise: earnings, completedJobsCount: count });
        }
        setPendingOffer(res.data.pendingOffer);
        if (res.data.pendingOffer) setOfferNotice(null); // a new offer supersedes the old notice
        if (res.data.pendingOffer && !isOfferModalOpen) {
          setIsOfferModalOpen(true);
        }

        if (res.data.activeJob) {
          setActiveJob({
            assignmentId: res.data.activeJob.assignmentId,
            bookingId: res.data.activeJob.bookingId,
            status: res.data.activeJob.status,
            scheduledDate: res.data.activeJob.scheduledDate,
            scheduledWindow: res.data.activeJob.scheduledWindow,
            locality: res.data.activeJob.locality,
            city: res.data.activeJob.city,
            booking: res.data.activeJob.booking,
          });
        } else {
          setActiveJob(null);
        }
      }
    } catch (err: any) {
      if (isUnauthorized(err)) {
        endExpiredSession();
        return;
      }
      setConnectionIssue(true);
    }
  }, [requirePartnerToken, setOnlineStatus, setTodayStats, setPendingOffer, setActiveJob, isOfferModalOpen, endExpiredSession]);

  // Initial load
  useEffect(() => {
    fetchDashboard();
  }, [fetchDashboard]);

  // Poll every 5s while on duty and this screen is visible. The dashboard stays
  // mounted under the active-job, history and earnings screens; polling there
  // doubled API traffic during a visit. Refresh at once when it is visible again.
  const isFocused = useIsScreenFocused();
  useEffect(() => {
    if (!sessionToken || !isOnline || !isFocused) return;

    const interval = setInterval(() => {
      fetchDashboard();
    }, 5000);

    return () => clearInterval(interval);
  }, [sessionToken, isOnline, isFocused, fetchDashboard]);

  const wasFocusedRef = useRef(isFocused);
  useEffect(() => {
    if (isFocused && !wasFocusedRef.current && sessionToken) void fetchDashboard();
    wasFocusedRef.current = isFocused;
  }, [isFocused, sessionToken, fetchDashboard]);

  // Refresh as soon as the app returns to the foreground; polling timers do not
  // run in the background, so the dashboard may be stale on resume.
  useEffect(() => {
    if (!sessionToken) return;
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") void fetchDashboard();
    });
    return () => sub.remove();
  }, [sessionToken, fetchDashboard]);

  // Manual pull-to-refresh
  const handleRefresh = async () => {
    setIsRefreshing(true);
    triggerHaptic("light");
    await fetchDashboard();
    setIsRefreshing(false);
  };

  // Duty shift toggle
  const handleToggleShift = async (nextOnline: boolean) => {
    if (isTogglingShift) return;
    if (!nextOnline && activeJob && activeJob.status !== "COMPLETED") {
      setShiftError("Cannot go offline while you have an active job assignment.");
      triggerHaptic("medium");
      return;
    }

    const token = requirePartnerToken();
    if (!token) return;

    setShiftError(null);
    setIsTogglingShift(true);
    triggerHaptic("medium");

    try {
      const res = await partnerApi.setAvailability(nextOnline, token);
      if (res.data) {
        setOnlineStatus(res.data.isOnline);
      } else {
        setOnlineStatus(nextOnline);
      }
    } catch (err: any) {
      if (isUnauthorized(err)) {
        endExpiredSession();
        return;
      }
      setShiftError(err?.message || "Failed to update shift availability.");
    } finally {
      setIsTogglingShift(false);
    }
  };

  // Accept dispatch offer
  const handleAcceptOffer = async (bookingId: string) => {
    const token = requirePartnerToken();
    if (!token) {
      setIsOfferModalOpen(false);
      return;
    }
    try {
      const res = await partnerApi.acceptJob(bookingId, token);
      setIsOfferModalOpen(false);
      setPendingOffer(null);
      triggerHaptic("success");

      // Set active job and navigate to execution
      setActiveJob({
        assignmentId: res.data.assignmentId,
        bookingId: res.data.bookingId,
        status: "ACCEPTED",
        scheduledDate: pendingOffer?.scheduledDate || new Date().toISOString().split("T")[0]!,
        scheduledWindow: pendingOffer?.scheduledWindow || "Now",
        locality: pendingOffer?.address.locality,
        city: pendingOffer?.address.city,
      });

      router.push("/partner/active-job" as any);
    } catch (err: any) {
      if (isUnauthorized(err)) {
        setIsOfferModalOpen(false);
        endExpiredSession();
        return;
      }
      const gone = err instanceof ApiError ? offerGoneMessage(err.status, "accept", err.code) : null;
      if (gone) {
        closeGoneOffer(gone);
        return;
      }
      throw err; // shown in the offer modal
    }
  };

  // The offer no longer exists on the server: close it, say why, and re-sync so a
  // job this partner already accepted (or a newer offer) shows up.
  const closeGoneOffer = (message: string) => {
    setIsOfferModalOpen(false);
    setPendingOffer(null);
    setOfferNotice(message);
    triggerHaptic("medium");
    void fetchDashboard();
  };

  // Reject dispatch offer
  const handleRejectOffer = async (bookingId: string) => {
    const token = requirePartnerToken();
    if (!token) {
      setIsOfferModalOpen(false);
      return;
    }
    try {
      await partnerApi.rejectJob(bookingId, "Partner declined via mobile UI", token);
      setIsOfferModalOpen(false);
      setPendingOffer(null);
      triggerHaptic("light");
    } catch (err: any) {
      if (isUnauthorized(err)) {
        setIsOfferModalOpen(false);
        endExpiredSession();
        return;
      }
      const gone = err instanceof ApiError ? offerGoneMessage(err.status, "reject") : null;
      if (gone) {
        closeGoneOffer(gone);
        return;
      }
      throw err; // shown in the offer modal
    }
  };

  // Offer countdown reached zero: close it and re-sync (the server decides expiry).
  const handleOfferExpired = () => {
    closeGoneOffer("That offer expired. New offers will appear here while you're on duty.");
  };

  // Same paise-accurate format as the earnings screen, so the two never disagree.
  const todayEarningsLabel = formatRupees(Number(todayEarningsPaise || 0));
  const weeklyEarningsLabel = formatRupees(Number(dashboardData?.weeklyStats?.earningsPaise || 0));
  const verificationStatus = partner?.verificationStatus || dashboardData?.partner?.verificationStatus || "APPROVED";
  const isApproved = verificationStatus === "APPROVED";
  // Synthetic local-development account (seed/seed-demo-worker.ts): labelled everywhere.
  const isDemo = Boolean(partner?.isDemoAccount || (dashboardData as any)?.partner?.isDemoAccount);
  const shiftDurationMinutes = dashboardData?.shift?.shiftDurationMinutes ?? 0;
  const nextScheduled = dashboardData?.nextScheduledAssignment;
  const alerts = dashboardData?.alerts || [];
  const ratingView = describeDashboardRating(dashboardData);

  return (
    <SafeAreaView style={styles.safeArea}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={styles.scrollContent}
        refreshControl={
          Platform.OS === "web" ? undefined : (
            <RefreshControl
              refreshing={isRefreshing}
              onRefresh={handleRefresh}
              tintColor={BRAND}
            />
          )
        }
      >
        {/* Top Header Card */}
        <View style={styles.headerCard}>
          <View style={styles.headerTopRow}>
            <TouchableOpacity
              style={styles.partnerInfo}
              onPress={() => router.push("/partner/profile" as any)}
              activeOpacity={0.8}
            >
              <Text style={styles.partnerName}>
                {partner?.fullName || "Service Specialist"}
              </Text>
              <View style={styles.badgeRow}>
                <View style={styles.categoryBadge}>
                  <Text style={styles.categoryBadgeText}>
                    {humanizeSlug(partner?.primaryService) || "Home Specialist"}
                  </Text>
                </View>
                <View
                  style={[
                    styles.verifiedBadge,
                    verificationStatus === "APPROVED"
                      ? styles.verifiedBadgeApproved
                      : verificationStatus === "UNDER_REVIEW" || verificationStatus === "SUBMITTED"
                      ? styles.verifiedBadgeReview
                      : verificationStatus === "DRAFT"
                      ? styles.verifiedBadgeDraft
                      : styles.verifiedBadgeAlert,
                  ]}
                >
                  <Ionicons
                    name={
                      verificationStatus === "APPROVED"
                        ? "checkmark-circle"
                        : verificationStatus === "UNDER_REVIEW" || verificationStatus === "SUBMITTED"
                        ? "time"
                        : "alert-circle"
                    }
                    size={12}
                    color={
                      verificationStatus === "APPROVED"
                        ? "#059669"
                        : verificationStatus === "UNDER_REVIEW" || verificationStatus === "SUBMITTED"
                        ? "#D97706"
                        : "#DC2626"
                    }
                  />
                  <Text
                    style={[
                      styles.verifiedBadgeText,
                      {
                        color:
                          verificationStatus === "APPROVED"
                            ? "#059669"
                            : verificationStatus === "UNDER_REVIEW" || verificationStatus === "SUBMITTED"
                            ? "#D97706"
                            : "#DC2626",
                      },
                    ]}
                  >
                    {verificationStatus === "APPROVED"
                      ? "VERIFIED"
                      : verificationStatus.replace(/_/g, " ")}
                  </Text>
                </View>
                {isDemo ? (
                  <View style={styles.demoBadge} accessibilityLabel="Demo account">
                    <Text style={styles.demoBadgeText}>DEMO</Text>
                  </View>
                ) : null}
              </View>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.exitBtn}
              onPress={() => openCustomerApp(router)}
              accessibilityLabel="Exit to Customer Marketplace"
            >
              <Ionicons name="exit-outline" size={18} color={MUTED} />
              <Text style={styles.exitBtnText}>Exit</Text>
            </TouchableOpacity>
          </View>

          {/* Duty Shift Toggle Card */}
          <View
            style={[
              styles.shiftToggleCard,
              isOnline ? styles.shiftOnline : styles.shiftOffline,
            ]}
          >
            <View style={styles.shiftInfo}>
              <View style={styles.shiftStatusDotRow}>
                <View
                  style={[
                    styles.statusDot,
                    { backgroundColor: isOnline ? "#10B981" : "#94A3B8" },
                  ]}
                />
                <Text
                  style={[
                    styles.shiftStatusText,
                    { color: isOnline ? "#065F46" : "#475569" },
                  ]}
                >
                  {isOnline
                    ? `ON DUTY · ${shiftDurationMinutes > 0 ? `${shiftDurationMinutes}m active` : "Shift Active"}`
                    : "OFF DUTY (RESTING)"}
                </Text>
              </View>
              <Text style={styles.shiftSubtext}>
                {isOnline
                  ? "You'll get new job offers near you."
                  : isApproved
                  ? "Go online when you're ready for new jobs."
                  : "Finish your documents and bank details to start taking jobs."}
              </Text>
            </View>

            {isTogglingShift ? (
              <ActivityIndicator color={BRAND} size="small" />
            ) : (
              <Switch
                accessibilityLabel={
                  isOnline
                    ? "On duty. Turn off to stop receiving offers"
                    : "Off duty. Turn on to receive offers"
                }
                value={isOnline}
                onValueChange={handleToggleShift}
                disabled={!isApproved && !isOnline}
                trackColor={{ false: "#CBD5E1", true: "#6EE7B7" }}
                thumbColor={isOnline ? BRAND : "#FFFFFF"}
              />
            )}
          </View>

          {/* Alerts from operations */}
          {!isApproved && alerts.length === 0 && (
            <TouchableOpacity
              style={[
                styles.alertNoticeCard,
                verificationStatus === "SUBMITTED" || verificationStatus === "UNDER_REVIEW"
                  ? styles.alertInfo
                  : styles.alertWarning,
              ]}
              onPress={() => router.push("/partner/documents" as any)}
              activeOpacity={0.8}
              accessibilityRole="button"
              testID="partner-kyc-banner"
            >
              <Ionicons
                name={
                  verificationStatus === "SUBMITTED" || verificationStatus === "UNDER_REVIEW"
                    ? "time-outline"
                    : "alert-circle-outline"
                }
                size={18}
                color={
                  verificationStatus === "SUBMITTED" || verificationStatus === "UNDER_REVIEW"
                    ? BRAND
                    : "#D97706"
                }
              />
              <View style={{ flex: 1 }}>
                <Text style={styles.alertNoticeTitle}>
                  {verificationStatus === "SUBMITTED" || verificationStatus === "UNDER_REVIEW"
                    ? "KYC Review In Progress"
                    : "Identity Verification Required"}
                </Text>
                <Text style={styles.alertNoticeMessage}>
                  {verificationStatus === "SUBMITTED" || verificationStatus === "UNDER_REVIEW"
                    ? "ZoAssist operations is reviewing your documents. Dispatch will activate upon approval."
                    : "Submit government ID proofs to unlock customer dispatch shifts."}
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={16} color={MUTED} />
            </TouchableOpacity>
          )}

          {alerts.map((alert: any) => (
            <TouchableOpacity
              key={alert.code}
              style={[
                styles.alertNoticeCard,
                alert.type === "WARNING"
                  ? styles.alertWarning
                  : alert.type === "ERROR"
                  ? styles.alertError
                  : styles.alertInfo,
              ]}
              onPress={() => {
                if (alert.action) router.push(alert.action as any);
              }}
              activeOpacity={0.8}
            >
              <Ionicons
                name={
                  alert.type === "ERROR"
                    ? "alert-circle"
                    : alert.type === "WARNING"
                    ? "warning-outline"
                    : "information-circle-outline"
                }
                size={18}
                color={
                  alert.type === "ERROR"
                    ? "#DC2626"
                    : alert.type === "WARNING"
                    ? "#D97706"
                    : BRAND
                }
              />
              <View style={{ flex: 1 }}>
                <Text style={styles.alertNoticeTitle}>{alert.title}</Text>
                <Text style={styles.alertNoticeMessage}>{alert.message}</Text>
              </View>
              <Ionicons name="chevron-forward" size={16} color={MUTED} />
            </TouchableOpacity>
          ))}

          {offerNotice ? (
            <View style={styles.connectionBox} accessibilityRole="alert" testID="partner-offer-notice">
              <Ionicons name="time-outline" size={16} color="#92400E" />
              <Text style={styles.connectionText}>{offerNotice}</Text>
              <TouchableOpacity
                onPress={() => setOfferNotice(null)}
                accessibilityRole="button"
                accessibilityLabel="Dismiss offer notice"
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <Ionicons name="close" size={16} color="#92400E" />
              </TouchableOpacity>
            </View>
          ) : null}

          {connectionIssue && (
            <View style={styles.connectionBox} accessibilityRole="alert" testID="partner-connection-issue">
              <Ionicons name="cloud-offline-outline" size={16} color="#92400E" />
              <Text style={styles.connectionText}>
                {isOnline
                  ? "Can't reach ZoAssist right now. New offers may be delayed. Retrying automatically."
                  : "Can't reach ZoAssist right now. Pull down to retry."}
              </Text>
              <TouchableOpacity
                onPress={() => void fetchDashboard()}
                accessibilityRole="button"
                accessibilityLabel="Retry connection"
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <Text style={styles.connectionRetry}>Retry</Text>
              </TouchableOpacity>
            </View>
          )}

          {shiftError && (
            <View style={styles.errorBox}>
              <Ionicons name="alert-circle" size={14} color="#DC2626" />
              <Text style={styles.errorText}>{shiftError}</Text>
            </View>
          )}
        </View>

        {/* Pending Offer Alert Banner */}
        {pendingOffer && (
          <TouchableOpacity
            style={styles.pendingOfferCard}
            onPress={() => setIsOfferModalOpen(true)}
            activeOpacity={0.8}
            accessibilityRole="button"
            accessibilityLabel={`New job offer, ${pendingOffer.serviceName} in ${pendingOffer.address.locality}, ${offerSecondsLeft} seconds left. Open to accept or decline`}
          >
            <View style={styles.offerIconWrap}>
              <Ionicons name="alarm" size={24} color="#B45309" />
            </View>
            <View style={styles.offerInfoWrap}>
              <View style={styles.offerHeaderRow}>
                <Text style={styles.offerTitle}>New Job Offer Available!</Text>
                <Text style={[styles.offerTimerPill, offerSecondsLeft <= 10 && styles.offerTimerUrgent]}>
                  {offerSecondsLeft}s left
                </Text>
              </View>
              <Text style={styles.offerSubtitle}>
                {pendingOffer.serviceName} • {pendingOffer.address.locality}
              </Text>
              <Text style={styles.offerEarnings}>
                {formatRupees(pendingOffer.estimatedEarningsPaise)} Net Payout
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={18} color="#B45309" />
          </TouchableOpacity>
        )}

        {/* Active Job Card: leads with the worker's single next step */}
        {activeJob && (() => {
          const next = nextJobAction(activeJob.status);
          const where = formatLocality(activeJob.locality, activeJob.city) ?? "Address not available";
          const when = formatTimeWindow(activeJob.scheduledWindow);
          return (
            <View style={styles.activeJobContainer} testID="active-job-card">
              <View style={styles.activeJobHeaderRow}>
                <View style={styles.activeJobStatusPill}>
                  <View style={styles.pulseDot} />
                  <Text style={styles.activeJobStatusText}>{humanizeStatus(activeJob.status)}</Text>
                </View>
                <Text style={styles.activeJobIdText}>#{activeJob.bookingId}</Text>
              </View>

              <Text style={styles.activeJobNext} accessibilityRole="header">Next: {next.label.toLowerCase()}</Text>
              <Text style={styles.activeJobHint}>{next.hint}</Text>
              <Text style={styles.activeJobLocality}>
                {where}
                {when ? ` · ${when}` : ""}
              </Text>

              <TouchableOpacity
                style={styles.continueJobBtn}
                onPress={() => router.push("/partner/active-job" as any)}
                activeOpacity={0.8}
                accessibilityRole="button"
                accessibilityHint="Opens the job to continue"
              >
                <Ionicons name="arrow-forward-circle" size={18} color="#FFFFFF" />
                <Text style={styles.continueJobBtnText}>{next.label}</Text>
              </TouchableOpacity>
            </View>
          );
        })()}

        {/* Next Scheduled Assignment Card */}
        {nextScheduled && !activeJob && (
          <View style={styles.nextAssignmentCard}>
            <View style={styles.nextAssignmentHeader}>
              <Ionicons name="calendar-outline" size={16} color={BRAND} />
              <Text style={styles.nextAssignmentLabel}>NEXT SCHEDULED VISIT</Text>
            </View>
            <Text style={styles.nextAssignmentTitle}>{nextScheduled.serviceName}</Text>
            <Text style={styles.nextAssignmentMeta}>
              {nextScheduled.scheduledDate} • {nextScheduled.scheduledWindow}
            </Text>
            <Text style={styles.nextAssignmentLocality}>
              Location: {nextScheduled.locality}, {nextScheduled.city}
            </Text>
          </View>
        )}

        {/* Performance & Activity Metrics */}
        <Text style={styles.sectionHeader}>YOUR NUMBERS</Text>
        <View style={styles.metricsRow}>
          <View style={styles.metricCard}>
            <Ionicons name="wallet-outline" size={20} color={BRAND} />
            <Text style={styles.metricValue}>{todayEarningsLabel}</Text>
            <Text style={styles.metricLabel}>Today</Text>
          </View>

          <View style={styles.metricCard}>
            <Ionicons name="trending-up-outline" size={20} color="#047857" />
            <Text style={styles.metricValue}>{weeklyEarningsLabel}</Text>
            <Text style={styles.metricLabel}>This week</Text>
          </View>

          <View style={styles.metricCard}>
            <Ionicons name="checkmark-done-circle-outline" size={20} color="#059669" />
            <Text style={styles.metricValue}>{todayCompletedCount}</Text>
            <Text style={styles.metricLabel}>Done today</Text>
          </View>

          <View
            style={styles.metricCard}
            testID="partner-rating-card"
            accessible
            accessibilityLabel={ratingView.accessibilityLabel}
          >
            <Ionicons name={ratingView.isNew ? "star-outline" : "star"} size={20} color="#D97706" />
            <Text style={[styles.metricValue, ratingView.isNew && styles.metricValueCompact]}>
              {ratingView.value}
            </Text>
            <Text style={styles.metricLabel}>{ratingView.label}</Text>
          </View>
        </View>
        {isDemo ? (
          <Text style={styles.demoCaption} accessibilityRole="text">
            Demo account: these earnings are simulated. No money is paid out.
          </Text>
        ) : null}

        {/* Specialist Tools Menu */}
        <Text style={styles.sectionHeader}>MORE</Text>
        <View style={styles.menuContainer}>
          <TouchableOpacity
            style={styles.menuItem}
            onPress={() => router.push("/partner/schedule" as any)}
            activeOpacity={0.7}
            testID="partner-tools-schedule"
          >
            <View style={[styles.menuIconCircle, { backgroundColor: "#ECFDF5" }]}>
              <Ionicons name="calendar-outline" size={18} color="#059669" />
            </View>
            <View style={styles.menuTextWrap}>
              <Text style={styles.menuTitle}>Schedule</Text>
              <Text style={styles.menuSub}>Working days, hours and time off</Text>
            </View>
            <Ionicons name="chevron-forward" size={16} color={MUTED} />
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.menuItem}
            onPress={() => router.push("/partner/history" as any)}
            activeOpacity={0.7}
          >
            <View style={[styles.menuIconCircle, { backgroundColor: "#EEF2FF" }]}>
              <Ionicons name="time-outline" size={18} color="#4F46E5" />
            </View>
            <View style={styles.menuTextWrap}>
              <Text style={styles.menuTitle}>Job history</Text>
              <Text style={styles.menuSub}>Upcoming and past visits</Text>
            </View>
            <Ionicons name="chevron-forward" size={16} color={MUTED} />
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.menuItem}
            onPress={() => router.push("/partner/earnings" as any)}
            activeOpacity={0.7}
          >
            <View style={[styles.menuIconCircle, { backgroundColor: "#E6F4F1" }]}>
              <Ionicons name="bar-chart-outline" size={18} color={BRAND} />
            </View>
            <View style={styles.menuTextWrap}>
              <Text style={styles.menuTitle}>Earnings & payouts</Text>
              <Text style={styles.menuSub}>What you earned and when it is paid</Text>
            </View>
            <Ionicons name="chevron-forward" size={16} color={MUTED} />
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.menuItem}
            onPress={() => router.push("/partner/profile" as any)}
            activeOpacity={0.7}
          >
            <View style={[styles.menuIconCircle, { backgroundColor: "#F3E8FF" }]}>
              <Ionicons name="person-outline" size={18} color="#7C3AED" />
            </View>
            <View style={styles.menuTextWrap}>
              <Text style={styles.menuTitle}>Profile & documents</Text>
              <Text style={styles.menuSub}>Documents, bank details and areas</Text>
            </View>
            <Ionicons name="chevron-forward" size={16} color={MUTED} />
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.menuItem}
            onPress={() => router.push("/partner/support" as any)}
            activeOpacity={0.7}
          >
            <View style={[styles.menuIconCircle, { backgroundColor: "#FEF3C7" }]}>
              <Ionicons name="shield-checkmark-outline" size={18} color="#B45309" />
            </View>
            <View style={styles.menuTextWrap}>
              <Text style={styles.menuTitle}>Safety & help</Text>
              <Text style={styles.menuSub}>Emergency help and reporting a problem</Text>
            </View>
            <Ionicons name="chevron-forward" size={16} color={MUTED} />
          </TouchableOpacity>
        </View>
      </ScrollView>

      {/* 45s Acceptance Modal */}
      <PartnerAcceptanceModal
        visible={isOfferModalOpen}
        offer={pendingOffer}
        onAccept={handleAcceptOffer}
        onReject={handleRejectOffer}
        onExpired={handleOfferExpired}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  demoBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    backgroundColor: "#FEF3C7",
    borderWidth: 1,
    borderColor: "#FDE68A",
  },
  demoBadgeText: { fontSize: 11, fontFamily: "Inter_800ExtraBold", color: "#92400E", letterSpacing: 0.6 },
  demoCaption: {
    marginTop: -4,
    marginBottom: 16,
    fontSize: 12,
    lineHeight: 16,
    color: "#92400E",
    fontFamily: "Inter_500Medium",
  },
  activeJobNext: { fontSize: 20, lineHeight: 26, fontFamily: "Inter_800ExtraBold", color: "#0F172A", marginTop: 10 },
  activeJobHint: { fontSize: 14, lineHeight: 20, fontFamily: "Inter_400Regular", color: "#334155", marginTop: 2, marginBottom: 8 },
  safeArea: {
    flex: 1,
    backgroundColor: SURFACE,
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingBottom: 32,
  },
  headerCard: {
    backgroundColor: CARD,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: LINE,
    padding: 16,
    marginTop: 12,
    marginBottom: 16,
  },
  headerTopRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    marginBottom: 14,
  },
  partnerInfo: {
    flex: 1,
  },
  partnerName: {
    fontSize: 18,
    fontFamily: "Inter_800ExtraBold",
    color: INK,
    marginBottom: 4,
  },
  badgeRow: {
    flexDirection: "row",
    gap: 8,
  },
  categoryBadge: {
    backgroundColor: BRAND_LIGHT,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  categoryBadgeText: {
    fontSize: 11,
    fontFamily: "Inter_600SemiBold",
    color: BRAND,
  },
  verifiedBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "#ECFDF5",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  verifiedBadgeApproved: {
    backgroundColor: "#ECFDF5",
  },
  verifiedBadgeReview: {
    backgroundColor: "#FEF3C7",
  },
  verifiedBadgeDraft: {
    backgroundColor: "#FFEDD5",
  },
  verifiedBadgeAlert: {
    backgroundColor: "#FEE2E2",
  },
  verifiedBadgeText: {
    fontSize: 10,
    fontFamily: "Inter_700Bold",
    color: "#059669",
  },
  alertNoticeCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 12,
    borderRadius: 12,
    marginTop: 10,
    borderWidth: 1,
  },
  alertWarning: {
    backgroundColor: "#FFFBEB",
    borderColor: "#FDE68A",
  },
  alertError: {
    backgroundColor: "#FEF2F2",
    borderColor: "#FECACA",
  },
  alertInfo: {
    backgroundColor: "#F0FDF4",
    borderColor: "#BBF7D0",
  },
  alertNoticeTitle: {
    fontSize: 12,
    fontFamily: "Inter_700Bold",
    color: INK,
    marginBottom: 2,
  },
  alertNoticeMessage: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    lineHeight: 15,
  },
  nextAssignmentCard: {
    backgroundColor: CARD,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: LINE,
    padding: 14,
    marginBottom: 14,
  },
  nextAssignmentHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginBottom: 6,
  },
  nextAssignmentLabel: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: BRAND,
    letterSpacing: 0.8,
  },
  nextAssignmentTitle: {
    fontSize: 15,
    fontFamily: "Inter_700Bold",
    color: INK,
    marginBottom: 4,
  },
  nextAssignmentMeta: {
    fontSize: 12,
    fontFamily: "Inter_600SemiBold",
    color: "#047857",
    marginBottom: 2,
  },
  nextAssignmentLocality: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: MUTED,
  },
  exitBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: SURFACE,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: LINE,
  },
  exitBtnText: {
    fontSize: 12,
    fontFamily: "Inter_600SemiBold",
    color: MUTED,
  },
  shiftToggleCard: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
  },
  shiftOnline: {
    backgroundColor: "#F0FDF4",
    borderColor: "#BBF7D0",
  },
  shiftOffline: {
    backgroundColor: "#F8FAFC",
    borderColor: LINE,
  },
  shiftInfo: {
    flex: 1,
    marginRight: 10,
  },
  shiftStatusDotRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginBottom: 2,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  shiftStatusText: {
    fontSize: 13,
    fontFamily: "Inter_700Bold",
    letterSpacing: 0.3,
  },
  shiftSubtext: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    lineHeight: 15,
  },
  errorBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#FEF2F2",
    padding: 8,
    borderRadius: 6,
    marginTop: 8,
  },
  errorText: {
    flex: 1,
    fontSize: 11,
    fontFamily: "Inter_500Medium",
    color: "#DC2626",
  },
  pendingOfferCard: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FEF3C7",
    borderWidth: 1.5,
    borderColor: "#F59E0B",
    borderRadius: 14,
    padding: 14,
    marginBottom: 16,
    gap: 12,
  },
  offerIconWrap: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "#FDE68A",
    alignItems: "center",
    justifyContent: "center",
  },
  offerInfoWrap: {
    flex: 1,
  },
  offerHeaderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 2,
  },
  offerTitle: {
    fontSize: 13,
    fontFamily: "Inter_700Bold",
    color: "#92400E",
  },
  offerTimerPill: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: "#B45309",
    backgroundColor: "#FEF3C7",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  offerTimerUrgent: {
    color: "#DC2626",
    backgroundColor: "#FEE2E2",
  },
  connectionBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 12,
    padding: 10,
    borderRadius: 10,
    backgroundColor: "#FFFBEB",
    borderWidth: 1,
    borderColor: "#FDE68A",
  },
  connectionText: {
    flex: 1,
    fontSize: 12,
    fontFamily: "Inter_500Medium",
    color: "#92400E",
    lineHeight: 17,
  },
  connectionRetry: {
    fontSize: 12,
    fontFamily: "Inter_700Bold",
    color: BRAND,
  },
  offerSubtitle: {
    fontSize: 12,
    fontFamily: "Inter_500Medium",
    color: INK,
  },
  offerEarnings: {
    fontSize: 12.5,
    fontFamily: "Inter_700Bold",
    color: "#059669",
    marginTop: 2,
  },
  activeJobContainer: {
    backgroundColor: CARD,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: LINE,
    padding: 16,
    marginBottom: 16,
  },
  activeJobHeaderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 8,
  },
  activeJobStatusPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#E6F4F1",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  pulseDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: BRAND,
  },
  activeJobStatusText: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: BRAND,
  },
  activeJobIdText: {
    fontSize: 11,
    fontFamily: "Inter_500Medium",
    color: MUTED,
  },
  activeJobLocality: {
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
    color: INK,
    marginBottom: 2,
  },
  activeJobTime: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    marginBottom: 12,
  },
  continueJobBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: BRAND,
    paddingVertical: 10,
    borderRadius: 10,
  },
  continueJobBtnText: {
    fontSize: 13,
    fontFamily: "Inter_700Bold",
    color: "#FFFFFF",
  },
  sectionHeader: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: MUTED,
    letterSpacing: 1.2,
    marginTop: 6,
    marginBottom: 10,
  },
  metricsRow: {
    flexDirection: "row",
    gap: 10,
    marginBottom: 16,
  },
  metricCard: {
    flex: 1,
    backgroundColor: CARD,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: LINE,
    padding: 12,
    alignItems: "center",
  },
  metricValue: {
    fontSize: 16,
    fontFamily: "Inter_800ExtraBold",
    color: INK,
    marginVertical: 4,
  },
  metricValueCompact: {
    fontSize: 12,
    textAlign: "center",
  },
  metricLabel: {
    fontSize: 10.5,
    fontFamily: "Inter_500Medium",
    color: MUTED,
    textAlign: "center",
  },
  menuContainer: {
    backgroundColor: CARD,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: LINE,
    overflow: "hidden",
  },
  menuItem: {
    flexDirection: "row",
    alignItems: "center",
    padding: 14,
    borderBottomWidth: 1,
    borderBottomColor: "#F1F5F9",
    gap: 12,
  },
  menuIconCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  menuTextWrap: {
    flex: 1,
  },
  menuTitle: {
    fontSize: 13.5,
    fontFamily: "Inter_600SemiBold",
    color: INK,
  },
  menuSub: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    marginTop: 1,
  },
});
