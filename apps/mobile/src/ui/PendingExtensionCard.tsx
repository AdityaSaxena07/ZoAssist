import React, { useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { formatINR } from "@zoassist/shared";
import { bookingApi } from "@/lib/api";
import { notify } from "@/lib/confirm";
import { getSafeErrorMessage } from "@/lib/errors";
import { BRAND, INK, MUTED } from "./tokens";

export interface BookingExtension {
  extensionId: string;
  durationMinutes: number;
  totalAdditionalPaise: number;
  newWindowEnd: string;
  previousWindowEnd?: string;
  requestedBy?: "CUSTOMER" | "PARTNER" | "ADMIN";
  status: "PENDING" | "APPROVED" | "COMPLETED" | "REJECTED";
  reason?: string;
}

/** The partner's extension request awaiting this customer's answer, if the service is running. */
export function findPendingPartnerExtension(booking: unknown): BookingExtension | null {
  const b = booking as { status?: string; extensions?: BookingExtension[] } | null | undefined;
  if (!b || b.status !== "IN_PROGRESS" || !Array.isArray(b.extensions)) return null;
  return b.extensions.find((e) => e && e.status === "PENDING" && e.requestedBy === "PARTNER") ?? null;
}

export function PendingExtensionCard({
  bookingId,
  extension,
  token,
  onResolved,
}: {
  bookingId: string;
  extension: BookingExtension;
  token: string;
  onResolved: () => void | Promise<unknown>;
}) {
  const [busy, setBusy] = useState<"approve" | "decline" | null>(null);
  const busyRef = useRef(false);

  async function answer(kind: "approve" | "decline") {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(kind);
    try {
      if (kind === "approve") {
        await bookingApi.approveExtension(bookingId, extension.extensionId, token);
        notify("Service extended", `Your specialist will now finish by ${extension.newWindowEnd}.`);
      } else {
        await bookingApi.declineExtension(bookingId, extension.extensionId, undefined, token);
        notify("Extension declined", "Your service will finish at the original time.");
      }
    } catch (err) {
      notify("Couldn't update the request", getSafeErrorMessage(err, "Please try again in a moment."));
    } finally {
      busyRef.current = false;
      setBusy(null);
      await onResolved();
    }
  }

  return (
    <View
      style={styles.card}
      testID="pending-extension-card"
      accessibilityLiveRegion="polite"
      accessibilityLabel={`Your specialist requested ${extension.durationMinutes} extra minutes`}
    >
      <View style={styles.headerRow}>
        <View style={styles.iconBadge}>
          <Ionicons name="hourglass" size={18} color="#B45309" />
        </View>
        <View style={{ flex: 1, marginLeft: 10 }}>
          <Text style={styles.title} accessibilityRole="header">
            Specialist Requested Extra Time
          </Text>
          <Text style={styles.sub}>Approve to keep the service going, or decline to finish on time.</Text>
        </View>
        <View style={styles.durationPill}>
          <Text style={styles.durationText} testID="pending-extension-duration">
            +{extension.durationMinutes} min
          </Text>
        </View>
      </View>

      {extension.reason ? (
        <View style={styles.reasonBox}>
          <Text style={styles.reasonLabel}>Reason</Text>
          <Text style={styles.reasonText} testID="pending-extension-reason">
            {extension.reason}
          </Text>
        </View>
      ) : null}

      <View style={styles.factsRow}>
        <View style={styles.fact}>
          <Text style={styles.factLabel}>Additional cost</Text>
          <Text style={styles.factValue} testID="pending-extension-price">
            {formatINR(extension.totalAdditionalPaise)}
          </Text>
        </View>
        <View style={styles.fact}>
          <Text style={styles.factLabel}>New finish time</Text>
          <Text style={styles.factValue} testID="pending-extension-window">
            {extension.newWindowEnd}
          </Text>
        </View>
      </View>

      <View style={styles.actions}>
        <TouchableOpacity
          style={[styles.btn, styles.declineBtn]}
          onPress={() => void answer("decline")}
          disabled={busy !== null}
          accessibilityRole="button"
          accessibilityLabel="Decline extension"
          accessibilityState={{ disabled: busy !== null, busy: busy === "decline" }}
          testID="pending-extension-decline"
        >
          {busy === "decline" ? <ActivityIndicator size="small" color={INK} /> : <Text style={styles.declineText}>Decline</Text>}
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.btn, styles.approveBtn]}
          onPress={() => void answer("approve")}
          disabled={busy !== null}
          accessibilityRole="button"
          accessibilityLabel={`Accept and extend by ${extension.durationMinutes} minutes for ${formatINR(extension.totalAdditionalPaise)}`}
          accessibilityState={{ disabled: busy !== null, busy: busy === "approve" }}
          testID="pending-extension-approve"
        >
          {busy === "approve" ? <ActivityIndicator size="small" color="#FFFFFF" /> : <Text style={styles.approveText}>Accept & Extend</Text>}
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: "#FFFBEB",
    borderWidth: 1.5,
    borderColor: "#F59E0B",
    borderRadius: 16,
    padding: 16,
    marginBottom: 16,
    gap: 12,
  },
  headerRow: { flexDirection: "row", alignItems: "center" },
  iconBadge: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "#FEF3C7",
    alignItems: "center",
    justifyContent: "center",
  },
  title: { fontFamily: "Inter_700Bold", fontSize: 15, color: "#78350F" },
  sub: { fontFamily: "Inter_400Regular", fontSize: 12, color: "#92400E", marginTop: 2 },
  durationPill: { backgroundColor: "#F59E0B", borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4, marginLeft: 8 },
  durationText: { fontFamily: "Inter_700Bold", fontSize: 13, color: "#FFFFFF" },
  reasonBox: { backgroundColor: "#FFFFFF", borderRadius: 10, padding: 10, borderWidth: 1, borderColor: "#FDE68A" },
  reasonLabel: { fontFamily: "Inter_600SemiBold", fontSize: 11, color: MUTED, letterSpacing: 0.4 },
  reasonText: { fontFamily: "Inter_500Medium", fontSize: 13, color: INK, marginTop: 2 },
  factsRow: { flexDirection: "row", gap: 10 },
  fact: { flex: 1, backgroundColor: "#FFFFFF", borderRadius: 10, padding: 10, borderWidth: 1, borderColor: "#FDE68A" },
  factLabel: { fontFamily: "Inter_500Medium", fontSize: 11, color: MUTED },
  factValue: { fontFamily: "Inter_700Bold", fontSize: 16, color: INK, marginTop: 2 },
  actions: { flexDirection: "row", gap: 10 },
  btn: { flex: 1, minHeight: 46, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  declineBtn: { backgroundColor: "#FFFFFF", borderWidth: 1.5, borderColor: "#CBD5E1" },
  declineText: { fontFamily: "Inter_700Bold", fontSize: 14, color: INK },
  approveBtn: { backgroundColor: BRAND },
  approveText: { fontFamily: "Inter_700Bold", fontSize: 14, color: "#FFFFFF" },
});
