import { useState, useEffect } from "react";
import {
  FlatList,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  ActivityIndicator,
  Alert,
  Switch,
  Platform,
} from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import * as Location from "expo-location";
import { serviceAreaApi, userApi } from "@/lib/api";
import { useAuthStore, useLocationStore } from "@/store";
import { BRAND, INK, LINE, MUTED, SURFACE, PrimaryButton, Screen, errorMessage, triggerHaptic } from "@/ui";
import { detectUserCoordinates, reverseGeocodeCoordinates } from "@/lib/location";
import type { SavedAddress } from "@zoassist/shared";

const NOMINATIM = "https://nominatim.openstreetmap.org";
const HEADERS = { "User-Agent": "ZoAssist/0.1 (customer app)", "Accept-Language": "en" };

interface Place {
  id: string;
  title: string;
  subtitle: string;
  latitude: number;
  longitude: number;
  locality: string;
  city: string;
  state: string;
  pinCode: string;
}

interface NominatimResult {
  place_id: number;
  lat: string;
  lon: string;
  display_name: string;
  address?: Record<string, string>;
}

function toPlace(r: NominatimResult): Place {
  const a = r.address ?? {};
  const rawLocality =
    a["residential"] ?? a["neighbourhood"] ?? a["suburb"] ?? a["village"] ?? a["town"] ?? a["city_district"] ?? "";
  const city = a["city"] ?? a["town"] ?? a["village"] ?? a["county"] ?? a["state_district"] ?? "";
  const state = a["state"] ?? a["province"] ?? "";
  const pinCode = (a["postcode"] ?? "").replace(/\s/g, "");
  const parts = r.display_name.split(", ");
  const title = (rawLocality || parts[0] || "Selected Location").trim();
  const subtitle = [city, state, pinCode ? `PIN ${pinCode}` : ""].filter(Boolean).join(", ");
  return {
    id: String(r.place_id),
    title,
    subtitle: subtitle || r.display_name,
    latitude: Number(r.lat),
    longitude: Number(r.lon),
    locality: rawLocality || (parts[0] ?? ""),
    city,
    state,
    pinCode,
  };
}

export default function LocationScreen() {
  const router = useRouter();
  const { firebaseToken } = useAuthStore();
  const {
    savedAddresses,
    setSavedAddresses,
    addSavedAddress,
    removeSavedAddress,
    setDefaultSavedAddress,
    selectedAddress,
    setSelectedAddress,
    setServiceability,
  } = useLocationStore();

  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Place[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Direct Add Address Modal state & form fields
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [label, setLabel] = useState<"Home" | "Work" | "Other">("Home");
  const [customLabel, setCustomLabel] = useState("");
  const [flatOrHouse, setFlatOrHouse] = useState("");
  const [towerOrWing, setTowerOrWing] = useState("");
  const [floor, setFloor] = useState("");
  const [societyOrBuilding, setSocietyOrBuilding] = useState("");
  const [locality, setLocality] = useState("");
  const [landmark, setLandmark] = useState("");
  const [entryGate, setEntryGate] = useState("");
  const [city, setCity] = useState("");
  const [pinCode, setPinCode] = useState("");
  const [gateInstructions, setGateInstructions] = useState("");
  const [isDefault, setIsDefault] = useState(false);
  const [coords, setCoords] = useState<{ lat: number; lng: number }>({ lat: 0, lng: 0 });
  const [modalError, setModalError] = useState<string | null>(null);
  const [isSavingAddress, setIsSavingAddress] = useState(false);
  const [addressToDelete, setAddressToDelete] = useState<SavedAddress | null>(null);
  const [isDeletingAddress, setIsDeletingAddress] = useState(false);

  // Fetch saved addresses from server if logged in
  useEffect(() => {
    if (!firebaseToken) return;
    let mounted = true;
    userApi
      .getAddresses(firebaseToken)
      .then((res) => {
        if (mounted && res.data && res.data.length > 0) {
          setSavedAddresses(res.data);
        }
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [firebaseToken]);

  function handleOpenDirectAdd(initialPlace?: Place) {
    setModalError(null);
    setTowerOrWing("");
    setFloor("");
    setEntryGate("");
    if (initialPlace) {
      setFlatOrHouse("");
      setSocietyOrBuilding(initialPlace.title);
      setLocality(initialPlace.locality || initialPlace.title);
      setCity(initialPlace.city || "");
      setPinCode(initialPlace.pinCode || "");
      setCoords({ lat: initialPlace.latitude, lng: initialPlace.longitude });
    } else {
      setLabel("Home");
      setCustomLabel("");
      setFlatOrHouse("");
      setSocietyOrBuilding("");
      setLocality("");
      setLandmark("");
      setCity("");
      setPinCode("");
      setGateInstructions("");
      setIsDefault(savedAddresses.length === 0);
      void detectUserCoordinates().then((loc) => {
        setCoords({ lat: loc.latitude, lng: loc.longitude });
        void reverseGeocodeCoordinates(loc.latitude, loc.longitude).then((geo) => {
          // Do not prefill flat or society/building name; user fills these accurately
          setLocality(geo.locality);
          setCity(geo.city);
          setPinCode(geo.pinCode);
        });
      });
    }
    setIsAddModalOpen(true);
  }

  async function handleSaveAddress(selectImmediately = false) {
    if (!flatOrHouse.trim()) {
      setModalError("Please enter house, flat or villa number.");
      return;
    }
    if (!locality.trim()) {
      setModalError("Please enter locality or area.");
      return;
    }
    if (!pinCode.trim() || pinCode.trim().length !== 6) {
      setModalError("Please enter a valid 6-digit PIN code.");
      return;
    }

    setIsSavingAddress(true);
    setModalError(null);
    triggerHaptic("medium");

    try {
      const { data: servData } = await serviceAreaApi.check(coords.lat, coords.lng);

      const addressLabel = label === "Other" && customLabel.trim() ? customLabel.trim() : label;

      const buildingParts = [
        societyOrBuilding.trim(),
        towerOrWing.trim() ? `Tower/Block ${towerOrWing.trim()}` : "",
        floor.trim() ? `Floor ${floor.trim()}` : "",
      ].filter(Boolean);

      const instructionParts = [
        entryGate.trim() ? `Entry: ${entryGate.trim()}` : "",
        gateInstructions.trim(),
      ].filter(Boolean);

      const newAddress: SavedAddress = {
        id: `addr-${Date.now()}`,
        label: addressLabel,
        flatOrHouse: flatOrHouse.trim(),
        societyOrBuilding: buildingParts.join(", "),
        locality: locality.trim(),
        city: city.trim() || locality.trim() || "NCR",
        state: "Uttar Pradesh",
        pinCode: pinCode.trim(),
        landmark: landmark.trim(),
        latitude: coords.lat,
        longitude: coords.lng,
        isDefault: isDefault || savedAddresses.length === 0,
        gateInstructions: instructionParts.join(". "),
        serviceInstructions: instructionParts.join(". "),
      };

      // Persist to backend MongoDB if authenticated
      if (firebaseToken) {
        try {
          const res = await userApi.saveAddress(newAddress, firebaseToken);
          if (res.data && res.data.id) {
            newAddress.id = res.data.id;
          }
        } catch {
          // Keep local address id if offline
        }
      }

      // Add to multi-address store
      addSavedAddress(newAddress);
      triggerHaptic("success");

      if (selectImmediately) {
        setSelectedAddress(newAddress);
        setServiceability(servData);
        setIsAddModalOpen(false);

        if (servData.isServiceable) {
          if (router.canGoBack()) {
            router.back();
          } else {
            router.replace("/(tabs)/home");
          }
        } else {
          router.replace("/coming-soon");
        }
      } else {
        // Saved to list, keep on screen so user can manage & add more addresses
        setIsAddModalOpen(false);
        Alert.alert(
          "Service Address Saved",
          `"${newAddress.label}" service address added. You can select it for service anytime.`,
        );
      }
    } catch (e) {
      setModalError(errorMessage(e, "Could not confirm serviceability. Please check the address."));
    } finally {
      setIsSavingAddress(false);
    }
  }

  async function handleSelectExistingAddress(addr: SavedAddress) {
    setBusy(true);
    setError(null);
    triggerHaptic("light");
    try {
      const { data } = await serviceAreaApi.check(addr.latitude, addr.longitude);
      setSelectedAddress(addr);
      setServiceability(data);
      if (data.isServiceable) {
        if (router.canGoBack()) {
          router.back();
        } else {
          router.replace("/(tabs)/home");
        }
      } else {
        router.replace("/coming-soon");
      }
    } catch (e) {
      setError(errorMessage(e, "Could not check service availability."));
    } finally {
      setBusy(false);
    }
  }

  async function handleSetDefaultAddress(addr: SavedAddress) {
    triggerHaptic("medium");
    setDefaultSavedAddress(addr.id);
    if (firebaseToken) {
      void userApi.setDefaultAddress(addr.id, firebaseToken).catch(() => {});
    }
  }

  function handleDeleteAddress(addr: SavedAddress) {
    triggerHaptic("medium");
    setAddressToDelete(addr);
  }

  async function confirmDeleteAddress() {
    if (!addressToDelete) return;
    setIsDeletingAddress(true);
    triggerHaptic("medium");
    try {
      const id = addressToDelete.id;
      removeSavedAddress(id);
      if (firebaseToken) {
        void userApi.deleteAddress(id, firebaseToken).catch(() => {});
      }
      triggerHaptic("success");
    } finally {
      setIsDeletingAddress(false);
      setAddressToDelete(null);
    }
  }

  async function search() {
    const q = query.trim();
    if (q.length < 2) {
      setError("Type at least 2 characters to search.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const url = `${NOMINATIM}/search?format=jsonv2&addressdetails=1&limit=8&countrycodes=in&q=${encodeURIComponent(q)}`;
      const res = await fetch(url, { headers: HEADERS });
      if (!res.ok) throw new Error("Location search is unavailable right now.");
      const json = (await res.json()) as NominatimResult[];
      setResults(json.map(toPlace));
      if (json.length === 0) setError("No matching places found. Try a nearby landmark or area.");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function useCurrent() {
    setBusy(true);
    setError(null);
    try {
      const loc = await detectUserCoordinates();
      const resolved = await reverseGeocodeCoordinates(loc.latitude, loc.longitude);
      setSelectedAddress({
        id: `addr-${Date.now()}`,
        label: "Home",
        flatOrHouse: "",
        societyOrBuilding: "",
        locality: resolved.locality,
        city: resolved.city,
        state: resolved.state,
        pinCode: resolved.pinCode,
        landmark: "",
        latitude: loc.latitude,
        longitude: loc.longitude,
        isDefault: true,
        gateInstructions: "",
        serviceInstructions: "",
      });
      router.push("/location/map");
    } catch {
      router.push("/location/map");
    } finally {
      setBusy(false);
    }
  }

  function handleSelectPlaceForMap(place: Place) {
    setSelectedAddress({
      id: `addr-${Date.now()}`,
      label: "Home",
      flatOrHouse: "",
      societyOrBuilding: "",
      locality: place.locality || place.title,
      city: place.city || "",
      state: place.state || "",
      pinCode: place.pinCode || "",
      landmark: "",
      latitude: place.latitude,
      longitude: place.longitude,
      isDefault: true,
      gateInstructions: "",
      serviceInstructions: "",
    });
    router.push("/location/map");
  }

  return (
    <Screen title="Service Addresses">
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        {/* Top Explainer */}
        <View style={styles.explainerCard}>
          <Ionicons name="shield-checkmark" size={18} color={BRAND} />
          <Text style={styles.explainerText}>
            Select or add the address where verified household specialists will visit to execute your service.
          </Text>
        </View>

        {/* PRIMARY ACTION: Add Address (opens interactive map) */}
        <TouchableOpacity
          style={styles.primaryAddCard}
          onPress={() => router.push("/location/map")}
          activeOpacity={0.85}
          accessibilityRole="button"
          accessibilityLabel="Add Address"
        >
          <View style={styles.primaryAddIconCircle}>
            <Ionicons name="add" size={22} color="#fff" />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.primaryAddTitle}>Add Address</Text>
            <Text style={styles.primaryAddSub}>Select location on map & enter house/flat details</Text>
          </View>
          <Ionicons name="chevron-forward" size={18} color={BRAND} />
        </TouchableOpacity>

        {/* Quick GPS Location Detect */}
        <TouchableOpacity
          style={styles.useCurrentLocationBtn}
          onPress={() => void useCurrent()}
          disabled={busy}
          activeOpacity={0.8}
        >
          {busy ? (
            <ActivityIndicator size="small" color={BRAND} />
          ) : (
            <Ionicons name="navigate-circle" size={18} color={BRAND} />
          )}
          <Text style={styles.useCurrentLocationText}>
            {busy ? "Detecting location..." : "Use Current Location"}
          </Text>
        </TouchableOpacity>

        {/* Coverage Showcase Link */}
        <TouchableOpacity
          style={styles.coverageCard}
          onPress={() => router.push("/service-areas" as any)}
          activeOpacity={0.85}
          accessibilityRole="button"
          accessibilityLabel="Check where ZoAssist serves"
        >
          <View style={styles.coverageIconBox}>
            <Ionicons name="map-outline" size={18} color={BRAND} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.coverageCardTitle}>Where We Serve</Text>
            <Text style={styles.coverageCardSub}>Check live coverage zones and expansion plans on map</Text>
          </View>
          <Ionicons name="chevron-forward" size={16} color={BRAND} />
        </TouchableOpacity>

        {busy ? <ActivityIndicator color={BRAND} style={{ marginVertical: 14 }} /> : null}
        {error ? <Text style={styles.error}>{error}</Text> : null}

        {/* Search for a locality or landmark */}
        <View style={styles.searchRow}>
          <View style={styles.inputBox}>
            <Ionicons name="search" size={18} color="#64748B" />
            <TextInput
              style={styles.input}
              placeholder="Search locality, area or apartment..."
              placeholderTextColor="#94A3B8"
              value={query}
              onChangeText={setQuery}
              onSubmitEditing={() => void search()}
              returnKeyType="search"
            />
          </View>
          <TouchableOpacity style={styles.searchBtn} onPress={() => void search()} disabled={busy}>
            <Text style={styles.searchBtnText}>Search</Text>
          </TouchableOpacity>
        </View>

        {/* Search Results List if searched */}
        {results.length > 0 && (
          <View style={styles.sectionBox}>
            <Text style={styles.sectionHeaderTitle}>Matching Places ({results.length})</Text>
            {results.map((item) => (
              <TouchableOpacity
                key={item.id}
                style={styles.resultItem}
                onPress={() => handleSelectPlaceForMap(item)}
                disabled={busy}
              >
                <Ionicons name="location-outline" size={18} color={MUTED} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.resultTitle} numberOfLines={1}>{item.title}</Text>
                  <Text style={styles.resultSub} numberOfLines={2}>{item.subtitle}</Text>
                </View>
                <Ionicons name="chevron-forward" size={14} color="#94A3B8" />
              </TouchableOpacity>
            ))}
          </View>
        )}

        {/* ── Saved Addresses Section (Multi-Address Support) ── */}
        <View style={styles.sectionBox}>
          <View style={styles.sectionHeaderRow}>
            <Text style={styles.sectionHeaderTitle}>
              Saved Addresses {savedAddresses.length > 0 ? `(${savedAddresses.length})` : ""}
            </Text>
            {savedAddresses.length > 0 && (
              <TouchableOpacity
                style={styles.addAddressHeaderBtn}
                onPress={() => router.push("/location/map")}
                activeOpacity={0.7}
              >
                <Ionicons name="add" size={14} color={BRAND} />
                <Text style={styles.addAddressHeaderText}>Add Another</Text>
              </TouchableOpacity>
            )}
          </View>

          {savedAddresses.length === 0 ? (
            <View style={styles.noAddressBox}>
              <Ionicons name="home-outline" size={36} color="#94A3B8" />
              <Text style={styles.noAddressText}>No saved addresses yet</Text>
              <Text style={styles.noAddressSub}>
                Add your home or work address above to enable 1-tap bookings and rapid specialist dispatch.
              </Text>
              <TouchableOpacity
                style={styles.noAddressActionBtn}
                onPress={() => router.push("/location/map")}
                activeOpacity={0.8}
              >
                <Ionicons name="add-circle-outline" size={16} color="#fff" />
                <Text style={styles.noAddressActionBtnText}>Add Address Now</Text>
              </TouchableOpacity>
            </View>
          ) : (
            savedAddresses.map((addr) => {
              const isSelected = selectedAddress?.id === addr.id;
              const isHome = addr.label.toLowerCase().includes("home");
              const isWork = addr.label.toLowerCase().includes("work");

              return (
                <View
                  key={addr.id}
                  style={[
                    styles.savedCard,
                    isSelected && styles.savedCardSelected,
                  ]}
                >
                  <View style={styles.savedCardTop}>
                    <View style={styles.savedIconCircle}>
                      <Ionicons
                        name={isHome ? "home" : isWork ? "briefcase" : "location"}
                        size={16}
                        color={BRAND}
                      />
                    </View>

                    <View style={{ flex: 1 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <Text style={styles.savedLabel}>{addr.label}</Text>
                        {addr.isDefault && (
                          <View style={styles.defaultPill}>
                            <Text style={styles.defaultPillText}>Default</Text>
                          </View>
                        )}
                        {isSelected && (
                          <View style={styles.activePill}>
                            <Text style={styles.activePillText}>Active Service Address</Text>
                          </View>
                        )}
                      </View>

                      <Text style={styles.savedAddressLine} numberOfLines={2}>
                        {addr.flatOrHouse ? `${addr.flatOrHouse}, ` : ""}
                        {addr.societyOrBuilding ? `${addr.societyOrBuilding}, ` : ""}
                        {addr.locality}
                      </Text>
                      <Text style={styles.savedCityLine}>
                        {addr.city} {addr.pinCode}
                        {addr.landmark ? ` • Landmark: ${addr.landmark}` : ""}
                      </Text>

                      {addr.serviceInstructions ? (
                        <Text style={styles.savedGateNote} numberOfLines={1}>
                          Note: {addr.serviceInstructions}
                        </Text>
                      ) : null}
                    </View>

                    {/* Delete action */}
                    <TouchableOpacity
                      style={styles.deleteIconBtn}
                      onPress={() => void handleDeleteAddress(addr)}
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                      accessibilityRole="button"
                      accessibilityLabel={`Delete address ${addr.label}`}
                    >
                      <Ionicons name="trash-outline" size={17} color="#94A3B8" />
                    </TouchableOpacity>
                  </View>

                  {/* Actions Row */}
                  <View style={styles.cardActionsRow}>
                    <TouchableOpacity
                      style={[
                        styles.serviceHereBtn,
                        isSelected && styles.serviceHereBtnActive,
                      ]}
                      onPress={() => void handleSelectExistingAddress(addr)}
                      activeOpacity={0.8}
                    >
                      <Ionicons
                        name={isSelected ? "checkmark-circle" : "arrow-forward-circle-outline"}
                        size={15}
                        color={isSelected ? "#fff" : BRAND}
                      />
                      <Text
                        style={[
                          styles.serviceHereBtnText,
                          isSelected && styles.serviceHereBtnTextActive,
                        ]}
                      >
                        {isSelected ? "Active Service Address" : "Service at this Address"}
                      </Text>
                    </TouchableOpacity>

                    {!addr.isDefault && (
                      <TouchableOpacity
                        style={styles.makeDefaultBtn}
                        onPress={() => void handleSetDefaultAddress(addr)}
                        activeOpacity={0.7}
                      >
                        <Text style={styles.makeDefaultBtnText}>Set as Default</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                </View>
              );
            })
          )}
        </View>
      </ScrollView>

      {/* ── Direct Add / Edit Address Form Modal ── */}
      <Modal visible={isAddModalOpen} animationType="slide" transparent>
        <View style={styles.modalOverlay}>
          <View style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <View>
                <Text style={styles.modalTitle}>Add Service Address</Text>
                <Text style={styles.modalLocality}>Service Address • Specialist Home Visits</Text>
              </View>
              <TouchableOpacity
                onPress={() => setIsAddModalOpen(false)}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              >
                <Ionicons name="close" size={24} color={INK} />
              </TouchableOpacity>
            </View>

            <ScrollView contentContainerStyle={styles.modalScroll} keyboardShouldPersistTaps="handled">
              {/* Address Tag Selector: Home / Work / Other */}
              <Text style={styles.fieldLabel}>Save address as</Text>
              <View style={styles.tagSelectorRow}>
                {(["Home", "Work", "Other"] as const).map((t) => (
                  <TouchableOpacity
                    key={t}
                    style={[styles.tagPill, label === t && styles.tagPillActive]}
                    onPress={() => setLabel(t)}
                  >
                    <Ionicons
                      name={t === "Home" ? "home" : t === "Work" ? "briefcase" : "location"}
                      size={14}
                      color={label === t ? "#fff" : "#475569"}
                    />
                    <Text style={[styles.tagPillText, label === t && styles.tagPillTextActive]}>{t}</Text>
                  </TouchableOpacity>
                ))}
              </View>

              {label === "Other" && (
                <View style={styles.inputGroup}>
                  <Text style={styles.fieldLabel}>Custom Label (e.g. Parents, Office)</Text>
                  <TextInput
                    style={styles.modalInput}
                    placeholder="e.g., Parents' House, Studio"
                    placeholderTextColor="#94A3B8"
                    value={customLabel}
                    onChangeText={setCustomLabel}
                  />
                </View>
              )}

              {/* Flat / House / Floor (Mandatory) */}
              {/* Flat / House / Villa Number (Mandatory) */}
              <View style={styles.inputGroup}>
                <Text style={styles.fieldLabel}>House / Flat / Villa Number *</Text>
                <TextInput
                  style={styles.modalInput}
                  placeholder="e.g., Flat 402, Villa 12"
                  placeholderTextColor="#94A3B8"
                  value={flatOrHouse}
                  onChangeText={setFlatOrHouse}
                />
              </View>

              {/* Building / Society / Apartment */}
              <View style={styles.inputGroup}>
                <Text style={styles.fieldLabel}>Apartment / Society / Gated Complex</Text>
                <TextInput
                  style={styles.modalInput}
                  placeholder="e.g., ATS Greens Paradiso, Parsvnath Estate"
                  placeholderTextColor="#94A3B8"
                  value={societyOrBuilding}
                  onChangeText={setSocietyOrBuilding}
                />
              </View>

              {/* Tower / Wing & Floor for Specialist Access */}
              <View style={{ flexDirection: "row", gap: 10 }}>
                <View style={[styles.inputGroup, { flex: 1 }]}>
                  <Text style={styles.fieldLabel}>Tower / Wing / Block</Text>
                  <TextInput
                    style={styles.modalInput}
                    placeholder="e.g., Tower B"
                    placeholderTextColor="#94A3B8"
                    value={towerOrWing}
                    onChangeText={setTowerOrWing}
                  />
                </View>
                <View style={[styles.inputGroup, { flex: 1 }]}>
                  <Text style={styles.fieldLabel}>Floor</Text>
                  <TextInput
                    style={styles.modalInput}
                    placeholder="e.g., 4th Floor"
                    placeholderTextColor="#94A3B8"
                    value={floor}
                    onChangeText={setFloor}
                  />
                </View>
              </View>

              {/* Locality / Area (Mandatory) */}
              <View style={styles.inputGroup}>
                <Text style={styles.fieldLabel}>Locality / Area *</Text>
                <TextInput
                  style={styles.modalInput}
                  placeholder="e.g., Koramangala, Indirapuram, Bandra West"
                  placeholderTextColor="#94A3B8"
                  value={locality}
                  onChangeText={setLocality}
                />
              </View>

              {/* Specialist Entry Gate (Optional) */}
              <View style={styles.inputGroup}>
                <Text style={styles.fieldLabel}>Specialist Entry Gate / Gate No. (Optional)</Text>
                <TextInput
                  style={styles.modalInput}
                  placeholder="e.g., Gate 2 (Near Club House)"
                  placeholderTextColor="#94A3B8"
                  value={entryGate}
                  onChangeText={setEntryGate}
                />
              </View>

              {/* Landmark */}
              <View style={styles.inputGroup}>
                <Text style={styles.fieldLabel}>Nearby Landmark (Optional)</Text>
                <TextInput
                  style={styles.modalInput}
                  placeholder="e.g., Near Pari Chowk, Opposite Metro Station"
                  placeholderTextColor="#94A3B8"
                  value={landmark}
                  onChangeText={setLandmark}
                />
              </View>

              {/* City and PIN Code Row */}
              <View style={{ flexDirection: "row", gap: 10 }}>
                <View style={[styles.inputGroup, { flex: 1 }]}>
                  <Text style={styles.fieldLabel}>City</Text>
                  <TextInput
                    style={styles.modalInput}
                    value={city}
                    onChangeText={setCity}
                  />
                </View>
                <View style={[styles.inputGroup, { flex: 1 }]}>
                  <Text style={styles.fieldLabel}>PIN Code</Text>
                  <TextInput
                    style={styles.modalInput}
                    value={pinCode}
                    onChangeText={setPinCode}
                    keyboardType="number-pad"
                    maxLength={6}
                  />
                </View>
              </View>

              {/* Gate Instructions / Service Notes */}
              <View style={styles.inputGroup}>
                <Text style={styles.fieldLabel}>Specialist Service Instructions & Notes (Optional)</Text>
                <TextInput
                  style={[styles.modalInput, { height: 60, textAlignVertical: "top" }]}
                  placeholder="e.g., Ring bell 402. Specialist may request visitor slip at security."
                  placeholderTextColor="#94A3B8"
                  value={gateInstructions}
                  onChangeText={setGateInstructions}
                  multiline
                />
              </View>

              {/* Set as Default Address Switch */}
              <View style={styles.defaultSwitchRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.switchTitle}>Make this my default service address</Text>
                  <Text style={styles.switchSub}>Use this address automatically for household bookings</Text>
                </View>
                <Switch
                  value={isDefault}
                  onValueChange={setIsDefault}
                  trackColor={{ false: "#E2E8F0", true: BRAND }}
                  thumbColor="#fff"
                />
              </View>

              {modalError ? <Text style={styles.error}>{modalError}</Text> : null}

              {/* Dual Action Buttons */}
              <View style={styles.modalActionButtons}>
                <TouchableOpacity
                  style={styles.saveOnlyBtn}
                  onPress={() => void handleSaveAddress(false)}
                  disabled={isSavingAddress || !flatOrHouse.trim() || !locality.trim()}
                  activeOpacity={0.8}
                >
                  {isSavingAddress ? (
                    <ActivityIndicator size="small" color={BRAND} />
                  ) : (
                    <Text style={styles.saveOnlyBtnText}>Save Address</Text>
                  )}
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.saveAndSelectBtn}
                  onPress={() => void handleSaveAddress(true)}
                  disabled={isSavingAddress || !flatOrHouse.trim() || !locality.trim()}
                  activeOpacity={0.8}
                >
                  {isSavingAddress ? (
                    <ActivityIndicator size="small" color="#fff" />
                  ) : (
                    <Text style={styles.saveAndSelectBtnText}>Save & Select for Service</Text>
                  )}
                </TouchableOpacity>
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* ── Delete Address Confirmation Modal ── */}
      <Modal
        visible={!!addressToDelete}
        animationType="fade"
        transparent
        onRequestClose={() => setAddressToDelete(null)}
      >
        <View style={styles.deleteModalOverlay}>
          <View style={styles.deleteModalBox}>
            <View style={styles.deleteModalIconCircle}>
              <Ionicons name="trash-outline" size={28} color="#DC2626" />
            </View>
            <Text style={styles.deleteModalTitle}>Delete Address?</Text>
            <Text style={styles.deleteModalMessage}>
              Are you sure you want to remove{" "}
              <Text style={{ fontFamily: "Inter_700Bold", color: INK }}>
                "{addressToDelete?.label}"
              </Text>
              {addressToDelete?.flatOrHouse ? ` (${addressToDelete.flatOrHouse}, ${addressToDelete.locality})` : ` (${addressToDelete?.locality})`} from your saved addresses?
            </Text>

            <View style={styles.deleteModalButtons}>
              <TouchableOpacity
                style={styles.deleteModalCancelBtn}
                onPress={() => setAddressToDelete(null)}
                disabled={isDeletingAddress}
                activeOpacity={0.8}
              >
                <Text style={styles.deleteModalCancelText}>Cancel</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.deleteModalConfirmBtn}
                onPress={() => void confirmDeleteAddress()}
                disabled={isDeletingAddress}
                activeOpacity={0.85}
              >
                {isDeletingAddress ? (
                  <ActivityIndicator size="small" color="#fff" />
                ) : (
                  <Text style={styles.deleteModalConfirmText}>Delete Address</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </Screen>
  );
}

const styles = StyleSheet.create({
  scroll: { padding: 16, paddingBottom: 40 },
  explainerCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#E6F4F1",
    padding: 12,
    borderRadius: 12,
    marginBottom: 14,
  },
  explainerText: {
    flex: 1,
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: "#0F4A46",
    lineHeight: 16,
  },

  // Primary Add Address Card
  primaryAddCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    backgroundColor: "#FFFFFF",
    padding: 16,
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: BRAND,
    shadowColor: BRAND,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 6,
    elevation: 2,
    marginBottom: 12,
  },
  primaryAddIconCircle: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: BRAND,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryAddTitle: {
    fontSize: 15,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  primaryAddSub: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    marginTop: 2,
  },

  // Use Current Location Button
  useCurrentLocationBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: "#F1F5F9",
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#E2E8F0",
    marginBottom: 14,
  },
  useCurrentLocationText: {
    fontSize: 13,
    fontFamily: "Inter_600SemiBold",
    color: BRAND,
  },

  searchRow: { flexDirection: "row", gap: 8, marginBottom: 14 },
  inputBox: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#fff",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: LINE,
    paddingHorizontal: 12,
    height: 46,
  },
  input: { flex: 1, fontSize: 13, fontFamily: "Inter_500Medium", color: INK },
  searchBtn: {
    paddingHorizontal: 16,
    height: 46,
    borderRadius: 12,
    backgroundColor: BRAND,
    alignItems: "center",
    justifyContent: "center",
  },
  searchBtnText: { color: "#fff", fontFamily: "Inter_600SemiBold", fontSize: 13 },
  error: { marginVertical: 6, fontSize: 12, fontFamily: "Inter_500Medium", color: "#DC2626" },

  sectionBox: { marginTop: 14 },
  sectionHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 10,
  },
  sectionHeaderTitle: { fontSize: 15, fontFamily: "Inter_700Bold", color: INK },
  addAddressHeaderBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingVertical: 4,
    paddingHorizontal: 8,
  },
  addAddressHeaderText: {
    fontSize: 12.5,
    fontFamily: "Inter_700Bold",
    color: BRAND,
  },

  savedCard: {
    backgroundColor: "#fff",
    padding: 14,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: LINE,
    marginBottom: 12,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 3,
    elevation: 1,
  },
  savedCardSelected: {
    borderColor: BRAND,
    backgroundColor: "#FCFDFC",
    borderWidth: 1.5,
  },
  savedCardTop: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
  },
  savedIconCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: "#E6F4F1",
    alignItems: "center",
    justifyContent: "center",
    marginTop: 2,
  },
  savedLabel: { fontSize: 13.5, fontFamily: "Inter_700Bold", color: INK },
  defaultPill: {
    backgroundColor: "#FEF3C7",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  defaultPillText: { fontSize: 10, fontFamily: "Inter_700Bold", color: "#B45309" },
  activePill: {
    backgroundColor: "#DCFCE7",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  activePillText: { fontSize: 10, fontFamily: "Inter_700Bold", color: "#166534" },
  savedAddressLine: { fontSize: 12.5, fontFamily: "Inter_500Medium", color: "#334155", marginTop: 4, lineHeight: 18 },
  savedCityLine: { fontSize: 11.5, fontFamily: "Inter_400Regular", color: MUTED, marginTop: 2 },
  savedGateNote: { fontSize: 11, fontFamily: "Inter_500Medium", color: BRAND, marginTop: 4 },
  deleteIconBtn: {
    padding: 6,
    borderRadius: 6,
  },

  cardActionsRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 12,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: "#F1F5F9",
    gap: 10,
  },
  serviceHereBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    backgroundColor: "#F0FDF4",
    borderWidth: 1,
    borderColor: "#BBF7D0",
    paddingVertical: 8,
    borderRadius: 8,
  },
  serviceHereBtnActive: {
    backgroundColor: BRAND,
    borderColor: BRAND,
  },
  serviceHereBtnText: {
    fontSize: 12,
    fontFamily: "Inter_700Bold",
    color: BRAND,
  },
  serviceHereBtnTextActive: {
    color: "#fff",
  },
  makeDefaultBtn: {
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  makeDefaultBtnText: {
    fontSize: 11.5,
    fontFamily: "Inter_600SemiBold",
    color: MUTED,
  },

  noAddressBox: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 32,
    paddingHorizontal: 20,
    backgroundColor: "#F8FAF9",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: LINE,
    borderStyle: "dashed",
    gap: 8,
  },
  noAddressText: {
    fontSize: 15,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  noAddressSub: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    textAlign: "center",
    lineHeight: 18,
    maxWidth: 280,
  },
  noAddressActionBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: BRAND,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 8,
    marginTop: 8,
  },
  noAddressActionBtnText: {
    fontSize: 13,
    fontFamily: "Inter_700Bold",
    color: "#fff",
  },

  resultItem: {
    flexDirection: "row",
    gap: 10,
    alignItems: "center",
    padding: 12,
    backgroundColor: "#fff",
    borderBottomWidth: 1,
    borderBottomColor: LINE,
  },
  resultTitle: { fontSize: 13, fontFamily: "Inter_600SemiBold", color: INK },
  resultSub: { fontSize: 11, fontFamily: "Inter_400Regular", color: MUTED, marginTop: 2 },

  // Modal Sheet
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.5)",
    justifyContent: "flex-end",
  },
  modalSheet: {
    backgroundColor: "#fff",
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 20,
    maxHeight: "88%",
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderBottomWidth: 1,
    borderBottomColor: LINE,
    paddingBottom: 12,
    marginBottom: 14,
  },
  modalTitle: { fontSize: 17, fontFamily: "Inter_700Bold", color: INK },
  modalLocality: { fontSize: 12, fontFamily: "Inter_400Regular", color: MUTED, marginTop: 2 },
  modalScroll: { paddingBottom: 24 },
  fieldLabel: { fontSize: 12, fontFamily: "Inter_600SemiBold", color: "#334155", marginBottom: 6 },
  tagSelectorRow: { flexDirection: "row", gap: 8, marginBottom: 12 },
  tagPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: "#F8FAFC",
    borderWidth: 1,
    borderColor: LINE,
  },
  tagPillActive: { backgroundColor: BRAND, borderColor: BRAND },
  tagPillText: { fontSize: 12, fontFamily: "Inter_600SemiBold", color: "#475569" },
  tagPillTextActive: { color: "#fff" },
  inputGroup: { marginBottom: 12 },
  modalInput: {
    height: 46,
    backgroundColor: "#F8FAFC",
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 10,
    paddingHorizontal: 12,
    fontSize: 13,
    fontFamily: "Inter_500Medium",
    color: INK,
  },
  secChip: {
    backgroundColor: "#F1F5F9",
    borderWidth: 1,
    borderColor: "#E2E8F0",
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 16,
  },
  secChipActive: {
    backgroundColor: "#E6F4F1",
    borderColor: BRAND,
  },
  secChipText: {
    fontSize: 11,
    fontFamily: "Inter_500Medium",
    color: "#334155",
  },
  secChipTextActive: {
    color: BRAND,
    fontFamily: "Inter_700Bold",
  },

  defaultSwitchRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 10,
    marginTop: 4,
    marginBottom: 12,
  },
  switchTitle: {
    fontSize: 13,
    fontFamily: "Inter_600SemiBold",
    color: INK,
  },
  switchSub: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    marginTop: 1,
  },

  modalActionButtons: {
    flexDirection: "row",
    gap: 10,
    marginTop: 14,
  },
  saveOnlyBtn: {
    flex: 1,
    backgroundColor: "#F1F5F9",
    borderWidth: 1,
    borderColor: "#CBD5E1",
    paddingVertical: 13,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  saveOnlyBtnText: {
    fontSize: 13,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  saveAndSelectBtn: {
    flex: 1.2,
    backgroundColor: BRAND,
    paddingVertical: 13,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  saveAndSelectBtnText: {
    fontSize: 13,
    fontFamily: "Inter_700Bold",
    color: "#fff",
  },

  // Delete Confirmation Modal
  deleteModalOverlay: {
    flex: 1,
    backgroundColor: "rgba(15, 23, 42, 0.6)",
    justifyContent: "center",
    alignItems: "center",
    padding: 20,
  },
  deleteModalBox: {
    backgroundColor: "#FFFFFF",
    borderRadius: 20,
    padding: 24,
    width: "100%",
    maxWidth: 420,
    alignItems: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.15,
    shadowRadius: 24,
    elevation: 8,
  },
  deleteModalIconCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: "#FEE2E2",
    justifyContent: "center",
    alignItems: "center",
    marginBottom: 16,
  },
  deleteModalTitle: {
    fontSize: 18,
    fontFamily: "Inter_700Bold",
    color: INK,
    marginBottom: 8,
    textAlign: "center",
  },
  deleteModalMessage: {
    fontSize: 13.5,
    fontFamily: "Inter_400Regular",
    color: "#64748B",
    textAlign: "center",
    lineHeight: 20,
    marginBottom: 24,
  },
  deleteModalButtons: {
    flexDirection: "row",
    gap: 12,
    width: "100%",
  },
  deleteModalCancelBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#E2E8F0",
    backgroundColor: "#F8FAFC",
    alignItems: "center",
    justifyContent: "center",
  },
  deleteModalCancelText: {
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
    color: "#475569",
  },
  deleteModalConfirmBtn: {
    flex: 1.2,
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: "#DC2626",
    alignItems: "center",
    justifyContent: "center",
  },
  deleteModalConfirmText: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    color: "#FFFFFF",
  },
  coverageCard: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#E6F4F1",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#BDE2D9",
    padding: 12,
    marginBottom: 16,
    gap: 12,
  },
  coverageIconBox: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "#fff",
    alignItems: "center",
    justifyContent: "center",
  },
  coverageCardTitle: {
    fontSize: 13,
    fontFamily: "Inter_700Bold",
    color: "#0A4638",
  },
  coverageCardSub: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    color: "#0A4638",
    marginTop: 1,
  },
});
