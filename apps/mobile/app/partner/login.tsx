import React, { useState, useEffect, useRef } from "react";
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  ActivityIndicator,
} from "react-native";
import { useRouter } from "expo-router";
import { openCustomerApp } from "@/lib/app-role";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { partnerApi, ApiError } from "@/lib/api";
import { usePartnerStore } from "@/store";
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

const INDIAN_PHONE_REGEX = /^[6-9]\d{9}$/;

export default function PartnerLoginScreen() {
  const router = useRouter();
  const { setPartnerSession } = usePartnerStore();

  const isDev = Boolean(
    process.env.NODE_ENV !== "production" &&
    (typeof __DEV__ === "undefined" || __DEV__)
  );

  const [step, setStep] = useState<"PHONE" | "OTP">("PHONE");
  const [isDemoAccount, setIsDemoAccount] = useState(false);
  const [phone, setPhone] = useState("");
  const [otp, setOtp] = useState("");
  const [cooldown, setCooldown] = useState(0);
  const [loading, setLoading] = useState(false);
  const [demoLoading, setDemoLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [demoConfig, setDemoConfig] = useState<{
    enabled: boolean;
    phone?: string;
    formattedPhone?: string;
    name?: string;
    primaryService?: string;
    otp?: string;
    isSeeded?: boolean;
    seedCommand?: string;
  } | null>(null);

  const isDemoModeEnabled = Boolean(isDev && demoConfig?.enabled);

  const otpInputRef = useRef<TextInput>(null);

  // Load demo worker configuration in development
  useEffect(() => {
    if (!isDev) return;
    let isMounted = true;
    if (typeof partnerApi?.getDemoConfig === "function") {
      partnerApi
        .getDemoConfig()
        .then((cfg) => {
          if (isMounted && cfg) {
            setDemoConfig(cfg);
          }
        })
        .catch(() => {
          // Backend might be offline or starting up
        });
    }
    return () => {
      isMounted = false;
    };
  }, [isDev]);

  // Active cooldown timer
  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setTimeout(() => {
      setCooldown((c) => Math.max(0, c - 1));
    }, 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  const cleanDigits = phone.replace(/\D/g, "");
  const isValidPhone = INDIAN_PHONE_REGEX.test(cleanDigits);

  // 1. One-click Demo Login (Dev Only)
  async function handleDemoLogin() {
    if (loading || demoLoading) return;
    setError(null);
    setDemoLoading(true);
    triggerHaptic("medium");

    // Autofill phone number for clear UI indication
    const demoPhone = demoConfig?.phone || "9000000001";
    setPhone(demoPhone);

    try {
      const res = await partnerApi.demoLogin();
      const payload = res.data;
      if (res.success && payload && payload.token && payload.partner) {
        setPartnerSession(payload.token, {
          uid: payload.partner.uid,
          fullName: payload.partner.fullName,
          phone: payload.partner.phone,
          primaryService: payload.partner.primaryService || "Household Specialist",
          verificationStatus: payload.partner.verificationStatus,
          isOnline: payload.partner.isOnline ?? true,
          rating: typeof payload.partner.rating === "number" ? payload.partner.rating : Number.NaN,
          completedBookings: 0,
          isDemoAccount: true,
        });

        triggerHaptic("success");
        router.replace("/partner/dashboard" as any);
      } else {
        setError("Invalid response from server. Please retry.");
      }
    } catch (err: any) {
      if (err instanceof ApiError) {
        if (err.status === 404) {
          setError(
            err.message ||
              "Demo worker account not found in database. Please run: npm run seed:demo-worker --workspace=apps/backend"
          );
        } else if (err.status === 403) {
          setError(err.message || "Demo login is restricted to local development environments.");
        } else {
          setError(err.message || "Demo worker login failed. Please retry.");
        }
      } else {
        setError(err?.message || "Failed to log in as demo worker. Verify backend connection.");
      }
    } finally {
      setDemoLoading(false);
    }
  }

  // Quick autofill demo phone
  function handleAutofillDemoPhone() {
    triggerHaptic("selection");
    setPhone(demoConfig?.phone || (isDemoModeEnabled ? "9000000001" : ""));
    if (error) setError(null);
  }

  // 2. Request OTP
  async function handleRequestOtp() {
    if (!isValidPhone || loading || demoLoading) return;
    setError(null);
    setLoading(true);
    triggerHaptic("medium");

    try {
      const res = await partnerApi.requestOtp(cleanDigits);
      setIsDemoAccount(res.demoAccount === true);
      setStep("OTP");
      setCooldown(res.cooldownSec || 30);
      setTimeout(() => otpInputRef.current?.focus(), 250);
    } catch (err: any) {
      if (err instanceof ApiError) {
        if (err.status === 404) {
          setError(
            cleanDigits === "9000000001" && isDemoModeEnabled
              ? "Demo worker not seeded in local database. Run: npm run seed:demo-worker --workspace=apps/backend"
              : "No specialist account found with this phone. Please register as a partner."
          );
        } else if (err.status === 403) {
          setError(err.message || "Partner account is inactive, suspended or unverified.");
        } else {
          setError(err.message || "Failed to send verification code. Please try again.");
        }
      } else {
        setError(err?.message || "Network error. Please verify connection.");
      }
    } finally {
      setLoading(false);
    }
  }

  // 3. Verify OTP
  async function handleVerifyOtp(otpOverride?: string | unknown) {
    const codeToVerify = (typeof otpOverride === "string" ? otpOverride : otp).trim();
    if (codeToVerify.length < 6 || loading || demoLoading) return;
    setError(null);
    setLoading(true);
    triggerHaptic("medium");

    try {
      const res = await partnerApi.verifyOtp(cleanDigits, codeToVerify);
      const payload = res.data;
      if (res.success && payload && payload.token && payload.partner) {
        setPartnerSession(payload.token, {
          uid: payload.partner.uid,
          fullName: payload.partner.fullName,
          phone: payload.partner.phone,
          primaryService: payload.partner.primaryService || "Household Specialist",
          verificationStatus: payload.partner.verificationStatus,
          isOnline: payload.partner.isOnline ?? true,
          // No invented default: formatRating shows a non-finite rating as "No ratings yet".
          rating: typeof payload.partner.rating === "number" ? payload.partner.rating : Number.NaN,
          completedBookings: 0,
          isDemoAccount: payload.partner.isDemoAccount === true,
        });

        triggerHaptic("success");
        router.replace("/partner/dashboard" as any);
      } else {
        setError("Invalid response from server. Please retry.");
      }
    } catch (err: any) {
      if (err instanceof ApiError) {
        setError(err.message || "Invalid verification code.");
      } else {
        setError(err?.message || "Failed to verify code.");
      }
    } finally {
      setLoading(false);
    }
  }

  // Quick autofill OTP in development
  function handleAutofillOtp(autoSubmit: boolean = false) {
    const code = demoConfig?.otp || (isDev ? "123456" : "");
    if (!code) return;
    setOtp(code);
    if (error) setError(null);
    triggerHaptic("selection");
    if (autoSubmit) {
      handleVerifyOtp(code);
    }
  }

  return (
    <SafeAreaView style={styles.safeArea}>
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={styles.keyboardContainer}
      >
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
        >
          {/* Header Bar */}
          <View style={styles.headerBar}>
            <TouchableOpacity
              style={styles.backBtn}
              onPress={() => router.back()}
              accessibilityLabel="Back"
            >
              <Ionicons name="arrow-back" size={20} color={INK} />
            </TouchableOpacity>
            <View style={styles.portalPill}>
              <Ionicons name="shield-checkmark" size={14} color="#B45309" />
              <Text style={styles.portalPillText}>SPECIALIST PORTAL</Text>
            </View>
          </View>

          {/* Specialist Brand Card */}
          <View style={styles.heroCard}>
            <View style={styles.iconCircle}>
              <Ionicons name="construct" size={28} color={BRAND} />
            </View>
            <Text style={styles.heroTitle}>ZoAssist Partner</Text>
            <Text style={styles.heroSubtitle}>
              Service specialist access for duty shifts, dispatch offers, and earnings.
            </Text>
          </View>

          {step === "PHONE" ? (
            /* Phone Input Form */
            <View style={styles.formCard}>
              <Text style={styles.inputLabel}>Mobile Number</Text>
              <View style={styles.phoneInputRow}>
                <View style={styles.countryCodeBox}>
                  <Text style={styles.flagEmoji}>🇮🇳</Text>
                  <Text style={styles.countryCodeText}>+91</Text>
                </View>
                <TextInput
                  style={styles.phoneInput}
                  placeholder="Enter 10-digit number"
                  placeholderTextColor={MUTED}
                  keyboardType="phone-pad"
                  maxLength={10}
                  value={phone}
                  onChangeText={(text) => {
                    setPhone(text);
                    if (error) setError(null);
                  }}
                  autoFocus
                  testID="partner-phone-input"
                />
              </View>

              {isDemoModeEnabled && (
                <TouchableOpacity
                  style={styles.demoPill}
                  onPress={handleAutofillDemoPhone}
                  activeOpacity={0.7}
                  accessibilityRole="button"
                  accessibilityLabel="Autofill demo worker phone number"
                  testID="autofill-demo-phone-btn"
                >
                  <Ionicons name="sparkles" size={12} color={BRAND} />
                  <Text style={styles.demoPillText}>
                    Autofill Demo Phone ({demoConfig?.phone || "90000 00001"})
                  </Text>
                </TouchableOpacity>
              )}

              {error && (
                <View style={styles.errorBox} testID="login-error-box">
                  <Ionicons name="alert-circle" size={16} color="#DC2626" />
                  <Text style={styles.errorText}>{error}</Text>
                </View>
              )}

              <TouchableOpacity
                style={[styles.primaryBtn, (!isValidPhone || loading || demoLoading) && styles.disabledBtn]}
                onPress={handleRequestOtp}
                disabled={!isValidPhone || loading || demoLoading}
                activeOpacity={0.8}
                testID="send-otp-btn"
              >
                {loading ? (
                  <ActivityIndicator color="#FFFFFF" size="small" />
                ) : (
                  <>
                    <Text style={styles.primaryBtnText}>Send Verification Code</Text>
                    <Ionicons name="arrow-forward" size={18} color="#FFFFFF" />
                  </>
                )}
              </TouchableOpacity>
            </View>
          ) : (
            /* OTP Form */
            <View style={styles.formCard}>
              <TouchableOpacity
                style={styles.editPhoneRow}
                onPress={() => {
                  setStep("PHONE");
                  setError(null);
                }}
                testID="change-phone-btn"
              >
                <Ionicons name="chevron-back" size={16} color={BRAND} />
                <Text style={styles.editPhoneText}>Change phone: +91 {phone}</Text>
              </TouchableOpacity>

              {isDemoModeEnabled && (isDemoAccount || cleanDigits === "9000000001") && (
                <View style={styles.devOtpBanner} testID="dev-otp-banner" accessibilityRole="text">
                  <Ionicons name="flask-outline" size={16} color="#065F46" />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.devOtpBannerText}>
                      DEMO worker account (local dev). Code: {demoConfig?.otp || "123456"}
                    </Text>
                  </View>
                  <TouchableOpacity
                    style={styles.autofillOtpPill}
                    onPress={() => handleAutofillOtp(true)}
                    disabled={loading || demoLoading}
                    testID="autofill-otp-btn"
                  >
                    <Text style={styles.autofillOtpPillText}>Autofill & Verify</Text>
                  </TouchableOpacity>
                </View>
              )}

              <Text style={styles.inputLabel}>6-Digit Verification Code</Text>

              <TextInput
                ref={otpInputRef}
                style={styles.otpInput}
                placeholder="• • • • • •"
                placeholderTextColor={MUTED}
                keyboardType="number-pad"
                maxLength={6}
                value={otp}
                onChangeText={(text) => {
                  setOtp(text);
                  if (error) setError(null);
                }}
                testID="otp-input"
              />

              {error && (
                <View style={styles.errorBox} testID="otp-error-box">
                  <Ionicons name="alert-circle" size={16} color="#DC2626" />
                  <Text style={styles.errorText}>{error}</Text>
                </View>
              )}

              <TouchableOpacity
                style={[styles.primaryBtn, (otp.length < 6 || loading || demoLoading) && styles.disabledBtn]}
                onPress={handleVerifyOtp}
                disabled={otp.length < 6 || loading || demoLoading}
                activeOpacity={0.8}
                testID="verify-otp-btn"
              >
                {loading ? (
                  <ActivityIndicator color="#FFFFFF" size="small" />
                ) : (
                  <>
                    <Text style={styles.primaryBtnText}>Verify & Enter Portal</Text>
                    <Ionicons name="checkmark" size={18} color="#FFFFFF" />
                  </>
                )}
              </TouchableOpacity>

              {/* Resend Timer */}
              <View style={styles.resendRow}>
                {cooldown > 0 ? (
                  <Text style={styles.cooldownText}>Resend code in {cooldown}s</Text>
                ) : (
                  <TouchableOpacity onPress={handleRequestOtp} disabled={loading || demoLoading} testID="resend-otp-btn">
                    <Text style={styles.resendLink}>Resend OTP</Text>
                  </TouchableOpacity>
                )}
              </View>
            </View>
          )}

          {/* Developer Testing Card (Dev Only) */}
          {isDemoModeEnabled && step === "PHONE" && (
            <View style={styles.devCard} testID="demo-worker-card">
              <View style={styles.devCardHeader}>
                <View style={styles.devCardBadge}>
                  <Ionicons name="construct-outline" size={13} color="#92400E" />
                  <Text style={styles.devCardBadgeText}>LOCAL DEV TESTING</Text>
                </View>
                <Text style={styles.devCardStatusText}>
                  {demoConfig?.isSeeded ? "● Seeded & Ready" : "○ Local Demo"}
                </Text>
              </View>

              <View style={styles.devCredsBox}>
                <View style={styles.devCredRow}>
                  <Text style={styles.devCredLabel}>Specialist</Text>
                  <Text style={styles.devCredValue}>{demoConfig?.name || "Meera (Demo)"}</Text>
                </View>
                <View style={styles.devCredRow}>
                  <Text style={styles.devCredLabel}>Phone</Text>
                  <Text style={styles.devCredValue}>{demoConfig?.formattedPhone || "+91 90000 00001"}</Text>
                </View>
                <View style={styles.devCredRow}>
                  <Text style={styles.devCredLabel}>Dev OTP</Text>
                  <Text style={styles.devCredValue}>{demoConfig?.otp || "123456"}</Text>
                </View>
              </View>

              <TouchableOpacity
                style={[styles.demoLoginBtn, (demoLoading || loading) && styles.disabledBtn]}
                onPress={handleDemoLogin}
                disabled={demoLoading || loading}
                activeOpacity={0.8}
                accessibilityRole="button"
                accessibilityLabel="Login as Demo Worker"
                testID="demo-worker-login-btn"
              >
                {demoLoading ? (
                  <View style={styles.btnLoadingRow}>
                    <ActivityIndicator color={BRAND} size="small" />
                    <Text style={styles.demoLoginBtnText}>Logging in as Demo Worker...</Text>
                  </View>
                ) : (
                  <>
                    <Ionicons name="flash" size={16} color={BRAND} />
                    <Text style={styles.demoLoginBtnText}>Login as Demo Worker</Text>
                  </>
                )}
              </TouchableOpacity>
            </View>
          )}

          {/* Customer App Return Link */}
          <TouchableOpacity
            style={styles.customerReturnBtn}
            onPress={() => openCustomerApp(router)}
          >
            <Ionicons name="home-outline" size={16} color={MUTED} />
            <Text style={styles.customerReturnText}>Return to Customer Marketplace</Text>
          </TouchableOpacity>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: SURFACE,
  },
  keyboardContainer: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: 20,
    paddingBottom: 32,
  },
  headerBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 12,
  },
  backBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: CARD,
    borderWidth: 1,
    borderColor: LINE,
    alignItems: "center",
    justifyContent: "center",
  },
  portalPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
    backgroundColor: "#FEF3C7",
    borderWidth: 1,
    borderColor: "#FDE68A",
  },
  portalPillText: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: "#92400E",
    letterSpacing: 0.6,
  },
  heroCard: {
    alignItems: "center",
    marginVertical: 20,
  },
  iconCircle: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: BRAND_LIGHT,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 12,
  },
  heroTitle: {
    fontSize: 22,
    fontFamily: "Inter_800ExtraBold",
    color: INK,
    marginBottom: 6,
  },
  heroSubtitle: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    textAlign: "center",
    lineHeight: 18,
    paddingHorizontal: 16,
  },
  formCard: {
    backgroundColor: CARD,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: LINE,
    padding: 20,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 8,
    elevation: 2,
  },
  inputLabel: {
    fontSize: 13,
    fontFamily: "Inter_600SemiBold",
    color: INK,
    marginBottom: 8,
  },
  phoneInputRow: {
    flexDirection: "row",
    gap: 10,
  },
  countryCodeBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: SURFACE,
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 10,
    paddingHorizontal: 12,
    height: 48,
  },
  flagEmoji: {
    fontSize: 18,
  },
  countryCodeText: {
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
    color: INK,
  },
  phoneInput: {
    flex: 1,
    height: 48,
    backgroundColor: SURFACE,
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 10,
    paddingHorizontal: 14,
    fontSize: 16,
    fontFamily: "Inter_500Medium",
    color: INK,
  },
  otpInput: {
    height: 52,
    backgroundColor: SURFACE,
    borderWidth: 1.5,
    borderColor: BRAND,
    borderRadius: 10,
    textAlign: "center",
    fontSize: 24,
    fontFamily: "Inter_700Bold",
    letterSpacing: 8,
    color: INK,
    marginBottom: 12,
  },
  demoPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    alignSelf: "flex-start",
    backgroundColor: BRAND_LIGHT,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    marginTop: 10,
  },
  demoPillText: {
    fontSize: 12,
    fontFamily: "Inter_600SemiBold",
    color: BRAND,
  },
  devPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    alignSelf: "flex-start",
    backgroundColor: BRAND_LIGHT,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    marginTop: 10,
  },
  devPillText: {
    fontSize: 12,
    fontFamily: "Inter_600SemiBold",
    color: BRAND,
  },
  devCard: {
    backgroundColor: "#FEFCE8",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#FEF08A",
    padding: 16,
    marginTop: 16,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 4,
    elevation: 1,
  },
  devCardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 10,
  },
  devCardBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    backgroundColor: "#FEF3C7",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  devCardBadgeText: {
    fontSize: 10.5,
    fontFamily: "Inter_700Bold",
    color: "#92400E",
    letterSpacing: 0.5,
  },
  devCardStatusText: {
    fontSize: 11,
    fontFamily: "Inter_600SemiBold",
    color: "#059669",
  },
  devCredsBox: {
    backgroundColor: "#FFFFFF",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: "#FDE68A",
    gap: 6,
    marginBottom: 14,
  },
  devCredRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  devCredLabel: {
    fontSize: 12,
    fontFamily: "Inter_500Medium",
    color: MUTED,
  },
  devCredValue: {
    fontSize: 12.5,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  demoLoginBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: BRAND_LIGHT,
    borderWidth: 1.5,
    borderColor: BRAND,
    height: 46,
    borderRadius: 10,
  },
  demoLoginBtnText: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    color: BRAND,
  },
  btnLoadingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  autofillOtpPill: {
    backgroundColor: "#D1FAE5",
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: "#6EE7B7",
  },
  autofillOtpPillText: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: "#065F46",
  },
  devOtpBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#ECFDF5",
    borderWidth: 1,
    borderColor: "#A7F3D0",
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    marginBottom: 14,
  },
  devOtpBannerText: {
    fontSize: 12,
    fontFamily: "Inter_600SemiBold",
    color: "#065F46",
  },
  errorBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#FEF2F2",
    borderWidth: 1,
    borderColor: "#FECACA",
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 8,
    marginTop: 12,
  },
  errorText: {
    flex: 1,
    fontSize: 12,
    fontFamily: "Inter_500Medium",
    color: "#DC2626",
    lineHeight: 16,
  },
  primaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: BRAND,
    height: 48,
    borderRadius: 10,
    marginTop: 16,
  },
  disabledBtn: {
    backgroundColor: "#94A3B8",
    opacity: 0.6,
  },
  primaryBtnText: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    color: "#FFFFFF",
  },
  editPhoneRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginBottom: 14,
  },
  editPhoneText: {
    fontSize: 12.5,
    fontFamily: "Inter_600SemiBold",
    color: BRAND,
  },
  resendRow: {
    alignItems: "center",
    marginTop: 14,
  },
  cooldownText: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: MUTED,
  },
  resendLink: {
    fontSize: 12.5,
    fontFamily: "Inter_600SemiBold",
    color: BRAND,
  },
  customerReturnBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    marginTop: 24,
    paddingVertical: 10,
  },
  customerReturnText: {
    fontSize: 13,
    fontFamily: "Inter_500Medium",
    color: MUTED,
  },
});
