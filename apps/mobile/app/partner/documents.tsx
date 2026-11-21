import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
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
import { normalizePartnerProfile } from "@/lib/partner-profile";
import {
  finalizeKycSubmission,
  submitKycDocument,
  validateDocumentForm,
  type KycDocumentForm,
  type KycDocumentType,
  type KycDocumentErrors,
  type SubmittedKycDocument,
} from "@/lib/partner-kyc";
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

const DOC_TYPES: Array<{
  type: KycDocumentType;
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  placeholder: string;
  helper: string;
}> = [
  {
    type: "AADHAAR",
    label: "Aadhaar Card",
    icon: "finger-print-outline",
    placeholder: "12-digit Aadhaar number",
    helper: "Government of India 12-digit unique identity number.",
  },
  {
    type: "PAN",
    label: "PAN Card",
    icon: "card-outline",
    placeholder: "e.g. ABCDE1234F",
    helper: "Income Tax Department 10-character alphanumeric PAN.",
  },
  {
    type: "DRIVING_LICENSE",
    label: "Driving License",
    icon: "car-outline",
    placeholder: "e.g. DL-0420110012345",
    helper: "State Transport Authority issued driving license number.",
  },
  {
    type: "POLICE_VERIFICATION",
    label: "Police Clearance",
    icon: "shield-checkmark-outline",
    placeholder: "Clearance certificate ref number",
    helper: "Local police verification certificate or acknowledgement reference.",
  },
];

export default function PartnerDocumentsScreen() {
  const router = useRouter();
  const { partnerToken } = usePartnerStore();
  useRedirectWhen(!partnerToken, "/partner/login");

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [profile, setProfile] = useState<any>(null);
  const [documents, setDocuments] = useState<SubmittedKycDocument[]>([]);
  const [selectedType, setSelectedType] = useState<KycDocumentType>("AADHAAR");
  const [docNumber, setDocNumber] = useState("");
  const [docUrl, setDocUrl] = useState("");
  const [errors, setErrors] = useState<KycDocumentErrors>({});
  const [submittingDoc, setSubmittingDoc] = useState(false);
  const [docError, setDocError] = useState<string | null>(null);
  const [docSuccess, setDocSuccess] = useState<string | null>(null);

  // Application finalization state
  const [finalizing, setFinalizing] = useState(false);
  const [finalizeError, setFinalizeError] = useState<string | null>(null);
  const [missingReqs, setMissingReqs] = useState<string[]>([]);
  const [finalizeSuccess, setFinalizeSuccess] = useState<string | null>(null);

  const inFlightRef = useRef(false);

  const loadProfile = useCallback(async () => {
    if (!partnerToken) return;
    try {
      setDocError(null);
      const res = await partnerApi.getProfile();
      if (res?.data) {
        const norm = normalizePartnerProfile(res.data);
        setProfile(norm);
        setDocuments(norm.kyc?.documents || []);
      }
    } catch (err: any) {
      if (err instanceof ApiError && err.status === 401) {
        router.replace("/partner/login" as any);
        return;
      }
      setDocError("Failed to load KYC verification status. Pull down to retry.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [partnerToken, router]);

  useEffect(() => {
    void loadProfile();
  }, [loadProfile]);

  const handleRefresh = () => {
    setRefreshing(true);
    triggerHaptic("light");
    void loadProfile();
  };

  const currentDocMeta = DOC_TYPES.find((d) => d.type === selectedType)!;

  const handleDocumentSubmit = async () => {
    if (inFlightRef.current || submittingDoc) return;
    setDocError(null);
    setDocSuccess(null);

    const trimmedUrl = docUrl.trim();
    const form: KycDocumentForm = {
      documentType: selectedType,
      documentNumber: docNumber,
      ...(trimmedUrl ? { documentUrl: trimmedUrl } : {}),
    };

    const validationErrors = validateDocumentForm(form);
    setErrors(validationErrors);
    if (Object.keys(validationErrors).length > 0) {
      triggerHaptic("medium");
      return;
    }

    inFlightRef.current = true;
    setSubmittingDoc(true);
    triggerHaptic("medium");

    try {
      const updatedDocs = await submitKycDocument(form);
      setDocuments(updatedDocs);
      setDocNumber("");
      setDocUrl("");
      setErrors({});
      setDocSuccess(`${currentDocMeta.label} submitted successfully for verification.`);
      triggerHaptic("success");
      void loadProfile();
    } catch (err: any) {
      if (err instanceof ApiError && err.status === 401) {
        router.replace("/partner/login" as any);
        return;
      }
      setDocError(err?.message || "Failed to submit document. Please check details and retry.");
    } finally {
      setSubmittingDoc(false);
      inFlightRef.current = false;
    }
  };

  const handleFinalizeApplication = async () => {
    if (inFlightRef.current || finalizing) return;
    setFinalizeError(null);
    setMissingReqs([]);
    setFinalizeSuccess(null);

    inFlightRef.current = true;
    setFinalizing(true);
    triggerHaptic("medium");

    try {
      const result = await finalizeKycSubmission();
      setFinalizeSuccess(result.message || "KYC application submitted successfully for review.");
      triggerHaptic("success");
      void loadProfile();
    } catch (err: any) {
      if (err instanceof ApiError) {
        if (err.status === 401) {
          router.replace("/partner/login" as any);
          return;
        }
        setFinalizeError(err.message || "Cannot submit KYC application.");
        const missing = Array.isArray(err.data?.missing)
          ? (err.data.missing as string[])
          : [];
        if (missing.length > 0) {
          setMissingReqs(missing);
        }
      } else {
        setFinalizeError("Failed to submit application. Check your connection.");
      }
    } finally {
      setFinalizing(false);
      inFlightRef.current = false;
    }
  };

  const verificationStatus = profile?.verificationStatus || "DRAFT";
  const isApproved = verificationStatus === "APPROVED";
  const isUnderReview = verificationStatus === "UNDER_REVIEW" || verificationStatus === "SUBMITTED";

  return (
    <SafeAreaView style={styles.safeArea}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
        >
          {/* Header Bar */}
          <View style={styles.header}>
            <TouchableOpacity
              style={styles.backBtn}
              onPress={() => router.replace("/partner/profile" as any)}
              accessibilityRole="button"
              accessibilityLabel="Back to Profile"
            >
              <Ionicons name="arrow-back" size={20} color={INK} />
            </TouchableOpacity>
            <Text style={styles.headerTitle} accessibilityRole="header">
              Verification Documents
            </Text>
            <View style={{ width: 38 }} />
          </View>

          {/* Verification Status Banner */}
          <View
            style={[
              styles.statusBanner,
              isApproved
                ? styles.statusBannerApproved
                : isUnderReview
                ? styles.statusBannerReview
                : styles.statusBannerDraft,
            ]}
            testID="kyc-status-banner"
          >
            <Ionicons
              name={
                isApproved
                  ? "shield-checkmark"
                  : isUnderReview
                  ? "time"
                  : "alert-circle"
              }
              size={22}
              color={
                isApproved ? "#059669" : isUnderReview ? "#D97706" : "#DC2626"
              }
            />
            <View style={{ flex: 1 }}>
              <Text
                style={[
                  styles.statusBannerTitle,
                  {
                    color: isApproved
                      ? "#065F46"
                      : isUnderReview
                      ? "#92400E"
                      : "#991B1B",
                  },
                ]}
              >
                {isApproved
                  ? "Identity Verified & Active for Duty"
                  : isUnderReview
                  ? "KYC Dossier Under Review"
                  : "KYC Incomplete — Submission Required"}
              </Text>
              <Text style={styles.statusBannerSub}>
                {isApproved
                  ? "All required identity documents have been approved by operations. You are authorized to receive dispatch offers."
                  : isUnderReview
                  ? "Your submitted documents are being evaluated by ZoAssist operations. Verification typically takes under 24 hours."
                  : "Submit government-issued photo ID (Aadhaar or PAN) and bank details to unlock on-duty dispatch shifts."}
              </Text>
            </View>
          </View>

          {/* Submitted Documents Summary List */}
          <Text style={styles.sectionHeader}>SUBMITTED DOCUMENTS</Text>
          {loading ? (
            <View style={styles.loaderWrap}>
              <ActivityIndicator color={BRAND} size="small" />
              <Text style={styles.loaderText}>Loading document records...</Text>
            </View>
          ) : documents.length === 0 ? (
            <View style={styles.emptyCard} testID="no-documents-notice">
              <Ionicons name="document-text-outline" size={36} color={MUTED} />
              <Text style={styles.emptyTitle}>No documents submitted yet</Text>
              <Text style={styles.emptySub}>
                Select a document type below to submit your identity proofs.
              </Text>
            </View>
          ) : (
            <View style={styles.card}>
              {documents.map((doc, idx) => {
                const meta = DOC_TYPES.find((d) => d.type === doc.documentType);
                const isVerified = doc.verificationStatus === "VERIFIED";
                const isRejected = doc.verificationStatus === "REJECTED";
                return (
                  <View key={doc.documentType}>
                    {idx > 0 && <View style={styles.divider} />}
                    <View style={styles.docRow}>
                      <View style={styles.docIconWrap}>
                        <Ionicons
                          name={meta?.icon || "document-outline"}
                          size={20}
                          color={BRAND}
                        />
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.docLabel}>
                          {meta?.label || doc.documentType}
                        </Text>
                        <Text style={styles.docNumber}>
                          {doc.documentNumber}
                        </Text>
                        {isRejected && doc.rejectionReason && (
                          <Text style={styles.rejectionText}>
                            Reason: {doc.rejectionReason}
                          </Text>
                        )}
                      </View>
                      <View
                        style={[
                          styles.badge,
                          isVerified
                            ? styles.badgeVerified
                            : isRejected
                            ? styles.badgeRejected
                            : styles.badgePending,
                        ]}
                      >
                        <Text
                          style={[
                            styles.badgeText,
                            isVerified
                              ? styles.badgeVerifiedText
                              : isRejected
                              ? styles.badgeRejectedText
                              : styles.badgePendingText,
                          ]}
                        >
                          {isVerified
                            ? "VERIFIED"
                            : isRejected
                            ? "REJECTED"
                            : "PENDING"}
                        </Text>
                      </View>
                    </View>
                  </View>
                );
              })}
            </View>
          )}

          {/* New Document Submission Section */}
          <Text style={styles.sectionHeader}>UPLOAD NEW DOCUMENT</Text>
          <View style={styles.card}>
            {/* Document Type Selector Tabs */}
            <Text style={styles.fieldLabel}>Document Type</Text>
            <View style={styles.typeSelectorRow}>
              {DOC_TYPES.map((dt) => {
                const isSelected = dt.type === selectedType;
                return (
                  <TouchableOpacity
                    key={dt.type}
                    testID={`doc-tab-${dt.type}`}
                    style={[
                      styles.typePill,
                      isSelected && styles.typePillActive,
                    ]}
                    onPress={() => {
                      triggerHaptic("light");
                      setSelectedType(dt.type);
                      setErrors({});
                      setDocError(null);
                    }}
                  >
                    <Ionicons
                      name={dt.icon}
                      size={14}
                      color={isSelected ? "#FFFFFF" : INK}
                    />
                    <Text
                      style={[
                        styles.typePillText,
                        isSelected && styles.typePillTextActive,
                      ]}
                    >
                      {dt.label.replace(" Card", "")}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <Text style={styles.helperText}>{currentDocMeta.helper}</Text>

            {/* Document Number Input */}
            <Text style={styles.fieldLabel}>
              {currentDocMeta.label} Number *
            </Text>
            <TextInput
              testID="input-doc-number"
              style={[styles.input, errors.documentNumber && styles.inputError]}
              placeholder={currentDocMeta.placeholder}
              placeholderTextColor={MUTED}
              value={docNumber}
              onChangeText={(t) => {
                setDocNumber(selectedType === "PAN" ? t.toUpperCase() : t);
                if (errors.documentNumber) setErrors({});
              }}
              autoCapitalize={selectedType === "PAN" ? "characters" : "none"}
              autoCorrect={false}
              maxLength={selectedType === "PAN" ? 10 : selectedType === "AADHAAR" ? 12 : 30}
              keyboardType={selectedType === "AADHAAR" ? "number-pad" : "default"}
              editable={!submittingDoc}
            />
            {errors.documentNumber && (
              <Text style={styles.fieldError}>{errors.documentNumber}</Text>
            )}

            {/* Document Scan / Photo URL (Optional) */}
            <Text style={styles.fieldLabel}>
              Document Photo URL (Optional)
            </Text>
            <TextInput
              testID="input-doc-url"
              style={styles.input}
              placeholder="https://example.com/scan.jpg"
              placeholderTextColor={MUTED}
              value={docUrl}
              onChangeText={setDocUrl}
              autoCapitalize="none"
              autoCorrect={false}
              editable={!submittingDoc}
            />

            {docError && (
              <View style={styles.errorBox} testID="doc-submit-error">
                <Ionicons name="alert-circle" size={16} color="#DC2626" />
                <Text style={styles.errorText}>{docError}</Text>
              </View>
            )}

            {docSuccess && (
              <View style={styles.successBox} testID="doc-submit-success">
                <Ionicons name="checkmark-circle" size={16} color="#059669" />
                <Text style={styles.successText}>{docSuccess}</Text>
              </View>
            )}

            {/* Submit Document Button */}
            <TouchableOpacity
              testID="btn-submit-document"
              style={[
                styles.primaryBtn,
                (submittingDoc || !docNumber.trim()) && styles.disabledBtn,
              ]}
              onPress={handleDocumentSubmit}
              disabled={submittingDoc || !docNumber.trim()}
              activeOpacity={0.8}
            >
              {submittingDoc ? (
                <ActivityIndicator color="#FFFFFF" size="small" />
              ) : (
                <>
                  <Ionicons name="cloud-upload-outline" size={18} color="#FFFFFF" />
                  <Text style={styles.primaryBtnText}>
                    Submit {currentDocMeta.label}
                  </Text>
                </>
              )}
            </TouchableOpacity>
          </View>

          {/* Finalize KYC Application Button */}
          {!isApproved && (
            <View style={styles.finalizeSection}>
              <Text style={styles.sectionHeader}>FINALIZE APPLICATION</Text>
              <View style={styles.card}>
                <Text style={styles.finalizePrompt}>
                  Once you have submitted your identity documents and bank account, submit your full profile to ZoAssist operations for activation.
                </Text>

                {finalizeError && (
                  <View style={styles.errorBox} testID="finalize-error">
                    <Ionicons name="alert-circle" size={16} color="#DC2626" />
                    <View style={{ flex: 1 }}>
                      <Text style={styles.errorText}>{finalizeError}</Text>
                      {missingReqs.map((req, i) => (
                        <Text key={i} style={styles.missingBullet}>
                          • {req}
                        </Text>
                      ))}
                    </View>
                  </View>
                )}

                {finalizeSuccess && (
                  <View style={styles.successBox} testID="finalize-success">
                    <Ionicons name="checkmark-circle" size={16} color="#059669" />
                    <Text style={styles.successText}>{finalizeSuccess}</Text>
                  </View>
                )}

                <TouchableOpacity
                  testID="btn-finalize-kyc"
                  style={[
                    styles.finalizeBtn,
                    (finalizing || documents.length === 0) && styles.disabledBtn,
                  ]}
                  onPress={handleFinalizeApplication}
                  disabled={finalizing || documents.length === 0}
                  activeOpacity={0.8}
                >
                  {finalizing ? (
                    <ActivityIndicator color="#FFFFFF" size="small" />
                  ) : (
                    <>
                      <Ionicons name="checkmark-done" size={18} color="#FFFFFF" />
                      <Text style={styles.finalizeBtnText}>
                        Submit Dossier for Admin Verification
                      </Text>
                    </>
                  )}
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.bankLinkBtn}
                  onPress={() => router.push("/partner/bank-account" as any)}
                >
                  <Ionicons name="card-outline" size={16} color={BRAND} />
                  <Text style={styles.bankLinkText}>
                    Manage Settlement Bank Account
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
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
  scrollContent: {
    paddingHorizontal: 16,
    paddingBottom: 40,
  },
  header: {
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
  headerTitle: {
    fontSize: 17,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  statusBanner: {
    flexDirection: "row",
    gap: 12,
    borderRadius: 14,
    borderWidth: 1,
    padding: 14,
    marginVertical: 10,
  },
  statusBannerApproved: {
    backgroundColor: "#ECFDF5",
    borderColor: "#A7F3D0",
  },
  statusBannerReview: {
    backgroundColor: "#FFFBEB",
    borderColor: "#FDE68A",
  },
  statusBannerDraft: {
    backgroundColor: "#FEF2F2",
    borderColor: "#FECACA",
  },
  statusBannerTitle: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    marginBottom: 4,
  },
  statusBannerSub: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: INK,
    lineHeight: 18,
  },
  sectionHeader: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: MUTED,
    letterSpacing: 0.8,
    marginTop: 18,
    marginBottom: 8,
  },
  card: {
    backgroundColor: CARD,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: LINE,
    padding: 16,
  },
  emptyCard: {
    backgroundColor: CARD,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: LINE,
    padding: 24,
    alignItems: "center",
    gap: 6,
  },
  emptyTitle: {
    fontSize: 15,
    fontFamily: "Inter_600SemiBold",
    color: INK,
    marginTop: 4,
  },
  emptySub: {
    fontSize: 12.5,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    textAlign: "center",
  },
  loaderWrap: {
    padding: 20,
    alignItems: "center",
    gap: 8,
  },
  loaderText: {
    fontSize: 12,
    fontFamily: "Inter_500Medium",
    color: MUTED,
  },
  divider: {
    height: 1,
    backgroundColor: LINE,
    marginVertical: 12,
  },
  docRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  docIconWrap: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: BRAND_LIGHT,
    alignItems: "center",
    justifyContent: "center",
  },
  docLabel: {
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
    color: INK,
  },
  docNumber: {
    fontSize: 13,
    fontFamily: "Inter_500Medium",
    color: MUTED,
    marginTop: 2,
  },
  rejectionText: {
    fontSize: 11,
    fontFamily: "Inter_500Medium",
    color: "#DC2626",
    marginTop: 2,
  },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  badgeText: {
    fontSize: 10,
    fontFamily: "Inter_700Bold",
  },
  badgeVerified: {
    backgroundColor: "#ECFDF5",
  },
  badgeVerifiedText: {
    fontSize: 10,
    fontFamily: "Inter_700Bold",
    color: "#059669",
  },
  badgePending: {
    backgroundColor: "#FFFBEB",
  },
  badgePendingText: {
    fontSize: 10,
    fontFamily: "Inter_700Bold",
    color: "#D97706",
  },
  badgeRejected: {
    backgroundColor: "#FEF2F2",
  },
  badgeRejectedText: {
    fontSize: 10,
    fontFamily: "Inter_700Bold",
    color: "#DC2626",
  },
  fieldLabel: {
    fontSize: 12.5,
    fontFamily: "Inter_600SemiBold",
    color: INK,
    marginBottom: 6,
  },
  typeSelectorRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginBottom: 8,
  },
  typePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    backgroundColor: SURFACE,
    borderWidth: 1,
    borderColor: LINE,
  },
  typePillActive: {
    backgroundColor: BRAND,
    borderColor: BRAND,
  },
  typePillText: {
    fontSize: 12,
    fontFamily: "Inter_600SemiBold",
    color: INK,
  },
  typePillTextActive: {
    color: "#FFFFFF",
  },
  helperText: {
    fontSize: 11.5,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    marginBottom: 12,
  },
  input: {
    backgroundColor: SURFACE,
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    fontFamily: "Inter_500Medium",
    color: INK,
    marginBottom: 12,
  },
  inputError: {
    borderColor: "#DC2626",
  },
  fieldError: {
    fontSize: 11,
    fontFamily: "Inter_500Medium",
    color: "#DC2626",
    marginTop: -8,
    marginBottom: 12,
  },
  primaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: BRAND,
    borderRadius: 10,
    paddingVertical: 12,
    marginTop: 4,
  },
  primaryBtnText: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    color: "#FFFFFF",
  },
  disabledBtn: {
    opacity: 0.5,
  },
  errorBox: {
    flexDirection: "row",
    gap: 8,
    backgroundColor: "#FEF2F2",
    borderRadius: 8,
    padding: 10,
    borderWidth: 1,
    borderColor: "#FECACA",
    marginBottom: 12,
  },
  errorText: {
    fontSize: 12,
    fontFamily: "Inter_500Medium",
    color: "#DC2626",
  },
  missingBullet: {
    fontSize: 11.5,
    fontFamily: "Inter_400Regular",
    color: "#DC2626",
    marginTop: 2,
  },
  successBox: {
    flexDirection: "row",
    gap: 8,
    backgroundColor: "#ECFDF5",
    borderRadius: 8,
    padding: 10,
    borderWidth: 1,
    borderColor: "#A7F3D0",
    marginBottom: 12,
  },
  successText: {
    fontSize: 12,
    fontFamily: "Inter_500Medium",
    color: "#059669",
  },
  finalizeSection: {
    marginTop: 10,
  },
  finalizePrompt: {
    fontSize: 12.5,
    fontFamily: "Inter_400Regular",
    color: INK,
    lineHeight: 18,
    marginBottom: 14,
  },
  finalizeBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: "#059669",
    borderRadius: 10,
    paddingVertical: 12,
  },
  finalizeBtnText: {
    fontSize: 13.5,
    fontFamily: "Inter_700Bold",
    color: "#FFFFFF",
  },
  bankLinkBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 10,
    marginTop: 8,
  },
  bankLinkText: {
    fontSize: 12.5,
    fontFamily: "Inter_600SemiBold",
    color: BRAND,
  },
});
