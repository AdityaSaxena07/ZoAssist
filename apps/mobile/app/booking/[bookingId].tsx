import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  Share,
  Platform,
  Linking,
  Modal,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { formatINR } from "@zoassist/shared";
import { bookingApi, paymentApi, availabilityApi, fulfilmentRecoveryApi, BASE_URL, getBaseUrl } from "@/lib/api";
import { isGatewayUnavailableError, loadRazorpayWebCheckout, payForBooking, type GatewayOrder } from "@/lib/checkout-payment";
import { useAuthStore } from "@/store";
import { InteractiveTileMap, errorMessage } from "@/ui";
import { triggerEmergencyDialer } from "@/lib/safety";
import {
  arrivalEtaText,
  bookingHeaderFor,
  bookingPollIntervalMs,
  isEndedBooking,
  lastUpdatedText,
  paymentSummaryFor,
  useAppActive,
  validCoords,
  workerRatingText,
  type HeaderTone,
} from "@/lib/customer-booking";
import { useIsScreenFocused } from "@/lib/partner-focus";
import { PendingExtensionCard, findPendingPartnerExtension } from "@/ui/PendingExtensionCard";
import { formatBookingSchedule, isBookingExpired, isStaleUnfinishedBooking } from "@/lib/booking-status";

const HEADER_COLORS: Record<HeaderTone, { badgeBg: string; badgeColor: string; iconColor: string; iconBg: string }> = {
  pending: { badgeBg: "#FEF9C3", badgeColor: "#854D0E", iconColor: "#B45309", iconBg: "#FFFBEB" },
  confirmed: { badgeBg: "#DCFCE7", badgeColor: "#15803D", iconColor: "#15803D", iconBg: "#F0FDF4" },
  active: { badgeBg: "#DBEAFE", badgeColor: "#1D4ED8", iconColor: "#1D4ED8", iconBg: "#EFF6FF" },
  done: { badgeBg: "#E6F4F1", badgeColor: "#0D5C58", iconColor: "#0D5C58", iconBg: "#E6F4F1" },
  ended: { badgeBg: "#FEE2E2", badgeColor: "#DC2626", iconColor: "#DC2626", iconBg: "#FEF2F2" },
  neutral: { badgeBg: "#F1F5F9", badgeColor: "#334155", iconColor: "#475569", iconBg: "#F8FAFC" },
};


const BRAND = "#0D5C58";
const INK = "#0F172A";
const MUTED = "#64748B";
const LINE = "#E2E8F0";
const SURFACE = "#F8FAF9";

export default function BookingInvoiceDetailScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { bookingId, action } = useLocalSearchParams<{ bookingId: string; action?: string }>();
  const rawBookingId = Array.isArray(bookingId) ? bookingId[0] : bookingId;
  const { firebaseToken, uid, isLoading: isAuthLoading } = useAuthStore();
  const hasAutoOpenedRef = useRef(false);
  const [cancelling, setCancelling] = useState(false);
  const [paying, setPaying] = useState(false);
  const payingRef = useRef(false);
  const [rating, setRating] = useState(5);
  const [reviewText, setReviewText] = useState("");
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [submittingReview, setSubmittingReview] = useState(false);
  const [reviewSubmitted, setReviewSubmitted] = useState(false);
  const [extendingDuration, setExtendingDuration] = useState<number | null>(null);
  const [reconciling, setReconciling] = useState(false);
  const [requestingRefund, setRequestingRefund] = useState(false);
  const [showRescheduleModal, setShowRescheduleModal] = useState(false);
  const [rescheduleDate, setRescheduleDate] = useState<string>("");
  const [rescheduleSlot, setRescheduleSlot] = useState<any>(null);
  const [rescheduling, setRescheduling] = useState(false);
  const [retryingDispatch, setRetryingDispatch] = useState(false);
  const [availableSlots, setAvailableSlots] = useState<any[]>([]);
  const [loadingSlots, setLoadingSlots] = useState(false);

  async function handleExtendBooking(durationMinutes: number) {
    if (!rawBookingId || !firebaseToken) return;
    try {
      setExtendingDuration(durationMinutes);
      const res = await bookingApi.extend(String(rawBookingId), { durationMinutes }, firebaseToken);
      await queryClient.invalidateQueries({ queryKey: ["booking", rawBookingId] });
      await refetch();
      Alert.alert(
        "Service Extended!",
        `Your booking has been extended by +${durationMinutes} minutes until ${res.data?.extendedWindowEnd || "the updated time"}.`,
      );
    } catch (err: any) {
      Alert.alert(
        "Extension Unavailable",
        err?.message || "Assigned specialist has a conflicting schedule or is unavailable.",
      );
    } finally {
      setExtendingDuration(null);
    }
  }

  // Poll only while this screen is visible and the app is in the foreground, at a
  // pace suited to the booking's phase (lib/customer-booking).
  const isFocused = useIsScreenFocused();
  const appActive = useAppActive();
  const canPoll = isFocused && appActive;
  const { data, isLoading, error, refetch, dataUpdatedAt } = useQuery({
    queryKey: ["booking", rawBookingId],
    queryFn: () => bookingApi.getById(String(rawBookingId), firebaseToken!),
    enabled: Boolean(rawBookingId && firebaseToken),
    refetchInterval: (query) => (canPoll ? bookingPollIntervalMs(query.state.data?.data?.status) : false),
  });

  const booking = data?.data;
  const gatePassData = (booking as any)?.societyPass;
  const pendingPartnerExtension = findPendingPartnerExtension(booking);
  const isAssignmentFailed = booking?.status === "ASSIGNMENT_FAILED";
  const isPaid = (booking as any)?.paymentStatus === "PAID" || (booking as any)?.paymentStatus === "PASS_COVERED";

  const { data: recoveryCaseData } = useQuery({
    queryKey: ["fulfilment-recovery", rawBookingId],
    queryFn: async () => {
      if (!rawBookingId || !firebaseToken) return null;
      try {
        const res = await fulfilmentRecoveryApi.getCase(String(rawBookingId), firebaseToken);
        return res.data;
      } catch {
        return null;
      }
    },
    enabled: Boolean(rawBookingId && firebaseToken && isAssignmentFailed),
  });

  const recoveryCase = recoveryCaseData;
  const recoveryOptions = recoveryCase?.options ?? [];

  useEffect(() => {
    if (action === "reschedule" && booking && !hasAutoOpenedRef.current) {
      hasAutoOpenedRef.current = true;
      const initialDate = recoveryOptions[0]?.date || (() => {
        const tomorrow = new Date();
        tomorrow.setDate(tomorrow.getDate() + 1);
        return `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, "0")}-${String(tomorrow.getDate()).padStart(2, "0")}`;
      })();
      setRescheduleDate(initialDate);
      setShowRescheduleModal(true);
    }
  }, [action, booking, recoveryOptions]);

  useEffect(() => {
    if (!showRescheduleModal || !rescheduleDate) return;
    let mounted = true;
    setLoadingSlots(true);

    if (isAssignmentFailed && recoveryOptions.length > 0) {
      const matching = recoveryOptions
        .filter((o) => o.date === rescheduleDate)
        .map((o) => ({
          id: o.catalogSlotId,
          windowStart: o.windowStart,
          windowEnd: o.windowEnd,
          availableWorkers: o.availableWorkers,
        }));
      if (matching.length > 0) {
        setAvailableSlots(matching);
        setLoadingSlots(false);
        return () => {
          mounted = false;
        };
      }
    }

    const serviceAreaId = booking?.serviceAreaId || "greater-noida";
    availabilityApi
      .getSlots(serviceAreaId, rescheduleDate)
      .then((res) => {
        if (!mounted) return;
        setAvailableSlots(res.data || []);
      })
      .catch(() => {
        if (!mounted) return;
        setAvailableSlots([]);
      })
      .finally(() => {
        if (mounted) setLoadingSlots(false);
      });
    return () => {
      mounted = false;
    };
  }, [showRescheduleModal, rescheduleDate, booking?.serviceAreaId, isAssignmentFailed, recoveryOptions]);

  if (isLoading || (isAuthLoading && !firebaseToken)) {
    return (
      <SafeAreaView style={styles.centerContainer}>
        <ActivityIndicator size="large" color={BRAND} />
        <Text style={styles.loadingText}>Loading booking details...</Text>
      </SafeAreaView>
    );
  }

  if (!uid) {
    return (
      <SafeAreaView style={styles.centerContainer}>
        <Ionicons name="lock-closed-outline" size={48} color={BRAND} />
        <Text style={styles.errorTitle}>Sign In Required</Text>
        <Text style={styles.errorSub}>Please sign in to view this booking and its tax invoice.</Text>
        <TouchableOpacity style={styles.retryBtn} onPress={() => router.push("/(auth)/sign-in")}>
          <Text style={styles.retryBtnText}>Sign In</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.backBtn} onPress={() => router.replace("/(tabs)/home")}>
          <Text style={styles.backBtnText}>Go to Home</Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  // Only without any booking data: a failed background refresh keeps showing the
  // last known booking (with a notice) instead of blanking the screen.
  if (!booking) {
    const notFound = (error as any)?.status === 404;
    return (
      <SafeAreaView style={styles.centerContainer}>
        <Ionicons name="alert-circle-outline" size={48} color="#EF4444" />
        <Text style={styles.errorTitle}>{notFound ? "Booking Not Found" : "Couldn't Load Booking"}</Text>
        <Text style={styles.errorSub}>
          {notFound
            ? "We could not find this booking on your account."
            : "Check your connection and try again."}
        </Text>
        <TouchableOpacity style={styles.retryBtn} onPress={() => void refetch()}>
          <Text style={styles.retryBtnText}>Retry</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.backBtn} onPress={() => router.back()}>
          <Text style={styles.backBtnText}>Go Back</Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  const isCompleted = booking.status === "COMPLETED";
  const isCancelled = booking.status === "CANCELLED";
  const isExpired = isBookingExpired(booking);
  const isStaleUnfinished = isStaleUnfinishedBooking(booking);
  // Cancelled, refunded, unstaffed, expired, or stale unfinished bookings have no active visit to track.
  const isEnded = isEndedBooking(booking.status, { scheduledDate: booking.scheduledDate });
  const isPendingPayment = booking.status === "PENDING_PAYMENT";
  const canCancel = ["CONFIRMED", "PENDING_PAYMENT"].includes(booking.status) && !isExpired;
  const canReschedule =
    isAssignmentFailed ||
    isExpired ||
    (!isEnded &&
      booking.status !== "IN_PROGRESS" &&
      booking.status !== "PARTNER_ARRIVED" &&
      booking.status !== "COMPLETED" &&
      booking.status !== "CANCELLED");

  async function handleRetryDispatch() {
    if (!rawBookingId || !firebaseToken) return;
    try {
      setRetryingDispatch(true);
      await bookingApi.retryDispatch(String(rawBookingId), firebaseToken);
      await queryClient.invalidateQueries({ queryKey: ["booking", rawBookingId] });
      await refetch();
      Alert.alert(
        "Searching for Specialist",
        "We're expanding search to nearby verified specialists. You'll receive real-time notifications.",
      );
    } catch (err: any) {
      Alert.alert("Retry Dispatch Failed", err?.message || "Could not retry dispatch at this time.");
    } finally {
      setRetryingDispatch(false);
    }
  }

  async function handleConfirmReschedule() {
    if (!rawBookingId || !firebaseToken || !rescheduleDate || !rescheduleSlot) {
      Alert.alert("Selection Required", "Please choose both a date and an available arrival slot.");
      return;
    }
    try {
      setRescheduling(true);
      if (isAssignmentFailed && recoveryCase?.actions?.reschedule) {
        await fulfilmentRecoveryApi.reschedule(
          String(rawBookingId),
          {
            date: rescheduleDate,
            windowStart: rescheduleSlot.windowStart,
          },
          firebaseToken,
        );
      } else {
        await bookingApi.reschedule(
          String(rawBookingId),
          {
            newDate: rescheduleDate,
            newWindowStart: rescheduleSlot.windowStart,
            newWindowEnd: rescheduleSlot.windowEnd,
            newSlotId: rescheduleSlot.id,
          },
          firebaseToken,
        );
      }
      setShowRescheduleModal(false);
      await queryClient.invalidateQueries({ queryKey: ["booking", rawBookingId] });
      await queryClient.invalidateQueries({ queryKey: ["fulfilment-recovery", rawBookingId] });
      await refetch();
      Alert.alert(
        "Booking Rescheduled",
        `Your booking has been rescheduled to ${rescheduleDate} (${rescheduleSlot.windowStart} – ${rescheduleSlot.windowEnd}).`,
      );
    } catch (err: any) {
      Alert.alert("Reschedule Failed", err?.message || "Could not reschedule booking.");
    } finally {
      setRescheduling(false);
    }
  }

  // Live Location Telemetry & Map Coordinates (ZA-CUS-015 / ZA-MAP-004)
  const liveTracking = (booking as any).liveTracking;
  const partnerLoc = liveTracking?.partnerLocation || (booking as any).partnerLocation;
  const destLoc = liveTracking?.destination || booking.address;
  const partnerCoords = validCoords(partnerLoc);
  const destCoords = validCoords(destLoc);
  const hasPartnerCoords = Boolean(partnerCoords);
  // Centre on real coordinates only; with none, the map is not shown (no default city).
  const mapCenter = partnerCoords ?? destCoords;

  // Status Title, Badge & Hero Icon: one header per server status; an unknown
  // status is shown as itself (previously anything unlisted read "Confirmed").
  const header = bookingHeaderFor(booking.status, (booking as any)?.paymentStatus, {
    scheduledDate: booking.scheduledDate,
    scheduledWindowStart: booking.scheduledWindowStart,
    scheduledWindowEnd: booking.scheduledWindowEnd,
  });
  const headerColors = HEADER_COLORS[header.tone];
  const statusTitle = header.title;
  const badgeLabel = header.badge;
  const badgeBg = headerColors.badgeBg;
  const badgeColor = headerColors.badgeColor;
  const heroIcon = header.icon;
  const heroIconColor = headerColors.iconColor;
  const heroIconBg = headerColors.iconBg;
  const payment = paymentSummaryFor(booking.status, (booking as any).paymentStatus);
  const updatedText = lastUpdatedText(dataUpdatedAt);
  const etaText = arrivalEtaText((booking as any).estimatedArrivalMinutes);
  const workerRating = workerRatingText(booking.assignedPartner?.rating as any);

  const invoiceNumber = (booking as any).invoiceNumber || `INV-${String(booking.bookingId || booking.id || rawBookingId || "ORDER").replace(/^ZA-/, "")}`;
  const displayBookingId = booking.bookingId || (rawBookingId ? `#ZA-${String(rawBookingId).slice(-6).toUpperCase()}` : "#ZA-ORDER");

  const handleDownloadInvoice = async () => {
    const addr = booking.address;
    const addressStr = typeof addr === "string"
      ? addr
      : addr
        ? `${addr.flatOrHouse || ""}, ${addr.societyOrBuilding ? addr.societyOrBuilding + ", " : ""}${addr.locality || ""}, ${addr.city || ""}`
        : "Service Address";

    const invoiceSummary = `ZoAssist Official Tax Invoice
Invoice #: ${invoiceNumber}
Booking ID: ${displayBookingId}
Scheduled Date: ${booking.scheduledDate}
Time Window: ${booking.scheduledWindowStart} - ${booking.scheduledWindowEnd}
Service Address: ${addressStr}
Total Paid: ${formatINR(booking.totalPaise)}
Status: ${booking.status}`;

    try {
      const baseUrl = getBaseUrl();
      const invoiceUrl = `${baseUrl}/bookings/${encodeURIComponent(booking.bookingId)}/invoice?format=html`;
      if (Platform.OS === "web") {
        await Linking.openURL(invoiceUrl);
      } else {
        await Share.share({
          title: `ZoAssist Tax Invoice ${invoiceNumber}`,
          message: `${invoiceSummary}\n\nView Tax Invoice: ${invoiceUrl}`,
          url: invoiceUrl,
        });
      }
    } catch {}
  };

  const handleSubmitReview = async () => {
    if (!firebaseToken || !booking) return;
    setSubmittingReview(true);
    try {
      await bookingApi.submitReview(
        booking.bookingId,
        {
          rating,
          ...(reviewText.trim() ? { text: reviewText.trim() } : {}),
          issueCategories: selectedTags,
        },
        firebaseToken,
      );
      setReviewSubmitted(true);
      Alert.alert("Thank You!", "Your rating and feedback have been submitted.");
    } catch {
      Alert.alert("Submission Failed", "Unable to submit review. Please try again.");
    } finally {
      setSubmittingReview(false);
    }
  };

  const handleReconcilePayment = async () => {
    if (!firebaseToken || !booking) return;
    setReconciling(true);
    try {
      const res = await paymentApi.reconcile(booking.bookingId, firebaseToken);
      if (res.reconciled) {
        await queryClient.invalidateQueries({ queryKey: ["booking", bookingId] });
        await queryClient.invalidateQueries({ queryKey: ["bookings", uid] });
        await refetch();
        Alert.alert("Payment Reconciled!", "Your payment was verified and your booking is confirmed.");
      } else {
        Alert.alert(
          "Payment Pending",
          res.message || "No captured payment found on gateway. If amount was deducted, it will reconcile automatically or refund within 24-48 hours.",
          [{ text: "OK" }],
        );
      }
    } catch (err: any) {
      Alert.alert("Verification Error", err?.message || "Could not check gateway payment status.");
    } finally {
      setReconciling(false);
    }
  };

  const handleRequestRefund = async () => {
    if (!firebaseToken || !booking) return;
    setRequestingRefund(true);
    try {
      const res = await paymentApi.requestRefund(booking.bookingId, firebaseToken);
      if (res.success) {
        await queryClient.invalidateQueries({ queryKey: ["booking", bookingId] });
        await refetch();
        Alert.alert(
          (res as any).refundStatus === "PROCESSING" ? "Refund started" : "Refund processed",
          res.message || `Refund #${res.refundId} for ${formatINR(res.refundAmountPaise)}.`,
        );
      }
    } catch (err: any) {
      Alert.alert("Refund not started", errorMessage(err, "We couldn't start the refund. Please contact support."));
    } finally {
      setRequestingRefund(false);
    }
  };

  const handlePayNow = async () => {
    if (!firebaseToken || !booking) return;
    if (payingRef.current) return; // synchronous double-tap lock
    payingRef.current = true;
    setPaying(true);
    const refreshBooking = async () => {
      await queryClient.invalidateQueries({ queryKey: ["booking", bookingId] });
      await queryClient.invalidateQueries({ queryKey: ["bookings", uid] });
      await refetch();
    };
    try {
      let order: GatewayOrder;
      try {
        order = (await paymentApi.createOrder(booking.bookingId, firebaseToken)).data;
      } catch (err) {
        Alert.alert(
          isGatewayUnavailableError(err) ? "Online payment isn't available" : "Payment didn't start",
          isGatewayUnavailableError(err)
            ? "We can't take payments on this server right now. You haven't been charged."
            : `${errorMessage(err, "We couldn't start the payment.")} You haven't been charged.`,
        );
        return;
      }

      // Resolves only with a server-verified outcome; never reports success from the gateway alone.
      const outcome = await payForBooking(order, {
        platform: Platform.OS,
        loadWebCheckout: loadRazorpayWebCheckout,
        loadNativeCheckout: () => {
          try {
            return require("react-native-razorpay");
          } catch {
            return null;
          }
        },
        verify: (body) => paymentApi.verify(body, firebaseToken),
        reconcile: (id) => paymentApi.reconcile(id, firebaseToken),
        brandColor: BRAND,
      });
      await refreshBooking();
      switch (outcome.kind) {
        case "paid":
          Alert.alert("Payment confirmed", "Your booking is confirmed. We're assigning a specialist.");
          return;
        case "cancelled":
          Alert.alert(
            "Payment not completed",
            `${outcome.lastFailure ? `${outcome.lastFailure} ` : ""}You haven't been charged. You can try again.`,
          );
          return;
        case "verification_pending":
          Alert.alert("Confirming your payment", outcome.message);
          return;
        default:
          Alert.alert(outcome.kind === "failed" ? "Payment failed" : "Couldn't open payment", outcome.message);
      }
    } finally {
      payingRef.current = false;
      setPaying(false);
    }
  };

  const handleCancelBooking = async () => {
    let confirmPrompt = "Are you sure you want to cancel this booking? Free cancellation is supported up to 2 hours before your scheduled slot.";

    try {
      if (firebaseToken) {
        const preview = await bookingApi.getCancellationPreview(booking.bookingId, firebaseToken);
        const d = preview?.data;
        if (d) {
          if (!d.cancellable) {
            Alert.alert("Cancellation Unavailable", d.tierDescription || "This booking cannot be cancelled at this stage.");
            return;
          }
          if (d.isPassCovered) {
            confirmPrompt = "Are you sure you want to cancel? 1 visit will be restored to your pass balance with zero cancellation fee.";
          } else if (d.paidPaise > 0) {
            if (d.tier === "TIER_1") {
              confirmPrompt = `Are you sure you want to cancel? You will receive a 100% full refund of ₹${Math.round(d.refundAmountPaise / 100)} to your original payment method.`;
            } else if (d.tier === "TIER_2") {
              confirmPrompt = `Are you sure you want to cancel? Because this is within 2 hours of your slot, a 10% platform reservation fee (₹${Math.round(d.cancellationFeePaise / 100)}) applies. You will be refunded ₹${Math.round(d.refundAmountPaise / 100)}.`;
            } else if (d.tier === "TIER_3") {
              confirmPrompt = `Your specialist is en route or arrived. A travel compensation fee of ₹150 applies. You will be refunded ₹${Math.round(d.refundAmountPaise / 100)}.`;
            }
          }
        }
      }
    } catch {
      // Fall through to default prompt
    }

    Alert.alert(
      "Cancel Booking",
      confirmPrompt,
      [
        { text: "No, keep it", style: "cancel" },
        {
          text: "Yes, cancel",
          style: "destructive",
          onPress: async () => {
            setCancelling(true);
            try {
              const res = await bookingApi.cancel(booking.bookingId, firebaseToken!);
              await queryClient.invalidateQueries({ queryKey: ["bookings", uid] });
              await refetch();
              const details = res?.data?.cancellationDetails;
              if (details && typeof details.refundAmountPaise === "number" && details.refundAmountPaise > 0) {
                Alert.alert(
                  "Booking Cancelled",
                  `Your booking has been cancelled. A refund of ₹${Math.round(details.refundAmountPaise / 100)} has been initiated to your original payment method.`
                );
              } else {
                Alert.alert("Booking Cancelled", "Your booking has been cancelled.");
              }
            } catch (err: any) {
              const msg = err?.data?.error || err?.message || "Unable to cancel booking at this time.";
              Alert.alert("Cancellation Failed", msg);
            } finally {
              setCancelling(false);
            }
          },
        },
      ]
    );
  };

  const handleEmergencySos = () => {
    void triggerEmergencyDialer({
      bookingId: booking?.bookingId,
      role: "customer",
      customerUid: uid,
      apiBaseUrl: BASE_URL, // resolved per platform (web host / Android LAN), never a raw localhost on a phone
      authToken: firebaseToken,
    });
  };

  return (
    <View style={styles.container}>
      {/* Top Navigation Bar with Close Button and Emergency SOS */}
      <SafeAreaView style={styles.topNav} edges={["top"]}>
        <View style={styles.navRow}>
          <Text style={styles.navHeaderTitle}>Booking Details & Invoice</Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            {!isEnded && (
              <TouchableOpacity
                testID="customer-emergency-sos-nav-btn"
                style={styles.sosNavBtn}
                onPress={handleEmergencySos}
                accessibilityRole="button"
                accessibilityLabel="Emergency SOS: Call 112"
                activeOpacity={0.8}
              >
                <Ionicons name="alert-circle" size={15} color="#FFFFFF" />
                <Text style={styles.sosNavText}>SOS 112</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity
              style={styles.closeBtn}
              onPress={() => router.back()}
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
              accessibilityRole="button"
              accessibilityLabel="Close"
            >
              <Ionicons name="close" size={22} color={INK} />
            </TouchableOpacity>
          </View>
        </View>
      </SafeAreaView>

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {/* Status Confirmation Hero Card */}
        <View style={styles.statusCard}>
          <View style={[styles.heroIconCircle, { backgroundColor: heroIconBg, borderColor: heroIconColor }]}>
            <Ionicons name={heroIcon as any} size={28} color={heroIconColor} />
          </View>

          <Text style={styles.statusMainTitle}>{statusTitle}</Text>

          <View style={[styles.statusBadgePill, { backgroundColor: badgeBg }]}>
            <Text style={[styles.statusBadgeText, { color: badgeColor }]}>{badgeLabel}</Text>
          </View>

          <Text style={styles.bookingIdSubtitle}>
            Booking ID: <Text style={{ fontFamily: "Inter_700Bold" }}>{displayBookingId}</Text> • Invoice <Text style={{ fontFamily: "Inter_700Bold" }}>#{invoiceNumber}</Text>
          </Text>
          {updatedText ? (
            <Text style={styles.updatedText} testID="booking-updated-at">
              {updatedText}
            </Text>
          ) : null}
          {error ? (
            <TouchableOpacity
              style={styles.staleNotice}
              onPress={() => void refetch()}
              accessibilityRole="button"
              accessibilityLabel="Couldn't refresh booking status. Tap to retry"
              testID="booking-stale-notice"
            >
              <Ionicons name="cloud-offline-outline" size={14} color="#92400E" />
              <Text style={styles.staleNoticeText}>Couldn't refresh. Showing the last known status. Tap to retry.</Text>
            </TouchableOpacity>
          ) : null}
        </View>

        {/* Recovery Reassurance Card for Paid Assignment-Failed Bookings */}
        {isAssignmentFailed && isPaid && (
          <View style={styles.recoveryNoticeCard} testID="recovery-notice-card">
            <View style={styles.recoveryNoticeHeader}>
              <Ionicons name="shield-checkmark" size={20} color={BRAND} />
              <Text style={styles.recoveryNoticeTitle}>Your payment is secure</Text>
            </View>
            <Text style={styles.recoveryNoticeSub}>
              All specialists in your area are currently booked for this time window. Please pick another convenient slot or request a refund.
            </Text>
            <View style={styles.recoveryNoticeActions}>
              <TouchableOpacity
                testID="choose-new-slot-btn"
                style={styles.recoveryPrimaryBtn}
                onPress={() => {
                  const initialDate = recoveryOptions[0]?.date || (() => {
                    const tomorrow = new Date();
                    tomorrow.setDate(tomorrow.getDate() + 1);
                    return `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, "0")}-${String(tomorrow.getDate()).padStart(2, "0")}`;
                  })();
                  setRescheduleDate(initialDate);
                  setShowRescheduleModal(true);
                }}
                activeOpacity={0.85}
              >
                <Ionicons name="calendar-outline" size={16} color="#fff" style={{ marginRight: 6 }} />
                <Text style={styles.recoveryPrimaryBtnText}>Choose New Time Slot</Text>
              </TouchableOpacity>
              <TouchableOpacity
                testID="recovery-refund-btn"
                style={styles.recoverySecondaryBtn}
                onPress={handleRequestRefund}
                disabled={requestingRefund}
                activeOpacity={0.85}
              >
                {requestingRefund ? (
                  <ActivityIndicator color={BRAND} size="small" />
                ) : (
                  <>
                    <Ionicons name="cash-outline" size={16} color={BRAND} style={{ marginRight: 6 }} />
                    <Text style={styles.recoverySecondaryBtnText}>Request Refund</Text>
                  </>
                )}
              </TouchableOpacity>
            </View>
          </View>
        )}

        {/* Reassurance Card for Expired / Service Missed Bookings */}
        {isExpired && (
          <View style={styles.recoveryNoticeCard} testID="expired-notice-card">
            <View style={styles.recoveryNoticeHeader}>
              <Ionicons name="time-outline" size={20} color="#475569" />
              <Text style={[styles.recoveryNoticeTitle, { color: INK }]}>Service Window Missed</Text>
            </View>
            <Text style={styles.recoveryNoticeSub}>
              This booking was scheduled for {formatBookingSchedule(booking.scheduledDate, booking.scheduledWindowStart, booking.scheduledWindowEnd)}. Because the scheduled date has passed without service completion, you can pick a convenient new time slot or contact support.
            </Text>
            <View style={styles.recoveryNoticeActions}>
              <TouchableOpacity
                testID="expired-reschedule-btn"
                style={styles.recoveryPrimaryBtn}
                onPress={() => {
                  const tomorrow = new Date();
                  tomorrow.setDate(tomorrow.getDate() + 1);
                  const iso = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, "0")}-${String(tomorrow.getDate()).padStart(2, "0")}`;
                  setRescheduleDate(iso);
                  setShowRescheduleModal(true);
                }}
                activeOpacity={0.85}
              >
                <Ionicons name="calendar-outline" size={16} color="#fff" style={{ marginRight: 6 }} />
                <Text style={styles.recoveryPrimaryBtnText}>Choose New Time Slot</Text>
              </TouchableOpacity>
              <TouchableOpacity
                testID="expired-support-btn"
                style={styles.recoverySecondaryBtn}
                onPress={() => router.push(`/support?bookingId=${booking.bookingId}` as any)}
                activeOpacity={0.85}
              >
                <Ionicons name="chatbubble-ellipses-outline" size={16} color={BRAND} style={{ marginRight: 6 }} />
                <Text style={styles.recoverySecondaryBtnText}>Contact Support</Text>
              </TouchableOpacity>
            </View>
          </View>
        )}

        {/* Resolution Card for Past Unfinished Bookings */}
        {isStaleUnfinished && (
          <View style={[styles.recoveryNoticeCard, { borderColor: "#FDE68A", backgroundColor: "#FFFBEB" }]} testID="stale-unfinished-notice-card">
            <View style={styles.recoveryNoticeHeader}>
              <Ionicons name="alert-circle-outline" size={20} color="#92400E" />
              <Text style={[styles.recoveryNoticeTitle, { color: "#92400E" }]}>Service Incomplete</Text>
            </View>
            <Text style={[styles.recoveryNoticeSub, { color: "#78350F" }]}>
              This service was scheduled for {formatBookingSchedule(booking.scheduledDate, booking.scheduledWindowStart, booking.scheduledWindowEnd)} and was not completed. Our support team is ready to assist you with priority resolution, rescheduling, or a refund.
            </Text>
            <View style={styles.recoveryNoticeActions}>
              <TouchableOpacity
                testID="stale-support-btn"
                style={[styles.recoveryPrimaryBtn, { backgroundColor: "#D97706" }]}
                onPress={() => router.push(`/support?bookingId=${booking.bookingId}` as any)}
                activeOpacity={0.85}
              >
                <Ionicons name="chatbubble-ellipses-outline" size={16} color="#fff" style={{ marginRight: 6 }} />
                <Text style={styles.recoveryPrimaryBtnText}>Get Help & Resolution</Text>
              </TouchableOpacity>
            </View>
          </View>
        )}

        {/* Emergency Assistance Banner */}
        {!isEnded && (
          <TouchableOpacity
            testID="customer-emergency-sos-banner"
            style={styles.emergencyBanner}
            onPress={handleEmergencySos}
            accessibilityRole="button"
            accessibilityLabel="Emergency assistance: Call 112 national emergency response"
            activeOpacity={0.85}
          >
            <View style={styles.emergencyIconBadge}>
              <Ionicons name="alert-circle" size={20} color="#DC2626" />
            </View>
            <View style={{ flex: 1, marginLeft: 10 }}>
              <Text style={styles.emergencyBannerTitle}>Need Emergency Assistance?</Text>
              <Text style={styles.emergencyBannerSub}>
                Tap to launch National Emergency dialer (112: Police, Fire, Ambulance)
              </Text>
            </View>
            <View style={styles.sosPill}>
              <Text style={styles.sosPillText}>CALL 112</Text>
            </View>
          </TouchableOpacity>
        )}

        {/* Service Progress Stepper */}
        {!isEnded && (
          <View style={styles.stepperCard}>
            <View style={styles.stepperHeader}>
              <Text style={styles.stepperTitle}>SERVICE PROGRESS</Text>
              {booking.status === "PARTNER_EN_ROUTE" && (
                <View style={styles.livePulseBadge}>
                  <View style={styles.livePulseDot} />
                  <Text style={styles.livePulseText}>LIVE TRACKING</Text>
                </View>
              )}
            </View>

            <View style={styles.stepperContainer}>
              {[
                { key: "CONFIRMED", label: "Confirmed" },
                { key: "PARTNER_ASSIGNED", label: "Assigned" },
                { key: "PARTNER_EN_ROUTE", label: "En Route" },
                { key: "IN_PROGRESS", label: "In Progress" },
                { key: "COMPLETED", label: "Completed" },
              ].map((step, idx, arr) => {
                const stepOrder = [
                  "PENDING_PAYMENT",
                  "CONFIRMED",
                  "PARTNER_ASSIGNED",
                  "PARTNER_EN_ROUTE",
                  "PARTNER_ARRIVED",
                  "IN_PROGRESS",
                  "COMPLETED",
                ];
                const currentIdx = stepOrder.indexOf(booking.status);
                const stepIdx = stepOrder.indexOf(step.key);
                const isPassed = currentIdx >= stepIdx;
                const isCurrent =
                  currentIdx === stepIdx ||
                  (step.key === "PARTNER_EN_ROUTE" && booking.status === "PARTNER_ARRIVED");

                return (
                  <View key={step.key} style={styles.stepItem}>
                    <View style={styles.stepIndicatorRow}>
                      <View
                        style={[
                          styles.stepDot,
                          isPassed && styles.stepDotPassed,
                          isCurrent && styles.stepDotCurrent,
                        ]}
                      >
                        {isPassed && !isCurrent ? (
                          <Ionicons name="checkmark" size={11} color="#FFFFFF" />
                        ) : (
                          <View
                            style={[
                              styles.stepInnerDot,
                              isCurrent && styles.stepInnerDotCurrent,
                            ]}
                          />
                        )}
                      </View>
                      {idx < arr.length - 1 && (
                        <View
                          style={[
                            styles.stepLine,
                            currentIdx > stepIdx && styles.stepLinePassed,
                          ]}
                        />
                      )}
                    </View>
                    <Text
                      style={[
                        styles.stepLabel,
                        isCurrent && styles.stepLabelCurrent,
                        isPassed && styles.stepLabelPassed,
                      ]}
                      numberOfLines={1}
                    >
                      {step.label}
                    </Text>
                  </View>
                );
              })}
            </View>

            {booking.status === "PARTNER_EN_ROUTE" && (
              <View style={styles.etaNotice}>
                <Ionicons name="bicycle" size={16} color="#B45309" />
                <Text style={styles.etaText}>
                  Specialist is on the way{etaText ? ` • Estimated arrival: ${etaText.toLowerCase()}` : ""}
                </Text>
              </View>
            )}

            {booking.status === "PARTNER_ARRIVED" && (
              <View style={[styles.etaNotice, { backgroundColor: "#FEF2F2", borderColor: "#FECACA" }]}>
                <Ionicons name="location" size={16} color="#DC2626" />
                <Text style={[styles.etaText, { color: "#991B1B" }]}>
                  Specialist has arrived at your doorstep
                </Text>
              </View>
            )}

            {booking.status === "IN_PROGRESS" && !isStaleUnfinished && (
              <View style={[styles.etaNotice, { backgroundColor: "#EFF6FF", borderColor: "#BFDBFE" }]}>
                <Ionicons name="time" size={16} color="#1D4ED8" />
                <Text style={[styles.etaText, { color: "#1E40AF" }]}>
                  Service is currently in progress at your address
                </Text>
              </View>
            )}
          </View>
        )}

        {/* Real-time Map & Partner Heading/Speed Telemetry (ZA-CUS-015 / ZA-MAP-004) */}
        {!isEnded && (booking.status === "PARTNER_EN_ROUTE" || booking.status === "PARTNER_ARRIVED") && (
          <View style={styles.liveMapCard}>
            <View style={styles.liveMapHeader}>
              <View style={{ flexDirection: "row", alignItems: "center" }}>
                <View style={styles.livePulseDot} />
                <Text style={styles.liveMapTitle}>LIVE SPECIALIST RADAR</Text>
              </View>
              {partnerLoc?.speedKmph !== undefined && partnerLoc.speedKmph > 0 ? (
                <View style={styles.speedBadge}>
                  <Ionicons name="speedometer-outline" size={13} color="#0D5C58" />
                  <Text style={styles.speedBadgeText}>{partnerLoc.speedKmph} km/h</Text>
                </View>
              ) : null}
            </View>

            {mapCenter ? (
            <View style={styles.mapViewport}>
              <InteractiveTileMap
                center={mapCenter}
                style={{ flex: 1 }}
                initialZoom={15}
                destinationMarker={destCoords ? { lat: destCoords.lat, lng: destCoords.lng, label: "Home" } : undefined}
                partnerMarker={
                  partnerCoords
                    ? {
                        lat: partnerCoords.lat,
                        lng: partnerCoords.lng,
                        bearing: partnerLoc.bearing ?? 0,
                        speedKmph: partnerLoc.speedKmph,
                      }
                    : undefined
                }
              />
            </View>

            ) : (
              <Text style={styles.noLocationText} testID="booking-no-location">
                Live location isn't available yet. Status updates will appear here.
              </Text>
            )}
            {mapCenter && !hasPartnerCoords ? (
              <Text style={styles.noLocationText} testID="booking-no-partner-location">
                The specialist's live location hasn't been shared yet.
              </Text>
            ) : null}

            <View style={styles.telemetryFooter}>
              <View style={styles.telemetryItem}>
                <Ionicons name="compass-outline" size={14} color="#64748B" />
                <Text style={styles.telemetryLabel}>
                  Heading: <Text style={styles.telemetryValue}>{typeof partnerLoc?.bearing === "number" ? `${Math.round(partnerLoc.bearing)}°` : "—"}</Text>
                </Text>
              </View>
              <View style={styles.telemetryDivider} />
              <View style={styles.telemetryItem}>
                <Ionicons name="navigate-outline" size={14} color="#64748B" />
                <Text style={styles.telemetryLabel}>
                  Speed: <Text style={styles.telemetryValue}>{partnerLoc?.speedKmph ? `${partnerLoc.speedKmph} km/h` : "—"}</Text>
                </Text>
              </View>
              <View style={styles.telemetryDivider} />
              <View style={styles.telemetryItem}>
                <Ionicons name="time-outline" size={14} color="#64748B" />
                <Text style={styles.telemetryLabel}>
                  ETA: <Text style={styles.telemetryValue}>{etaText ?? "—"}</Text>
                </Text>
              </View>
            </View>
          </View>
        )}

        {/* Society Gate Pass Card */}
        {gatePassData && gatePassData.gatePassCode ? (
          <View style={styles.societyGateCard} testID="customer-society-gate-pass">
            <View style={styles.societyGateHeader}>
              <View style={styles.societyGateIconBadge}>
                <Ionicons name="shield-checkmark" size={18} color="#0D5C58" />
              </View>
              <View style={{ flex: 1, marginLeft: 10 }}>
                <Text style={styles.societyGateTitle}>
                  {gatePassData.societyName || "Society"} • Visitor Pass
                </Text>
                <Text style={styles.societyGateSub}>
                  Gate System: {(gatePassData.gateEntrySystem || "MY_GATE").replace(/_/g, " ")}
                </Text>
              </View>
              <View
                style={[
                  styles.gateStatusPill,
                  gatePassData.status === "GATE_CLEARED" ? styles.gateStatusPillCleared : styles.gateStatusPillApproved,
                ]}
              >
                <Text
                  style={[
                    styles.gateStatusPillText,
                    gatePassData.status === "GATE_CLEARED" ? styles.gateStatusClearedText : styles.gateStatusApprovedText,
                  ]}
                >
                  {gatePassData.status === "GATE_CLEARED" ? "Security Cleared" : "Pre-Approved"}
                </Text>
              </View>
            </View>

            <View style={styles.societyGateCodeWrap}>
              <Text style={styles.societyGateCodeLabel}>Visitor Pass Code for Security Guard</Text>
              <Text style={styles.societyGateCodeDigits} testID="customer-gate-pass-code">
                {gatePassData.gatePassCode.length >= 6
                  ? `${gatePassData.gatePassCode.slice(0, 3)} ${gatePassData.gatePassCode.slice(3)}`
                  : gatePassData.gatePassCode}
              </Text>
              {gatePassData.towerOrBlock ? (
                <Text style={styles.societyGateTower}>
                  {gatePassData.towerOrBlock} • Flat {gatePassData.flatNumber || "Unit"}
                </Text>
              ) : null}
            </View>

            {gatePassData.gateInstructions ? (
              <View style={styles.societyGateNotesWrap}>
                <Ionicons name="information-circle-outline" size={14} color="#0D5C58" />
                <Text style={styles.societyGateNotesText}>
                  {gatePassData.gateInstructions}
                </Text>
              </View>
            ) : null}

            <View style={styles.societyGateActions}>
              <TouchableOpacity
                style={styles.societyGateActionBtn}
                onPress={() => {
                  if (Platform.OS === "web") {
                    try {
                      (navigator as any).clipboard?.writeText(gatePassData.gatePassCode);
                      Alert.alert("Code Copied", `Gate Pass Code ${gatePassData.gatePassCode} copied to clipboard!`);
                    } catch {
                      Alert.alert("Visitor Code", `Your gate pass code is ${gatePassData.gatePassCode}`);
                    }
                  } else {
                    Share.share({
                      title: `Visitor Gate Pass — ${gatePassData.societyName || "Society"}`,
                      message: `ZoAssist Specialist Entry Code for ${gatePassData.societyName || "Society"}: ${gatePassData.gatePassCode}. Flat: ${gatePassData.flatNumber || "Unit"}${gatePassData.towerOrBlock ? ` (${gatePassData.towerOrBlock})` : ""}`,
                    }).catch(() => {});
                  }
                }}
                activeOpacity={0.8}
                testID="share-gate-pass-btn"
              >
                <Ionicons name="share-social-outline" size={16} color="#0D5C58" />
                <Text style={styles.societyGateActionText}>Share with Guard / Pre-Approve</Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : null}

        {/* Doorstep Check-In Start OTP Card */}
        {!isEnded && (booking.status === "PARTNER_ARRIVED" || booking.status === "PARTNER_EN_ROUTE") && Boolean(booking.startOtp) && (
          <View style={styles.otpCard}>
            <View style={styles.otpCardHeader}>
              <View style={styles.otpIconBadge}>
                <Ionicons name="key" size={18} color="#0D5C58" />
              </View>
              <View style={{ flex: 1, marginLeft: 10 }}>
                <Text style={styles.otpCardTitle}>Check-In Verification Code</Text>
                <Text style={styles.otpCardSub}>Share this 4-digit code with your specialist to start service</Text>
              </View>
            </View>
            <View style={styles.otpNumberContainer}>
              <Text style={styles.otpDigits}>{booking.startOtp}</Text>
            </View>
            <View style={styles.otpSecurityNotice}>
              <Ionicons name="shield-checkmark-outline" size={14} color="#0D5C58" />
              <Text style={styles.otpSecurityText}>Verified Check-In • Prevents premature start</Text>
            </View>
          </View>
        )}

        {/* Partner-requested extension awaiting the customer's answer */}
        {!isEnded && pendingPartnerExtension && firebaseToken && (
          <PendingExtensionCard
            bookingId={booking.bookingId}
            extension={pendingPartnerExtension}
            token={firebaseToken}
            onResolved={async () => {
              await queryClient.invalidateQueries({ queryKey: ["booking", rawBookingId] });
              await refetch();
            }}
          />
        )}

        {/* Service Completion End OTP Card */}
        {!isEnded && !isStaleUnfinished && booking.status === "IN_PROGRESS" && Boolean(booking.endOtp) && (
          <View style={[styles.otpCard, { borderColor: "#93C5FD", backgroundColor: "#F0FDF4" }]}>
            <View style={styles.otpCardHeader}>
              <View style={[styles.otpIconBadge, { backgroundColor: "#DBEAFE" }]}>
                <Ionicons name="checkmark-done-circle" size={20} color="#1D4ED8" />
              </View>
              <View style={{ flex: 1, marginLeft: 10 }}>
                <Text style={[styles.otpCardTitle, { color: "#1E3A8A" }]}>Completion Verification Code</Text>
                <Text style={styles.otpCardSub}>Share with specialist ONLY after inspecting completed work</Text>
              </View>
            </View>
            <View style={[styles.otpNumberContainer, { borderColor: "#86EFAC", backgroundColor: "#FFFFFF" }]}>
              <Text style={[styles.otpDigits, { color: "#15803D" }]}>{booking.endOtp}</Text>
            </View>
            <View style={styles.otpSecurityNotice}>
              <Ionicons name="lock-closed-outline" size={14} color="#15803D" />
              <Text style={[styles.otpSecurityText, { color: "#166534" }]}>Secure Handover • Finalizes task delivery and invoice</Text>
            </View>
          </View>
        )}

        {/* In-Service Duration Extension Card */}
        {!isEnded && !isStaleUnfinished && booking.status === "IN_PROGRESS" && (
          <View style={styles.extensionCard}>
            <View style={styles.extensionHeader}>
              <View style={styles.extensionIconBadge}>
                <Ionicons name="time" size={18} color="#0D5C58" />
              </View>
              <View style={{ flex: 1, marginLeft: 10 }}>
                <Text style={styles.extensionTitle}>Need More Time? Extend Service</Text>
                <Text style={styles.extensionSub}>
                  Add extra minutes to your ongoing service. Specialist availability and pro-rated billing update instantly.
                </Text>
              </View>
            </View>

            {Boolean(booking.totalExtensionMinutes && booking.totalExtensionMinutes > 0) && (
              <View style={styles.extensionActiveBanner}>
                <Ionicons name="checkmark-circle" size={14} color="#059669" />
                <Text style={styles.extensionActiveText}>
                  Extended by +{booking.totalExtensionMinutes} mins (New completion: {booking.scheduledWindowEnd})
                </Text>
              </View>
            )}

            <View style={styles.extensionChipsRow}>
              {[15, 30, 45, 60].map((mins) => {
                const isCurrentExtending = extendingDuration === mins;
                return (
                  <TouchableOpacity
                    key={mins}
                    style={[
                      styles.extensionChip,
                      isCurrentExtending && { backgroundColor: "#CCFBF1", borderColor: "#0D5C58" },
                    ]}
                    onPress={() => handleExtendBooking(mins)}
                    disabled={extendingDuration !== null}
                  >
                    {isCurrentExtending ? (
                      <ActivityIndicator size="small" color="#0D5C58" />
                    ) : (
                      <>
                        <Text style={styles.extensionChipText}>+{mins} min</Text>
                        <Text style={styles.extensionChipSub}>
                          {mins === 15 ? "Quick" : mins === 30 ? "Standard" : mins === 45 ? "Deep" : "Extended"}
                        </Text>
                      </>
                    )}
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
        )}

        {/* Pending Payment Notice Banner */}
        {isPendingPayment && (
          <View style={[styles.specialistCard, { backgroundColor: "#FEF9C3", borderColor: "#FDE047" }]}>
            <View style={[styles.specialistAvatar, { backgroundColor: "#FEF08A" }]}>
              <Ionicons name="card" size={20} color="#854D0E" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[styles.specialistName, { color: "#854D0E" }]}>Payment Required</Text>
              <Text style={{ fontSize: 12, fontFamily: "Inter_400Regular", color: "#A16207", marginTop: 2 }}>
                Please complete payment below to confirm your booking and dispatch a verified specialist.
              </Text>
            </View>
          </View>
        )}

        {/* Assigned Specialist Profile (if assigned and confirmed) */}
        {!isPendingPayment && !isEnded && booking.assignedPartner?.name && (
          <View style={styles.specialistCard}>
            <View style={styles.specialistAvatar}>
              <Text style={styles.avatarInitial}>
                {booking.assignedPartner.name.charAt(0).toUpperCase()}
              </Text>
            </View>
            <View style={{ flex: 1 }}>
              <View style={styles.specialistRow}>
                <Text style={styles.specialistName}>{booking.assignedPartner.name}</Text>
                <View style={styles.verifiedChip}>
                  <Ionicons name="shield-checkmark" size={12} color="#0D5C58" />
                  <Text style={styles.verifiedText}>Verified</Text>
                </View>
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", marginTop: 2 }}>
                {workerRating ? <Ionicons name="star" size={13} color="#F59E0B" style={{ marginRight: 4 }} /> : null}
                <Text style={styles.specialistRating}>
                  {workerRating ? `${workerRating} • ` : ""}Verified home specialist
                </Text>
              </View>
            </View>
            {booking.assignedPartner.phone && (
              <TouchableOpacity
                style={styles.callSpecialistBtn}
                onPress={() => {
                  void Linking.openURL(`tel:${booking.assignedPartner!.phone}`);
                }}
              >
                <Ionicons name="call" size={16} color="#FFFFFF" />
              </TouchableOpacity>
            )}
          </View>
        )}

        {/* Schedule & Address Details */}
        <View style={styles.infoCard}>
          <View style={styles.infoRow}>
            <Ionicons
              name={booking.isInstant || booking.bookingType === "INSTANT" ? "flash" : "calendar-outline"}
              size={18}
              color={booking.isInstant || booking.bookingType === "INSTANT" ? "#B45309" : BRAND}
            />
            <View style={{ flex: 1, marginLeft: 10 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Text style={styles.infoLabel}>
                  {booking.isInstant || booking.bookingType === "INSTANT"
                    ? "Express Instant Dispatch"
                    : "Scheduled Date & Time Window"}
                </Text>
                {booking.isInstant || booking.bookingType === "INSTANT" ? (
                  <View style={styles.instantTagBadge}>
                    <Text style={styles.instantTagText}>⚡ INSTANT</Text>
                  </View>
                ) : null}
              </View>
              <Text style={styles.infoValue}>
                {formatBookingSchedule(booking.scheduledDate, booking.scheduledWindowStart, booking.scheduledWindowEnd)}
              </Text>
              {booking.rescheduleCount && booking.rescheduleCount > 0 ? (
                <Text style={styles.rescheduledNoticeText}>
                  Rescheduled ({booking.rescheduleCount}x)
                </Text>
              ) : null}
            </View>
          </View>

          <View style={styles.infoDivider} />

          <View style={styles.infoRow}>
            <Ionicons name="location-outline" size={18} color={BRAND} />
            <View style={{ flex: 1, marginLeft: 10 }}>
              <Text style={styles.infoLabel}>Service Address</Text>
              {typeof booking.address === "string" ? (
                <Text style={styles.infoValue}>{booking.address}</Text>
              ) : (
                <>
                  <Text style={styles.infoValue}>
                    {booking.address?.flatOrHouse || ""}{booking.address?.societyOrBuilding ? `, ${booking.address.societyOrBuilding}` : ""}
                  </Text>
                  <Text style={styles.infoSubValue}>
                    {booking.address?.locality || ""}{booking.address?.city ? `, ${booking.address.city}` : ""}{booking.address?.pinCode ? ` - ${booking.address.pinCode}` : ""}
                  </Text>
                  {booking.address?.contactName ? (
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 5, marginTop: 4 }}>
                      <Ionicons name="person-circle-outline" size={14} color="#0891B2" />
                      <Text style={{ fontSize: 12, fontFamily: "Inter_600SemiBold", color: "#0891B2" }}>
                        For: {booking.address.contactName}{booking.address.contactPhone ? ` • ${booking.address.contactPhone}` : ""}
                      </Text>
                    </View>
                  ) : null}
                </>
              )}
              {booking.specialInstructions ? (
                <Text style={styles.notesText}>Instructions: {booking.specialInstructions}</Text>
              ) : null}
            </View>
          </View>
        </View>

        {/* Itemized Rate, Quantity & Billable Duration */}
        <View style={styles.itemizedCard}>
          <Text style={styles.cardHeaderTitle}>Itemized Rate, Quantity & Billable Duration</Text>

          {(() => {
            const resolvedItems = Array.isArray(booking.items) && booking.items.length > 0
              ? booking.items
              : (booking as any).serviceName
                ? [{
                    serviceId: (booking as any).serviceId || "service",
                    serviceName: (booking as any).serviceName,
                    taskOptionId: "default",
                    taskOptionName: "Scheduled Service",
                    qty: 1,
                    unitPaise: booking.subtotalPaise || booking.totalPaise || 0,
                    totalPaise: booking.totalPaise || 0,
                    addOns: [],
                  }]
                : [];

            if (resolvedItems.length === 0) {
              return (
                <View style={styles.itemRow}>
                  <View style={{ flex: 1, paddingRight: 8 }}>
                    <Text style={styles.itemTitle}>Scheduled Home Service Task</Text>
                    <Text style={styles.itemRateSub}>Standard booked visit</Text>
                  </View>
                  <Text style={styles.itemPriceText}>{formatINR(booking.totalPaise || 0)}</Text>
                </View>
              );
            }

            return resolvedItems.map((item, idx) => {
              const hasAddOns = Array.isArray(item.addOns) && item.addOns.length > 0;
              return (
                <View key={idx} style={[styles.itemRow, idx > 0 && styles.itemRowBorder]}>
                  <View style={{ flex: 1, paddingRight: 8 }}>
                    <Text style={styles.itemTitle}>{item.serviceName} — {item.taskOptionName}</Text>
                    <Text style={styles.itemRateSub}>
                      Rate: {formatINR(item.unitPaise)} × {item.qty} {item.taskOptionName?.includes("Hour") ? "hrs" : "task"}
                    </Text>
                    {hasAddOns && (
                      <Text style={styles.itemAddonSub}>
                        + {item.addOns?.map((a) => `${a.name} (${formatINR(a.unitPaise)})`).join(", ")}
                      </Text>
                    )}
                  </View>
                  <Text style={styles.itemPriceText}>{formatINR(item.totalPaise)}</Text>
                </View>
              );
            });
          })()}
        </View>

        {/* Final Invoice Summary */}
        <View style={styles.invoiceCard}>
          <Text style={styles.cardHeaderTitle}>
            {isPendingPayment ? "Invoice & Payment Summary" : "Final Invoice Summary"}
          </Text>

          <View style={styles.summaryRow}>
            <Text style={styles.summaryLabel}>Confirmed Subtotal</Text>
            <Text style={styles.summaryVal}>{formatINR(booking.subtotalPaise)}</Text>
          </View>

          {booking.discountPaise > 0 && (
            <View style={styles.summaryRow}>
              <Text style={[styles.summaryLabel, { color: "#15803D" }]}>Promotional Discount</Text>
              <Text style={[styles.summaryVal, { color: "#15803D" }]}>- {formatINR(booking.discountPaise)}</Text>
            </View>
          )}

          {/* Active Duration Extensions in Bill Summary */}
          {Array.isArray(booking.extensions) && booking.extensions.length > 0 && (
            booking.extensions.map((ext: any, idx: number) => (
              <View key={`ext-${idx}`} style={styles.summaryRow}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                  <Ionicons name="time-outline" size={14} color="#0D5C58" />
                  <Text style={[styles.summaryLabel, { color: "#0D5C58" }]}>
                    Duration Extension (+{ext.durationMinutes}m)
                  </Text>
                </View>
                <Text style={[styles.summaryVal, { color: "#0D5C58" }]}>
                  +{formatINR(ext.totalAdditionalPaise)}
                </Text>
              </View>
            ))
          )}

          <View style={styles.summaryRow}>
            <Text style={styles.summaryLabel}>Platform & Safety Fee</Text>
            <Text style={styles.summaryVal}>{formatINR(booking.serviceFeePaise || 1900)}</Text>
          </View>

          <View style={styles.summaryDivider} />

          <View style={styles.summaryRow}>
            <Text style={styles.finalPaidLabel}>
              {payment.label}
            </Text>
            <Text
              style={[
                styles.finalPaidVal,
                payment.tone === "due" && { color: "#B45309" },
                payment.tone === "ended" && { color: "#DC2626" },
              ]}
            >
              {formatINR(booking.totalPaise)}
            </Text>
          </View>

          <Text style={styles.paidMethodSub}>
            {payment.note}
          </Text>
        </View>

        {/* Rating & Feedback Card (E05) */}
        {isCompleted && (
          <View style={styles.reviewCard}>
            <Text style={styles.reviewCardTitle}>Rate Your Experience & Specialist</Text>
            <Text style={styles.reviewCardSub}>
              How was your service with {booking.assignedPartner?.name || "your specialist"}?
            </Text>

            {reviewSubmitted ? (
              <View style={styles.reviewSuccessBox}>
                <Ionicons name="checkmark-circle" size={24} color="#15803D" />
                <View style={{ flex: 1, marginLeft: 10 }}>
                  <Text style={styles.reviewSuccessTitle}>Review Submitted</Text>
                  <Text style={styles.reviewSuccessSub}>
                    Thank you for rating your service {rating}/5 stars. Your feedback helps maintain our high standards.
                  </Text>
                </View>
              </View>
            ) : (
              <View>
                <View style={styles.starsRow}>
                  {[1, 2, 3, 4, 5].map((star) => (
                    <TouchableOpacity
                      key={star}
                      onPress={() => setRating(star)}
                      style={styles.starBtn}
                      activeOpacity={0.7}
                    >
                      <Ionicons
                        name={star <= rating ? "star" : "star-outline"}
                        size={32}
                        color={star <= rating ? "#F59E0B" : "#CBD5E1"}
                      />
                    </TouchableOpacity>
                  ))}
                </View>

                {/* Quick tags */}
                <View style={styles.tagsRow}>
                  {["On Time", "Thorough Cleaning", "Professional", "Polite & Courteous"].map((tag) => {
                    const isSelected = selectedTags.includes(tag);
                    return (
                      <TouchableOpacity
                        key={tag}
                        style={[styles.tagChip, isSelected && styles.tagChipSelected]}
                        onPress={() => {
                          setSelectedTags((prev) =>
                            isSelected ? prev.filter((t) => t !== tag) : [...prev, tag]
                          );
                        }}
                      >
                        <Text style={[styles.tagText, isSelected && styles.tagTextSelected]}>
                          {tag}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>

                <TextInput
                  style={styles.reviewInput}
                  placeholder="Share details about the service (optional)..."
                  placeholderTextColor="#94A3B8"
                  value={reviewText}
                  onChangeText={setReviewText}
                  multiline
                  numberOfLines={3}
                />

                <TouchableOpacity
                  style={[styles.submitReviewBtn, submittingReview && { opacity: 0.6 }]}
                  onPress={handleSubmitReview}
                  disabled={submittingReview}
                  activeOpacity={0.85}
                >
                  {submittingReview ? (
                    <ActivityIndicator color="#fff" size="small" />
                  ) : (
                    <Text style={styles.submitReviewText}>Submit Rating & Review</Text>
                  )}
                </TouchableOpacity>
              </View>
            )}
          </View>
        )}

        {/* Action Buttons */}
        <View style={styles.actionsGroup}>
          {isPendingPayment && (
            <>
              <TouchableOpacity
                style={styles.payNowBtn}
                onPress={handlePayNow}
                disabled={paying || reconciling}
                activeOpacity={0.85}
              >
                {paying ? (
                  <ActivityIndicator color="#fff" size="small" />
                ) : (
                  <>
                    <Ionicons name="card-outline" size={18} color="#fff" style={{ marginRight: 8 }} />
                    <Text style={styles.payNowBtnText}>Complete Payment · {formatINR(booking.totalPaise)}</Text>
                  </>
                )}
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.payNowBtn,
                  { backgroundColor: "#F1F5F9", borderWidth: 1, borderColor: "#CBD5E1", marginTop: 8 },
                ]}
                onPress={handleReconcilePayment}
                disabled={reconciling || paying}
                activeOpacity={0.85}
              >
                {reconciling ? (
                  <ActivityIndicator color={BRAND} size="small" />
                ) : (
                  <>
                    <Ionicons name="refresh-outline" size={18} color={BRAND} style={{ marginRight: 8 }} />
                    <Text style={[styles.payNowBtnText, { color: BRAND }]}>Already Paid? Check Status</Text>
                  </>
                )}
              </TouchableOpacity>
            </>
          )}

          {((booking.status === "CANCELLED" && booking.totalPaise > 0) || (isAssignmentFailed && isPaid)) && (
            <TouchableOpacity
              testID="request-refund-btn"
              style={[
                styles.payNowBtn,
                { backgroundColor: "#EFF6FF", borderWidth: 1, borderColor: "#BFDBFE", marginBottom: 8 },
              ]}
              onPress={handleRequestRefund}
              disabled={requestingRefund}
              activeOpacity={0.85}
            >
              {requestingRefund ? (
                <ActivityIndicator color="#2563EB" size="small" />
              ) : (
                <>
                  <Ionicons name="cash-outline" size={18} color="#2563EB" style={{ marginRight: 8 }} />
                  <Text style={[styles.payNowBtnText, { color: "#2563EB" }]}>
                    {isAssignmentFailed ? "Request Full Refund" : "Check Refund Status"}
                  </Text>
                </>
              )}
            </TouchableOpacity>
          )}

          {isAssignmentFailed && (
            <>
              {isPaid ? (
                <TouchableOpacity
                  testID="choose-new-slot-footer-btn"
                  style={[styles.payNowBtn, { backgroundColor: BRAND, marginBottom: 8 }]}
                  onPress={() => {
                    const initialDate = recoveryOptions[0]?.date || (() => {
                      const tomorrow = new Date();
                      tomorrow.setDate(tomorrow.getDate() + 1);
                      return `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, "0")}-${String(tomorrow.getDate()).padStart(2, "0")}`;
                    })();
                    setRescheduleDate(initialDate);
                    setShowRescheduleModal(true);
                  }}
                  activeOpacity={0.85}
                >
                  <Ionicons name="calendar-outline" size={18} color="#fff" style={{ marginRight: 8 }} />
                  <Text style={styles.payNowBtnText}>Choose New Time Slot</Text>
                </TouchableOpacity>
              ) : (
                <TouchableOpacity
                  testID="reschedule-booking-btn"
                  style={[
                    styles.payNowBtn,
                    { backgroundColor: "#F8FAFC", borderWidth: 1.5, borderColor: BRAND, marginBottom: 8 },
                  ]}
                  onPress={() => {
                    const tomorrow = new Date();
                    tomorrow.setDate(tomorrow.getDate() + 1);
                    const iso = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, "0")}-${String(tomorrow.getDate()).padStart(2, "0")}`;
                    setRescheduleDate(iso);
                    setShowRescheduleModal(true);
                  }}
                  activeOpacity={0.85}
                >
                  <Ionicons name="calendar-outline" size={18} color={BRAND} style={{ marginRight: 8 }} />
                  <Text style={[styles.payNowBtnText, { color: BRAND }]}>Reschedule Booking</Text>
                </TouchableOpacity>
              )}

              <TouchableOpacity
                testID="retry-dispatch-btn"
                style={[
                  styles.payNowBtn,
                  isPaid
                    ? { backgroundColor: "#F8FAFC", borderWidth: 1.5, borderColor: BRAND, marginBottom: 8 }
                    : { backgroundColor: BRAND, marginBottom: 8 },
                ]}
                onPress={handleRetryDispatch}
                disabled={retryingDispatch}
                activeOpacity={0.85}
              >
                {retryingDispatch ? (
                  <ActivityIndicator color={isPaid ? BRAND : "#fff"} size="small" />
                ) : (
                  <>
                    <Ionicons name="flash" size={18} color={isPaid ? BRAND : "#fff"} style={{ marginRight: 8 }} />
                    <Text style={[styles.payNowBtnText, isPaid ? { color: BRAND } : null]}>Retry Finding Specialist</Text>
                  </>
                )}
              </TouchableOpacity>
            </>
          )}

          {canReschedule && !isAssignmentFailed && (
            <TouchableOpacity
              testID="reschedule-booking-btn"
              style={[
                styles.payNowBtn,
                { backgroundColor: "#F8FAFC", borderWidth: 1.5, borderColor: BRAND, marginBottom: 8 },
              ]}
              onPress={() => {
                const tomorrow = new Date();
                tomorrow.setDate(tomorrow.getDate() + 1);
                const iso = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, "0")}-${String(tomorrow.getDate()).padStart(2, "0")}`;
                setRescheduleDate(iso);
                setShowRescheduleModal(true);
              }}
              activeOpacity={0.85}
            >
              <Ionicons name="calendar-outline" size={18} color={BRAND} style={{ marginRight: 8 }} />
              <Text style={[styles.payNowBtnText, { color: BRAND }]}>Reschedule Booking</Text>
            </TouchableOpacity>
          )}

          <TouchableOpacity
            style={styles.downloadPdfBtn}
            onPress={handleDownloadInvoice}
            activeOpacity={0.85}
          >
            <Ionicons name="document-text-outline" size={18} color="#fff" style={{ marginRight: 6 }} />
            <Text style={styles.downloadPdfText}>Download Invoice PDF</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.reportIssueBtn}
            onPress={() => router.push(`/support?bookingId=${booking.bookingId}`)}
            activeOpacity={0.85}
          >
            <Text style={styles.reportIssueText}>Report a Billing or Service Issue</Text>
          </TouchableOpacity>

          {canCancel && (
            <TouchableOpacity
              style={styles.cancelLinkBtn}
              onPress={handleCancelBooking}
              disabled={cancelling}
            >
              {cancelling ? (
                <ActivityIndicator color="#DC2626" />
              ) : (
                <Text style={styles.cancelLinkText}>Cancel Booking</Text>
              )}
            </TouchableOpacity>
          )}
        </View>

        <View style={{ height: 40 }} />
      </ScrollView>

      {/* Reschedule Modal */}
      <Modal
        visible={showRescheduleModal}
        animationType="slide"
        transparent={true}
        onRequestClose={() => setShowRescheduleModal(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.modalTitle}>Reschedule Booking</Text>
                <Text style={styles.modalSub}>
                  Select a new date and available arrival window.
                </Text>
              </View>
              <TouchableOpacity
                onPress={() => setShowRescheduleModal(false)}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                accessibilityRole="button"
                accessibilityLabel="Close reschedule dialog"
              >
                <Ionicons name="close-circle" size={26} color={MUTED} />
              </TouchableOpacity>
            </View>

            {/* Date selection row (upcoming 7 days) */}
            <Text style={styles.modalSectionLabel}>1. SELECT DATE</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.rescheduleDaysRow}>
              {Array.from({ length: 7 }, (_, i) => {
                const d = new Date();
                d.setDate(d.getDate() + i + 1);
                const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
                const dow = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()];
                const active = rescheduleDate === iso;
                return (
                  <TouchableOpacity
                    key={iso}
                    testID={`reschedule-day-${iso}`}
                    style={[styles.rescheduleDayBtn, active && styles.rescheduleDayBtnActive]}
                    onPress={() => {
                      setRescheduleDate(iso);
                      setRescheduleSlot(null);
                    }}
                  >
                    <Text style={[styles.rescheduleDowText, active && styles.rescheduleDayTextActive]}>{dow}</Text>
                    <Text style={[styles.rescheduleDomText, active && styles.rescheduleDayTextActive]}>{d.getDate()}</Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>

            {/* Slot selection */}
            <Text style={styles.modalSectionLabel}>2. SELECT ARRIVAL WINDOW</Text>
            {loadingSlots ? (
              <ActivityIndicator color={BRAND} style={{ marginVertical: 20 }} />
            ) : availableSlots.length === 0 ? (
              <Text style={styles.modalEmptySlotsText}>No available slots on this date.</Text>
            ) : (
              <ScrollView style={{ maxHeight: 200 }} showsVerticalScrollIndicator={false}>
                {availableSlots.map((s: any) => {
                  const active = rescheduleSlot?.id === s.id;
                  return (
                    <TouchableOpacity
                      key={s.id}
                      testID={`reschedule-slot-${s.id}`}
                      style={[styles.rescheduleSlotCard, active && styles.rescheduleSlotCardActive]}
                      onPress={() => setRescheduleSlot(s)}
                    >
                      <Text style={[styles.rescheduleSlotText, active && { color: BRAND, fontFamily: "Inter_700Bold" }]}>
                        {s.windowStart} – {s.windowEnd}
                      </Text>
                      {active && <Ionicons name="checkmark-circle" size={18} color={BRAND} />}
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            )}

            {/* Confirm button */}
            <TouchableOpacity
              testID="confirm-reschedule-submit-btn"
              style={[
                styles.confirmRescheduleBtn,
                (!rescheduleSlot || rescheduling) && styles.confirmRescheduleBtnDisabled,
              ]}
              onPress={handleConfirmReschedule}
              disabled={!rescheduleSlot || rescheduling}
            >
              {rescheduling ? (
                <ActivityIndicator color="#fff" size="small" />
              ) : (
                <Text style={styles.confirmRescheduleBtnText}>Confirm Reschedule</Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  updatedText: { marginTop: 6, fontSize: 11, fontFamily: "Inter_500Medium", color: "#64748B" },
  staleNotice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: "#FFFBEB",
    borderWidth: 1,
    borderColor: "#FDE68A",
  },
  staleNoticeText: { flexShrink: 1, fontSize: 12, fontFamily: "Inter_600SemiBold", color: "#92400E" },
  noLocationText: { fontSize: 13, fontFamily: "Inter_500Medium", color: "#64748B", paddingHorizontal: 14, paddingVertical: 10 },
  container: { flex: 1, backgroundColor: SURFACE },
  centerContainer: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, backgroundColor: "#fff" },
  loadingText: { marginTop: 12, fontSize: 14, fontFamily: "Inter_500Medium", color: MUTED },
  errorTitle: { fontSize: 18, fontFamily: "Inter_700Bold", color: INK, marginTop: 12 },
  errorSub: { fontSize: 13, fontFamily: "Inter_400Regular", color: MUTED, textAlign: "center", marginTop: 4 },
  retryBtn: { marginTop: 16, backgroundColor: BRAND, paddingHorizontal: 20, paddingVertical: 10, borderRadius: 8 },
  retryBtnText: { color: "#fff", fontFamily: "Inter_600SemiBold", fontSize: 13 },
  backBtn: { marginTop: 10 },
  backBtnText: { color: MUTED, fontFamily: "Inter_500Medium", fontSize: 13 },

  /* Top Nav */
  topNav: {
    backgroundColor: "#fff",
    borderBottomWidth: 1,
    borderBottomColor: LINE,
  },
  navRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
    paddingVertical: 14,
  },
  navHeaderTitle: {
    fontSize: 18,
    fontFamily: "Inter_700Bold",
    color: INK,
    letterSpacing: -0.3,
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#F1F5F9",
  },

  /* SOS Nav Button */
  sosNavBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "#DC2626",
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    minHeight: 32,
  },
  sosNavText: {
    color: "#FFFFFF",
    fontFamily: "Inter_700Bold",
    fontSize: 12,
    letterSpacing: 0.3,
  },

  /* Emergency Banner */
  emergencyBanner: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FEF2F2",
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: "#FCA5A5",
    padding: 12,
    marginBottom: 16,
    minHeight: 52,
  },
  emergencyIconBadge: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "#FEE2E2",
    alignItems: "center",
    justifyContent: "center",
  },
  emergencyBannerTitle: {
    fontSize: 13,
    fontFamily: "Inter_700Bold",
    color: "#991B1B",
  },
  emergencyBannerSub: {
    fontSize: 11,
    fontFamily: "Inter_500Medium",
    color: "#B91C1C",
    marginTop: 2,
  },
  sosPill: {
    backgroundColor: "#DC2626",
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  sosPillText: {
    color: "#FFFFFF",
    fontFamily: "Inter_700Bold",
    fontSize: 11,
    letterSpacing: 0.5,
  },

  scrollContent: { padding: 16 },

  /* Status Hero Card */
  statusCard: {
    backgroundColor: "#fff",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: LINE,
    padding: 24,
    alignItems: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 6,
    marginBottom: 16,
  },
  checkmarkCircle: {
    width: 52,
    height: 52,
    borderRadius: 26,
    borderWidth: 2.5,
    borderColor: "#15803D",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 14,
  },
  heroIconCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 14,
  },
  payNowBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: BRAND,
    paddingVertical: 14,
    borderRadius: 14,
    shadowColor: BRAND,
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.18,
    shadowRadius: 6,
    elevation: 3,
    marginBottom: 10,
  },
  payNowBtnText: {
    color: "#fff",
    fontSize: 15,
    fontFamily: "Inter_700Bold",
  },
  statusMainTitle: {
    fontSize: 20,
    fontFamily: "Inter_800ExtraBold",
    color: INK,
    letterSpacing: -0.4,
    textAlign: "center",
  },
  statusBadgePill: {
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 100,
    marginTop: 10,
    marginBottom: 10,
  },
  statusBadgeText: {
    fontSize: 11,
    fontFamily: "Inter_800ExtraBold",
    letterSpacing: 0.8,
  },
  bookingIdSubtitle: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    textAlign: "center",
  },

  /* Specialist Card */
  specialistCard: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#fff",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: LINE,
    padding: 14,
    marginBottom: 16,
    gap: 12,
  },
  specialistAvatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "#E6F4F1",
    alignItems: "center",
    justifyContent: "center",
  },
  avatarInitial: {
    fontSize: 18,
    fontFamily: "Inter_700Bold",
    color: BRAND,
  },
  specialistRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  specialistName: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  verifiedChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    backgroundColor: "#E6F4F1",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  verifiedText: {
    fontSize: 10,
    fontFamily: "Inter_600SemiBold",
    color: "#0D5C58",
  },
  specialistRating: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    marginTop: 2,
  },

  /* Info Card */
  infoCard: {
    backgroundColor: "#fff",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: LINE,
    padding: 16,
    marginBottom: 16,
  },
  infoRow: { flexDirection: "row", alignItems: "flex-start" },
  infoLabel: { fontSize: 11, fontFamily: "Inter_600SemiBold", color: MUTED, textTransform: "uppercase", letterSpacing: 0.5 },
  infoValue: { fontSize: 13, fontFamily: "Inter_600SemiBold", color: INK, marginTop: 2 },
  infoSubValue: { fontSize: 12, fontFamily: "Inter_400Regular", color: MUTED, marginTop: 1 },
  notesText: { fontSize: 11, fontFamily: "Inter_500Medium", color: "#0D5C58", marginTop: 4 },
  infoDivider: { height: 1, backgroundColor: "#F1F5F9", marginVertical: 12 },

  /* Itemized Card */
  itemizedCard: {
    backgroundColor: "#fff",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: LINE,
    padding: 16,
    marginBottom: 16,
  },
  cardHeaderTitle: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    color: INK,
    marginBottom: 12,
  },
  itemRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    paddingVertical: 10,
  },
  itemRowBorder: {
    borderTopWidth: 1,
    borderTopColor: "#F1F5F9",
  },
  itemTitle: { fontSize: 13, fontFamily: "Inter_600SemiBold", color: INK },
  itemRateSub: { fontSize: 11, fontFamily: "Inter_400Regular", color: MUTED, marginTop: 2 },
  itemAddonSub: { fontSize: 11, fontFamily: "Inter_500Medium", color: BRAND, marginTop: 2 },
  itemPriceText: { fontSize: 14, fontFamily: "Inter_700Bold", color: INK },

  /* Invoice Card */
  invoiceCard: {
    backgroundColor: "#fff",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: LINE,
    padding: 16,
    marginBottom: 20,
  },
  summaryRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 8,
  },
  summaryLabel: { fontSize: 13, fontFamily: "Inter_400Regular", color: MUTED },
  summaryVal: { fontSize: 13, fontFamily: "Inter_600SemiBold", color: INK },
  summaryDivider: { height: 1, backgroundColor: LINE, marginVertical: 10 },
  finalPaidLabel: { fontSize: 14, fontFamily: "Inter_800ExtraBold", color: INK },
  finalPaidVal: { fontSize: 18, fontFamily: "Inter_800ExtraBold", color: BRAND },
  paidMethodSub: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    marginTop: 8,
  },

  /* Action Buttons */
  actionsGroup: { gap: 10 },
  downloadPdfBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: BRAND,
    paddingVertical: 14,
    borderRadius: 12,
  },
  downloadPdfText: {
    color: "#fff",
    fontFamily: "Inter_700Bold",
    fontSize: 14,
  },
  reportIssueBtn: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#fff",
    borderWidth: 1,
    borderColor: LINE,
    paddingVertical: 14,
    borderRadius: 12,
  },
  reportIssueText: {
    color: INK,
    fontFamily: "Inter_600SemiBold",
    fontSize: 14,
  },
  cancelLinkBtn: {
    alignItems: "center",
    paddingVertical: 10,
    marginTop: 4,
  },
  cancelLinkText: {
    color: "#DC2626",
    fontFamily: "Inter_600SemiBold",
    fontSize: 13,
  },

  /* Stepper Card */
  stepperCard: {
    backgroundColor: "#fff",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: LINE,
    padding: 16,
    marginBottom: 12,
  },
  stepperHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 14,
  },
  stepperTitle: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: MUTED,
    letterSpacing: 1,
  },
  livePulseBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    backgroundColor: "#FEF3C7",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 100,
  },
  livePulseDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: "#D97706",
  },
  livePulseText: {
    fontSize: 9,
    fontFamily: "Inter_700Bold",
    color: "#B45309",
    letterSpacing: 0.5,
  },
  stepperContainer: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
  },
  stepItem: {
    flex: 1,
    alignItems: "center",
  },
  stepIndicatorRow: {
    flexDirection: "row",
    alignItems: "center",
    width: "100%",
    justifyContent: "center",
  },
  stepDot: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: "#CBD5E1",
    backgroundColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
    zIndex: 2,
  },
  stepDotPassed: {
    borderColor: BRAND,
    backgroundColor: BRAND,
  },
  stepDotCurrent: {
    borderColor: BRAND,
    backgroundColor: "#FFFFFF",
  },
  stepInnerDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: "transparent",
  },
  stepInnerDotCurrent: {
    backgroundColor: BRAND,
  },
  stepLine: {
    position: "absolute",
    left: "50%",
    right: "-50%",
    height: 2,
    backgroundColor: "#E2E8F0",
    top: 10,
    zIndex: 1,
  },
  stepLinePassed: {
    backgroundColor: BRAND,
  },
  stepLabel: {
    fontSize: 10,
    fontFamily: "Inter_500Medium",
    color: MUTED,
    marginTop: 6,
    textAlign: "center",
  },
  stepLabelCurrent: {
    color: BRAND,
    fontFamily: "Inter_700Bold",
  },
  stepLabelPassed: {
    color: INK,
  },
  etaNotice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#FFFBEB",
    borderWidth: 1,
    borderColor: "#FDE68A",
    borderRadius: 8,
    padding: 10,
    marginTop: 14,
  },
  etaText: {
    fontSize: 12,
    fontFamily: "Inter_500Medium",
    color: "#92400E",
  },
  /* OTP Verification Cards */
  otpCard: {
    backgroundColor: "#F0FDF4",
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: "#86EFAC",
    padding: 16,
    marginBottom: 12,
  },
  otpCardHeader: {
    flexDirection: "row",
    alignItems: "center",
  },
  otpIconBadge: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "#DCFCE7",
    alignItems: "center",
    justifyContent: "center",
  },
  otpCardTitle: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    color: "#166534",
  },
  otpCardSub: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: "#15803D",
    marginTop: 2,
  },
  otpNumberContainer: {
    backgroundColor: "#FFFFFF",
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#BBF7D0",
    paddingVertical: 12,
    paddingHorizontal: 20,
    marginVertical: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  otpDigits: {
    fontSize: 32,
    fontFamily: "Inter_800ExtraBold",
    color: "#15803D",
    letterSpacing: 10,
  },
  otpSecurityNotice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    justifyContent: "center",
  },
  otpSecurityText: {
    fontSize: 11,
    fontFamily: "Inter_500Medium",
    color: "#15803D",
  },
  callSpecialistBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: BRAND,
    alignItems: "center",
    justifyContent: "center",
    marginLeft: 8,
  },
  /* Review Card Styles */
  reviewCard: {
    backgroundColor: "#fff",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: LINE,
    padding: 20,
    marginTop: 14,
  },
  reviewCardTitle: {
    fontSize: 16,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  reviewCardSub: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    marginTop: 4,
    marginBottom: 14,
  },
  starsRow: {
    flexDirection: "row",
    justifyContent: "center",
    gap: 12,
    marginBottom: 16,
  },
  starBtn: {
    padding: 4,
  },
  tagsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginBottom: 14,
  },
  tagChip: {
    backgroundColor: "#F1F5F9",
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: "transparent",
  },
  tagChipSelected: {
    backgroundColor: "#E6F4F1",
    borderColor: "#0D5C58",
  },
  tagText: {
    fontSize: 12,
    fontFamily: "Inter_500Medium",
    color: MUTED,
  },
  tagTextSelected: {
    color: "#0D5C58",
    fontFamily: "Inter_700Bold",
  },
  reviewInput: {
    backgroundColor: "#F8FAFC",
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 10,
    padding: 12,
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    color: INK,
    textAlignVertical: "top",
    minHeight: 68,
    marginBottom: 14,
  },
  submitReviewBtn: {
    backgroundColor: BRAND,
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  submitReviewText: {
    color: "#fff",
    fontSize: 13,
    fontFamily: "Inter_700Bold",
  },
  reviewSuccessBox: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#F0FDF4",
    borderWidth: 1,
    borderColor: "#BBF7D0",
    borderRadius: 12,
    padding: 14,
  },
  reviewSuccessTitle: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    color: "#15803D",
  },
  reviewSuccessSub: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: "#166534",
    marginTop: 2,
  },
  extensionCard: {
    backgroundColor: "#F0FDFA",
    borderWidth: 1.5,
    borderColor: "#99F6E4",
    borderRadius: 16,
    padding: 16,
    marginBottom: 16,
  },
  extensionHeader: {
    flexDirection: "row",
    alignItems: "center",
  },
  extensionIconBadge: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "#CCFBF1",
    alignItems: "center",
    justifyContent: "center",
  },
  extensionTitle: {
    fontSize: 15,
    fontFamily: "Inter_700Bold",
    color: "#0F766E",
  },
  extensionSub: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: "#115E59",
    marginTop: 2,
    lineHeight: 16,
  },
  extensionActiveBanner: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#ECFDF5",
    borderWidth: 1,
    borderColor: "#A7F3D0",
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    marginTop: 10,
    gap: 6,
  },
  extensionActiveText: {
    fontSize: 12,
    fontFamily: "Inter_600SemiBold",
    color: "#065F46",
  },
  extensionChipsRow: {
    flexDirection: "row",
    gap: 8,
    marginTop: 12,
  },
  extensionChip: {
    flex: 1,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#99F6E4",
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  extensionChipText: {
    fontSize: 13,
    fontFamily: "Inter_700Bold",
    color: "#0D5C58",
  },
  extensionChipSub: {
    fontSize: 10,
    fontFamily: "Inter_400Regular",
    color: "#0F766E",
    marginTop: 2,
  },
  liveMapCard: {
    backgroundColor: "#FFFFFF",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#E2E8F0",
    marginBottom: 16,
    overflow: "hidden",
    shadowColor: "#0F172A",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 8,
    elevation: 2,
  },
  liveMapHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#F1F5F9",
    backgroundColor: "#F8FAF9",
  },
  liveMapTitle: {
    fontSize: 12,
    fontFamily: "Inter_700Bold",
    color: "#0D5C58",
    marginLeft: 6,
    letterSpacing: 0.6,
  },
  speedBadge: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#E6F4F1",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 12,
    gap: 4,
  },
  speedBadgeText: {
    fontSize: 11,
    fontFamily: "Inter_600SemiBold",
    color: "#0D5C58",
  },
  mapViewport: {
    height: 200,
    width: "100%",
    backgroundColor: "#F1F5F9",
  },
  telemetryFooter: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-around",
    paddingVertical: 10,
    paddingHorizontal: 12,
    backgroundColor: "#FFFFFF",
    borderTopWidth: 1,
    borderTopColor: "#F1F5F9",
  },
  telemetryItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  telemetryLabel: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    color: "#64748B",
  },
  telemetryValue: {
    fontFamily: "Inter_600SemiBold",
    color: "#0F172A",
  },
  telemetryDivider: {
    width: 1,
    height: 14,
    backgroundColor: "#E2E8F0",
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(15, 23, 42, 0.6)",
    justifyContent: "flex-end",
  },
  modalSheet: {
    backgroundColor: "#FFFFFF",
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 20,
    paddingBottom: 36,
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 16,
  },
  modalTitle: {
    fontSize: 18,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  modalSub: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    marginTop: 2,
  },
  modalSectionLabel: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: MUTED,
    letterSpacing: 0.5,
    marginTop: 10,
    marginBottom: 8,
  },
  rescheduleDaysRow: {
    gap: 8,
    paddingBottom: 10,
  },
  rescheduleDayBtn: {
    width: 52,
    height: 56,
    borderRadius: 12,
    backgroundColor: "#F1F5F9",
    alignItems: "center",
    justifyContent: "center",
  },
  rescheduleDayBtnActive: {
    backgroundColor: BRAND,
  },
  rescheduleDowText: {
    fontSize: 11,
    fontFamily: "Inter_500Medium",
    color: MUTED,
  },
  rescheduleDomText: {
    fontSize: 15,
    fontFamily: "Inter_700Bold",
    color: INK,
    marginTop: 2,
  },
  rescheduleDayTextActive: {
    color: "#FFFFFF",
  },
  modalEmptySlotsText: {
    fontSize: 13,
    fontFamily: "Inter_500Medium",
    color: MUTED,
    paddingVertical: 12,
    textAlign: "center",
  },
  rescheduleSlotCard: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: 12,
    borderRadius: 10,
    backgroundColor: "#F8FAFC",
    borderWidth: 1,
    borderColor: LINE,
    marginBottom: 8,
  },
  rescheduleSlotCardActive: {
    backgroundColor: "#E6F4F1",
    borderColor: BRAND,
  },
  rescheduleSlotText: {
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
    color: INK,
  },
  confirmRescheduleBtn: {
    backgroundColor: BRAND,
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 16,
  },
  confirmRescheduleBtnDisabled: {
    opacity: 0.5,
  },
  confirmRescheduleBtnText: {
    color: "#FFFFFF",
    fontFamily: "Inter_700Bold",
    fontSize: 15,
  },
  instantTagBadge: {
    backgroundColor: "#FEF3C7",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  instantTagText: {
    fontSize: 10,
    fontFamily: "Inter_700Bold",
    color: "#92400E",
  },
  rescheduledNoticeText: {
    fontSize: 11,
    fontFamily: "Inter_600SemiBold",
    color: "#B45309",
    marginTop: 2,
  },
  societyGateCard: {
    backgroundColor: "#F0FDF4",
    borderRadius: 16,
    padding: 16,
    marginBottom: 16,
    borderWidth: 1,
    borderColor: "#A7F3D0",
  },
  societyGateHeader: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 12,
  },
  societyGateIconBadge: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "#D1FAE5",
    alignItems: "center",
    justifyContent: "center",
  },
  societyGateTitle: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    color: "#065F46",
  },
  societyGateSub: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: "#047857",
    marginTop: 2,
  },
  gateStatusPill: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  gateStatusPillApproved: {
    backgroundColor: "#D1FAE5",
  },
  gateStatusPillCleared: {
    backgroundColor: "#DBEAFE",
  },
  gateStatusPillText: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
  },
  gateStatusApprovedText: {
    color: "#065F46",
  },
  gateStatusClearedText: {
    color: "#1D4ED8",
  },
  societyGateCodeWrap: {
    backgroundColor: "#FFFFFF",
    borderRadius: 12,
    padding: 14,
    alignItems: "center",
    borderWidth: 1,
    borderColor: "#6EE7B7",
    marginBottom: 10,
  },
  societyGateCodeLabel: {
    fontSize: 11,
    fontFamily: "Inter_600SemiBold",
    color: "#047857",
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  societyGateCodeDigits: {
    fontSize: 28,
    fontFamily: "SpaceGrotesk_700Bold",
    color: "#065F46",
    letterSpacing: 6,
    marginVertical: 4,
  },
  societyGateTower: {
    fontSize: 12,
    fontFamily: "Inter_500Medium",
    color: "#047857",
  },
  societyGateNotesWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#ECFDF5",
    padding: 10,
    borderRadius: 8,
    marginBottom: 12,
  },
  societyGateNotesText: {
    flex: 1,
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: "#065F46",
    lineHeight: 16,
  },
  societyGateActions: {
    flexDirection: "row",
  },
  societyGateActionBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: "#FFFFFF",
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#A7F3D0",
  },
  societyGateActionText: {
    fontSize: 13,
    fontFamily: "Inter_600SemiBold",
    color: "#0D5C58",
  },
  recoveryNoticeCard: {
    backgroundColor: "#F0FDF4",
    borderWidth: 1,
    borderColor: "#BBF7D0",
    borderRadius: 14,
    padding: 16,
    marginBottom: 16,
    gap: 8,
  },
  recoveryNoticeHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  recoveryNoticeTitle: {
    fontSize: 15,
    fontFamily: "Inter_700Bold",
    color: BRAND,
  },
  recoveryNoticeSub: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    color: "#166534",
    lineHeight: 18,
  },
  recoveryNoticeActions: {
    flexDirection: "row",
    gap: 10,
    marginTop: 6,
  },
  recoveryPrimaryBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: BRAND,
    paddingVertical: 10,
    borderRadius: 8,
  },
  recoveryPrimaryBtnText: {
    color: "#fff",
    fontFamily: "Inter_600SemiBold",
    fontSize: 13,
  },
  recoverySecondaryBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#fff",
    borderWidth: 1,
    borderColor: BRAND,
    paddingVertical: 10,
    borderRadius: 8,
  },
  recoverySecondaryBtnText: {
    color: BRAND,
    fontFamily: "Inter_600SemiBold",
    fontSize: 13,
  },
});
