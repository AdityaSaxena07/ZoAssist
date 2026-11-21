import { View, Text, TouchableOpacity, StyleSheet } from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocationStore } from "@/store";

const BRAND = "#0f5c44";

export default function ComingSoonScreen() {
  const router = useRouter();
  const { serviceability, selectedAddress } = useLocationStore();

  const isPaused = serviceability?.isPaused ?? false;
  const place = selectedAddress ? `${selectedAddress.locality}, ${selectedAddress.city}` : "your area";

  return (
    <SafeAreaView style={styles.container}>
      <TouchableOpacity style={styles.closeBtn} onPress={() => router.back()}>
        <Ionicons name="close" size={22} color="#1a2e28" />
      </TouchableOpacity>

      <View style={styles.body}>
        <View style={styles.iconWrap}>
          <Ionicons name={isPaused ? "pause-circle-outline" : "time-outline"} size={44} color={BRAND} />
        </View>

        <Text style={styles.title}>
          {isPaused ? "Bookings are paused" : "Coming Soon in Your Area"}
        </Text>
        <Text style={styles.desc}>
          {isPaused
            ? `Bookings are temporarily unavailable in ${place}. Please check back shortly.`
            : `ZoAssist is not accepting bookings in ${place} just yet. Tell us you're interested and we'll let you know when we launch.`}
        </Text>

        {!isPaused && (
          <TouchableOpacity
            style={styles.primaryBtn}
            onPress={() =>
              router.push({
                pathname: "/waitlist" as any,
                params: {
                  locality: selectedAddress?.locality || selectedAddress?.societyOrBuilding || "",
                  city: selectedAddress?.city || "",
                  pinCode: selectedAddress?.pinCode || "",
                },
              })
            }
            activeOpacity={0.85}
          >
            <Text style={styles.primaryText}>Notify me when available</Text>
          </TouchableOpacity>
        )}

        <TouchableOpacity
          style={styles.coverageLinkBtn}
          onPress={() => router.push("/service-areas" as any)}
          activeOpacity={0.85}
        >
          <Ionicons name="map-outline" size={16} color={BRAND} style={{ marginRight: 6 }} />
          <Text style={styles.coverageLinkText}>View where ZoAssist is currently live</Text>
        </TouchableOpacity>

        <TouchableOpacity style={styles.secondaryBtn} onPress={() => router.push("/location")}>
          <Text style={styles.secondaryText}>Try a different location</Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#fff" },
  closeBtn: { alignSelf: "flex-start", padding: 16 },
  body: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 32, paddingBottom: 64, gap: 14 },
  iconWrap: { width: 88, height: 88, borderRadius: 44, backgroundColor: "#e8f5ef", alignItems: "center", justifyContent: "center", marginBottom: 8 },
  title: { fontSize: 24, fontFamily: "Inter_700Bold", color: "#1a2e28", textAlign: "center", letterSpacing: -0.4 },
  desc: { fontSize: 15, fontFamily: "Inter_400Regular", color: "#64736e", textAlign: "center", lineHeight: 22 },
  primaryBtn: { width: "100%", backgroundColor: BRAND, paddingVertical: 15, borderRadius: 14, alignItems: "center", marginTop: 12 },
  primaryText: { fontSize: 15, fontFamily: "Inter_700Bold", color: "#fff" },
  secondaryBtn: { paddingVertical: 12 },
  secondaryText: { fontSize: 14, fontFamily: "Inter_600SemiBold", color: BRAND },
  coverageLinkBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 10,
    marginTop: 4,
  },
  coverageLinkText: { fontSize: 14, fontFamily: "Inter_600SemiBold", color: BRAND },
});
