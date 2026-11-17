import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  ActivityIndicator,
  Linking,
  Alert,
  Platform,
  AppState,
} from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { partnerApi, ApiError } from "@/lib/api";
import { usePartnerStore, type PartnerActiveJob } from "@/store";
import { useRedirectWhen } from "@/lib/partner-redirect";
import { buildNavigationUrl } from "@/lib/partner-navigation";
import { formatLocality, formatTimeWindow } from "@/lib/partner-earnings";
import {
  elapsedServiceSeconds,
  formatServiceTimer,
  jobEndedReason,
  parseTimestamp,
  serverClockOffsetMs,
  toPartnerJobStatus,
} from "@/lib/partner-job";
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

export default function ActiveJobScreen() {
  const router = useRouter();
  const {
    activeJob,
    partnerToken,
    updateActiveJobStatus,
    setActiveJob,
  } = usePartnerStore();

  const [bookingDetails, setBookingDetails] = useState<any>(null);
  const [loadingDetails, setLoadingDetails] = useState(false);

  // Status transition state
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);

  // OTP Verification state
  const [startOtp, setStartOtp] = useState("");
  const [endOtp, setEndOtp] = useState("");
  const [isVerifyingOtp, setIsVerifyingOtp] = useState(false);
  const [otpError, setOtpError] = useState<string | null>(null);
  const [remainingAttempts, setRemainingAttempts] = useState<number | null>(null);

  // Extension Modal state
  const [isExtensionModalOpen, setIsExtensionModalOpen] = useState(false);
  const [extensionMinutes, setExtensionMinutes] = useState(30);
  const [isRequestingExtension, setIsRequestingExtension] = useState(false);
  const [extensionSuccessMsg, setExtensionSuccessMsg] = useState<string | null>(null);

  // Service timer anchored to when the service actually started (server
  // booking.startedAt, or the moment this device verified the start OTP).
  const [startedAtMs, setStartedAtMs] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  // Server clock minus phone clock, from the job's serverNow; corrects a wrong phone clock.
  const [clockOffsetMs, setClockOffsetMs] = useState(0);

  // Load failures and a job that is no longer the partner's (cancelled, withdrawn).
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const [endedReason, setEndedReason] = useState<string | null>(null);

  // Synchronous guard against double taps: state updates land a frame later, so two
  // quick taps could both pass an isUpdating check and submit twice.
  const inFlightRef = useRef(false);
  const beginAction = () => {
    if (inFlightRef.current) return false;
    inFlightRef.current = true;
    return true;
  };
  const endAction = () => {
    inFlightRef.current = false;
  };

  // Redirect if no token or no active job (once navigation is ready)
  useRedirectWhen(!partnerToken, "/partner/login");
  useRedirectWhen(Boolean(partnerToken) && !activeJob, "/partner/dashboard");

  const bookingId = activeJob?.bookingId;

  // Fetch full booking details for active job; re-run on app resume and on retry.
  const activeStatus = activeJob?.status;
  const loadDetails = useCallback(async () => {
    if (!bookingId || !partnerToken) return;
    setLoadingDetails(true);
    try {
      const res = await partnerApi.getJobDetails(bookingId);
      const receivedAt = Date.now();
      if (!res.data) return;
      const bookingObj = res.data.booking || res.data;
      const serverNow = (res.data as any).serverNow ?? bookingObj.serverNow;
      if (serverNow) setClockOffsetMs(serverClockOffsetMs(serverNow, receivedAt));
      setNowMs(receivedAt);
      setBookingDetails(bookingObj);
      setDetailsError(null);
      const assignmentStatus = res.data.assignment?.status;
      setEndedReason(jobEndedReason(bookingObj.status, assignmentStatus));
      const serverStart = parseTimestamp(bookingObj.startedAt);
      if (serverStart !== null) setStartedAtMs(serverStart);
      const mappedStatus = toPartnerJobStatus(assignmentStatus || bookingObj.status);
      if (mappedStatus && mappedStatus !== activeStatus) {
        updateActiveJobStatus(mappedStatus);
      }
    } catch (err: any) {
      if (err instanceof ApiError && err.status === 401) {
        router.replace("/partner/login" as any);
        return;
      }
      setDetailsError("Couldn't refresh this job. Check your connection and try again.");
    } finally {
      setLoadingDetails(false);
    }
  }, [bookingId, partnerToken, activeStatus, updateActiveJobStatus, router]);

  useEffect(() => {
    void loadDetails();
    // Only when the job itself changes; status changes are applied by loadDetails.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookingId, partnerToken]);

  useEffect(() => {
    if (!bookingId) return;
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") void loadDetails();
    });
    return () => sub.remove();
  }, [bookingId, loadDetails]);

  // Tick the service timer while in progress; the value is derived from startedAtMs.
  useEffect(() => {
    if (activeJob?.status !== "IN_PROGRESS") return;
    setNowMs(Date.now());
    const interval = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [activeJob?.status]);
  const elapsedSeconds = elapsedServiceSeconds(startedAtMs, nowMs + clockOffsetMs);

  if (!activeJob) return null;

  const currentStatus = activeJob.status;

  // 1. Mark En Route
  const handleMarkEnRoute = async () => {
    if (!beginAction()) return;
    setIsUpdatingStatus(true);
    setStatusError(null);
    triggerHaptic("medium");

    try {
      await partnerApi.updateStatus(bookingId!, "EN_ROUTE", "Specialist started travel");
      updateActiveJobStatus("EN_ROUTE");
      triggerHaptic("success");
    } catch (err: any) {
      setStatusError(err?.message || "Failed to update status to En Route.");
    } finally {
      setIsUpdatingStatus(false);
      endAction();
    }
  };

  // 2. Mark Arrived
  const handleMarkArrived = async () => {
    if (!beginAction()) return;
    setIsUpdatingStatus(true);
    setStatusError(null);
    triggerHaptic("medium");

    try {
      await partnerApi.updateStatus(bookingId!, "ARRIVED", "Specialist arrived at doorstep");
      updateActiveJobStatus("ARRIVED");
      triggerHaptic("success");
    } catch (err: any) {
      setStatusError(err?.message || "Failed to update status to Arrived.");
      return;
    } finally {
      setIsUpdatingStatus(false);
      endAction();
    }
    // Arrival is recorded; refresh details (full address) separately so a refresh
    // failure is not reported as a failed arrival.
    void loadDetails();
  };

  // 3. Verify Customer Start-OTP
  const handleVerifyStartOtp = async () => {
    if (startOtp.length < 4 || !beginAction()) return;
    setIsVerifyingOtp(true);
    setOtpError(null);
    setRemainingAttempts(null);
    triggerHaptic("medium");

    try {
      const res = await partnerApi.verifyOtpHandshake(bookingId!, startOtp, "START");
      if (res.success) {
        setStartedAtMs(parseTimestamp((res as any).startedAt) ?? Date.now());
        updateActiveJobStatus("IN_PROGRESS");
        triggerHaptic("success");
      }
    } catch (err: any) {
      if (err instanceof ApiError) {
        setOtpError(err.message || "Invalid start verification code.");
        setRemainingAttempts(err.remainingAttempts ?? null);
      } else {
        setOtpError(err?.message || "Failed to verify start code.");
      }
    } finally {
      setIsVerifyingOtp(false);
      endAction();
    }
  };

  // 4. Verify Customer End-OTP
  const handleVerifyEndOtp = async () => {
    if (endOtp.length < 4 || !beginAction()) return;
    setIsVerifyingOtp(true);
    setOtpError(null);
    setRemainingAttempts(null);
    triggerHaptic("medium");

    try {
      const res = await partnerApi.verifyOtpHandshake(bookingId!, endOtp, "END");
      if (res.success) {
        updateActiveJobStatus("COMPLETED");
        triggerHaptic("success");
      }
    } catch (err: any) {
      if (err instanceof ApiError) {
        setOtpError(err.message || "Invalid completion verification code.");
        setRemainingAttempts(err.remainingAttempts ?? null);
      } else {
        setOtpError(err?.message || "Failed to verify completion code.");
      }
    } finally {
      setIsVerifyingOtp(false);
      endAction();
    }
  };

  // 5. Request Duration Extension
  const handleRequestExtension = async () => {
    if (isRequestingExtension || !beginAction()) return;
    setIsRequestingExtension(true);
    triggerHaptic("medium");

    try {
      await partnerApi.requestExtension(
        bookingId!,
        extensionMinutes,
        `Specialist requested ${extensionMinutes}m extension due to extra work`,
      );
      setExtensionSuccessMsg(`Extension for ${extensionMinutes} min requested successfully.`);
      triggerHaptic("success");
      setTimeout(() => {
        setIsExtensionModalOpen(false);
        setExtensionSuccessMsg(null);
      }, 1500);
    } catch (err: any) {
      Alert.alert("Extension Error", err?.message || "Failed to request extension.");
    } finally {
      setIsRequestingExtension(false);
      endAction();
    }
  };

  // Open external navigation (Google / Apple Maps)
  const handleOpenNavigation = () => {
    // Real coordinates, else an address search; never a hard-coded default city.
    const address = {
      ...(bookingDetails?.address ?? {}),
      locality: bookingDetails?.address?.locality || activeJob.locality,
      city: bookingDetails?.address?.city || activeJob.city,
    };
    const coordinates = bookingDetails?.location?.coordinates;
    const url = buildNavigationUrl(Platform.OS, address, coordinates);
    if (!url) {
      Alert.alert(
        "Location unavailable",
        "This booking has no map location or address yet. Contact partner support for directions.",
      );
      return;
    }
    Linking.openURL(url).catch(() => {
      const webUrl = buildNavigationUrl("web", address, coordinates);
      if (webUrl) void Linking.openURL(webUrl);
    });
  };


  const serviceName =
    bookingDetails?.items?.[0]?.serviceName || "Household Specialized Service";
  // Show what the booking actually says; never a placeholder city.
  const addressLine =
    formatLocality(
      bookingDetails?.address?.locality || activeJob.locality,
      bookingDetails?.address?.city || activeJob.city,
    ) ?? "Address not available";

  // Address details unmasked upon ARRIVED
  const isAddressUnmasked =
    currentStatus === "ARRIVED" ||
    currentStatus === "IN_PROGRESS" ||
    currentStatus === "COMPLETED";

  const flatOrHouse =
    bookingDetails?.address?.flatOrHouse || bookingDetails?.address?.apartment || "";
  const societyOrBuilding = bookingDetails?.address?.societyOrBuilding || "";
  const landmark = bookingDetails?.address?.landmark || "";
  const serviceInstructions = bookingDetails?.address?.serviceInstructions || "";
  const gateInstructions = bookingDetails?.address?.gateInstructions || "";
  // Job instructions from the customer (what to do); the server sends these before
  // arrival. Access and gate notes stay hidden until arrival.
  const customerInstructions = String(bookingDetails?.specialInstructions || "").trim();
  const contactName =
    bookingDetails?.address?.contactName || bookingDetails?.customerName || "Customer";
  const contactPhone =
    bookingDetails?.address?.contactPhone || bookingDetails?.customerPhone || "";

  // Once the server says the job is over, withdraw every action so the partner
  // cannot travel to, start or complete a cancelled visit.
  const canAct = !endedReason;

  const exactAddress = isAddressUnmasked
    ? [flatOrHouse, societyOrBuilding, landmark ? `Near ${landmark}` : null]
        .filter(Boolean)
        .join(", ") || "Doorstep details visible"
    : "Exact flat & door number unmasked upon arrival";

  return (
    <SafeAreaView style={styles.safeArea}>
      <ScrollView contentContainerStyle={styles.scrollContent}>
        {/* Top Navigation Bar */}
        <View style={styles.navBar}>
          <TouchableOpacity
            style={styles.backBtn}
            onPress={() => router.replace("/partner/dashboard" as any)}
          >
            <Ionicons name="arrow-back" size={20} color={INK} />
          </TouchableOpacity>
          <View style={styles.bookingIdPill}>
            <Text style={styles.bookingIdText}>Job #{bookingId}</Text>
          </View>
          <TouchableOpacity
            style={styles.safetyBtn}
            onPress={() => router.push({ pathname: "/partner/support", params: { bookingId: bookingId ?? "" } } as any)}
            accessibilityRole="button"
            accessibilityLabel="SOS: safety and emergency options"
          >
            <Ionicons name="call" size={16} color="#DC2626" />
            <Text style={styles.safetyBtnText}>SOS</Text>
          </TouchableOpacity>
        </View>

        {/* Step Progress Visualizer */}
        <View style={styles.stepProgressContainer}>
          <View style={styles.stepTrack}>
            <View
              style={[
                styles.stepTrackFill,
                {
                  width:
                    currentStatus === "ACCEPTED"
                      ? "10%"
                      : currentStatus === "EN_ROUTE"
                      ? "35%"
                      : currentStatus === "ARRIVED"
                      ? "65%"
                      : currentStatus === "IN_PROGRESS"
                      ? "85%"
                      : "100%",
                },
              ]}
            />
          </View>

          <View style={styles.stepLabelsRow}>
            <Text
              style={[
                styles.stepLabelText,
                currentStatus === "ACCEPTED" && styles.stepLabelActive,
              ]}
            >
              Accepted
            </Text>
            <Text
              style={[
                styles.stepLabelText,
                currentStatus === "EN_ROUTE" && styles.stepLabelActive,
              ]}
            >
              En Route
            </Text>
            <Text
              style={[
                styles.stepLabelText,
                currentStatus === "ARRIVED" && styles.stepLabelActive,
              ]}
            >
              Arrived
            </Text>
            <Text
              style={[
                styles.stepLabelText,
                currentStatus === "IN_PROGRESS" && styles.stepLabelActive,
              ]}
            >
              In Progress
            </Text>
            <Text
              style={[
                styles.stepLabelText,
                currentStatus === "COMPLETED" && styles.stepLabelActive,
              ]}
            >
              Done
            </Text>
          </View>
        </View>

        {/* Status Callout Banner */}
        {canAct ? (
        <View style={styles.statusCallout}>
          <View style={styles.statusIconWrap}>
            <Ionicons
              name={
                currentStatus === "ACCEPTED"
                  ? "bicycle"
                  : currentStatus === "EN_ROUTE"
                  ? "navigate"
                  : currentStatus === "ARRIVED"
                  ? "home"
                  : currentStatus === "IN_PROGRESS"
                  ? "construct"
                  : "checkmark-circle"
              }
              size={24}
              color={BRAND}
            />
          </View>
          <View style={styles.statusCalloutTextWrap}>
            <Text style={styles.statusCalloutTitle}>
              {currentStatus === "ACCEPTED" && "Ready to Travel"}
              {currentStatus === "EN_ROUTE" && "Traveling to Customer"}
              {currentStatus === "ARRIVED" && "At Customer Doorstep"}
              {currentStatus === "IN_PROGRESS" && "Service In Progress"}
              {currentStatus === "COMPLETED" && "Service Finished!"}
            </Text>
            <Text style={styles.statusCalloutSub}>
              {currentStatus === "ACCEPTED" &&
                "Tap Start Trip below when heading towards customer."}
              {currentStatus === "EN_ROUTE" &&
                "Follow GPS route. Tap Arrived once at building entrance."}
              {currentStatus === "ARRIVED" &&
                "Request 4-digit check-in verification code from customer."}
              {currentStatus === "IN_PROGRESS" &&
                "Perform service checklist. Request extension if required."}
              {currentStatus === "COMPLETED" &&
                "Completion verified. Your payout appears under Earnings & Payouts and is settled weekly."}
            </Text>
          </View>
        </View>
        ) : null}

        {/* Live Service Timer (when IN_PROGRESS) */}
        {currentStatus === "IN_PROGRESS" && (
          <View style={styles.timerBanner}>
            <Ionicons name="time" size={20} color="#047857" />
            <Text style={styles.timerLabel}>Active Service Time:</Text>
            <Text style={styles.timerDigits} testID="service-timer">
              {startedAtMs === null ? "--:--" : formatServiceTimer(elapsedSeconds)}
            </Text>
          </View>
        )}

        {/* Service Details Card */}
        <View style={styles.card}>
          <Text style={styles.cardHeader}>SERVICE DETAILS</Text>
          <Text style={styles.serviceName}>{serviceName}</Text>
          <Text style={styles.serviceWindow}>
            Scheduled Slot: {formatTimeWindow(activeJob.scheduledWindow) ?? "Not scheduled"}
          </Text>

          <View style={styles.divider} />

          {/* Location & Navigation */}
          <Text style={styles.cardHeader}>CUSTOMER LOCATION</Text>
          <View style={styles.locationRow}>
            <Ionicons name="location" size={20} color={BRAND} />
            <View style={styles.locationInfo}>
              <Text style={styles.localityText}>
                {addressLine}
              </Text>
              <Text
                style={[
                  styles.exactAddressText,
                  !isAddressUnmasked && styles.maskedAddressText,
                ]}
              >
                {exactAddress}
              </Text>
            </View>
          </View>

          {/* Customer's instructions for the job */}
          {customerInstructions ? (
            <View style={styles.instructionsBox} testID="customer-instructions">
              <Ionicons name="chatbubble-ellipses-outline" size={16} color="#047857" />
              <View style={{ flex: 1 }}>
                <Text style={styles.instructionsTitle}>Customer Instructions</Text>
                <Text style={styles.instructionsText}>{customerInstructions}</Text>
              </View>
            </View>
          ) : null}

          {/* Customer Access & Gate Instructions (released by the server on arrival) */}
          {isAddressUnmasked && (serviceInstructions || gateInstructions) ? (
            <View style={styles.instructionsBox} testID="access-instructions">
              <Ionicons name="information-circle" size={16} color="#047857" />
              <View style={{ flex: 1 }}>
                <Text style={styles.instructionsTitle}>Access & Gate Notes</Text>
                {gateInstructions ? <Text style={styles.instructionsText}>{gateInstructions}</Text> : null}
                {serviceInstructions ? <Text style={styles.instructionsText}>{serviceInstructions}</Text> : null}
              </View>
            </View>
          ) : !isAddressUnmasked ? (
            <Text style={styles.maskedAddressText} testID="access-instructions-pending">
              Flat number and gate notes appear once you mark yourself arrived.
            </Text>
          ) : null}

          {/* Customer Contact on arrival */}
          {isAddressUnmasked && contactPhone ? (
            <View style={styles.contactRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.contactLabel}>Customer Contact</Text>
                <Text style={styles.contactNameText}>{contactName}</Text>
              </View>
              <TouchableOpacity
                style={styles.callCustomerBtn}
                onPress={() => Linking.openURL(`tel:${contactPhone}`)}
                activeOpacity={0.8}
              >
                <Ionicons name="call" size={14} color="#FFFFFF" />
                <Text style={styles.callCustomerBtnText}>Call Customer</Text>
              </TouchableOpacity>
            </View>
          ) : null}

          {/* External Navigation Button */}
          {canAct && (currentStatus === "ACCEPTED" || currentStatus === "EN_ROUTE") && (
            <TouchableOpacity
              style={styles.navBtn}
              onPress={handleOpenNavigation}
              activeOpacity={0.8}
            >
              <Ionicons name="map-outline" size={18} color={BRAND} />
              <Text style={styles.navBtnText}>Open Turn-by-Turn GPS Maps</Text>
            </TouchableOpacity>
          )}
        </View>

        {endedReason ? (
          <View style={styles.errorBox} accessibilityRole="alert" testID="job-ended-banner">
            <Ionicons name="close-circle" size={16} color="#DC2626" />
            <Text style={styles.errorText}>{endedReason}</Text>
            <TouchableOpacity
              onPress={() => {
                setActiveJob(null);
                router.replace("/partner/dashboard" as any);
              }}
              accessibilityRole="button"
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Text style={[styles.errorText, { fontFamily: "Inter_700Bold", flex: 0 }]}>Dashboard</Text>
            </TouchableOpacity>
          </View>
        ) : null}

        {detailsError ? (
          <View style={styles.errorBox} accessibilityRole="alert" testID="job-details-error">
            <Ionicons name="cloud-offline-outline" size={16} color="#DC2626" />
            <Text style={styles.errorText}>{detailsError}</Text>
            <TouchableOpacity
              onPress={() => void loadDetails()}
              accessibilityRole="button"
              accessibilityLabel="Retry loading job"
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Text style={[styles.errorText, { fontFamily: "Inter_700Bold", flex: 0 }]}>Retry</Text>
            </TouchableOpacity>
          </View>
        ) : null}

        {statusError && (
          <View style={styles.errorBox}>
            <Ionicons name="alert-circle" size={16} color="#DC2626" />
            <Text style={styles.errorText}>{statusError}</Text>
          </View>
        )}

        {/* ── Action Section based on Lifecycle Stage ── */}

        {/* Stage 1: Accepted -> Start Trip */}
        {canAct && currentStatus === "ACCEPTED" && (
          <TouchableOpacity
            style={[styles.primaryActionBtn, isUpdatingStatus && styles.disabledBtn]}
            onPress={handleMarkEnRoute}
            disabled={isUpdatingStatus}
            activeOpacity={0.8}
          >
            {isUpdatingStatus ? (
              <ActivityIndicator color="#FFFFFF" size="small" />
            ) : (
              <>
                <Ionicons name="bicycle" size={20} color="#FFFFFF" />
                <Text style={styles.primaryActionBtnText}>Start Trip (Mark En Route)</Text>
              </>
            )}
          </TouchableOpacity>
        )}

        {/* Stage 2: En Route -> Mark Arrived */}
        {canAct && currentStatus === "EN_ROUTE" && (
          <TouchableOpacity
            style={[styles.primaryActionBtn, isUpdatingStatus && styles.disabledBtn]}
            onPress={handleMarkArrived}
            disabled={isUpdatingStatus}
            activeOpacity={0.8}
          >
            {isUpdatingStatus ? (
              <ActivityIndicator color="#FFFFFF" size="small" />
            ) : (
              <>
                <Ionicons name="pin" size={20} color="#FFFFFF" />
                <Text style={styles.primaryActionBtnText}>I Have Arrived at Doorstep</Text>
              </>
            )}
          </TouchableOpacity>
        )}

        {/* Stage 3: Arrived -> Start OTP Verification */}
        {canAct && currentStatus === "ARRIVED" && (
          <View style={styles.otpCard}>
            <View style={styles.otpHeaderRow}>
              <Ionicons name="key" size={20} color={BRAND} />
              <Text style={styles.otpCardTitle}>Customer Check-in Code (Start OTP)</Text>
            </View>
            <Text style={styles.otpCardSub}>
              Ask customer for their 4-digit start verification code from their app screen.
            </Text>

            <TextInput
              style={styles.otpInput}
              placeholder="4-digit OTP"
              placeholderTextColor={MUTED}
              keyboardType="number-pad"
              maxLength={4}
              value={startOtp}
              onChangeText={(t) => {
                setStartOtp(t);
                if (otpError) setOtpError(null);
              }}
            />

            {otpError && (
              <View style={styles.errorBox} accessibilityRole="alert">
                <Ionicons name="alert-circle" size={14} color="#DC2626" />
                <Text style={styles.errorText}>
                  {otpError}
                  {/* Only the server's own count; nothing shown when it sends none. */}
                  {remainingAttempts !== null
                    ? remainingAttempts === 0
                      ? " No attempts left. Contact partner support to continue this visit."
                      : ` ${remainingAttempts} ${remainingAttempts === 1 ? "attempt" : "attempts"} left.`
                    : ""}
                </Text>
              </View>
            )}

            <TouchableOpacity
              style={[
                styles.primaryActionBtn,
                (startOtp.length < 4 || isVerifyingOtp) && styles.disabledBtn,
              ]}
              onPress={handleVerifyStartOtp}
              disabled={startOtp.length < 4 || isVerifyingOtp}
              activeOpacity={0.8}
            >
              {isVerifyingOtp ? (
                <ActivityIndicator color="#FFFFFF" size="small" />
              ) : (
                <>
                  <Ionicons name="play" size={18} color="#FFFFFF" />
                  <Text style={styles.primaryActionBtnText}>Verify & Start Service</Text>
                </>
              )}
            </TouchableOpacity>
          </View>
        )}

        {/* Stage 4: In Progress -> Extension or End OTP */}
        {canAct && currentStatus === "IN_PROGRESS" && (
          <View style={styles.otpCard}>
            <View style={styles.inProgressActionRow}>
              <TouchableOpacity
                style={styles.extensionBtn}
                onPress={() => setIsExtensionModalOpen(true)}
              >
                <Ionicons name="add-circle-outline" size={18} color={BRAND} />
                <Text style={styles.extensionBtnText}>Request +30m Extension</Text>
              </TouchableOpacity>
            </View>

            <View style={styles.divider} />

            <View style={styles.otpHeaderRow}>
              <Ionicons name="checkmark-done" size={20} color="#059669" />
              <Text style={styles.otpCardTitle}>Customer Completion Code (End OTP)</Text>
            </View>
            <Text style={styles.otpCardSub}>
              When finished, enter the customer's 4-digit completion code to finalize the job.
            </Text>

            <TextInput
              style={styles.otpInput}
              placeholder="4-digit OTP"
              placeholderTextColor={MUTED}
              keyboardType="number-pad"
              maxLength={4}
              value={endOtp}
              onChangeText={(t) => {
                setEndOtp(t);
                if (otpError) setOtpError(null);
              }}
            />

            {otpError && (
              <View style={styles.errorBox} accessibilityRole="alert">
                <Ionicons name="alert-circle" size={14} color="#DC2626" />
                <Text style={styles.errorText}>
                  {otpError}
                  {/* Only the server's own count; nothing shown when it sends none. */}
                  {remainingAttempts !== null
                    ? remainingAttempts === 0
                      ? " No attempts left. Contact partner support to continue this visit."
                      : ` ${remainingAttempts} ${remainingAttempts === 1 ? "attempt" : "attempts"} left.`
                    : ""}
                </Text>
              </View>
            )}

            <TouchableOpacity
              style={[
                styles.completeActionBtn,
                (endOtp.length < 4 || isVerifyingOtp) && styles.disabledBtn,
              ]}
              onPress={handleVerifyEndOtp}
              disabled={endOtp.length < 4 || isVerifyingOtp}
              activeOpacity={0.8}
            >
              {isVerifyingOtp ? (
                <ActivityIndicator color="#FFFFFF" size="small" />
              ) : (
                <>
                  <Ionicons name="checkmark-circle" size={18} color="#FFFFFF" />
                  <Text style={styles.primaryActionBtnText}>Verify & Complete Job</Text>
                </>
              )}
            </TouchableOpacity>
          </View>
        )}

        {/* Stage 5: Completed Summary */}
        {currentStatus === "COMPLETED" && (
          <View style={styles.completedCard}>
            <View style={styles.completedIconCircle}>
              <Ionicons name="checkmark" size={32} color="#FFFFFF" />
            </View>
            <Text style={styles.completedTitle}>Job Completed Successfully!</Text>
            <Text style={styles.completedSub}>
              Dual-OTP verified. Your specialist payout has been recorded and credited.
            </Text>

            <TouchableOpacity
              style={styles.primaryActionBtn}
              onPress={() => {
                setActiveJob(null);
                router.replace("/partner/dashboard" as any);
              }}
            >
              <Text style={styles.primaryActionBtnText}>Return to Dashboard</Text>
            </TouchableOpacity>
          </View>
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
    paddingBottom: 40,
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
  bookingIdPill: {
    backgroundColor: SURFACE,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: LINE,
  },
  bookingIdText: {
    fontSize: 12.5,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  safetyBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "#FEE2E2",
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#FECACA",
  },
  safetyBtnText: {
    fontSize: 11,
    fontFamily: "Inter_800ExtraBold",
    color: "#DC2626",
  },
  stepProgressContainer: {
    backgroundColor: CARD,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: LINE,
    padding: 14,
    marginVertical: 10,
  },
  stepTrack: {
    height: 6,
    backgroundColor: "#E2E8F0",
    borderRadius: 3,
    overflow: "hidden",
    marginBottom: 8,
  },
  stepTrackFill: {
    height: "100%",
    backgroundColor: BRAND,
    borderRadius: 3,
  },
  stepLabelsRow: {
    flexDirection: "row",
    justifyContent: "space-between",
  },
  stepLabelText: {
    fontSize: 10,
    fontFamily: "Inter_500Medium",
    color: MUTED,
  },
  stepLabelActive: {
    fontFamily: "Inter_700Bold",
    color: BRAND,
  },
  statusCallout: {
    flexDirection: "row",
    backgroundColor: BRAND_LIGHT,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "rgba(13, 92, 88, 0.2)",
    padding: 14,
    alignItems: "center",
    gap: 12,
    marginBottom: 14,
  },
  statusIconWrap: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: CARD,
    alignItems: "center",
    justifyContent: "center",
  },
  statusCalloutTextWrap: {
    flex: 1,
  },
  statusCalloutTitle: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    color: BRAND,
    marginBottom: 2,
  },
  statusCalloutSub: {
    fontSize: 11.5,
    fontFamily: "Inter_400Regular",
    color: INK,
    lineHeight: 16,
  },
  timerBanner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: "#ECFDF5",
    borderWidth: 1,
    borderColor: "#A7F3D0",
    borderRadius: 12,
    paddingVertical: 10,
    marginBottom: 14,
  },
  timerLabel: {
    fontSize: 13,
    fontFamily: "Inter_600SemiBold",
    color: "#065F46",
  },
  timerDigits: {
    fontSize: 18,
    fontFamily: "Inter_800ExtraBold",
    color: "#047857",
  },
  card: {
    backgroundColor: CARD,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: LINE,
    padding: 16,
    marginBottom: 14,
  },
  cardHeader: {
    fontSize: 10.5,
    fontFamily: "Inter_700Bold",
    color: MUTED,
    letterSpacing: 1,
    marginBottom: 6,
  },
  serviceName: {
    fontSize: 16,
    fontFamily: "Inter_700Bold",
    color: INK,
    marginBottom: 2,
  },
  serviceWindow: {
    fontSize: 12.5,
    fontFamily: "Inter_400Regular",
    color: MUTED,
  },
  divider: {
    height: 1,
    backgroundColor: LINE,
    marginVertical: 12,
  },
  locationRow: {
    flexDirection: "row",
    gap: 10,
    alignItems: "flex-start",
    marginBottom: 12,
  },
  locationInfo: {
    flex: 1,
  },
  localityText: {
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
    color: INK,
    marginBottom: 2,
  },
  exactAddressText: {
    fontSize: 12,
    fontFamily: "Inter_500Medium",
    color: INK,
    lineHeight: 16,
  },
  maskedAddressText: {
    color: MUTED,
    fontStyle: "italic",
  },
  instructionsBox: {
    flexDirection: "row",
    gap: 8,
    backgroundColor: "#F0FDF4",
    borderWidth: 1,
    borderColor: "#BBF7D0",
    borderRadius: 10,
    padding: 10,
    marginBottom: 12,
  },
  instructionsTitle: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: "#065F46",
    marginBottom: 2,
  },
  instructionsText: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: INK,
    lineHeight: 16,
  },
  contactRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: SURFACE,
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 10,
    padding: 10,
    marginBottom: 12,
  },
  contactLabel: {
    fontSize: 10,
    fontFamily: "Inter_700Bold",
    color: MUTED,
    textTransform: "uppercase",
  },
  contactNameText: {
    fontSize: 13,
    fontFamily: "Inter_600SemiBold",
    color: INK,
  },
  callCustomerBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: BRAND,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
  },
  callCustomerBtnText: {
    fontSize: 11.5,
    fontFamily: "Inter_700Bold",
    color: "#FFFFFF",
  },
  navBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: BRAND_LIGHT,
    borderWidth: 1,
    borderColor: "rgba(13, 92, 88, 0.25)",
    paddingVertical: 10,
    borderRadius: 10,
  },
  navBtnText: {
    fontSize: 12.5,
    fontFamily: "Inter_700Bold",
    color: BRAND,
  },
  otpCard: {
    backgroundColor: CARD,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: LINE,
    padding: 16,
    marginBottom: 14,
  },
  otpHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 4,
  },
  otpCardTitle: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  otpCardSub: {
    fontSize: 11.5,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    marginBottom: 12,
    lineHeight: 16,
  },
  otpInput: {
    height: 48,
    backgroundColor: SURFACE,
    borderWidth: 1.5,
    borderColor: BRAND,
    borderRadius: 10,
    textAlign: "center",
    fontSize: 22,
    fontFamily: "Inter_800ExtraBold",
    letterSpacing: 6,
    color: INK,
    marginBottom: 12,
  },
  inProgressActionRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
  },
  extensionBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: BRAND_LIGHT,
    borderRadius: 8,
  },
  extensionBtnText: {
    fontSize: 12,
    fontFamily: "Inter_600SemiBold",
    color: BRAND,
  },
  primaryActionBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: BRAND,
    height: 50,
    borderRadius: 12,
    shadowColor: BRAND,
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.2,
    shadowRadius: 5,
    elevation: 3,
  },
  completeActionBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: "#059669",
    height: 50,
    borderRadius: 12,
  },
  disabledBtn: {
    backgroundColor: "#94A3B8",
    opacity: 0.6,
  },
  primaryActionBtnText: {
    fontSize: 14.5,
    fontFamily: "Inter_700Bold",
    color: "#FFFFFF",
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
    marginBottom: 12,
  },
  errorText: {
    flex: 1,
    fontSize: 12,
    fontFamily: "Inter_500Medium",
    color: "#DC2626",
  },
  completedCard: {
    backgroundColor: CARD,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: LINE,
    padding: 24,
    alignItems: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.08,
    shadowRadius: 10,
    elevation: 3,
  },
  completedIconCircle: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: "#059669",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 14,
  },
  completedTitle: {
    fontSize: 18,
    fontFamily: "Inter_800ExtraBold",
    color: INK,
    marginBottom: 6,
  },
  completedSub: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    textAlign: "center",
    lineHeight: 18,
    marginBottom: 20,
  },
});
