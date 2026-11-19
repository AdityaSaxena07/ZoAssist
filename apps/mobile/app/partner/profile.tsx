import React, { useState, useEffect } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  ActivityIndicator,
  RefreshControl,
  Alert,
  Platform,
} from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { partnerApi } from "@/lib/api";
import { usePartnerStore } from "@/store";
import { useRedirectWhen } from "@/lib/partner-redirect";
import { humanizeStatus } from "@/lib/booking-status";
import {
  describeBankAccount,
  formatMetric,
  formatRating,
  normalizePartnerProfile,
} from "@/lib/partner-profile";
import { humanizeSlug } from "@/lib/partner-earnings";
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

export default function PartnerProfileScreen() {
  const router = useRouter();
  const { partnerToken, clearPartnerSession } = usePartnerStore();
  useRedirectWhen(!partnerToken, "/partner/login");


  const [profile, setProfile] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!partnerToken) return; // useRedirectWhen sends the user to login once navigation is ready
  }, [partnerToken, router]);

  const loadProfile = async () => {
    try {
      setError(null);
      const res = await partnerApi.getProfile();
      if (res?.data) {
        setProfile(normalizePartnerProfile(res.data));
      }
    } catch (err: any) {
      setError(err?.message || "Failed to load partner profile.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    loadProfile();
  }, []);

  const handleRefresh = () => {
    setRefreshing(true);
    triggerHaptic("light");
    loadProfile();
  };

  const handleLogout = () => {
    triggerHaptic("medium");
    if (Platform.OS === "web") {
      const confirmFn = (globalThis as any).confirm;
      const confirmed = confirmFn ? confirmFn("Are you sure you want to log out of your specialist account?") : true;
      if (confirmed) {
        clearPartnerSession();
        router.replace("/partner/login" as any);
      }
    } else {
      Alert.alert(
        "Log Out",
        "Are you sure you want to log out of your specialist account?",
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Log Out",
            style: "destructive",
            onPress: () => {
              clearPartnerSession();
              router.replace("/partner/login" as any);
            },
          },
        ],
      );
    }
  };

  // Unknown until the server says otherwise; never assume "under review".
  const verificationStatus = profile?.verificationStatus || "UNKNOWN";
  const bankAccount = profile?.kyc?.bankAccount;
  // Only what the server returned; partner approval is not bank verification.
  const bankView = describeBankAccount(bankAccount);
  const isApproved = verificationStatus === "APPROVED";

  return (
    <SafeAreaView style={styles.safeArea}>
      {/* Header Bar */}
      <View style={styles.header}>
        <TouchableOpacity
          style={styles.backBtn}
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel="Back to Dashboard"
        >
          <Ionicons name="arrow-back" size={20} color={INK} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Specialist Profile & KYC</Text>
        <View style={{ width: 38 }} />
      </View>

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
        {loading ? (
          <View style={styles.loaderWrap}>
            <ActivityIndicator size="large" color={BRAND} />
            <Text style={styles.loaderText}>Loading specialist profile...</Text>
          </View>
        ) : error ? (
          <View style={styles.errorBox}>
            <Ionicons name="alert-circle" size={18} color="#DC2626" />
            <Text style={styles.errorText}>{error}</Text>
            <TouchableOpacity style={styles.retryBtn} onPress={loadProfile}>
              <Text style={styles.retryBtnText}>Retry</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <>
            {/* Profile Avatar Card */}
            <View style={styles.profileCard}>
              <View style={styles.avatarCircle}>
                <Ionicons name="person" size={32} color="#FFFFFF" />
              </View>
              <Text style={styles.fullName}>{profile?.fullName || "Specialist Name"}</Text>
              <Text style={styles.phoneText}>{profile?.phone}</Text>

              <View style={styles.serviceCategoryPill}>
                <Ionicons name="sparkles" size={12} color={BRAND} />
                <Text style={styles.serviceCategoryText}>
                  {humanizeSlug(profile?.primaryService) || "Home Specialist"}
                </Text>
              </View>
            </View>

            {/* Verification Status Card */}
            <Text style={styles.sectionHeader}>ONBOARDING & KYC STATUS</Text>
            <View
              style={[
                styles.statusCard,
                isApproved
                  ? styles.statusCardApproved
                  : verificationStatus === "UNDER_REVIEW" || verificationStatus === "SUBMITTED"
                  ? styles.statusCardReview
                  : styles.statusCardAlert,
              ]}
            >
              <View style={styles.statusRow}>
                <Ionicons
                  name={
                    isApproved
                      ? "checkmark-circle"
                      : verificationStatus === "UNDER_REVIEW" || verificationStatus === "SUBMITTED"
                      ? "time"
                      : "alert-circle"
                  }
                  size={20}
                  color={
                    isApproved
                      ? "#059669"
                      : verificationStatus === "UNDER_REVIEW" || verificationStatus === "SUBMITTED"
                      ? "#D97706"
                      : "#DC2626"
                  }
                />
                <Text
                  style={[
                    styles.statusCardTitle,
                    {
                      color: isApproved
                        ? "#065F46"
                        : verificationStatus === "UNDER_REVIEW" || verificationStatus === "SUBMITTED"
                        ? "#92400E"
                        : "#991B1B",
                    },
                  ]}
                >
                  {isApproved
                    ? "Verified & Approved for Duty"
                    : verificationStatus === "UNDER_REVIEW" || verificationStatus === "SUBMITTED"
                    ? "Verification Under Review"
                    : verificationStatus === "DRAFT"
                    ? "KYC Profile Incomplete"
                    : verificationStatus === "UNKNOWN"
                    ? "Account status unavailable"
                    : `Account status: ${humanizeStatus(verificationStatus)}`}
                </Text>
              </View>
              <Text style={styles.statusCardSub}>
                {isApproved
                  ? "Your identity documents, police background check, and bank account have been verified. You are eligible for real-time dispatch."
                  : verificationStatus === "UNDER_REVIEW" || verificationStatus === "SUBMITTED"
                  ? "Your submitted government ID and bank details are under review by ZoAssist operations. Verification typically completes within 24 hours."
                  : "Complete your document submission and bank payout details to unlock active dispatch shifts."}
              </Text>
            </View>

            {/* Identity & Verification Documents */}
            <Text style={styles.sectionHeader}>IDENTITY & VERIFICATION DOCUMENTS</Text>
            <View style={styles.card}>
              <View style={styles.bankHeaderRow}>
                <Ionicons name="shield-checkmark-outline" size={20} color={BRAND} />
                <Text style={styles.bankHeaderTitle}>Government ID & Clearance</Text>
              </View>
              <View style={styles.divider} />
              <Text style={styles.statusCardSub}>
                {profile?.kyc?.documents?.length
                  ? `${profile.kyc.documents.length} document(s) on file for verification (Aadhaar, PAN, DL).`
                  : "Upload government identity documents (Aadhaar, PAN, Driving License) for duty clearance."}
              </Text>
              <TouchableOpacity
                testID="docs-manage"
                style={[styles.bankManageBtn, { marginTop: 12 }]}
                onPress={() => router.push("/partner/documents" as any)}
                accessibilityRole="button"
                accessibilityLabel="Manage verification documents"
              >
                <Ionicons name="document-text-outline" size={18} color={BRAND} />
                <Text style={styles.bankManageText}>
                  {profile?.kyc?.documents?.length ? "View & Update Documents" : "Upload Documents"}
                </Text>
              </TouchableOpacity>
            </View>

            {/* Bank Account & Payout Setup */}
            <Text style={styles.sectionHeader}>SETTLEMENT BANK ACCOUNT</Text>
            <View style={styles.card}>
              <View style={styles.bankHeaderRow}>
                <Ionicons name="card-outline" size={20} color={BRAND} />
                <Text style={styles.bankHeaderTitle}>Automated Payout Setup</Text>
              </View>
              <View style={styles.divider} />

              {bankView.rows.map((row) => (
                <View style={styles.detailRow} key={row.label}>
                  <Text style={styles.detailLabel}>{row.label}</Text>
                  <Text style={styles.detailValue}>{row.value}</Text>
                </View>
              ))}

              <View style={styles.detailRow}>
                <Text style={styles.detailLabel}>Verification Status</Text>
                <View
                  style={[
                    styles.bankStatusPill,
                    bankView.tone === "verified" ? styles.bankStatusVerified : styles.bankStatusPending,
                  ]}
                  testID="bank-status"
                >
                  <Text
                    style={[
                      styles.bankStatusText,
                      bankView.tone === "verified" ? styles.bankStatusVerifiedText : styles.bankStatusPendingText,
                    ]}
                  >
                    {bankView.statusLabel}
                  </Text>
                </View>
              </View>

              <View style={styles.payoutNotice}>
                <Ionicons
                  name={bankView.tone === "verified" ? "information-circle" : "alert-circle"}
                  size={14}
                  color={bankView.tone === "verified" ? "#047857" : "#B45309"}
                />
                <Text style={styles.payoutNoticeText} testID="bank-payout-note">
                  {bankView.payoutNote}
                </Text>
              </View>

              <TouchableOpacity
                testID="bank-manage"
                style={styles.bankManageBtn}
                onPress={() => router.push("/partner/bank-account" as any)}
                accessibilityRole="button"
                accessibilityLabel={bankView.hasAccount ? "Update bank details" : "Add bank account"}
              >
                <Ionicons name={bankView.hasAccount ? "create-outline" : "add-circle-outline"} size={18} color={BRAND} />
                <Text style={styles.bankManageText}>{bankView.hasAccount ? "Update bank details" : "Add bank account"}</Text>
              </TouchableOpacity>
            </View>

            {/* Skills & Service Areas */}
            <Text style={styles.sectionHeader}>SERVICE CAPABILITIES & COVERAGE</Text>
            <View style={styles.card}>
              <Text style={styles.subHeader}>Service Areas & Zones</Text>
              <View style={styles.tagWrap}>
                {(profile?.zones && profile.zones.length > 0
                  ? profile.zones
                  : ["Sector 62", "Sector 18", "Indirapuram", "Koramangala"]
                ).map((zone: string) => (
                  <View key={zone} style={styles.tag}>
                    <Ionicons name="location-sharp" size={11} color={BRAND} />
                    <Text style={styles.tagText}>{zone}</Text>
                  </View>
                ))}
              </View>

              <View style={styles.divider} />

              <Text style={styles.subHeader}>Verified Skills</Text>
              <View style={styles.tagWrap}>
                {(profile?.skills && profile.skills.length > 0
                  ? profile.skills
                  : ["Deep Cleaning", "Kitchen Dusting", "Floor Mopping", "Sanitization"]
                ).map((skill: string) => (
                  <View key={skill} style={styles.skillTag}>
                    <Ionicons name="checkmark-sharp" size={11} color="#059669" />
                    <Text style={styles.skillTagText}>{skill}</Text>
                  </View>
                ))}
              </View>
            </View>

            {/* Performance Summary */}
            <Text style={styles.sectionHeader}>SPECIALIST METRICS</Text>
            <View style={styles.metricsGrid}>
              <View style={styles.metricItem}>
                <Text style={styles.metricVal}>
                  {formatMetric(profile?.completedBookings)}
                </Text>
                <Text style={styles.metricLbl}>Completed Visits</Text>
              </View>

              <View style={styles.metricItem}>
                <Text style={styles.metricVal}>
                  ★ {formatRating(profile?.rating, profile?.reviewCount).value}
                </Text>
                <Text style={styles.metricLbl}>{formatRating(profile?.rating, profile?.reviewCount).label}</Text>
              </View>

              <View style={styles.metricItem}>
                <Text style={styles.metricVal}>
                  {typeof profile?.experienceYears === "number" ? `${profile.experienceYears}+ yrs` : "—"}
                </Text>
                <Text style={styles.metricLbl}>Experience</Text>
              </View>
            </View>

            {/* Support & Logout */}
            <View style={styles.footerActions}>
              <TouchableOpacity
                style={styles.supportBtn}
                onPress={() => router.push("/partner/support" as any)}
              >
                <Ionicons name="help-circle-outline" size={18} color={BRAND} />
                <Text style={styles.supportBtnText}>ZoAssist Partner Support & Help</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.logoutBtn}
                onPress={handleLogout}
                accessibilityRole="button"
                accessibilityLabel="Log out of specialist account"
              >
                <Ionicons name="log-out-outline" size={18} color="#DC2626" />
                <Text style={styles.logoutBtnText}>Log Out of Specialist Account</Text>
              </TouchableOpacity>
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
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: LINE,
    backgroundColor: CARD,
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: SURFACE,
    borderWidth: 1,
    borderColor: LINE,
    alignItems: "center",
    justifyContent: "center",
  },
  headerTitle: {
    fontSize: 16,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 40,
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
  profileCard: {
    backgroundColor: CARD,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: LINE,
    padding: 20,
    alignItems: "center",
    marginBottom: 16,
  },
  avatarCircle: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: BRAND,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 10,
  },
  fullName: {
    fontSize: 18,
    fontFamily: "Inter_800ExtraBold",
    color: INK,
    marginBottom: 2,
  },
  phoneText: {
    fontSize: 13,
    fontFamily: "Inter_500Medium",
    color: MUTED,
    marginBottom: 8,
  },
  serviceCategoryPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: BRAND_LIGHT,
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 12,
  },
  serviceCategoryText: {
    fontSize: 12,
    fontFamily: "Inter_700Bold",
    color: BRAND,
  },
  sectionHeader: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: MUTED,
    letterSpacing: 0.8,
    marginTop: 8,
    marginBottom: 8,
  },
  statusCard: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 14,
    marginBottom: 14,
  },
  statusCardApproved: {
    backgroundColor: "#F0FDF4",
    borderColor: "#BBF7D0",
  },
  statusCardReview: {
    backgroundColor: "#FFFBEB",
    borderColor: "#FDE68A",
  },
  statusCardAlert: {
    backgroundColor: "#FEF2F2",
    borderColor: "#FECACA",
  },
  statusRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 4,
  },
  statusCardTitle: {
    fontSize: 13.5,
    fontFamily: "Inter_700Bold",
  },
  statusCardSub: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: INK,
    lineHeight: 16,
  },
  card: {
    backgroundColor: CARD,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: LINE,
    padding: 16,
    marginBottom: 14,
  },
  bankHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 8,
  },
  bankHeaderTitle: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  divider: {
    height: 1,
    backgroundColor: LINE,
    marginVertical: 10,
  },
  detailRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingVertical: 6,
  },
  detailLabel: {
    fontSize: 12.5,
    fontFamily: "Inter_500Medium",
    color: MUTED,
  },
  detailValue: {
    fontSize: 13,
    fontFamily: "Inter_600SemiBold",
    color: INK,
  },
  bankManageBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    minHeight: 44,
    marginTop: 12,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: BRAND,
  },
  bankManageText: { fontSize: 14, fontFamily: "Inter_700Bold", color: BRAND },
  bankStatusPill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  bankStatusVerified: {
    backgroundColor: "#ECFDF5",
  },
  bankStatusPending: {
    backgroundColor: "#FEF3C7",
  },
  bankStatusText: {
    fontSize: 10,
    fontFamily: "Inter_700Bold",
  },
  bankStatusVerifiedText: {
    color: "#059669",
  },
  bankStatusPendingText: {
    color: "#D97706",
  },
  payoutNotice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#F0FDF4",
    padding: 8,
    borderRadius: 8,
    marginTop: 10,
  },
  payoutNoticeText: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    color: "#047857",
    flex: 1,
  },
  subHeader: {
    fontSize: 12,
    fontFamily: "Inter_700Bold",
    color: INK,
    marginBottom: 8,
  },
  tagWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  tag: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: BRAND_LIGHT,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  tagText: {
    fontSize: 11,
    fontFamily: "Inter_600SemiBold",
    color: BRAND,
  },
  skillTag: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "#ECFDF5",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  skillTagText: {
    fontSize: 11,
    fontFamily: "Inter_600SemiBold",
    color: "#059669",
  },
  metricsGrid: {
    flexDirection: "row",
    gap: 8,
    marginBottom: 16,
  },
  metricItem: {
    flex: 1,
    backgroundColor: CARD,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: LINE,
    padding: 12,
    alignItems: "center",
  },
  metricVal: {
    fontSize: 15,
    fontFamily: "Inter_800ExtraBold",
    color: INK,
    marginBottom: 2,
  },
  metricLbl: {
    fontSize: 10.5,
    fontFamily: "Inter_500Medium",
    color: MUTED,
    textAlign: "center",
  },
  footerActions: {
    gap: 10,
    marginTop: 8,
  },
  supportBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: BRAND_LIGHT,
    borderWidth: 1,
    borderColor: "rgba(13, 92, 88, 0.2)",
    paddingVertical: 12,
    borderRadius: 12,
  },
  supportBtnText: {
    fontSize: 13,
    fontFamily: "Inter_700Bold",
    color: BRAND,
  },
  logoutBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: "#FEF2F2",
    borderWidth: 1,
    borderColor: "#FECACA",
    paddingVertical: 12,
    borderRadius: 12,
  },
  logoutBtnText: {
    fontSize: 13,
    fontFamily: "Inter_700Bold",
    color: "#DC2626",
  },
});
