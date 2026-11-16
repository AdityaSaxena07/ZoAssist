import { StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { BRAND, Card, INK, MUTED, PrimaryButton, SecondaryButton } from "@/ui";

export default function CheckoutConfirmationScreen() {
  const router = useRouter();
  const { bookingId } = useLocalSearchParams<{ bookingId: string }>();

  return (
    <SafeAreaView style={styles.container} edges={["top", "bottom"]}>
      <View style={styles.content}>
        <View style={styles.iconCircle}>
          <Ionicons name="checkmark-circle" size={80} color={BRAND} />
        </View>

        <Text style={styles.title}>Booking Confirmed!</Text>
        <Text style={styles.subtitle}>
          Thank you for choosing ZoAssist. We have received your order and are dispatching your specialist.
        </Text>

        {bookingId ? (
          <Card style={styles.refCard}>
            <Text style={styles.refLabel}>BOOKING REFERENCE</Text>
            <Text style={styles.refValue}>{bookingId}</Text>
          </Card>
        ) : null}

        <View style={styles.infoBox}>
          <Ionicons name="time-outline" size={20} color={BRAND} />
          <Text style={styles.infoText}>
            You will receive live status updates as your specialist is assigned and arrives at your address.
          </Text>
        </View>
      </View>

      <View style={styles.footer}>
        {bookingId ? (
          <PrimaryButton
            label="View Booking Details"
            onPress={() => router.replace(`/booking/${bookingId}`)}
          />
        ) : null}
        <SecondaryButton
          label="Back to Home"
          onPress={() => router.replace("/(tabs)/home")}
        />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#f8faf9" },
  content: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
    gap: 16,
  },
  iconCircle: {
    width: 100,
    height: 100,
    borderRadius: 50,
    backgroundColor: "#e8f5ef",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 8,
  },
  title: {
    fontSize: 26,
    fontFamily: "Inter_700Bold",
    color: INK,
    textAlign: "center",
  },
  subtitle: {
    fontSize: 14,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    textAlign: "center",
    lineHeight: 22,
    maxWidth: 320,
  },
  refCard: {
    width: "100%",
    alignItems: "center",
    paddingVertical: 18,
    marginTop: 8,
  },
  refLabel: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: MUTED,
    letterSpacing: 1.2,
  },
  refValue: {
    marginTop: 6,
    fontSize: 18,
    fontFamily: "Inter_700Bold",
    color: INK,
    letterSpacing: 0.5,
  },
  infoBox: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#fff",
    borderRadius: 12,
    padding: 16,
    gap: 12,
    borderWidth: 1,
    borderColor: "#e4ece8",
    marginTop: 8,
  },
  infoText: {
    flex: 1,
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    color: INK,
    lineHeight: 18,
  },
  footer: {
    padding: 20,
    gap: 8,
    backgroundColor: "#fff",
    borderTopWidth: 1,
    borderTopColor: "#e4ece8",
  },
});
