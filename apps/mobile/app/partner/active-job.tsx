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
  Platform,
  AppState,
  Alert,
} from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { partnerApi } from "@/lib/api";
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
  EXTENSION_DURATIONS,
  classifyJobError,
  hasPendingExtension,
  requestPartnerExtension,
  summarizeExtensions,
  type ExtensionDuration,
  type JobErrorOutcome,
  type JobStep,
} from "@/lib/partner-lifecycle";
import { partnerTrackingService } from "@/lib/partner-tracking";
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
    clearPartnerSession,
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

  // Extension request panel (inline, so it works the same on web and native)
  const [isExtensionPanelOpen, setIsExtensionPanelOpen] = useState(false);
  const [extensionMinutes, setExtensionMinutes] = useState<ExtensionDuration>(30);
  const [isRequestingExtension, setIsRequestingExtension] = useState(false);
  const [extensionSuccessMsg, setExtensionSuccessMsg] = useState<string | null>(null);
  const [extensionError, setExtensionError] = useState<string | null>(null);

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

  // A partner session that the server no longer accepts: drop it (so login does not
  // bounce back here) and sign in again.
  const endSession = useCallback(() => {
    clearPartnerSession();
    router.replace("/partner/login" as any);
  }, [clearPartnerSession, router]);

  // Fetch full booking details for active job; re-run on app resume and on retry.
  const activeStatus = activeJob?.status;
  const loadDetails = useCallback(async () => {
    if (!bookingId || !partnerToken) return;
    setLoadingDetails(true);
    try {
      // Always the partner's own token, never the API client's customer fallback.
      const res = await partnerApi.getJobDetails(bookingId, partnerToken);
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
      const outcome = classifyJobError(err, "LOAD");
      if (outcome.kind === "SESSION_EXPIRED") {
        endSession();
        return;
      }
      if (outcome.kind === "JOB_ENDED") {
        // The server has no live assignment for this partner: cancelled or reassigned.
        setEndedReason(outcome.message);
        setDetailsError(null);
        return;
      }
      setDetailsError("Couldn't refresh this job. Check your connection and try again.");
    } finally {
      setLoadingDetails(false);
    }
  }, [bookingId, partnerToken, activeStatus, updateActiveJobStatus, endSession]);

  /**
   * One reaction to a refused job step. Returns the message to show next to the
   * step, or null when the screen changed instead (signed out, job ended).
   */
  const reactToJobError = (err: unknown, step: JobStep): JobErrorOutcome | null => {
    const outcome = classifyJobError(err, step);
    if (outcome.kind === "SESSION_EXPIRED") {
      endSession();
      return null;
    }
    if (outcome.kind === "JOB_ENDED") {
      setEndedReason(outcome.message);
      return null;
    }
    // The server's state differs from the screen's (or we can't tell): re-read it.
    if (outcome.resync) void loadDetails();
    return outcome;
  };

  // Applies the job step the server reports, not the one the button assumed.
  const applyServerStatus = (serverStatus: string | null | undefined, fallback: Parameters<typeof updateActiveJobStatus>[0]) => {
    updateActiveJobStatus(toPartnerJobStatus(serverStatus) ?? fallback);
  };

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

  // Live GPS tracking: starts when EN_ROUTE, stops on arrival, cancellation, or unmount
  useEffect(() => {
    if (activeJob?.status === "EN_ROUTE" && bookingId) {
      void partnerTrackingService.startTracking(bookingId, partnerToken);
    } else {
      partnerTrackingService.stopTracking("STATUS_NOT_EN_ROUTE");
    }

    return () => {
      partnerTrackingService.stopTracking("UNMOUNT");
    };
  }, [activeJob?.status, bookingId, partnerToken]);

  if (!activeJob) return null;

  const currentStatus = activeJob.status;

  // Every step uses the partner's own session token; without one, sign in again
  // rather than letting the API client fall back to a customer token.
  const sessionToken = (): string | null => {
    if (partnerToken) return partnerToken;
    endSession();
    return null;
  };

  // 1 & 2. Start trip / mark arrived (server compare-and-set; it reports the new status)
  const handleTravelStep = async (step: "EN_ROUTE" | "ARRIVED") => {
    const token = sessionToken();
    if (!token || !beginAction()) return;
    setIsUpdatingStatus(true);
    setStatusError(null);
    triggerHaptic("medium");

    let recorded = false;
    try {
      const res = await partnerApi.updateStatus(
        bookingId!,
        step,
        step === "EN_ROUTE" ? "Specialist started travel" : "Specialist arrived at doorstep",
        token,
      );
      applyServerStatus(res?.data?.status, step);
      recorded = true;
      triggerHaptic("success");
    } catch (err: unknown) {
      const outcome = reactToJobError(err, step);
      if (outcome) setStatusError(outcome.message);
    } finally {
      setIsUpdatingStatus(false);
      endAction();
    }
    // On arrival the server releases the doorstep details; fetch them separately so a
    // refresh failure is not reported as a failed arrival.
    if (recorded && step === "ARRIVED") void loadDetails();
  };
  const handleMarkEnRoute = () => handleTravelStep("EN_ROUTE");
  const handleMarkArrived = () => handleTravelStep("ARRIVED");

  const [isClearingGate, setIsClearingGate] = useState(false);
  const handleClearGate = async () => {
    const token = sessionToken();
    if (!bookingId || !token || isClearingGate || !beginAction()) return;
    setIsClearingGate(true);
    triggerHaptic("medium");
    try {
      const res = await partnerApi.clearGatePass(bookingId, token);
      if (res.data) {
        setBookingDetails((prev: any) => (prev ? { ...prev, societyPass: res.data } : prev));
        triggerHaptic("success");
      }
    } catch (err: any) {
      Alert.alert("Gate Clearance", err.message || "Could not confirm gate entry.");
    } finally {
      setIsClearingGate(false);
      endAction();
    }
  };

  // 3 & 4. Customer check-in (START) and completion (END) codes, checked by the server
  const handleVerifyOtp = async (type: "START" | "END") => {
    const code = type === "START" ? startOtp : endOtp;
    if (code.length < 4) return;
    const token = sessionToken();
    if (!token || !beginAction()) return;
    setIsVerifyingOtp(true);
    setOtpError(null);
    setRemainingAttempts(null);
    triggerHaptic("medium");

    try {
      const res = await partnerApi.verifyOtpHandshake(bookingId!, code, type, token);
      if (res.success) {
        if (type === "START") {
          setStartedAtMs(parseTimestamp(res.startedAt) ?? Date.now());
          setStartOtp("");
        } else {
          setEndOtp("");
        }
        applyServerStatus(res.newStatus, type === "START" ? "IN_PROGRESS" : "COMPLETED");
        triggerHaptic("success");
      }
    } catch (err: unknown) {
      const outcome = reactToJobError(err, type === "START" ? "START_OTP" : "END_OTP");
      if (outcome) {
        setOtpError(outcome.message);
        setRemainingAttempts(outcome.remainingAttempts);
      }
    } finally {
      setIsVerifyingOtp(false);
      endAction();
    }
  };
  const handleVerifyStartOtp = () => handleVerifyOtp("START");
  const handleVerifyEndOtp = () => handleVerifyOtp("END");

  // 5. Request more time; the customer confirms it, so it is shown as pending until then.
  const handleRequestExtension = async () => {
    if (isRequestingExtension) return;
    const token = sessionToken();
    if (!token || !beginAction()) return;
    setIsRequestingExtension(true);
    setExtensionError(null);
    triggerHaptic("medium");

    try {
      const { message } = await requestPartnerExtension(
        bookingId!,
        extensionMinutes,
        token,
        `Specialist requested ${extensionMinutes} more minutes to finish the service`,
      );
      setExtensionSuccessMsg(message || "Extension request sent for customer confirmation.");
      setIsExtensionPanelOpen(false);
      triggerHaptic("success");
      // Show the request as the server recorded it.
      void loadDetails();
    } catch (err: unknown) {
      const outcome = reactToJobError(err, "EXTENSION");
      if (outcome) setExtensionError(outcome.message);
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
      // Shown on screen: Alert.alert does nothing on web.
      setStatusError("This booking has no map location or address yet. Contact partner support for directions.");
      return;
    }
    Linking.openURL(url).catch(() => {
      const webUrl = buildNavigationUrl("web", address, coordinates);
      if (webUrl) void Linking.openURL(webUrl);
    });
  };


  const serviceName =
    bookingDetails?.items?.[0]?.serviceName || "Service details not loaded";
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

  // Extensions exactly as the server recorded them on the booking.
  const extensionRows = summarizeExtensions(bookingDetails?.extensions);
  const extensionPending = hasPendingExtension(bookingDetails?.extensions);

  const exactAddress = isAddressUnmasked
    ? [flatOrHouse, societyOrBuilding, landmark ? `Near ${landmark}` : null]
        .filter(Boolean)
        .join(", ") || "Doorstep details not provided for this booking"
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
                "The customer's completion code was verified. This visit's earnings appear under Earnings once ZoAssist records them."}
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

        {/* Society Gate Pass & Clearance Card */}
        {bookingDetails?.societyPass && bookingDetails.societyPass.gatePassCode ? (
          <View style={styles.gatePassCard} testID="partner-society-gate-pass">
            <View style={styles.gatePassHeader}>
              <View style={styles.gatePassIconWrap}>
                <Ionicons name="shield-checkmark" size={20} color="#047857" />
              </View>
              <View style={{ flex: 1, marginLeft: 10 }}>
                <Text style={styles.gatePassTitle}>
                  {(bookingDetails.societyPass.societyName || "Society").toUpperCase()} • GATE CLEARANCE
                </Text>
                <Text style={styles.gatePassSubtitle}>
                  Entry System: {(bookingDetails.societyPass.gateEntrySystem || "MY_GATE").replace(/_/g, " ")}
                </Text>
              </View>
              <View
                style={[
                  styles.gatePassStatusBadge,
                  bookingDetails.societyPass.status === "GATE_CLEARED"
                    ? styles.gateClearedBadge
                    : styles.gatePendingBadge,
                ]}
              >
                <Text
                  style={[
                    styles.gatePassStatusText,
                    bookingDetails.societyPass.status === "GATE_CLEARED"
                      ? styles.gateClearedText
                      : styles.gatePendingText,
                  ]}
                >
                  {bookingDetails.societyPass.status === "GATE_CLEARED" ? "GATE CLEARED" : "PRE-APPROVED"}
                </Text>
              </View>
            </View>

            <View style={styles.gatePassCodeContainer}>
              <Text style={styles.gatePassCodeLabel}>VISITOR ENTRY PIN FOR GUARD</Text>
              <Text style={styles.gatePassCodeDigits} testID="partner-gate-pass-code">
                {bookingDetails.societyPass.gatePassCode}
              </Text>
              {bookingDetails.societyPass.towerOrBlock ? (
                <Text style={styles.gatePassTowerText}>
                  {bookingDetails.societyPass.towerOrBlock} • Flat {bookingDetails.societyPass.flatNumber || "Unit"}
                </Text>
              ) : null}
            </View>

            {bookingDetails.societyPass.gateInstructions ? (
              <View style={styles.gateInstructionsBox}>
                <Ionicons name="information-circle-outline" size={16} color="#065F46" />
                <Text style={styles.gateInstructionsText}>
                  {bookingDetails.societyPass.gateInstructions}
                </Text>
              </View>
            ) : null}

            {bookingDetails.societyPass.status !== "GATE_CLEARED" && canAct ? (
              <TouchableOpacity
                style={styles.confirmGateBtn}
                onPress={handleClearGate}
                disabled={isClearingGate}
                activeOpacity={0.8}
                testID="confirm-gate-clearance-btn"
              >
                {isClearingGate ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <>
                    <Ionicons name="checkmark-circle-outline" size={18} color="#FFFFFF" />
                    <Text style={styles.confirmGateBtnText}>Confirm Gate Entry</Text>
                  </>
                )}
              </TouchableOpacity>
            ) : null}
          </View>
        ) : null}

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
            {/* Extra time: requested here, confirmed by the customer, recorded by the server */}
            {extensionRows.length > 0 ? (
              <View style={styles.extensionList} testID="extension-list">
                <Text style={styles.cardHeader}>EXTRA TIME</Text>
                {extensionRows.map((row) => (
                  <View key={row.id} style={styles.extensionRow}>
                    <Text style={styles.extensionRowMinutes}>+{row.minutes} min</Text>
                    <View style={{ flex: 1 }}>
                      <Text
                        style={[
                          styles.extensionRowStatus,
                          row.tone === "approved" && { color: "#047857" },
                          row.tone === "rejected" && { color: "#B91C1C" },
                        ]}
                      >
                        {row.statusLabel}
                      </Text>
                      {row.detail ? <Text style={styles.extensionRowDetail}>{row.detail}</Text> : null}
                    </View>
                  </View>
                ))}
              </View>
            ) : null}

            {extensionSuccessMsg ? (
              <Text style={styles.extensionNotice} accessibilityRole="alert" testID="extension-notice">
                {extensionSuccessMsg}
              </Text>
            ) : null}

            {isExtensionPanelOpen ? (
              <View style={styles.extensionPanel} testID="extension-panel">
                <Text style={styles.otpCardTitle}>How much more time do you need?</Text>
                <Text style={styles.otpCardSub}>
                  The customer is asked to confirm. Keep working on the booked tasks meanwhile.
                </Text>
                <View style={styles.durationRow}>
                  {EXTENSION_DURATIONS.map((m) => (
                    <TouchableOpacity
                      key={m}
                      style={[styles.durationChip, extensionMinutes === m && styles.durationChipActive]}
                      onPress={() => setExtensionMinutes(m)}
                      accessibilityRole="button"
                      accessibilityState={{ selected: extensionMinutes === m }}
                      testID={`extension-duration-${m}`}
                    >
                      <Text style={[styles.durationChipText, extensionMinutes === m && styles.durationChipTextActive]}>
                        {m} min
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
                {extensionError ? (
                  <View style={styles.errorBox} accessibilityRole="alert" testID="extension-error">
                    <Ionicons name="alert-circle" size={14} color="#DC2626" />
                    <Text style={styles.errorText}>{extensionError}</Text>
                  </View>
                ) : null}
                <View style={styles.inProgressActionRow}>
                  <TouchableOpacity
                    style={styles.extensionBtn}
                    onPress={() => {
                      setIsExtensionPanelOpen(false);
                      setExtensionError(null);
                    }}
                    disabled={isRequestingExtension}
                    accessibilityRole="button"
                  >
                    <Text style={styles.extensionBtnText}>Cancel</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.primaryActionBtn, styles.extensionSubmitBtn, isRequestingExtension && styles.disabledBtn]}
                    onPress={handleRequestExtension}
                    disabled={isRequestingExtension}
                    accessibilityRole="button"
                    testID="extension-submit"
                  >
                    {isRequestingExtension ? (
                      <ActivityIndicator color="#FFFFFF" size="small" />
                    ) : (
                      <Text style={styles.primaryActionBtnText}>Send request</Text>
                    )}
                  </TouchableOpacity>
                </View>
              </View>
            ) : (
              <View style={styles.inProgressActionRow}>
                <TouchableOpacity
                  style={[styles.extensionBtn, extensionPending && styles.disabledBtn]}
                  onPress={() => {
                    setExtensionSuccessMsg(null);
                    setExtensionError(null);
                    setIsExtensionPanelOpen(true);
                  }}
                  disabled={extensionPending}
                  accessibilityRole="button"
                  testID="extension-open"
                >
                  <Ionicons name="add-circle-outline" size={18} color={BRAND} />
                  <Text style={styles.extensionBtnText}>
                    {extensionPending ? "Extra time awaiting customer" : "Request More Time"}
                  </Text>
                </TouchableOpacity>
              </View>
            )}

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
        {/* Only while the server still treats the job as this partner's. */}
        {canAct && currentStatus === "COMPLETED" && (
          <View style={styles.completedCard}>
            <View style={styles.completedIconCircle}>
              <Ionicons name="checkmark" size={32} color="#FFFFFF" />
            </View>
            <Text style={styles.completedTitle}>Job Completed Successfully!</Text>
            <Text style={styles.completedSub} testID="completion-summary">
              Check-in and completion codes were verified by ZoAssist. Earnings for this visit are
              shown under Earnings once recorded; payout timing is confirmed by ZoAssist operations.
            </Text>

            <TouchableOpacity
              style={[styles.primaryActionBtn, styles.completedPrimaryBtn]}
              onPress={() => {
                setActiveJob(null);
                router.replace("/partner/dashboard" as any);
              }}
            >
              <Text style={styles.primaryActionBtnText}>Return to Dashboard</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.extensionBtn, styles.secondaryWideBtn]}
              onPress={() => {
                setActiveJob(null);
                router.replace("/partner/earnings" as any);
              }}
              accessibilityRole="button"
            >
              <Ionicons name="wallet-outline" size={18} color={BRAND} />
              <Text style={styles.extensionBtnText}>View Earnings</Text>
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
  secondaryWideBtn: {
    marginTop: 10,
    alignSelf: "stretch",
    justifyContent: "center",
    paddingVertical: 12,
  },
  extensionPanel: {
    gap: 10,
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: LINE,
    backgroundColor: SURFACE,
    marginBottom: 4,
  },
  durationRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  durationChip: {
    minWidth: 64,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: LINE,
    backgroundColor: CARD,
    alignItems: "center",
  },
  durationChipActive: {
    borderColor: BRAND,
    backgroundColor: BRAND_LIGHT,
  },
  durationChipText: {
    fontSize: 13,
    fontFamily: "Inter_600SemiBold",
    color: INK,
  },
  durationChipTextActive: {
    color: BRAND,
  },
  extensionSubmitBtn: {
    minWidth: 140,
    height: 44,
    marginTop: 0,
    marginLeft: 8,
    paddingHorizontal: 18,
  },
  completedPrimaryBtn: {
    alignSelf: "stretch",
    paddingHorizontal: 20,
  },
  extensionList: {
    gap: 6,
    marginBottom: 8,
  },
  extensionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  extensionRowMinutes: {
    fontSize: 13,
    fontFamily: "Inter_700Bold",
    color: INK,
    minWidth: 64,
  },
  extensionRowStatus: {
    fontSize: 12.5,
    fontFamily: "Inter_600SemiBold",
    color: "#B45309",
  },
  extensionRowDetail: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: MUTED,
  },
  extensionNotice: {
    fontSize: 12.5,
    fontFamily: "Inter_500Medium",
    color: "#047857",
    marginBottom: 8,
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
  gatePassCard: {
    backgroundColor: "#ECFDF5",
    borderRadius: 16,
    padding: 16,
    marginBottom: 16,
    borderWidth: 1.5,
    borderColor: "#A7F3D0",
  },
  gatePassHeader: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 12,
  },
  gatePassIconWrap: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "#D1FAE5",
    alignItems: "center",
    justifyContent: "center",
  },
  gatePassTitle: {
    fontSize: 13,
    fontFamily: "Inter_700Bold",
    color: "#065F46",
    letterSpacing: 0.5,
  },
  gatePassSubtitle: {
    fontSize: 11,
    fontFamily: "Inter_500Medium",
    color: "#047857",
    marginTop: 1,
  },
  gatePassStatusBadge: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  gatePendingBadge: {
    backgroundColor: "#FEF3C7",
  },
  gateClearedBadge: {
    backgroundColor: "#DBEAFE",
  },
  gatePassStatusText: {
    fontSize: 10,
    fontFamily: "Inter_700Bold",
  },
  gatePendingText: {
    color: "#92400E",
  },
  gateClearedText: {
    color: "#1D4ED8",
  },
  gatePassCodeContainer: {
    backgroundColor: "#FFFFFF",
    borderRadius: 12,
    padding: 16,
    alignItems: "center",
    borderWidth: 1.5,
    borderColor: "#6EE7B7",
    marginBottom: 10,
  },
  gatePassCodeLabel: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: "#047857",
    letterSpacing: 0.8,
  },
  gatePassCodeDigits: {
    fontSize: 32,
    fontFamily: "SpaceGrotesk_700Bold",
    color: "#065F46",
    letterSpacing: 8,
    marginVertical: 6,
  },
  gatePassTowerText: {
    fontSize: 13,
    fontFamily: "Inter_600SemiBold",
    color: "#047857",
  },
  gateInstructionsBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#D1FAE5",
    padding: 10,
    borderRadius: 8,
    marginBottom: 12,
  },
  gateInstructionsText: {
    flex: 1,
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: "#065F46",
    lineHeight: 16,
  },
  confirmGateBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: "#059669",
    paddingVertical: 12,
    borderRadius: 12,
  },
  confirmGateBtnText: {
    color: "#FFFFFF",
    fontFamily: "Inter_700Bold",
    fontSize: 14,
  },
});
