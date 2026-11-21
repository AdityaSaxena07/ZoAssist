import React, { useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { formatINR } from "@zoassist/shared";
import { subscriptionsApi } from "@/lib/api";
import { confirmAction, notify } from "@/lib/confirm";
import { getSafeErrorMessage } from "@/lib/errors";
import { BRAND, INK, LINE, MUTED } from "./tokens";

/** Shape returned by GET /v1/subscriptions/my (server-owned; the UI only reflects it). */
export interface CustomerSubscription {
  _id: string;
  planName: string;
  status: "PENDING" | "ACTIVE" | "PAUSED" | "CANCELLED" | "COMPLETED";
  billingFrequency?: string | null;
  visitsTotal: number;
  visitsCompleted: number;
  preferredSlot?: string;
  startDate?: string;
  endDate?: string;
  pricePaise?: number;
  assignedPartner?: { name?: string | null; rating?: number | null; gender?: string | null } | null;
}

export type SubscriptionAction = "pause" | "resume" | "cancel";

const CADENCE_LABEL: Record<string, string> = {
  DAILY: "Daily",
  WEEKLY: "Weekly",
  MONTHLY: "Monthly",
  QUARTERLY: "Quarterly",
};

const STATUS_THEME = {
  ACTIVE: { label: "ACTIVE", bg: "#DCFCE7", fg: "#166534", border: "#86EFAC" },
  PAUSED: { label: "PAUSED", bg: "#FEF3C7", fg: "#92400E", border: "#FCD34D" },
} as const;

/** Subscriptions the customer can still manage from the Plans screen. */
export function manageableSubscriptions(list: unknown): CustomerSubscription[] {
  if (!Array.isArray(list)) return [];
  return list.filter((s: any) => s && (s.status === "ACTIVE" || s.status === "PAUSED")) as CustomerSubscription[];
}

export function ActiveSubscriptionCard({
  subscription,
  token,
  onChanged,
}: {
  subscription: CustomerSubscription;
  token: string;
  onChanged: () => void | Promise<unknown>;
}) {
  const [busy, setBusy] = useState<SubscriptionAction | null>(null);
  const busyRef = useRef(false);
  const theme = subscription.status === "PAUSED" ? STATUS_THEME.PAUSED : STATUS_THEME.ACTIVE;
  const remaining = Math.max(0, (subscription.visitsTotal ?? 0) - (subscription.visitsCompleted ?? 0));
  const cadence = subscription.billingFrequency ? CADENCE_LABEL[subscription.billingFrequency] ?? subscription.billingFrequency : null;
  const partner = subscription.assignedPartner;

  async function run(action: SubscriptionAction) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(action);
    try {
      if (action === "pause") {
        await subscriptionsApi.pause(subscription._id, token);
        notify("Plan paused", "Upcoming visits are on hold until you resume.");
      } else if (action === "resume") {
        await subscriptionsApi.resume(subscription._id, token);
        notify("Plan resumed", "Your upcoming visits are back on the schedule.");
      } else {
        const res = await subscriptionsApi.cancel(subscription._id, undefined, token);
        const n = res?.cancelledVisitsCount ?? 0;
        notify("Plan cancelled", n > 0 ? `${n} upcoming visit${n === 1 ? "" : "s"} cancelled.` : "Your plan has been cancelled.");
      }
    } catch (err) {
      notify("Couldn't update your plan", getSafeErrorMessage(err, "Please try again in a moment."));
    } finally {
      busyRef.current = false;
      setBusy(null);
      await onChanged();
    }
  }

  const ask = (action: SubscriptionAction) => {
    if (busyRef.current) return;
    if (action === "pause") {
      confirmAction({
        title: "Pause plan?",
        message: "Upcoming visits will be put on hold until you resume the plan.",
        confirmText: "Pause Plan",
        onConfirm: () => void run("pause"),
      });
    } else if (action === "resume") {
      confirmAction({
        title: "Resume plan?",
        message: "Your held visits will be scheduled again.",
        confirmText: "Resume Plan",
        onConfirm: () => void run("resume"),
      });
    } else {
      confirmAction({
        title: "Cancel plan?",
        message: "All upcoming visits will be cancelled. This cannot be undone.",
        confirmText: "Cancel Plan",
        cancelText: "Keep Plan",
        destructive: true,
        onConfirm: () => void run("cancel"),
      });
    }
  };

  return (
    <View style={[styles.card, { borderColor: theme.border }]} testID={`active-subscription-${subscription._id}`}>
      <View style={styles.headerRow}>
        <View style={{ flex: 1 }}>
          <Text style={styles.kicker}>YOUR PLAN</Text>
          <Text style={styles.planName} accessibilityRole="header">
            {subscription.planName}
          </Text>
        </View>
        <View
          style={[styles.badge, { backgroundColor: theme.bg }]}
          accessible
          accessibilityLabel={`Plan status ${theme.label.toLowerCase()}`}
          testID="subscription-status-badge"
        >
          <Text style={[styles.badgeText, { color: theme.fg }]}>{theme.label}</Text>
        </View>
      </View>

      <View style={styles.statsRow}>
        {cadence ? (
          <View style={styles.stat}>
            <Ionicons name="repeat" size={14} color={MUTED} />
            <Text style={styles.statText}>{cadence} billing</Text>
          </View>
        ) : null}
        <View style={styles.stat}>
          <Ionicons name="calendar-outline" size={14} color={MUTED} />
          <Text style={styles.statText} testID="subscription-visits">
            {remaining} of {subscription.visitsTotal} visits remaining
          </Text>
        </View>
        {subscription.preferredSlot ? (
          <View style={styles.stat}>
            <Ionicons name="time-outline" size={14} color={MUTED} />
            <Text style={styles.statText}>{subscription.preferredSlot}</Text>
          </View>
        ) : null}
        {typeof subscription.pricePaise === "number" ? (
          <View style={styles.stat}>
            <Ionicons name="wallet-outline" size={14} color={MUTED} />
            <Text style={styles.statText}>{formatINR(subscription.pricePaise)}</Text>
          </View>
        ) : null}
      </View>

      {partner?.name ? (
        <View style={styles.partnerRow}>
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>{partner.name.charAt(0).toUpperCase()}</Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.partnerName}>{partner.name}</Text>
            <Text style={styles.partnerMeta}>
              Your dedicated specialist{typeof partner.rating === "number" ? ` • ★ ${partner.rating.toFixed(1)}` : ""}
            </Text>
          </View>
        </View>
      ) : null}

      {subscription.status === "PAUSED" ? (
        <Text style={styles.pausedNote}>Visits are on hold. Resume any time to get back on schedule.</Text>
      ) : null}

      <View style={styles.actions}>
        {subscription.status === "ACTIVE" ? (
          <TouchableOpacity
            style={[styles.btn, styles.btnSecondary]}
            onPress={() => ask("pause")}
            disabled={busy !== null}
            accessibilityRole="button"
            accessibilityLabel="Pause plan"
            accessibilityState={{ disabled: busy !== null, busy: busy === "pause" }}
            testID="subscription-pause"
          >
            {busy === "pause" ? <ActivityIndicator size="small" color={BRAND} /> : <Text style={styles.btnSecondaryText}>Pause Plan</Text>}
          </TouchableOpacity>
        ) : (
          <TouchableOpacity
            style={[styles.btn, styles.btnPrimary]}
            onPress={() => ask("resume")}
            disabled={busy !== null}
            accessibilityRole="button"
            accessibilityLabel="Resume plan"
            accessibilityState={{ disabled: busy !== null, busy: busy === "resume" }}
            testID="subscription-resume"
          >
            {busy === "resume" ? <ActivityIndicator size="small" color="#FFFFFF" /> : <Text style={styles.btnPrimaryText}>Resume Plan</Text>}
          </TouchableOpacity>
        )}
        <TouchableOpacity
          style={[styles.btn, styles.btnDanger]}
          onPress={() => ask("cancel")}
          disabled={busy !== null}
          accessibilityRole="button"
          accessibilityLabel="Cancel plan"
          accessibilityState={{ disabled: busy !== null, busy: busy === "cancel" }}
          testID="subscription-cancel"
        >
          {busy === "cancel" ? <ActivityIndicator size="small" color="#B91C1C" /> : <Text style={styles.btnDangerText}>Cancel Plan</Text>}
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: "#FFFFFF",
    borderRadius: 16,
    borderWidth: 1.5,
    padding: 16,
    marginBottom: 16,
    gap: 12,
  },
  headerRow: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  kicker: { fontFamily: "Inter_700Bold", fontSize: 11, letterSpacing: 0.6, color: MUTED },
  planName: { fontFamily: "Inter_700Bold", fontSize: 17, color: INK, marginTop: 2 },
  badge: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  badgeText: { fontFamily: "Inter_700Bold", fontSize: 11, letterSpacing: 0.5 },
  statsRow: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  stat: { flexDirection: "row", alignItems: "center", gap: 4 },
  statText: { fontFamily: "Inter_500Medium", fontSize: 12, color: INK },
  partnerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: LINE,
  },
  avatar: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "#E6F4F1",
    alignItems: "center",
    justifyContent: "center",
  },
  avatarText: { fontFamily: "Inter_700Bold", fontSize: 15, color: BRAND },
  partnerName: { fontFamily: "Inter_600SemiBold", fontSize: 14, color: INK },
  partnerMeta: { fontFamily: "Inter_400Regular", fontSize: 12, color: MUTED, marginTop: 1 },
  pausedNote: { fontFamily: "Inter_500Medium", fontSize: 12, color: "#92400E" },
  actions: { flexDirection: "row", gap: 10 },
  btn: { flex: 1, minHeight: 44, borderRadius: 12, alignItems: "center", justifyContent: "center", paddingHorizontal: 12 },
  btnPrimary: { backgroundColor: BRAND },
  btnPrimaryText: { fontFamily: "Inter_700Bold", fontSize: 14, color: "#FFFFFF" },
  btnSecondary: { backgroundColor: "#FFFFFF", borderWidth: 1.5, borderColor: BRAND },
  btnSecondaryText: { fontFamily: "Inter_700Bold", fontSize: 14, color: BRAND },
  btnDanger: { backgroundColor: "#FEF2F2", borderWidth: 1, borderColor: "#FECACA" },
  btnDangerText: { fontFamily: "Inter_700Bold", fontSize: 14, color: "#B91C1C" },
});
