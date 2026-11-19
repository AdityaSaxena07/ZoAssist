import { useState, useEffect, useRef, useCallback } from "react";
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
  Image,
  Dimensions,
} from "react-native";
import { useRouter, useLocalSearchParams } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { RecaptchaVerifier, signInWithPhoneNumber, type ConfirmationResult } from "firebase/auth";
import { auth } from "@/lib/firebase";
import { authApi, userApi, ApiError } from "@/lib/api";
import { useAuthStore, useCartStore, useLocationStore } from "@/store";
import {
  BRAND,
  BRAND_DARK,
  BRAND_LIGHT,
  CARD,
  INK,
  LINE,
  MUTED,
  SURFACE,
  errorMessage,
  triggerHaptic,
  ZoAssistLogo,
} from "@/ui";

const { width: SCREEN_WIDTH } = Dimensions.get("window");

const FONT_EXTRABOLD = "Inter_800ExtraBold";
const FONT_BOLD = "Inter_700Bold";
const FONT_SEMIBOLD = "Inter_600SemiBold";
const FONT_MEDIUM = "Inter_500Medium";
const FONT_REGULAR = "Inter_400Regular";

// Standard Indian mobile number format: 10 digits starting with 6, 7, 8, or 9
const INDIAN_PHONE_REGEX = /^[6-9]\d{9}$/;

function IndianFlagBadge({ width = 21, height = 14 }: { width?: number; height?: number }) {
  return (
    <View
      style={{
        width,
        height,
        borderRadius: 2,
        overflow: "hidden",
        borderWidth: 0.5,
        borderColor: "#CBD5E1",
        justifyContent: "space-between",
      }}
      accessibilityLabel="India flag"
    >
      <View style={{ flex: 1, backgroundColor: "#FF9933" }} />
      <View style={{ flex: 1, backgroundColor: "#FFFFFF", alignItems: "center", justifyContent: "center" }}>
        <View
          style={{
            width: height * 0.28,
            height: height * 0.28,
            borderRadius: (height * 0.28) / 2,
            borderWidth: 0.8,
            borderColor: "#000080",
          }}
        />
      </View>
      <View style={{ flex: 1, backgroundColor: "#138808" }} />
    </View>
  );
}

const SUPPORTED_COUNTRIES = [
  { code: "+91", flag: "🇮🇳", name: "India" },
  { code: "+1", flag: "🇺🇸", name: "USA" },
  { code: "+971", flag: "🇦🇪", name: "UAE" },
  { code: "+44", flag: "🇬🇧", name: "UK" },
];

function getSafeReturnPath(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (
    trimmed.startsWith("/") &&
    !trimmed.startsWith("//") &&
    !trimmed.includes(":") &&
    !trimmed.includes("\\")
  ) {
    return trimmed;
  }
  return null;
}

export default function SignInScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ returnTo?: string }>();
  const { setAuthSession } = useAuthStore();

  const isDev = __DEV__ || process.env["NODE_ENV"] !== "production";

  const [step, setStep] = useState<"PHONE" | "OTP">("PHONE");
  const [selectedCountry, setSelectedCountry] = useState(SUPPORTED_COUNTRIES[0]!);
  const [showCountryModal, setShowCountryModal] = useState(false);
  const [phone, setPhone] = useState(isDev ? "9999999999" : "");
  const [otp, setOtp] = useState("");
  const [isInputFocused, setIsInputFocused] = useState(false);

  const [cooldown, setCooldown] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [devOtp, setDevOtp] = useState<string | null>(null);

  const otpInputRef = useRef<TextInput>(null);
  const confirmationResultRef = useRef<ConfirmationResult | null>(null);

  // Permanently hide floating reCAPTCHA badge on web
  useEffect(() => {
    if (Platform.OS === "web") {
      const doc = (globalThis as any).document;
      if (doc) {
        let style = doc.getElementById("zoassist-hide-recaptcha");
        if (!style) {
          style = doc.createElement("style");
          style.id = "zoassist-hide-recaptcha";
          style.innerHTML = `
            .grecaptcha-badge {
              visibility: hidden !important;
              opacity: 0 !important;
              pointer-events: none !important;
              display: none !important;
            }
          `;
          doc.head.appendChild(style);
        }
      }
    }
  }, []);

  // Active cooldown countdown timer
  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setInterval(() => {
      setCooldown((c) => Math.max(0, c - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldown]);

  const cleanDigits = phone.replace(/\D/g, "");
  const fullPhoneNumber = `${selectedCountry.code}${cleanDigits}`;
  const isIndianNumber = selectedCountry.code === "+91";
  const isValidPhone = isIndianNumber
    ? INDIAN_PHONE_REGEX.test(cleanDigits)
    : cleanDigits.length >= 8 && cleanDigits.length <= 12;

  // ─── 1. Request OTP ────────────────────────────────────────────────────────
  async function handleRequestOtp() {
    // Prevent concurrent/duplicate requests
    if (loading) return;

    if (!isValidPhone) {
      if (isIndianNumber) {
        setError("Please enter a valid 10-digit Indian mobile number (starts with 6-9).");
      } else {
        setError("Please enter a valid mobile number.");
      }
      return;
    }

    triggerHaptic("medium");
    setError(null);
    setLoading(true);

    // Instant deterministic handling for dev test accounts (avoids Firebase reCAPTCHA delays in dev)
    if (isDev && (cleanDigits === "9999999999" || cleanDigits === "1234567890")) {
      setDevOtp("123456");
      setCooldown(60);
      setLoading(false);
      setStep("OTP");
      setTimeout(() => otpInputRef.current?.focus(), 100);
      return;
    }

    // 1. Dispatch real SMS to user's phone via Firebase Phone Auth
    if (auth && Platform.OS === "web") {
      try {
        const doc = (globalThis as any).document;
        let verifier = (globalThis as any).zoassistRecaptchaVerifier;
        if (!verifier && doc) {
          let container = doc.getElementById("recaptcha-container");
          if (!container) {
            container = doc.createElement("div");
            container.id = "recaptcha-container";
            doc.body.appendChild(container);
          }
          verifier = new RecaptchaVerifier(auth, "recaptcha-container", {
            size: "invisible",
            callback: () => {},
          });
          (globalThis as any).zoassistRecaptchaVerifier = verifier;
        }

        if (verifier) {
          const confirmation = await signInWithPhoneNumber(auth, fullPhoneNumber, verifier);
          confirmationResultRef.current = confirmation;
          setCooldown(60);
          setDevOtp(null);
          setLoading(false);
          setStep("OTP");
          setTimeout(() => otpInputRef.current?.focus(), 300);
          return;
        }
      } catch (firebaseErr: any) {
        const errCode = String(firebaseErr?.code || "auth/unknown");
        const errMsg = String(firebaseErr?.message || "");
        console.warn(`[AUTH-DIAG] Firebase Phone Auth dispatch failure: [${errCode}] ${errMsg}`);

        if ((globalThis as any).zoassistRecaptchaVerifier) {
          try {
            (globalThis as any).zoassistRecaptchaVerifier.clear();
          } catch {}
          (globalThis as any).zoassistRecaptchaVerifier = null;
        }

        let userMsg = "Unable to dispatch verification SMS. Please check your number and try again.";
        if (
          errCode === "auth/internal-error" ||
          errMsg.includes("BILLING_NOT_ENABLED") ||
          errMsg.includes("billing")
        ) {
          userMsg =
            "Google Cloud billing is required to dispatch real telecom SMS to your phone. Please upgrade your project 'zoassist-service' to the Blaze plan in Firebase Console (the first 10,000 SMS/month are free).";
        } else if (errCode === "auth/operation-not-allowed") {
          userMsg = "SMS verification is not enabled for this region. Please contact support.";
        } else if (errCode === "auth/too-many-requests") {
          userMsg = "Too many attempts from this device. Please wait a few minutes before trying again.";
        } else if (errCode === "auth/invalid-phone-number") {
          userMsg = "Invalid mobile number. Please check the 10-digit number and try again.";
        } else if (errCode === "auth/quota-exceeded") {
          userMsg = "Daily SMS quota has been reached. Please upgrade to the Blaze plan to increase limits.";
        } else if (errCode === "auth/captcha-check-failed") {
          userMsg = "Security reCAPTCHA verification could not be completed. Please refresh and try again.";
        } else if (errCode === "auth/network-request-failed") {
          userMsg = "Network connection timeout. Please check your internet connection and try again.";
        }

        setError(userMsg);
        setLoading(false);
        return;
      }
    }

    // 2. Native Android / Backend OTP Dispatch
    // Instant test mode handling for test account 9999999999 (dev only):
    if (isDev && (cleanDigits === "9999999999" || cleanDigits === "1234567890")) {
      setDevOtp("123456");
      setCooldown(60);
      setLoading(false);
      setStep("OTP");
      setTimeout(() => otpInputRef.current?.focus(), 300);
      return;
    }

    try {
      const res = await authApi.requestOtp(fullPhoneNumber, selectedCountry.code);
      setCooldown(res.data.cooldownSeconds || 60);
      const otpData = res.data as import("@zoassist/shared").OtpRequestResult & { devOtp?: string };
      if (otpData.devOtp) {
        setDevOtp(otpData.devOtp);
      } else if (otpData.isTestMode) {
        setDevOtp("123456");
      } else {
        setDevOtp(null);
      }
      confirmationResultRef.current = null;
      setLoading(false);
      setStep("OTP");
      setTimeout(() => otpInputRef.current?.focus(), 300);
    } catch (err) {
      setError(
        errorMessage(
          err,
          "Unable to reach verification server. Use demo number 9999999999 for instant access.",
        ),
      );
    } finally {
      setLoading(false);
    }
  }

  // ─── 2. Verify OTP ──────────────────────────────────────────────────────────
  const handleVerifyOtp = useCallback(async (otpToVerify?: string) => {
    // Prevent concurrent/duplicate requests
    if (loading) return;

    const targetOtp = (otpToVerify ?? otp).trim().replace(/\D/g, "");
    if (targetOtp.length !== 6) {
      setError("Please enter the complete 6-digit verification code.");
      return;
    }

    triggerHaptic("medium");
    setError(null);
    setLoading(true);

    try {
      let authToken = "";
      let sessionData: import("@zoassist/shared").AuthSession | null = null;

      // 1. Verify with Firebase if confirmationResult is active
      if (confirmationResultRef.current) {
        try {
          const userCredential = await confirmationResultRef.current.confirm(targetOtp);
          const idToken = await userCredential.user.getIdToken();
          const firebaseUid = userCredential.user.uid;

          // Exchange verified Firebase credential for ZoAssist backend session
          const fbRes = await authApi.firebaseSession({
            phone: fullPhoneNumber,
            idToken,
            firebaseUid,
          });
          if ((fbRes as any)?.requiresProfileSelection || (fbRes.data as any)?.requiresProfileSelection) {
            const profiles = (fbRes.data as any)?.profiles || (fbRes as any)?.profiles || [];
            if (profiles.length > 0) {
              const selectedProfile =
                profiles.find((p: any) => p.uid === "USR-DEMO-CUSTOMER") ||
                profiles.find((p: any) => p.isPrimaryAccount) ||
                profiles[0];
              if (selectedProfile?.uid) {
                const retryFbRes = await authApi.firebaseSession({
                  phone: fullPhoneNumber,
                  idToken,
                  firebaseUid,
                  selectedUid: selectedProfile.uid,
                });
                sessionData = retryFbRes.data;
              }
            }
          } else {
            sessionData = fbRes.data;
          }
        } catch (firebaseErr: any) {
          const fbMsg = String(firebaseErr?.message || "");
          const fbCode = String(firebaseErr?.code || "auth/unknown");
          console.warn(`[AUTH-DIAG] Firebase OTP verification failure [${fbCode}]:`, fbMsg);

          if (fbCode.includes("invalid-verification-code") || fbMsg.includes("invalid-verification-code")) {
            setError("Incorrect code. Please double-check the 6-digit SMS verification code and try again.");
          } else if (fbCode.includes("code-expired") || fbMsg.includes("code-expired")) {
            setError("Your verification code has expired. Please request a new code.");
          } else {
            setError("Verification failed. Please check the code and try again.");
          }
          setLoading(false);
          return;
        }
      }

      // 2. Native verification / Test mode fallback
      if (!sessionData) {
        const res = await authApi.verifyOtp(fullPhoneNumber, targetOtp);
        if ((res as any)?.requiresProfileSelection || (res.data as any)?.requiresProfileSelection) {
          const profiles = (res.data as any)?.profiles || (res as any)?.profiles || [];
          if (profiles.length > 0) {
            const selectedProfile =
              profiles.find((p: any) => p.uid === "USR-DEMO-CUSTOMER") ||
              profiles.find((p: any) => p.isPrimaryAccount) ||
              profiles[0];
            if (selectedProfile?.uid) {
              const retryRes = await authApi.verifyOtp(fullPhoneNumber, targetOtp, undefined, selectedProfile.uid);
              sessionData = retryRes.data;
            }
          }
        } else {
          sessionData = res.data;
        }
      }

      if (!sessionData || !sessionData.user) {
        throw new Error("Unable to establish authenticated session.");
      }

      // Session is created ONLY after successful verification
      setAuthSession(sessionData);
      authToken = sessionData.token;
      triggerHaptic("success");

      // Load user service addresses if available
      let hasSavedAddress = false;
      try {
        const addrRes = await userApi.getAddresses(authToken);
        if (addrRes?.data && addrRes.data.length > 0) {
          hasSavedAddress = true;
          useLocationStore.getState().setSavedAddresses(addrRes.data);
          const def = addrRes.data.find((a) => a.isDefault) ?? addrRes.data[0];
          if (def) {
            useLocationStore.getState().setSelectedAddress(def);
          }
        }
      } catch {
        // Address load failure should not block login
      }

      // If demo user and no address on remote server, auto-seed default Bangalore address:
      if (!hasSavedAddress && cleanDigits === "9999999999") {
        const demoAddr: import("@zoassist/shared").SavedAddress = {
          id: "addr_demo_default",
          label: "Home",
          flatOrHouse: "Flat 402, Sunshine Apts",
          societyOrBuilding: "Purvanchal Royal Enclave",
          locality: "Delta Heights",
          city: "Greater Noida",
          state: "Uttar Pradesh",
          pinCode: "201310",
          landmark: "Near Pari Chowk",
          latitude: 28.472,
          longitude: 77.514,
          isDefault: true,
          serviceInstructions: "Ring bell twice, pet-friendly home",
        };
        useLocationStore.getState().setSavedAddresses([demoAddr]);
        useLocationStore.getState().setSelectedAddress(demoAddr);
        hasSavedAddress = true;
      }

      if (!hasSavedAddress) {
        // First-time login: onboard user by adding primary service address
        router.replace("/location");
        return;
      }

      const safeReturnTo = getSafeReturnPath(params?.returnTo);
      if (safeReturnTo) {
        router.replace(safeReturnTo as any);
        return;
      }

      if (router.canGoBack()) {
        router.back();
      } else {
        router.replace("/(tabs)/home");
      }
    } catch (err) {
      setError(errorMessage(err, "Invalid code. Please check and re-enter the 6-digit code."));
      setOtp("");
      setTimeout(() => otpInputRef.current?.focus(), 200);
    } finally {
      setLoading(false);
    }
  }, [loading, otp, fullPhoneNumber, setAuthSession, router, cleanDigits]);

  // Auto-submit OTP when 6th digit is entered (Swiggy / Zomato UX)
  const handleOtpChange = (val: string) => {
    const clean = val.replace(/\D/g, "").slice(0, 6);
    setOtp(clean);
    setError(null);
    if (clean.length === 6 && !loading) {
      void handleVerifyOtp(clean);
    }
  };

  return (
    <SafeAreaView style={styles.container} edges={["bottom"]}>
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        keyboardVerticalOffset={Platform.OS === "ios" ? 10 : 0}
        style={{ flex: 1 }}
      >
        <ScrollView
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          bounces={false}
        >
          {step === "PHONE" ? (
            <>
              {/* ── Compact Lifestyle Hero Header ── */}
              <View style={styles.heroContainer}>
                <Image
                  source={require("../../assets/images/login-hero.jpg")}
                  style={styles.heroImage}
                  resizeMode="cover"
                />
                <View style={styles.heroOverlay} />

                {/* Back button over hero if applicable */}
                {router.canGoBack() && (
                  <TouchableOpacity
                    style={styles.floatingBackBtn}
                    onPress={() => router.back()}
                    hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                    accessibilityRole="button"
                    accessibilityLabel="Go back"
                  >
                    <Ionicons name="arrow-back" size={18} color={INK} />
                  </TouchableOpacity>
                )}
              </View>

              {/* ── Main Sheet Content ── */}
              <View style={styles.sheetContent}>
                {/* Official Vector Brand Logo */}
                <ZoAssistLogo size={34} variant="dark" showTagline={true} style={{ marginBottom: 16 }} />

                {/* Clear, Customer-Facing Copy */}
                <Text style={styles.heading}>Log in or sign up</Text>
                <Text style={styles.subheading}>
                  Enter your mobile number to receive a 6-digit OTP verification code
                </Text>

                {/* Phone Input Box with Focus & Error Styling */}
                <View
                  style={[
                    styles.phoneInputContainer,
                    isInputFocused && styles.phoneInputContainerFocused,
                    Boolean(error) && styles.phoneInputContainerError,
                  ]}
                >
                  {/* Country Code Pill with Indian Flag */}
                  <TouchableOpacity
                    style={styles.countryBtn}
                    onPress={() => setShowCountryModal(!showCountryModal)}
                    activeOpacity={0.8}
                    accessibilityRole="button"
                    accessibilityLabel={`Selected country ${selectedCountry.name} ${selectedCountry.code}`}
                  >
                    {selectedCountry.code === "+91" ? (
                      <IndianFlagBadge width={21} height={14} />
                    ) : (
                      <Text style={styles.countryFlag}>{selectedCountry.flag}</Text>
                    )}
                    <Text style={styles.countryCode}>{selectedCountry.code}</Text>
                    <Ionicons name="chevron-down" size={12} color={MUTED} />
                  </TouchableOpacity>

                  {/* Vertical Divider */}
                  <View style={styles.verticalDivider} />

                  {/* Phone Input */}
                  <TextInput
                    style={[
                      styles.phoneInput,
                      Platform.OS === "web" && ({ outlineStyle: "none", outline: "none" } as any),
                    ]}
                    placeholder="98765 43210"
                    placeholderTextColor="#94A3B8"
                    value={phone}
                    onChangeText={(val) => {
                      setPhone(val);
                      setError(null);
                    }}
                    onFocus={() => setIsInputFocused(true)}
                    onBlur={() => setIsInputFocused(false)}
                    keyboardType="phone-pad"
                    maxLength={10}
                    autoComplete="tel"
                    textContentType="telephoneNumber"
                    accessibilityLabel="Mobile phone number input"
                  />

                  {phone.length > 0 && (
                    <TouchableOpacity
                      onPress={() => {
                        setPhone("");
                        setError(null);
                      }}
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                      accessibilityRole="button"
                      accessibilityLabel="Clear phone number"
                    >
                      <Ionicons name="close-circle" size={18} color="#94A3B8" />
                    </TouchableOpacity>
                  )}
                </View>

                {/* Country Picker Dropdown */}
                {showCountryModal && (
                  <View style={styles.countryList}>
                    {SUPPORTED_COUNTRIES.map((c) => (
                      <TouchableOpacity
                        key={c.code}
                        style={styles.countryOption}
                        onPress={() => {
                          setSelectedCountry(c);
                          setShowCountryModal(false);
                        }}
                      >
                        <Text style={styles.countryOptionText}>
                          {c.flag} {c.name} ({c.code})
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                )}

                {/* Error Banner */}
                {error && (
                  <View style={styles.errorBox} accessibilityRole="alert">
                    <Ionicons name="alert-circle" size={16} color="#DC2626" />
                    <Text style={styles.errorText}>{error}</Text>
                  </View>
                )}

                {/* Primary Action Button (Continue) */}
                <TouchableOpacity
                  style={[
                    styles.continueBtn,
                    (!isValidPhone || loading) && styles.continueBtnDisabled,
                  ]}
                  onPress={handleRequestOtp}
                  disabled={loading || !isValidPhone}
                  activeOpacity={0.85}
                  accessibilityRole="button"
                  accessibilityLabel="Continue with OTP"
                >
                  {loading ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <View style={styles.continueBtnRow}>
                      <Text
                        style={[
                          styles.continueBtnText,
                          !isValidPhone && styles.continueBtnTextDisabled,
                        ]}
                      >
                        Continue
                      </Text>
                      <Ionicons
                        name="arrow-forward"
                        size={17}
                        color={isValidPhone ? "#FFFFFF" : "#94A3B8"}
                      />
                    </View>
                  )}
                </TouchableOpacity>

                {/* Quick Auto-Fill Demo Pill for Fast Testing */}
                <TouchableOpacity
                  style={styles.demoPill}
                  onPress={() => {
                    setPhone("9999999999");
                    setSelectedCountry(SUPPORTED_COUNTRIES[0]!);
                    setError(null);
                  }}
                  activeOpacity={0.7}
                  accessibilityRole="button"
                  accessibilityLabel="Auto-fill test demo phone number"
                >
                  <Ionicons name="sparkles" size={12} color={BRAND} />
                  <Text style={styles.demoPillText}>Auto-fill Demo Account (99999 99999)</Text>
                </TouchableOpacity>

                {/* ── Factual Service Highlights (Strictly Verified Platform Facts) ── */}
                <View style={styles.serviceHighlightsCard}>
                  <View style={styles.highlightItem}>
                    <View style={styles.highlightIcon}>
                      <Ionicons name="people" size={14} color={BRAND} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.highlightTitle}>Certified Specialists</Text>
                      <Text style={styles.highlightSub}>Daily cooking, deep cleaning & laundry</Text>
                    </View>
                  </View>

                  <View style={styles.highlightItem}>
                    <View style={styles.highlightIcon}>
                      <Ionicons name="calendar" size={14} color={BRAND} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.highlightTitle}>Flexible Scheduling</Text>
                      <Text style={styles.highlightSub}>Single visit or monthly subscription</Text>
                    </View>
                  </View>

                  <View style={styles.highlightItem}>
                    <View style={styles.highlightIcon}>
                      <Ionicons name="card" size={14} color={BRAND} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.highlightTitle}>Pay After Service</Text>
                      <Text style={styles.highlightSub}>Transparent hourly rates & no hidden fees</Text>
                    </View>
                  </View>
                </View>

                {/* Terms of Service & Privacy Policy */}
                <Text style={styles.termsText}>
                  By continuing, you agree to ZoAssist's{" "}
                  <Text style={styles.termsLink}>Terms of Service</Text> &{" "}
                  <Text style={styles.termsLink}>Privacy Policy</Text>
                </Text>
              </View>
            </>
          ) : (
            /* ── OTP Verification Screen ── */
            <View style={styles.otpContainer}>
              {/* Back to Phone Step */}
              <TouchableOpacity
                style={styles.editPhoneRow}
                onPress={() => {
                  setStep("PHONE");
                  setOtp("");
                  setError(null);
                }}
                activeOpacity={0.7}
                accessibilityRole="button"
                accessibilityLabel="Change phone number"
              >
                <Ionicons name="arrow-back" size={18} color={INK} />
                <Text style={styles.backToPhoneText}>Change phone number</Text>
              </TouchableOpacity>

              <View style={styles.otpHeaderWrap}>
                <View style={styles.otpIconCircle}>
                  <Ionicons name="shield-checkmark" size={24} color={BRAND} />
                </View>
                <Text style={styles.heading}>Enter verification code</Text>
                <View style={styles.otpSentRow}>
                  <Text style={styles.subheading}>
                    Sent via SMS to{" "}
                    <Text style={{ fontFamily: FONT_BOLD, color: INK }}>{fullPhoneNumber}</Text>
                  </Text>
                  <TouchableOpacity
                    onPress={() => {
                      setStep("PHONE");
                      setOtp("");
                      setError(null);
                    }}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <Text style={styles.editLink}>Edit</Text>
                  </TouchableOpacity>
                </View>
              </View>

              {devOtp ? (
                <TouchableOpacity
                  style={styles.devOtpBanner}
                  onPress={() => {
                    triggerHaptic("medium");
                    setOtp(devOtp);
                    void handleVerifyOtp(devOtp);
                  }}
                  activeOpacity={0.8}
                >
                  <Ionicons name="key" size={14} color={BRAND} />
                  <Text style={styles.devOtpBannerText}>
                    Code: <Text style={{ fontFamily: FONT_BOLD, color: BRAND }}>{devOtp}</Text> (Tap to auto-fill)
                  </Text>
                </TouchableOpacity>
              ) : null}

              {/* 6-Box Minimalist OTP Input */}
              <View style={styles.otpBoxesContainer}>
                <TextInput
                  ref={otpInputRef}
                  style={[
                    styles.hiddenOtpInput,
                    Platform.OS === "web" && ({ outlineStyle: "none", outline: "none" } as any),
                  ]}
                  value={otp}
                  onChangeText={handleOtpChange}
                  keyboardType="number-pad"
                  maxLength={6}
                  autoComplete="one-time-code"
                  textContentType="oneTimeCode"
                  autoFocus
                  accessibilityLabel="6-digit verification code"
                />
                <View style={styles.otpBoxesRow}>
                  {[0, 1, 2, 3, 4, 5].map((index) => {
                    const digit = otp[index] ?? "";
                    const isCurrent = otp.length === index;
                    return (
                      <TouchableOpacity
                        key={index}
                        style={[
                          styles.otpBox,
                          isCurrent && styles.otpBoxActive,
                          Boolean(digit) && styles.otpBoxFilled,
                          Boolean(error) && styles.otpBoxError,
                        ]}
                        onPress={() => otpInputRef.current?.focus()}
                        activeOpacity={0.9}
                      >
                        <Text style={styles.otpBoxDigit}>{digit || ""}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>

              {error && (
                <View style={styles.errorBox} accessibilityRole="alert">
                  <Ionicons name="alert-circle" size={16} color="#DC2626" />
                  <Text style={styles.errorText}>{error}</Text>
                </View>
              )}

              {/* Verify & Continue Button */}
              <TouchableOpacity
                style={[
                  styles.continueBtn,
                  (loading || otp.trim().length !== 6) && styles.continueBtnDisabled,
                ]}
                onPress={() => void handleVerifyOtp()}
                disabled={loading || otp.trim().length !== 6}
                activeOpacity={0.85}
                accessibilityRole="button"
                accessibilityLabel="Verify code and continue"
              >
                {loading ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <View style={styles.continueBtnRow}>
                    <Text
                      style={[
                        styles.continueBtnText,
                        otp.trim().length !== 6 && styles.continueBtnTextDisabled,
                      ]}
                    >
                      Verify & Continue
                    </Text>
                    <Ionicons
                      name="arrow-forward"
                      size={17}
                      color={otp.trim().length === 6 ? "#FFFFFF" : "#94A3B8"}
                    />
                  </View>
                )}
              </TouchableOpacity>

              {/* Resend Cooldown Countdown */}
              <View style={styles.resendRow}>
                {cooldown > 0 ? (
                  <Text style={styles.cooldownText}>
                    Resend code in{" "}
                    <Text style={{ fontFamily: FONT_BOLD, color: INK }}>{cooldown}s</Text>
                  </Text>
                ) : (
                  <TouchableOpacity
                    onPress={handleRequestOtp}
                    disabled={loading}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    accessibilityRole="button"
                    accessibilityLabel="Resend OTP via SMS"
                  >
                    <Text style={styles.resendBtnText}>Resend OTP via SMS</Text>
                  </TouchableOpacity>
                )}
              </View>
            </View>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: CARD,
  },
  scroll: {
    flexGrow: 1,
    backgroundColor: CARD,
  },

  // ── Compact Lifestyle Hero Header ──
  heroContainer: {
    width: "100%",
    height: Math.min(SCREEN_WIDTH * 0.44, 170),
    position: "relative",
    backgroundColor: BRAND_DARK,
    overflow: "hidden",
  },
  heroImage: {
    width: "100%",
    height: "100%",
  },
  heroOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(8, 62, 59, 0.22)",
  },
  floatingBackBtn: {
    position: "absolute",
    top: Platform.OS === "android" ? 36 : 14,
    left: 14,
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "rgba(255, 255, 255, 0.95)",
    alignItems: "center",
    justifyContent: "center",
    elevation: 3,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.15,
    shadowRadius: 3,
  },

  // ── Content Sheet ──
  sheetContent: {
    flex: 1,
    backgroundColor: CARD,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    marginTop: -20,
    paddingHorizontal: 22,
    paddingTop: 22,
    paddingBottom: 48,
    minHeight: 520,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: -3 },
    shadowOpacity: 0.08,
    shadowRadius: 8,
    elevation: 4,
  },

  // Brand Lockup
  brandHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 12,
  },
  brandIconCircle: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: BRAND,
    alignItems: "center",
    justifyContent: "center",
  },
  brandName: {
    fontSize: 15,
    fontFamily: FONT_BOLD,
    color: BRAND,
    letterSpacing: -0.3,
  },
  brandTagline: {
    fontSize: 10.5,
    fontFamily: FONT_REGULAR,
    color: MUTED,
    marginTop: -1,
  },

  heading: {
    fontSize: 21,
    fontFamily: FONT_EXTRABOLD,
    color: INK,
    letterSpacing: -0.4,
  },
  subheading: {
    fontSize: 12.5,
    fontFamily: FONT_REGULAR,
    color: MUTED,
    marginTop: 4,
    lineHeight: 18,
  },

  // Phone Input
  phoneInputContainer: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: SURFACE,
    borderWidth: 1.5,
    borderColor: LINE,
    borderRadius: 12,
    marginTop: 18,
    height: 52,
    paddingHorizontal: 12,
  },
  phoneInputContainerFocused: {
    borderColor: BRAND,
    backgroundColor: CARD,
  },
  phoneInputContainerError: {
    borderColor: "#DC2626",
    backgroundColor: "#FEF2F2",
  },
  countryBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingRight: 6,
    minHeight: 44,
  },
  countryFlag: {
    fontSize: 17,
  },
  countryCode: {
    fontSize: 14.5,
    fontFamily: FONT_BOLD,
    color: INK,
  },
  verticalDivider: {
    width: 1,
    height: 22,
    backgroundColor: "#CBD5E1",
    marginHorizontal: 8,
  },
  phoneInput: {
    flex: 1,
    height: 52,
    fontSize: 15.5,
    fontFamily: FONT_SEMIBOLD,
    color: INK,
    letterSpacing: 0.5,
  },

  countryList: {
    backgroundColor: CARD,
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 12,
    marginTop: 6,
    overflow: "hidden",
    elevation: 3,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 6,
  },
  countryOption: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#F1F5F9",
  },
  countryOptionText: {
    fontSize: 13.5,
    fontFamily: FONT_MEDIUM,
    color: INK,
  },

  errorBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#FEF2F2",
    padding: 10,
    borderRadius: 8,
    marginTop: 10,
  },
  errorText: {
    flex: 1,
    fontSize: 12,
    fontFamily: FONT_MEDIUM,
    color: "#DC2626",
    lineHeight: 16,
  },

  // Primary Continue CTA (min 48px height)
  continueBtn: {
    backgroundColor: BRAND,
    height: 50,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 16,
    shadowColor: BRAND,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 5,
    elevation: 2,
  },
  continueBtnDisabled: {
    backgroundColor: "#E2E8F0",
    shadowOpacity: 0,
    elevation: 0,
  },
  continueBtnRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  continueBtnText: {
    fontSize: 15,
    fontFamily: FONT_BOLD,
    color: "#FFFFFF",
    letterSpacing: 0.2,
  },
  continueBtnTextDisabled: {
    color: "#94A3B8",
  },

  // Demo auto-fill helper pill
  demoPill: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    alignSelf: "center",
    marginTop: 12,
    paddingVertical: 7,
    paddingHorizontal: 14,
    borderRadius: 20,
    backgroundColor: BRAND_LIGHT,
    borderWidth: 1,
    borderColor: "rgba(10, 80, 77, 0.15)",
  },
  demoPillText: {
    fontSize: 12,
    fontFamily: FONT_SEMIBOLD,
    color: BRAND,
  },

  // Factual Service Highlights Strip
  serviceHighlightsCard: {
    marginTop: 20,
    paddingTop: 16,
    borderTopWidth: 1,
    borderTopColor: LINE,
    gap: 10,
  },
  highlightItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  highlightIcon: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: BRAND_LIGHT,
    alignItems: "center",
    justifyContent: "center",
  },
  highlightTitle: {
    fontSize: 12,
    fontFamily: FONT_BOLD,
    color: INK,
  },
  highlightSub: {
    fontSize: 11,
    fontFamily: FONT_REGULAR,
    color: MUTED,
    marginTop: 1,
  },

  termsText: {
    fontSize: 11,
    fontFamily: FONT_REGULAR,
    color: MUTED,
    textAlign: "center",
    marginTop: 18,
    lineHeight: 16,
  },
  termsLink: {
    color: INK,
    fontFamily: FONT_SEMIBOLD,
  },

  // ── OTP Screen ──
  otpContainer: {
    flex: 1,
    paddingHorizontal: 22,
    paddingTop: Platform.OS === "android" ? 40 : 20,
    paddingBottom: 48,
    backgroundColor: CARD,
  },
  editPhoneRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginBottom: 16,
    minHeight: 44,
  },
  backToPhoneText: {
    fontSize: 13.5,
    fontFamily: FONT_SEMIBOLD,
    color: INK,
  },
  otpHeaderWrap: {
    marginBottom: 20,
  },
  otpIconCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: BRAND_LIGHT,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 12,
  },
  otpSentRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 4,
  },
  editLink: {
    fontSize: 13,
    fontFamily: FONT_BOLD,
    color: BRAND,
  },
  otpBoxesContainer: {
    position: "relative",
    marginVertical: 12,
  },
  hiddenOtpInput: {
    position: "absolute",
    width: "100%",
    height: "100%",
    opacity: 0,
    zIndex: 10,
  },
  otpBoxesRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 8,
  },
  otpBox: {
    flex: 1,
    height: 50,
    borderRadius: 10,
    backgroundColor: SURFACE,
    borderWidth: 1.5,
    borderColor: LINE,
    alignItems: "center",
    justifyContent: "center",
  },
  otpBoxActive: {
    borderColor: BRAND,
    backgroundColor: CARD,
    shadowColor: BRAND,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.15,
    shadowRadius: 3,
    elevation: 2,
  },
  otpBoxFilled: {
    borderColor: BRAND,
    backgroundColor: CARD,
  },
  otpBoxError: {
    borderColor: "#DC2626",
    backgroundColor: "#FEF2F2",
  },
  otpBoxDigit: {
    fontSize: 20,
    fontFamily: FONT_BOLD,
    color: INK,
  },
  resendRow: {
    alignItems: "center",
    marginTop: 18,
    minHeight: 44,
    justifyContent: "center",
  },
  cooldownText: {
    fontSize: 12.5,
    fontFamily: FONT_REGULAR,
    color: MUTED,
  },
  resendBtnText: {
    fontSize: 13,
    fontFamily: FONT_BOLD,
    color: BRAND,
  },
  devOtpBanner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: "#F0FDF4",
    borderWidth: 1,
    borderColor: "#86EFAC",
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 10,
    marginBottom: 16,
  },
  devOtpBannerText: {
    fontSize: 12.5,
    fontFamily: FONT_MEDIUM,
    color: "#166534",
  },
});
