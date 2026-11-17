import React from "react";
import { Linking, ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { usePartnerStore } from "@/store";
import { useRedirectWhen } from "@/lib/partner-redirect";
import { INK, LINE, MUTED, SURFACE, triggerHaptic } from "@/ui/tokens";
import { EMERGENCY_NUMBER, partnerSupportPhone } from "@/lib/partner-support";

/**
 * Worker safety and support. The customer Help Centre (/support) is built for
 * customers (refunds, "where is my specialist") and needs a customer session, so
 * workers are sent here instead.
 *
 * Only real contact routes are offered: India's national emergency number (112),
 * and a ZoAssist partner support line only when EXPO_PUBLIC_PARTNER_SUPPORT_PHONE
 * is configured. There is no partner support or incident API yet (see handoff).
 */
export default function PartnerSupportScreen() {
  const router = useRouter();
  const { partnerToken, activeJob } = usePartnerStore();
  useRedirectWhen(!partnerToken, "/partner/login");
  const params = useLocalSearchParams<{ bookingId?: string }>();
  const bookingRef = (typeof params.bookingId === "string" && params.bookingId) || activeJob?.bookingId || null;
  const supportPhone = partnerSupportPhone();

  const call = (number: string) => {
    triggerHaptic("medium");
    void Linking.openURL(`tel:${number.replace(/[\s-]/g, "")}`);
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.headerRow}>
          <TouchableOpacity
            style={styles.backBtn}
            onPress={() => (router.canGoBack() ? router.back() : router.replace("/partner/dashboard" as any))}
            accessibilityRole="button"
            accessibilityLabel="Go back"
          >
            <Ionicons name="arrow-back" size={20} color={INK} />
          </TouchableOpacity>
          <Text style={styles.title} accessibilityRole="header">
            Safety & Support
          </Text>
        </View>

        <TouchableOpacity
          testID="partner-emergency-call"
          style={styles.emergencyBtn}
          onPress={() => call(EMERGENCY_NUMBER)}
          accessibilityRole="button"
          accessibilityLabel="Call 112, national emergency number"
        >
          <Ionicons name="alert-circle" size={26} color="#FFFFFF" />
          <View style={{ flex: 1 }}>
            <Text style={styles.emergencyTitle}>Emergency: call 112</Text>
            <Text style={styles.emergencySub}>Police, ambulance and fire. Use if you are in danger.</Text>
          </View>
        </TouchableOpacity>

        {bookingRef ? (
          <View style={styles.card} testID="partner-support-booking">
            <Text style={styles.cardLabel}>CURRENT JOB</Text>
            <Text style={styles.cardValue} selectable>
              {bookingRef}
            </Text>
            <Text style={styles.cardSub}>Quote this reference when you contact ZoAssist about this job.</Text>
          </View>
        ) : null}

        {supportPhone ? (
          <TouchableOpacity
            testID="partner-support-call"
            style={styles.supportBtn}
            onPress={() => call(supportPhone)}
            accessibilityRole="button"
            accessibilityLabel={`Call ZoAssist partner support, ${supportPhone}`}
          >
            <Ionicons name="call" size={20} color={INK} />
            <View style={{ flex: 1 }}>
              <Text style={styles.supportTitle}>Call ZoAssist partner support</Text>
              <Text style={styles.cardSub}>{supportPhone}</Text>
            </View>
          </TouchableOpacity>
        ) : (
          <View style={styles.card} testID="partner-support-unavailable">
            <Text style={styles.supportTitle}>Partner support line</Text>
            <Text style={styles.cardSub}>
              In-app partner support isn't available yet. For job or payout questions, contact your ZoAssist operations
              coordinator.
            </Text>
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: SURFACE },
  content: { padding: 16, gap: 14 },
  headerRow: { flexDirection: "row", alignItems: "center", gap: 12 },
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
  emergencyBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 64,
    backgroundColor: "#DC2626",
    borderRadius: 14,
    padding: 16,
  },
  emergencyTitle: { fontSize: 17, fontFamily: "Inter_700Bold", color: "#FFFFFF" },
  emergencySub: { fontSize: 13, fontFamily: "Inter_500Medium", color: "#FEE2E2", marginTop: 2 },
  card: { backgroundColor: "#FFFFFF", borderRadius: 14, borderWidth: 1, borderColor: LINE, padding: 14, gap: 4 },
  cardLabel: { fontSize: 11, fontFamily: "Inter_700Bold", color: MUTED, letterSpacing: 0.6 },
  cardValue: { fontSize: 18, fontFamily: "Inter_700Bold", color: INK },
  cardSub: { fontSize: 13, fontFamily: "Inter_400Regular", color: MUTED, lineHeight: 18 },
  supportBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 56,
    backgroundColor: "#FFFFFF",
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: LINE,
    padding: 14,
  },
  supportTitle: { fontSize: 15, fontFamily: "Inter_700Bold", color: INK },
});
