import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { partnerApi, ApiError } from "@/lib/api";
import { usePartnerStore } from "@/store";
import { useRedirectWhen } from "@/lib/partner-redirect";
import { describeBankAccount, normalizePartnerProfile } from "@/lib/partner-profile";
import {
  normalizeIfsc,
  submitBankAccount,
  validateBankForm,
  type BankForm,
  type BankFormErrors,
  type SubmittedBankAccount,
} from "@/lib/partner-kyc";
import { BRAND, INK, LINE, MUTED, SURFACE, triggerHaptic } from "@/ui/tokens";

const EMPTY_FORM: BankForm = {
  accountHolderName: "",
  accountNumber: "",
  confirmAccountNumber: "",
  ifscCode: "",
  bankName: "",
  branchName: "",
};

const FIELDS: Array<{
  key: keyof BankForm;
  label: string;
  placeholder: string;
  keyboardType?: "number-pad" | "default";
  autoCapitalize?: "characters" | "words" | "none";
  secure?: boolean;
  optional?: boolean;
}> = [
  { key: "accountHolderName", label: "Account holder name", placeholder: "As printed on your passbook", autoCapitalize: "words" },
  { key: "accountNumber", label: "Account number", placeholder: "9 to 18 digits", keyboardType: "number-pad", autoCapitalize: "none" },
  { key: "confirmAccountNumber", label: "Confirm account number", placeholder: "Re-enter account number", keyboardType: "number-pad", autoCapitalize: "none", secure: true },
  { key: "ifscCode", label: "IFSC code", placeholder: "e.g. ABCD0123456", autoCapitalize: "characters" },
  { key: "bankName", label: "Bank name", placeholder: "Your bank", autoCapitalize: "words" },
  { key: "branchName", label: "Branch (optional)", placeholder: "Branch name", autoCapitalize: "words", optional: true },
];

export default function PartnerBankAccountScreen() {
  const router = useRouter();
  const { partnerToken } = usePartnerStore();
  useRedirectWhen(!partnerToken, "/partner/login");

  const [currentBank, setCurrentBank] = useState<any>(undefined); // undefined = loading
  const [loadError, setLoadError] = useState<string | null>(null);
  const [form, setForm] = useState<BankForm>(EMPTY_FORM);
  const [errors, setErrors] = useState<BankFormErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState<SubmittedBankAccount | null>(null);
  const inFlightRef = useRef(false);

  const loadCurrent = useCallback(async () => {
    if (!partnerToken) return;
    try {
      setLoadError(null);
      const res = await partnerApi.getProfile();
      setCurrentBank(normalizePartnerProfile(res?.data)?.kyc?.bankAccount ?? null);
    } catch {
      setCurrentBank(null);
      setLoadError("Couldn't load your current bank status. You can still submit details.");
    }
  }, [partnerToken]);

  useEffect(() => {
    void loadCurrent();
  }, [loadCurrent]);

  const current = describeBankAccount(currentBank);
  const replacingVerified = current.tone === "verified";

  const setField = (key: keyof BankForm, value: string) => {
    setForm((f) => ({ ...f, [key]: key === "ifscCode" ? value.toUpperCase() : value }));
    if (errors[key]) setErrors((e) => ({ ...e, [key]: undefined }));
  };

  const handleSubmit = async () => {
    if (inFlightRef.current) return;
    const found = validateBankForm(form);
    setErrors(found);
    setSubmitError(null);
    if (Object.keys(found).length > 0) {
      triggerHaptic("medium");
      return;
    }
    inFlightRef.current = true;
    setSubmitting(true);
    try {
      const result = await submitBankAccount(form);
      setSubmitted(result);
      setForm(EMPTY_FORM); // do not keep the full account number on screen
      triggerHaptic("success");
    } catch (err: any) {
      if (err instanceof ApiError && err.status === 401) {
        router.replace("/partner/login" as any);
        return;
      }
      setSubmitError(err?.message || "Couldn't submit bank details. Check your connection and try again.");
    } finally {
      setSubmitting(false);
      inFlightRef.current = false;
    }
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
          <View style={styles.headerRow}>
            <TouchableOpacity
              style={styles.backBtn}
              onPress={() => router.replace("/partner/profile" as any)}
              accessibilityRole="button"
              accessibilityLabel="Back to profile"
            >
              <Ionicons name="arrow-back" size={20} color={INK} />
            </TouchableOpacity>
            <Text style={styles.title} accessibilityRole="header">
              Payout Bank Account
            </Text>
          </View>

          {/* Current status, straight from the server */}
          <View style={styles.statusCard} testID="bank-current-status">
            {currentBank === undefined ? (
              <ActivityIndicator color={BRAND} accessibilityLabel="Loading bank status" />
            ) : (
              <>
                <Text style={styles.statusLabel}>Current status</Text>
                <Text style={styles.statusValue}>{submitted ? "Pending verification" : current.statusLabel}</Text>
                {!submitted && current.hasAccount ? (
                  <Text style={styles.statusSub}>{current.rows[0]?.value}</Text>
                ) : null}
                <Text style={styles.statusSub}>{submitted ? "Payouts start once this account is verified." : current.payoutNote}</Text>
              </>
            )}
            {loadError ? <Text style={styles.fieldError}>{loadError}</Text> : null}
          </View>

          {submitted ? (
            <View style={styles.successCard} accessibilityRole="alert" testID="bank-submitted">
              <Ionicons name="time-outline" size={22} color="#92400E" />
              <View style={{ flex: 1 }}>
                <Text style={styles.successTitle}>Submitted for verification</Text>
                <Text style={styles.successText}>
                  {submitted.bankName} · {submitted.maskedAccountNumber} · {submitted.ifscCode}
                </Text>
                <Text style={styles.successText}>
                  Status: pending. ZoAssist operations will verify this account; payouts start only after verification.
                </Text>
              </View>
            </View>
          ) : (
            <>
              {replacingVerified ? (
                <Text style={styles.warning} testID="bank-replace-warning">
                  Your current account is verified. Submitting new details replaces it, and payouts pause until the new account is verified.
                </Text>
              ) : null}

              {FIELDS.map((f) => (
                <View key={f.key} style={styles.field}>
                  <Text style={styles.fieldLabel} nativeID={`label-${f.key}`}>
                    {f.label}
                  </Text>
                  <TextInput
                    testID={`bank-${f.key}`}
                    style={[styles.input, errors[f.key] && styles.inputError]}
                    value={form[f.key]}
                    onChangeText={(v) => setField(f.key, v)}
                    placeholder={f.placeholder}
                    placeholderTextColor="#94A3B8"
                    keyboardType={f.keyboardType ?? "default"}
                    autoCapitalize={f.autoCapitalize ?? "none"}
                    autoCorrect={false}
                    secureTextEntry={Boolean(f.secure)}
                    maxLength={f.key === "ifscCode" ? 11 : f.key.includes("account") && f.key !== "accountHolderName" ? 18 : 80}
                    accessibilityLabel={f.label}
                    accessibilityLabelledBy={`label-${f.key}`}
                    editable={!submitting}
                    onBlur={f.key === "ifscCode" ? () => setField("ifscCode", normalizeIfsc(form.ifscCode)) : undefined}
                  />
                  {errors[f.key] ? (
                    <Text style={styles.fieldError} accessibilityRole="alert" testID={`bank-error-${f.key}`}>
                      {errors[f.key]}
                    </Text>
                  ) : null}
                </View>
              ))}

              {submitError ? (
                <Text style={styles.fieldError} accessibilityRole="alert" testID="bank-submit-error">
                  {submitError}
                </Text>
              ) : null}

              <TouchableOpacity
                testID="bank-submit"
                style={[styles.submitBtn, submitting && { opacity: 0.6 }]}
                onPress={handleSubmit}
                disabled={submitting}
                accessibilityRole="button"
                accessibilityState={{ disabled: submitting, busy: submitting }}
              >
                {submitting ? (
                  <ActivityIndicator color="#FFFFFF" />
                ) : (
                  <Text style={styles.submitText}>Submit for verification</Text>
                )}
              </TouchableOpacity>
              <Text style={styles.footnote}>
                Your full account number is sent securely to ZoAssist and is not stored on this phone.
              </Text>
            </>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: SURFACE },
  scrollContent: { padding: 16, paddingBottom: 40, gap: 12 },
  headerRow: { flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 4 },
  backBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: LINE,
  },
  title: { fontSize: 20, fontFamily: "Inter_700Bold", color: INK },
  statusCard: { backgroundColor: "#FFFFFF", borderRadius: 14, borderWidth: 1, borderColor: LINE, padding: 14, gap: 4 },
  statusLabel: { fontSize: 11, fontFamily: "Inter_700Bold", color: MUTED, letterSpacing: 0.6 },
  statusValue: { fontSize: 16, fontFamily: "Inter_700Bold", color: INK },
  statusSub: { fontSize: 13, fontFamily: "Inter_400Regular", color: MUTED, lineHeight: 18 },
  warning: {
    fontSize: 13,
    fontFamily: "Inter_500Medium",
    color: "#92400E",
    backgroundColor: "#FFFBEB",
    borderRadius: 10,
    padding: 12,
    lineHeight: 18,
  },
  field: { gap: 6 },
  fieldLabel: { fontSize: 13, fontFamily: "Inter_600SemiBold", color: INK },
  input: {
    minHeight: 48,
    backgroundColor: "#FFFFFF",
    borderWidth: 1.5,
    borderColor: LINE,
    borderRadius: 10,
    paddingHorizontal: 12,
    fontSize: 15,
    fontFamily: "Inter_500Medium",
    color: INK,
  },
  inputError: { borderColor: "#DC2626" },
  fieldError: { fontSize: 12, fontFamily: "Inter_500Medium", color: "#DC2626" },
  submitBtn: {
    minHeight: 50,
    borderRadius: 12,
    backgroundColor: BRAND,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 6,
  },
  submitText: { color: "#FFFFFF", fontSize: 15, fontFamily: "Inter_700Bold" },
  footnote: { fontSize: 12, fontFamily: "Inter_400Regular", color: MUTED, textAlign: "center", lineHeight: 17 },
  successCard: {
    flexDirection: "row",
    gap: 10,
    backgroundColor: "#FFFBEB",
    borderWidth: 1,
    borderColor: "#FDE68A",
    borderRadius: 14,
    padding: 14,
  },
  successTitle: { fontSize: 15, fontFamily: "Inter_700Bold", color: "#92400E" },
  successText: { fontSize: 13, fontFamily: "Inter_400Regular", color: "#92400E", lineHeight: 18, marginTop: 2 },
});
