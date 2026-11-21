import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { FONT_FAMILY as FONTS, RADIUS, SPACE, TONE, TYPE, type Tone } from "./scale";

const ICONS: Record<Tone, keyof typeof Ionicons.glyphMap> = {
  success: "checkmark-circle",
  info: "information-circle",
  warning: "alert-circle",
  error: "close-circle",
  neutral: "ellipse-outline",
};

/**
 * One-glance status with at most one primary and one secondary action. Used for payment
 * outcomes, job state confirmations and empty/error states that need a next step.
 * Announced to screen readers as an alert for error/warning tones.
 */
export function StatusCard({
  tone,
  title,
  message,
  primaryLabel,
  onPrimary,
  secondaryLabel,
  onSecondary,
  busy,
  testID,
}: {
  tone: Tone;
  title: string;
  message?: string | undefined;
  primaryLabel?: string | undefined;
  onPrimary?: (() => void) | undefined;
  secondaryLabel?: string | undefined;
  onSecondary?: (() => void) | undefined;
  busy?: boolean | undefined;
  testID?: string | undefined;
}) {
  const t = TONE[tone];
  const urgent = tone === "error" || tone === "warning";
  return (
    <View
      testID={testID}
      style={[styles.card, { backgroundColor: t.bg, borderColor: t.border }]}
      accessibilityRole={urgent ? "alert" : "summary"}
      accessibilityLiveRegion={urgent ? "assertive" : "polite"}
    >
      <View style={styles.row}>
        <Ionicons name={ICONS[tone]} size={20} color={t.icon} style={styles.icon} />
        <View style={styles.body}>
          <Text style={[styles.title, { color: t.text }]}>{title}</Text>
          {message ? <Text style={[styles.message, { color: t.text }]}>{message}</Text> : null}
        </View>
      </View>
      {(primaryLabel || secondaryLabel) && (
        <View style={styles.actions}>
          {primaryLabel && onPrimary ? (
            <Pressable
              onPress={onPrimary}
              disabled={busy}
              accessibilityRole="button"
              accessibilityState={{ disabled: Boolean(busy), busy: Boolean(busy) }}
              style={({ pressed }) => [styles.primary, { backgroundColor: t.icon, opacity: busy ? 0.6 : pressed ? 0.85 : 1 }]}
            >
              {busy ? <ActivityIndicator size="small" color="#fff" /> : <Text style={styles.primaryText}>{primaryLabel}</Text>}
            </Pressable>
          ) : null}
          {secondaryLabel && onSecondary ? (
            <Pressable onPress={onSecondary} accessibilityRole="button" style={styles.secondary}>
              <Text style={[styles.secondaryText, { color: t.text }]}>{secondaryLabel}</Text>
            </Pressable>
          ) : null}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: RADIUS.md, padding: SPACE.lg, marginBottom: SPACE.md, gap: SPACE.md },
  row: { flexDirection: "row", alignItems: "flex-start" },
  icon: { marginTop: 1, marginRight: SPACE.sm },
  body: { flex: 1, gap: SPACE.xs },
  title: { ...TYPE.bodyLg, fontFamily: FONTS.bold },
  message: { ...TYPE.body, fontFamily: FONTS.regular },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm, paddingLeft: 28 },
  primary: { minHeight: 44, paddingHorizontal: SPACE.lg, borderRadius: RADIUS.sm, alignItems: "center", justifyContent: "center" },
  primaryText: { ...TYPE.body, fontFamily: FONTS.semiBold, color: "#fff" },
  secondary: { minHeight: 44, paddingHorizontal: SPACE.md, justifyContent: "center" },
  secondaryText: { ...TYPE.body, fontFamily: FONTS.semiBold, textDecorationLine: "underline" },
});
