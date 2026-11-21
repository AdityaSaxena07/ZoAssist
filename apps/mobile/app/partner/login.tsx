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

  const [step, setStep] = useState<"PHONE" | "OTP">("PHONE");
  const [isDemoAccount, setIsDemoAccount] = useState(false);
  const [phone, setPhone] = useState("");
  const [otp, setOtp] = useState("");
  const [cooldown, setCooldown] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const otpInputRef = useRef<TextInput>(null);

  // Active cooldown timer
  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setInterval(() => {
      setCooldown((c) => Math.max(0, c - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldown]);

  const cleanDigits = phone.replace(/\D/g, "");
  const isValidPhone = INDIAN_PHONE_REGEX.test(cleanDigits);

  // 1. Request OTP
  async function handleRequestOtp() {
    if (!isValidPhone || loading) return;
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
          setError("No specialist account found with this phone. Please register as a partner.");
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

  // 2. Verify OTP
  async function handleVerifyOtp() {
    if (otp.length < 6 || loading) return;
    setError(null);
    setLoading(true);
    triggerHaptic("medium");

    try {
      const res = await partnerApi.verifyOtp(cleanDigits, otp);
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
                />
              </View>

              {error && (
                <View style={styles.errorBox}>
                  <Ionicons name="alert-circle" size={16} color="#DC2626" />
                  <Text style={styles.errorText}>{error}</Text>
                </View>
              )}

              <TouchableOpacity
                style={[styles.primaryBtn, (!isValidPhone || loading) && styles.disabledBtn]}
                onPress={handleRequestOtp}
                disabled={!isValidPhone || loading}
                activeOpacity={0.8}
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
              >
                <Ionicons name="chevron-back" size={16} color={BRAND} />
                <Text style={styles.editPhoneText}>Change phone: +91 {phone}</Text>
              </TouchableOpacity>

              {isDemoAccount && (
                <View style={styles.devOtpBanner} accessibilityRole="text">
                  <Ionicons name="flask-outline" size={16} color="#065F46" />
                  <Text style={styles.devOtpBannerText}>
                    DEMO worker account (local development). Code: 123456
                  </Text>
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
              />

              {error && (
                <View style={styles.errorBox}>
                  <Ionicons name="alert-circle" size={16} color="#DC2626" />
                  <Text style={styles.errorText}>{error}</Text>
                </View>
              )}

              <TouchableOpacity
                style={[styles.primaryBtn, (otp.length < 6 || loading) && styles.disabledBtn]}
                onPress={handleVerifyOtp}
                disabled={otp.length < 6 || loading}
                activeOpacity={0.8}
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
                  <TouchableOpacity onPress={handleRequestOtp} disabled={loading}>
                    <Text style={styles.resendLink}>Resend OTP</Text>
                  </TouchableOpacity>
                )}
              </View>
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
    fontSize: 11.5,
    fontFamily: "Inter_600SemiBold",
    color: BRAND,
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
