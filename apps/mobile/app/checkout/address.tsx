import { useState, useEffect } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { serviceAreaApi, societyApi } from "@/lib/api";
import { useCartStore, useCheckoutStore, useLocationStore } from "@/store";
import { BRAND, INK, LINE, MUTED, PrimaryButton, Screen, SecondaryButton, errorMessage, triggerHaptic } from "@/ui";

function Field({
  label,
  value,
  onChangeText,
  placeholder,
  keyboardType,
  maxLength,
  error,
}: {
  label: string;
  value: string;
  onChangeText: (v: string) => void;
  placeholder?: string;
  keyboardType?: "default" | "number-pad";
  maxLength?: number;
  error?: string | undefined;
}) {
  return (
    <View style={{ marginBottom: 14 }}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        style={[styles.input, error ? styles.inputError : null]}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor="#8a9e97"
        keyboardType={keyboardType ?? "default"}
        maxLength={maxLength}
      />
      {error ? <Text style={styles.errorText}>{error}</Text> : null}
    </View>
  );
}

export default function CheckoutAddressScreen() {
  const router = useRouter();
  const selected = useLocationStore((s) => s.selectedAddress);
  const { setServiceability } = useLocationStore();
  const { address, setAddress } = useCheckoutStore();

  const [flat, setFlat] = useState(address?.flatOrHouse ?? selected?.flatOrHouse ?? "");
  const [society, setSociety] = useState(address?.societyOrBuilding ?? selected?.societyOrBuilding ?? "");
  const [locality, setLocality] = useState(address?.locality ?? selected?.locality ?? "");
  const [city, setCity] = useState(address?.city ?? selected?.city ?? "");
  const [stateName, setStateName] = useState(address?.state ?? selected?.state ?? "");
  const [pin, setPin] = useState(address?.pinCode ?? selected?.pinCode ?? "");
  const [landmark, setLandmark] = useState(address?.landmark ?? selected?.landmark ?? "");
  const [instructions, setInstructions] = useState(address?.serviceInstructions ?? selected?.serviceInstructions ?? "");
  const [bookingFor, setBookingFor] = useState<"SELF" | "SOMEONE_ELSE">(address?.bookingFor ?? selected?.bookingFor ?? "SELF");
  const [contactName, setContactName] = useState(address?.contactName ?? selected?.contactName ?? "");
  const [contactPhone, setContactPhone] = useState(address?.contactPhone ?? selected?.contactPhone ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [detectedSociety, setDetectedSociety] = useState<any | null>(null);
  const [selectedTower, setSelectedTower] = useState<string | null>(null);

  useEffect(() => {
    if (selected?.latitude && selected?.longitude) {
      societyApi
        .detect(selected.latitude, selected.longitude)
        .then((res) => {
          if (res.data?.insideSociety && res.data.society) {
            const soc = res.data.society;
            setDetectedSociety(soc);
            if (!society) setSociety(soc.name);
            if (!instructions && soc.defaultGateInstructions) {
              setInstructions(soc.defaultGateInstructions);
            }
          }
        })
        .catch(() => {});
    }
  }, [selected?.latitude, selected?.longitude]);

  const isAddressComplete = Boolean(
    (selected?.flatOrHouse || flat) &&
    (selected?.locality || locality) &&
    (selected?.city || city) &&
    (selected?.pinCode || pin)
  );
  const [showFullForm, setShowFullForm] = useState(!isAddressComplete);

  if (!selected) {
    return (
      <Screen title="Service address">
        <View style={styles.pad}>
          <Text style={styles.hint}>Choose your location first so we can confirm service availability.</Text>
          <PrimaryButton label="Choose location" onPress={() => router.replace("/location")} />
        </View>
      </Screen>
    );
  }
  const coords = selected;

  async function next() {
    const resolvedFlat = flat.trim() || selected?.flatOrHouse || "";
    const resolvedSociety = society.trim() || selected?.societyOrBuilding || "";
    const resolvedLocality = locality.trim() || selected?.locality || "";
    const resolvedCity = city.trim() || selected?.city || "";
    const resolvedState = stateName.trim() || selected?.state || "";
    const resolvedPin = pin.trim() || selected?.pinCode || "";
    const resolvedLandmark = landmark.trim() || selected?.landmark || "";
    const resolvedInstructions = instructions.trim() || selected?.serviceInstructions || "";

    const e: Record<string, string> = {};
    if (!resolvedFlat) e["flat"] = "Required";
    if (!resolvedLocality) e["locality"] = "Required";
    if (!resolvedCity) e["city"] = "Required";
    if (!resolvedState) e["state"] = "Required";
    if (!/^\d{6}$/.test(resolvedPin)) e["pin"] = "Enter a 6-digit PIN code";

    if (bookingFor === "SOMEONE_ELSE") {
      if (!contactName.trim()) e["contactName"] = "Recipient contact name is required";
      if (contactPhone.trim().replace(/\D/g, "").length < 10) e["contactPhone"] = "Enter valid 10-digit mobile number";
    }

    setErrors(e);
    if (Object.keys(e).length > 0) {
      setShowFullForm(true);
      return;
    }

    setBusy(true);
    setFormError(null);
    try {
      // Re-verify with the server — the saved location may be stale.
      const { data } = await serviceAreaApi.check(coords.latitude, coords.longitude);
      setServiceability(data);
      if (!data.isServiceable) {
        router.replace("/coming-soon");
        return;
      }
      if (data.serviceArea?.cityId) {
        useCartStore.getState().setServiceAreaId(data.serviceArea.cityId);
      }
      setAddress({
        id: selected?.id ?? "addr-checkout",
        label: selected?.label ?? "Home",
        flatOrHouse: resolvedFlat,
        societyOrBuilding: resolvedSociety,
        locality: resolvedLocality,
        city: resolvedCity,
        state: resolvedState,
        pinCode: resolvedPin,
        landmark: resolvedLandmark,
        latitude: coords.latitude,
        longitude: coords.longitude,
        isDefault: selected?.isDefault ?? false,
        gateInstructions: resolvedInstructions,
        serviceInstructions: resolvedInstructions,
        bookingFor,
        contactName: contactName.trim(),
        contactPhone: contactPhone.trim(),
      });
      router.push("/checkout/schedule");
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen
      title="Service address"
      footer={
        <>
          {formError ? <Text style={styles.errorText}>{formError}</Text> : null}
          <PrimaryButton label="Continue to schedule" onPress={() => void next()} loading={busy} />
          <SecondaryButton label="Change location" onPress={() => router.push("/location")} />
        </>
      }
    >
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView contentContainerStyle={styles.pad} keyboardShouldPersistTaps="handled">
          {/* Confirmed Address Card */}
          <View style={styles.confirmedAddressCard}>
            <View style={styles.confirmedAddressHeader}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
                <Ionicons name="location-sharp" size={18} color={BRAND} />
                <Text style={styles.confirmedLabel}>
                  {selected?.label || "Home"}
                </Text>
              </View>
              <TouchableOpacity onPress={() => router.push("/location")} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                <Text style={styles.changeAddressLink}>Change</Text>
              </TouchableOpacity>
            </View>

            <Text style={styles.confirmedFullText}>
              {[
                flat.trim() || selected?.flatOrHouse,
                society.trim() || selected?.societyOrBuilding,
                locality.trim() || selected?.locality,
                city.trim() || selected?.city,
                pin.trim() || selected?.pinCode,
              ]
                .filter(Boolean)
                .join(", ")}
            </Text>

            {!showFullForm ? (
              <TouchableOpacity
                style={styles.editDetailsBtn}
                onPress={() => setShowFullForm(true)}
                activeOpacity={0.8}
              >
                <Ionicons name="create-outline" size={14} color={BRAND} />
                <Text style={styles.editDetailsText}>Edit address or add instructions</Text>
              </TouchableOpacity>
            ) : null}
          </View>

          {/* Who is this booking for? */}
          <Text style={styles.label}>Who is this booking for?</Text>
          <View style={styles.toggleRow}>
            <TouchableOpacity
              style={[styles.toggleBtn, bookingFor === "SELF" && styles.toggleBtnActive]}
              onPress={() => {
                triggerHaptic("light");
                setBookingFor("SELF");
              }}
            >
              <Ionicons name="person" size={14} color={bookingFor === "SELF" ? "#fff" : "#475569"} />
              <Text style={[styles.toggleBtnText, bookingFor === "SELF" && styles.toggleBtnTextActive]}>
                For Myself
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.toggleBtn, bookingFor === "SOMEONE_ELSE" && styles.toggleBtnActive]}
              onPress={() => {
                triggerHaptic("light");
                setBookingFor("SOMEONE_ELSE");
              }}
            >
              <Ionicons name="people" size={14} color={bookingFor === "SOMEONE_ELSE" ? "#fff" : "#475569"} />
              <Text style={[styles.toggleBtnText, bookingFor === "SOMEONE_ELSE" && styles.toggleBtnTextActive]}>
                Someone Else
              </Text>
            </TouchableOpacity>
          </View>

          {bookingFor === "SOMEONE_ELSE" && (
            <View style={styles.recipientBox}>
              <Field
                label="Recipient Contact Name *"
                value={contactName}
                onChangeText={setContactName}
                placeholder="e.g. Rahul Sharma"
                error={errors["contactName"]}
              />
              <Field
                label="Recipient Mobile Number *"
                value={contactPhone}
                onChangeText={setContactPhone}
                placeholder="10-digit mobile number"
                keyboardType="number-pad"
                maxLength={10}
                error={errors["contactPhone"]}
              />
              <Text style={styles.recipientNote}>
                Our service specialist will contact this person when arriving at the doorstep.
              </Text>
            </View>
          )}

          {showFullForm && (
            <View style={{ marginTop: 4 }}>
              {/* Gated Society Micro-Geofence Card */}
              {detectedSociety && (
                <View style={styles.societyCard}>
                  <View style={styles.societyHeader}>
                    <View style={styles.societyIconBadge}>
                      <Ionicons name="business" size={16} color="#0D5C58" />
                    </View>
                    <View style={{ flex: 1, marginLeft: 8 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                        <Text style={styles.societyName}>{detectedSociety.name}</Text>
                        <View style={styles.societyVerifiedBadge}>
                          <Ionicons name="shield-checkmark" size={10} color="#0D5C58" />
                          <Text style={styles.societyVerifiedText}>Geofenced</Text>
                        </View>
                      </View>
                      <Text style={styles.societySub}>{detectedSociety.locality}, {detectedSociety.city}</Text>
                    </View>
                  </View>

                  {/* Society Gate Entry Protocol */}
                  <View style={styles.gateNotice}>
                    <Ionicons name="key-outline" size={14} color="#0F766E" />
                    <Text style={styles.gateNoticeText}>
                      {detectedSociety.gateEntrySystem?.replace(/_/g, " ")} • {detectedSociety.defaultGateInstructions}
                    </Text>
                  </View>

                  {/* Tower / Wing Quick Selector */}
                  {Array.isArray(detectedSociety.towers) && detectedSociety.towers.length > 0 && (
                    <View style={{ marginTop: 8 }}>
                      <Text style={styles.towerLabel}>Select Tower / Wing:</Text>
                      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.towerChipsRow}>
                        {detectedSociety.towers.map((t: any, idx: number) => {
                          const isSelected = selectedTower === t.name;
                          return (
                            <TouchableOpacity
                              key={idx}
                              style={[styles.towerChip, isSelected && styles.towerChipActive]}
                              onPress={() => {
                                setSelectedTower(t.name);
                                if (!flat.includes(t.name)) {
                                  setFlat(flat ? `${t.name}, ${flat}` : t.name);
                                }
                              }}
                            >
                              <Text style={[styles.towerChipText, isSelected && styles.towerChipTextActive]}>
                                {t.name}
                              </Text>
                            </TouchableOpacity>
                          );
                        })}
                      </ScrollView>
                    </View>
                  )}
                </View>
              )}

              <Field label="Flat / House no. *" value={flat} onChangeText={setFlat} error={errors["flat"]} />
              <Field label="Society / Building" value={society} onChangeText={setSociety} />
              <Field label="Locality *" value={locality} onChangeText={setLocality} error={errors["locality"]} />
              <Field label="City *" value={city} onChangeText={setCity} error={errors["city"]} />
              <Field label="State *" value={stateName} onChangeText={setStateName} error={errors["state"]} />
              <Field
                label="PIN code *"
                value={pin}
                onChangeText={setPin}
                keyboardType="number-pad"
                maxLength={6}
                error={errors["pin"]}
              />
              <Field label="Landmark" value={landmark} onChangeText={setLandmark} />
              <Field
                label="Service instructions"
                value={instructions}
                onChangeText={setInstructions}
                placeholder="Gate code, parking, pets…"
                maxLength={500}
              />
            </View>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  pad: { padding: 16, gap: 4 },
  confirmedAddressCard: {
    backgroundColor: "#fff",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: LINE,
    padding: 14,
    marginBottom: 16,
  },
  confirmedAddressHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 6,
  },
  confirmedLabel: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  changeAddressLink: {
    fontSize: 13,
    fontFamily: "Inter_700Bold",
    color: BRAND,
  },
  confirmedFullText: {
    fontSize: 13,
    fontFamily: "Inter_500Medium",
    color: INK,
    lineHeight: 18,
  },
  editDetailsBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 10,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: "#F1F5F9",
  },
  editDetailsText: {
    fontSize: 12,
    fontFamily: "Inter_600SemiBold",
    color: BRAND,
  },
  hint: { fontSize: 14, fontFamily: "Inter_400Regular", color: MUTED, marginBottom: 16 },
  label: { fontSize: 13, fontFamily: "Inter_600SemiBold", color: INK, marginBottom: 6 },
  input: {
    backgroundColor: "#fff", borderRadius: 12, borderWidth: 1, borderColor: LINE,
    paddingHorizontal: 14, paddingVertical: 12, fontSize: 14, fontFamily: "Inter_500Medium", color: INK,
  },
  inputError: { borderColor: "#b91c1c" },
  errorText: { marginTop: 4, fontSize: 12, fontFamily: "Inter_500Medium", color: "#b91c1c" },
  toggleRow: {
    flexDirection: "row",
    gap: 10,
    marginBottom: 14,
  },
  toggleBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: "#F1F5F9",
    borderWidth: 1,
    borderColor: LINE,
  },
  toggleBtnActive: {
    backgroundColor: BRAND,
    borderColor: BRAND,
  },
  toggleBtnText: {
    fontSize: 12,
    fontFamily: "Inter_600SemiBold",
    color: "#475569",
  },
  toggleBtnTextActive: {
    color: "#fff",
  },
  recipientBox: {
    backgroundColor: "#F8FAF9",
    borderWidth: 1,
    borderColor: "#E2E8F0",
    borderRadius: 12,
    padding: 12,
    marginBottom: 14,
  },
  recipientNote: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    color: "#64748B",
    marginTop: 4,
    lineHeight: 15,
  },
  societyCard: {
    backgroundColor: "#F0FDFA",
    borderWidth: 1.5,
    borderColor: "#99F6E4",
    borderRadius: 14,
    padding: 12,
    marginBottom: 14,
  },
  societyHeader: {
    flexDirection: "row",
    alignItems: "center",
  },
  societyIconBadge: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: "#CCFBF1",
    alignItems: "center",
    justifyContent: "center",
  },
  societyName: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    color: "#0F766E",
  },
  societyVerifiedBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    backgroundColor: "#CCFBF1",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  societyVerifiedText: {
    fontSize: 10,
    fontFamily: "Inter_700Bold",
    color: "#0D5C58",
  },
  societySub: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    color: "#115E59",
    marginTop: 1,
  },
  gateNotice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#ECFDF5",
    borderWidth: 1,
    borderColor: "#A7F3D0",
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 5,
    marginTop: 8,
  },
  gateNoticeText: {
    fontSize: 11,
    fontFamily: "Inter_500Medium",
    color: "#065F46",
    flex: 1,
  },
  towerLabel: {
    fontSize: 11,
    fontFamily: "Inter_600SemiBold",
    color: "#0F766E",
    marginBottom: 4,
  },
  towerChipsRow: {
    flexDirection: "row",
    gap: 6,
  },
  towerChip: {
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#99F6E4",
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  towerChipActive: {
    backgroundColor: "#0D5C58",
    borderColor: "#0D5C58",
  },
  towerChipText: {
    fontSize: 12,
    fontFamily: "Inter_600SemiBold",
    color: "#0D5C58",
  },
  towerChipTextActive: {
    color: "#FFFFFF",
  },
});
