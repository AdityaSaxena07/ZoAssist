import React, { useState } from "react";
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
} from "react-native";
import { useRouter, useLocalSearchParams } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { useAuthStore, useLocationStore, useCartStore } from "@/store";
import { waitlistApi } from "@/lib/api";

const BRAND = "#0f5c44";
const INK = "#1a2e28";
const MUTED = "#64736e";
const LINE = "#e2e8f0";
const SURFACE = "#f8faf9";

const AVAILABLE_SERVICES = [
  { id: "cleaning", name: "Everyday Cleaning", icon: "🧹" },
  { id: "kitchen", name: "Kitchen Cleaning", icon: "🍳" },
  { id: "bathroom", name: "Bathroom Cleaning", icon: "🧼" },
  { id: "utensils", name: "Utensil Washing", icon: "🍽️" },
  { id: "laundry", name: "Laundry & Ironing", icon: "👔" },
  { id: "cooking", name: "Home Cook", icon: "🍲" },
  { id: "society", name: "Society & Gate Pass", icon: "🏢" },
];

export default function WaitlistScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ locality?: string; city?: string; pinCode?: string; service?: string }>();
  const { selectedAddress } = useLocationStore();
  const { phone: authPhone, displayName: authName, uid } = useAuthStore();
  const { items: cartItems } = useCartStore();

  const [locality, setLocality] = useState(
    params.locality || selectedAddress?.locality || selectedAddress?.societyOrBuilding || "",
  );
  const [city, setCity] = useState(params.city || selectedAddress?.city || "Delhi NCR");
  const [pinCode, setPinCode] = useState(params.pinCode || selectedAddress?.pinCode || "");
  const [name, setName] = useState(authName || "");
  const [phone, setPhone] = useState(authPhone || "");
  const [email, setEmail] = useState("");
  const [selectedServices, setSelectedServices] = useState<string[]>(() => {
    if (params.service) return [params.service];
    if (cartItems.length > 0) {
      return Array.from(new Set(cartItems.map((i) => i.serviceId)));
    }
    return ["cleaning"];
  });
  const [consentGiven, setConsentGiven] = useState(true);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSuccess, setIsSuccess] = useState(false);
  const [successNotice, setSuccessNotice] = useState<string>("");
  const [isDuplicate, setIsDuplicate] = useState(false);

  const toggleService = (id: string) => {
    setSelectedServices((prev) =>
      prev.includes(id) ? prev.filter((s) => s !== id) : [...prev, id],
    );
  };

  const handleSubmit = async () => {
    setErrorMessage(null);

    const cleanLocality = locality.trim();
    const cleanCity = city.trim();
    const cleanPhone = phone.trim();
    const cleanEmail = email.trim();
    const cleanPin = pinCode.trim();

    if (!cleanCity) {
      setErrorMessage("Please enter your city.");
      return;
    }
    if (!cleanLocality) {
      setErrorMessage("Please enter your neighborhood, sector, or locality.");
      return;
    }
    if (!cleanPhone && !cleanEmail) {
      setErrorMessage("Provide at least a phone number or email address to receive notifications.");
      return;
    }
    if (cleanPhone && !/^[6-9]\d{9}$/.test(cleanPhone)) {
      setErrorMessage("Please enter a valid 10-digit Indian mobile number (e.g. 9876543210).");
      return;
    }
    if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErrorMessage("Please enter a valid email address.");
      return;
    }
    if (cleanPin && !/^\d{6}$/.test(cleanPin)) {
      setErrorMessage("Please enter a valid 6-digit postal pincode.");
      return;
    }
    if (!consentGiven) {
      setErrorMessage("Please confirm that you agree to receive launch updates.");
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await waitlistApi.join({
        name: name.trim() || undefined,
        phone: cleanPhone || undefined,
        email: cleanEmail || undefined,
        city: cleanCity,
        locality: cleanLocality,
        pinCode: cleanPin || undefined,
        services: selectedServices,
        customerUid: uid || undefined,
        consentGiven: true,
      });

      const message = res.data?.message || "You're on the list! We will notify you when we launch.";
      const alreadyRegistered = res.data?.alreadyRegistered ?? false;

      setIsDuplicate(alreadyRegistered);
      setSuccessNotice(message);
      setIsSuccess(true);
    } catch (err: any) {
      const errorMsg =
        err?.response?.data?.error ||
        err?.message ||
        "Could not register at this time. Please check your connection and try again.";
      setErrorMessage(typeof errorMsg === "string" ? errorMsg : "Registration failed. Please try again.");
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isSuccess) {
    return (
      <SafeAreaView style={styles.container}>
        <View style={styles.successWrapper}>
          <View style={styles.successIconCircle}>
            <Ionicons
              name={isDuplicate ? "bookmark" : "checkmark-circle"}
              size={56}
              color={BRAND}
            />
          </View>

          <Text style={styles.successTitle} accessibilityRole="header">
            {isDuplicate ? "Already Registered!" : "You're on the Priority List!"}
          </Text>

          <Text style={styles.successDesc}>
            {isDuplicate
              ? `You are already registered for launch updates in ${locality}, ${city}. We'll notify you as soon as specialists are available.`
              : `Thank you, ${name || "neighbour"}! We have recorded your interest for ${locality}, ${city}. You'll be among the first to get access when ZoAssist arrives in your area.`}
          </Text>

          <View style={styles.summaryCard}>
            <View style={styles.summaryRow}>
              <Ionicons name="location-outline" size={18} color={BRAND} />
              <Text style={styles.summaryText}>
                {locality}, {city} {pinCode ? `(${pinCode})` : ""}
              </Text>
            </View>
            {phone ? (
              <View style={styles.summaryRow}>
                <Ionicons name="call-outline" size={18} color={BRAND} />
                <Text style={styles.summaryText}>Notification via SMS / WhatsApp: {phone}</Text>
              </View>
            ) : null}
            {email ? (
              <View style={styles.summaryRow}>
                <Ionicons name="mail-outline" size={18} color={BRAND} />
                <Text style={styles.summaryText}>Notification via Email: {email}</Text>
              </View>
            ) : null}
            {selectedServices.length > 0 ? (
              <View style={styles.summaryRow}>
                <Ionicons name="construct-outline" size={18} color={BRAND} />
                <Text style={styles.summaryText}>
                  Interested in: {selectedServices.length} {selectedServices.length === 1 ? "service" : "services"}
                </Text>
              </View>
            ) : null}
          </View>

          <TouchableOpacity
            style={styles.primaryBtn}
            onPress={() => router.push("/service-areas")}
            activeOpacity={0.85}
            accessibilityRole="button"
            accessibilityLabel="Explore where ZoAssist serves"
          >
            <Ionicons name="map-outline" size={18} color="#fff" style={{ marginRight: 6 }} />
            <Text style={styles.primaryBtnText}>Explore Live Service Areas</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.secondaryBtn}
            onPress={() => router.replace("/(tabs)/home")}
            activeOpacity={0.85}
            accessibilityRole="button"
            accessibilityLabel="Return to home screen"
          >
            <Text style={styles.secondaryBtnText}>Back to Home</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container}>
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        style={{ flex: 1 }}
      >
        {/* Header */}
        <View style={styles.header}>
          <TouchableOpacity
            style={styles.backBtn}
            onPress={() => router.back()}
            accessibilityRole="button"
            accessibilityLabel="Go back"
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          >
            <Ionicons name="arrow-back" size={22} color={INK} />
          </TouchableOpacity>
          <Text style={styles.headerTitle}>Notify Me</Text>
          <View style={{ width: 36 }} />
        </View>

        <ScrollView
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          {/* Hero Banner */}
          <View style={styles.heroCard}>
            <View style={styles.heroIconBox}>
              <Ionicons name="notifications" size={28} color={BRAND} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.heroTitle}>Bring ZoAssist to Your Area</Text>
              <Text style={styles.heroSubtitle}>
                Tell us where you need domestic assistance. We prioritize our launch routes based on community demand!
              </Text>
            </View>
          </View>

          {/* Error Banner */}
          {errorMessage && (
            <View style={styles.errorBanner} accessibilityRole="alert">
              <Ionicons name="alert-circle" size={18} color="#991B1B" />
              <Text style={styles.errorText}>{errorMessage}</Text>
            </View>
          )}

          {/* Section 1: Location */}
          <View style={styles.sectionCard}>
            <Text style={styles.sectionTitle}>
              <Ionicons name="location-sharp" size={16} color={BRAND} /> Your Location
            </Text>

            <View style={styles.inputGroup}>
              <Text style={styles.inputLabel}>Neighborhood / Locality / Society *</Text>
              <TextInput
                style={styles.textInput}
                value={locality}
                onChangeText={setLocality}
                placeholder="e.g. Chander Nagar, Sector 62, Indirapuram"
                placeholderTextColor="#94A3B8"
                autoCapitalize="words"
              />
            </View>

            <View style={styles.twoColRow}>
              <View style={[styles.inputGroup, { flex: 1.2 }]}>
                <Text style={styles.inputLabel}>City *</Text>
                <TextInput
                  style={styles.textInput}
                  value={city}
                  onChangeText={setCity}
                  placeholder="e.g. Ghaziabad, Noida, Delhi"
                  placeholderTextColor="#94A3B8"
                  autoCapitalize="words"
                />
              </View>

              <View style={[styles.inputGroup, { flex: 1 }]}>
                <Text style={styles.inputLabel}>Pincode</Text>
                <TextInput
                  style={styles.textInput}
                  value={pinCode}
                  onChangeText={setPinCode}
                  placeholder="6 digits"
                  placeholderTextColor="#94A3B8"
                  keyboardType="numeric"
                  maxLength={6}
                />
              </View>
            </View>
          </View>

          {/* Section 2: Services of Interest */}
          <View style={styles.sectionCard}>
            <Text style={styles.sectionTitle}>
              <Ionicons name="sparkles" size={16} color={BRAND} /> Services You Need
            </Text>
            <Text style={styles.sectionSubtitle}>
              Select the tasks you would like to book when we launch:
            </Text>

            <View style={styles.servicesGrid}>
              {AVAILABLE_SERVICES.map((svc) => {
                const isSelected = selectedServices.includes(svc.id);
                return (
                  <TouchableOpacity
                    key={svc.id}
                    style={[styles.serviceChip, isSelected && styles.serviceChipSelected]}
                    onPress={() => toggleService(svc.id)}
                    activeOpacity={0.8}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: isSelected }}
                    accessibilityLabel={svc.name}
                  >
                    <Text style={styles.serviceChipIcon}>{svc.icon}</Text>
                    <Text style={[styles.serviceChipText, isSelected && styles.serviceChipTextSelected]}>
                      {svc.name}
                    </Text>
                    {isSelected && (
                      <Ionicons name="checkmark-circle" size={14} color="#fff" style={{ marginLeft: 4 }} />
                    )}
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>

          {/* Section 3: Contact Details */}
          <View style={styles.sectionCard}>
            <Text style={styles.sectionTitle}>
              <Ionicons name="person" size={16} color={BRAND} /> Contact Details
            </Text>
            <Text style={styles.sectionSubtitle}>
              Where should we send your launch invitation & special pre-launch coupon?
            </Text>

            <View style={styles.inputGroup}>
              <Text style={styles.inputLabel}>Your Name</Text>
              <TextInput
                style={styles.textInput}
                value={name}
                onChangeText={setName}
                placeholder="Enter your name"
                placeholderTextColor="#94A3B8"
                autoCapitalize="words"
              />
            </View>

            <View style={styles.inputGroup}>
              <Text style={styles.inputLabel}>Mobile Number * (for WhatsApp/SMS update)</Text>
              <View style={styles.phoneInputWrap}>
                <Text style={styles.phonePrefix}>+91</Text>
                <TextInput
                  style={[styles.textInput, { flex: 1, borderTopLeftRadius: 0, borderBottomLeftRadius: 0 }]}
                  value={phone}
                  onChangeText={(val) => setPhone(val.replace(/\D/g, "").slice(0, 10))}
                  placeholder="10-digit mobile number"
                  placeholderTextColor="#94A3B8"
                  keyboardType="phone-pad"
                  maxLength={10}
                />
              </View>
            </View>

            <View style={styles.inputGroup}>
              <Text style={styles.inputLabel}>Email Address (Optional)</Text>
              <TextInput
                style={styles.textInput}
                value={email}
                onChangeText={setEmail}
                placeholder="you@example.com"
                placeholderTextColor="#94A3B8"
                keyboardType="email-address"
                autoCapitalize="none"
              />
            </View>

            {/* Consent Toggle */}
            <TouchableOpacity
              style={styles.consentRow}
              onPress={() => setConsentGiven(!consentGiven)}
              activeOpacity={0.8}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: consentGiven }}
              accessibilityLabel="Agree to receive launch updates"
            >
              <Ionicons
                name={consentGiven ? "checkbox" : "square-outline"}
                size={22}
                color={consentGiven ? BRAND : MUTED}
              />
              <Text style={styles.consentText}>
                I agree to receive a one-time launch alert and occasional launch discount updates from ZoAssist via WhatsApp/SMS.
              </Text>
            </TouchableOpacity>
          </View>

          {/* Submit CTA */}
          <TouchableOpacity
            style={[styles.primaryBtn, isSubmitting && { opacity: 0.7 }]}
            onPress={handleSubmit}
            disabled={isSubmitting}
            activeOpacity={0.85}
            accessibilityRole="button"
            accessibilityLabel="Notify me when available"
          >
            {isSubmitting ? (
              <ActivityIndicator color="#fff" size="small" />
            ) : (
              <>
                <Ionicons name="notifications" size={18} color="#fff" style={{ marginRight: 8 }} />
                <Text style={styles.primaryBtnText}>Notify Me When Available</Text>
              </>
            )}
          </TouchableOpacity>

          {/* Secondary Link to Service Areas */}
          <TouchableOpacity
            style={styles.secondaryLinkRow}
            onPress={() => router.push("/service-areas")}
            activeOpacity={0.8}
            accessibilityRole="button"
            accessibilityLabel="Check which cities are currently served"
          >
            <Ionicons name="map-outline" size={15} color={BRAND} />
            <Text style={styles.secondaryLinkText}>View where ZoAssist is already live</Text>
          </TouchableOpacity>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: SURFACE },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: "#fff",
    borderBottomWidth: 1,
    borderBottomColor: LINE,
  },
  backBtn: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  headerTitle: { fontSize: 18, fontFamily: "Inter_700Bold", color: INK },
  scrollContent: { padding: 16, paddingBottom: 40, gap: 16 },

  heroCard: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#E6F4F1",
    padding: 16,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#BDE2D9",
    gap: 12,
  },
  heroIconBox: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: "#fff",
    alignItems: "center",
    justifyContent: "center",
  },
  heroTitle: { fontSize: 16, fontFamily: "Inter_700Bold", color: "#0A4638" },
  heroSubtitle: { fontSize: 13, fontFamily: "Inter_400Regular", color: "#0A4638", marginTop: 2, lineHeight: 18 },

  errorBanner: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FEE2E2",
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#FCA5A5",
    gap: 8,
  },
  errorText: { flex: 1, fontSize: 13, fontFamily: "Inter_500Medium", color: "#991B1B", lineHeight: 18 },

  sectionCard: {
    backgroundColor: "#fff",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: LINE,
    padding: 16,
    gap: 12,
  },
  sectionTitle: { fontSize: 15, fontFamily: "Inter_700Bold", color: INK },
  sectionSubtitle: { fontSize: 13, fontFamily: "Inter_400Regular", color: MUTED, marginTop: -4 },

  inputGroup: { gap: 6 },
  inputLabel: { fontSize: 12, fontFamily: "Inter_600SemiBold", color: INK },
  textInput: {
    backgroundColor: "#fff",
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    fontFamily: "Inter_400Regular",
    color: INK,
  },
  twoColRow: { flexDirection: "row", gap: 10 },
  phoneInputWrap: { flexDirection: "row", alignItems: "center" },
  phonePrefix: {
    backgroundColor: "#F1F5F9",
    borderWidth: 1,
    borderColor: LINE,
    borderRightWidth: 0,
    borderTopLeftRadius: 10,
    borderBottomLeftRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 11,
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
    color: INK,
  },

  servicesGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 4 },
  serviceChip: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 20,
    backgroundColor: "#F1F5F9",
    borderWidth: 1,
    borderColor: LINE,
  },
  serviceChipSelected: { backgroundColor: BRAND, borderColor: BRAND },
  serviceChipIcon: { fontSize: 14, marginRight: 6 },
  serviceChipText: { fontSize: 12, fontFamily: "Inter_500Medium", color: INK },
  serviceChipTextSelected: { color: "#fff", fontFamily: "Inter_600SemiBold" },

  consentRow: { flexDirection: "row", alignItems: "flex-start", gap: 10, marginTop: 4 },
  consentText: { flex: 1, fontSize: 12, fontFamily: "Inter_400Regular", color: MUTED, lineHeight: 18 },

  primaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: BRAND,
    paddingVertical: 15,
    borderRadius: 14,
    marginTop: 4,
  },
  primaryBtnText: { fontSize: 15, fontFamily: "Inter_700Bold", color: "#fff" },

  secondaryLinkRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 10,
  },
  secondaryLinkText: { fontSize: 14, fontFamily: "Inter_600SemiBold", color: BRAND },

  /* Success View */
  successWrapper: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 28,
    gap: 16,
  },
  successIconCircle: {
    width: 96,
    height: 96,
    borderRadius: 48,
    backgroundColor: "#E6F4F1",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 8,
  },
  successTitle: { fontSize: 22, fontFamily: "Inter_700Bold", color: INK, textAlign: "center" },
  successDesc: {
    fontSize: 14,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    textAlign: "center",
    lineHeight: 22,
  },
  summaryCard: {
    width: "100%",
    backgroundColor: "#fff",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: LINE,
    padding: 16,
    gap: 10,
    marginVertical: 8,
  },
  summaryRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  summaryText: { flex: 1, fontSize: 13, fontFamily: "Inter_500Medium", color: INK },
  secondaryBtn: { paddingVertical: 12 },
  secondaryBtnText: { fontSize: 14, fontFamily: "Inter_600SemiBold", color: BRAND },
});
