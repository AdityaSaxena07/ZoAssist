import React, { useState, useEffect, useRef, useMemo, useCallback } from "react";
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  TextInput,
  ScrollView,
  Modal,
  ActivityIndicator,
  Platform,
} from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import * as Location from "expo-location";
import { serviceAreaApi, userApi, societyApi } from "@/lib/api";
import { useAuthStore, useLocationStore } from "@/store";
import { BRAND, INK, LINE, MUTED, SURFACE, PrimaryButton, triggerHaptic, InteractiveTileMap } from "@/ui";
import {
  detectUserCoordinates,
  reverseGeocodeCoordinates,
  isAbortError,
} from "@/lib/location";
import { OSM_TILE_URL_TEMPLATE, OSM_ATTRIBUTION, OSM_COPYRIGHT_URL } from "@/ui/InteractiveTileMap";
import type { SavedAddress } from "@zoassist/shared";

/** Quiet period after the last pan/move before an address lookup is sent. */
const MAP_LOOKUP_DEBOUNCE_MS = 280;
const ACQUIRING_TEXT = "Acquiring live address...";

function coordKey(lat: number, lng: number): string {
  return `${lat.toFixed(6)},${lng.toFixed(6)}`;
}

function isValidCoordinate(lat: unknown, lng: unknown): lat is number {
  return (
    typeof lat === "number" &&
    typeof lng === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180
  );
}

export default function InteractiveMapScreen() {
  const router = useRouter();
  const { firebaseToken } = useAuthStore();
  const { selectedAddress, savedAddresses, setSelectedAddress, addSavedAddress, setServiceability } = useLocationStore();
  const [isDefault, setIsDefault] = useState(savedAddresses.length === 0);

  // Initial center defaults to selected address, or clean live center
  const [coords, setCoords] = useState<{ lat: number; lng: number }>({
    lat: selectedAddress?.latitude ?? 28.5355,
    lng: selectedAddress?.longitude ?? 77.3910,
  });

  const cleanAddressDisplay = (text: string, fallback: string): string => {
    if (!text || !text.trim()) return fallback;
    if (/\d{1,3}\.\d{3,}\s*,\s*\d{1,3}\.\d{3,}/.test(text)) {
      return fallback;
    }
    const cleaned = text
      .replace(/\bCHI\s+IV\b/gi, "Chi 4")
      .replace(/\bCHI\s+III\b/gi, "Chi 3")
      .replace(/\bCHI\s+II\b/gi, "Chi 2")
      .replace(/\bCHI\s+I\b/gi, "Chi 1")
      .replace(/\bCHI\s+V\b/gi, "Chi 5")
      .replace(/\bBETA\s+I\b/gi, "Beta 1")
      .replace(/\bBETA\s+II\b/gi, "Beta 2")
      .replace(/\bALPHA\s+I\b/gi, "Alpha 1")
      .replace(/\bALPHA\s+II\b/gi, "Alpha 2")
      .replace(/\bGAMMA\s+I\b/gi, "Gamma 1")
      .replace(/\bGAMMA\s+II\b/gi, "Gamma 2")
      .replace(/\bDELTA\s+I\b/gi, "Delta 1")
      .replace(/\bDELTA\s+II\b/gi, "Delta 2")
      .replace(/\bZETA\s+I\b/gi, "Zeta 1")
      .replace(/\bZETA\s+II\b/gi, "Zeta 2")
      .replace(/\bOMEGA\s+I\b/gi, "Omega 1")
      .replace(/\bOMEGA\s+II\b/gi, "Omega 2")
      .replace(/\bSector\s+(Beta|Alpha|Gamma|Delta|Chi|Zeta|Omega|Phi|Pi|Ecotech|Knowledge\s*Park)\b/gi, "$1")
      .replace(/\bSector\s*\d+\b/gi, "")
      .replace(/,\s*Gautam Buddha Nagar\b/gi, "")
      .replace(/,\s*India\b/gi, "")
      .replace(/\s+/g, " ")
      .replace(/(?:\s*,)+/g, ",") // collapse empty segments like "a, , b"
      .replace(/^[\s,]+|[\s,]+$/g, "") // backend may send ", Greater Noida, ..." when locality is empty
      .trim();

    return cleaned || fallback;
  };

  const cleanInitialLocality = (selectedAddress?.locality || "").replace(/^Sector\s+/i, "");
  const [resolvedAddress, setResolvedAddress] = useState<{
    locality: string;
    city: string;
    state: string;
    pinCode: string;
    displayTitle: string;
    fullFormatted: string;
  }>({
    locality: cleanInitialLocality,
    city: selectedAddress?.city ?? "",
    state: selectedAddress?.state ?? "",
    pinCode: selectedAddress?.pinCode ?? "",
    displayTitle: cleanAddressDisplay(
      selectedAddress?.societyOrBuilding || cleanInitialLocality,
      "Selected Location",
    ),
    fullFormatted: selectedAddress
      ? cleanAddressDisplay(
          [
            selectedAddress.flatOrHouse,
            selectedAddress.societyOrBuilding,
            cleanInitialLocality,
            selectedAddress.city,
            selectedAddress.state,
          ]
            .filter(Boolean)
            .join(", ") + (selectedAddress.pinCode ? ` - ${selectedAddress.pinCode}` : ""),
          "Selected Location",
        )
      : ACQUIRING_TEXT,
  });

  const [isResolving, setIsResolving] = useState(false);
  const [isGpsLoading, setIsGpsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [showAddressForm, setShowAddressForm] = useState(false);
  const [detectedSociety, setDetectedSociety] = useState<any | null>(null);

  // Form fields — never prefill personal details; must be filled by user
  const [label, setLabel] = useState<"Home" | "Work" | "Other">("Home");
  const [flatOrHouse, setFlatOrHouse] = useState("");
  const [societyOrBuilding, setSocietyOrBuilding] = useState("");
  const [landmark, setLandmark] = useState("");
  const [serviceInstructions, setServiceInstructions] = useState("");
  const [bookingFor, setBookingFor] = useState<"SELF" | "SOMEONE_ELSE">("SELF");
  const [contactName, setContactName] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const [notice, setNotice] = useState<string | null>(null);

  // Latest-selection-wins: every lookup gets a sequence number and an AbortController.
  // A newer pan aborts the previous lookup, and only the newest one may write state.
  const abortControllerRef = useRef<AbortController | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lookupSeqRef = useRef(0);
  /** Coordinate (6 dp) of the newest scheduled/sent lookup, to drop repeat notifications. */
  const lastLookupKeyRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const autoFilledSocietyRef = useRef<{ name: string; instructions: string } | null>(null);

  const cancelPendingLookup = useCallback(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelPendingLookup();
    };
  }, [cancelPendingLookup]);

  const applySocietyResult = useCallback((society: any | null) => {
    if (society) {
      setDetectedSociety(society);
      const instructions = society.defaultGateInstructions ?? "";
      autoFilledSocietyRef.current = { name: society.name ?? "", instructions };
      if (society.name) setSocietyOrBuilding(society.name);
      if (instructions) setServiceInstructions(instructions);
      return;
    }
    setDetectedSociety(null);
    // Pin left the society: drop only values we auto-filled, never the user's own typing.
    const prev = autoFilledSocietyRef.current;
    if (prev) {
      setSocietyOrBuilding((cur) => (cur === prev.name ? "" : cur));
      setServiceInstructions((cur) => (prev.instructions && cur === prev.instructions ? "" : cur));
      autoFilledSocietyRef.current = null;
    }
  }, []);

  // Reverse geocode + society detection for one coordinate (100% live API data)
  const fetchAddress = useCallback(
    async (lat: number, lng: number) => {
      if (abortControllerRef.current) abortControllerRef.current.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      lastLookupKeyRef.current = coordKey(lat, lng);
      const seq = ++lookupSeqRef.current;
      const isLatest = () => mountedRef.current && seq === lookupSeqRef.current && !controller.signal.aborted;

      setIsResolving(true);
      const geocodeTask = reverseGeocodeCoordinates(lat, lng, controller.signal)
        .then((geocoded) => {
          if (isLatest()) setResolvedAddress(geocoded);
        })
        .catch((err) => {
          // Aborted = superseded by a newer pin position; anything else keeps the last address.
          if (!isAbortError(err) && isLatest()) {
            setNotice("Could not look up this address. You can still enter it manually.");
          }
        });

      // Detect if pin resides inside a verified gated society polygon
      const societyTask = societyApi
        .detect(lat, lng, controller.signal)
        .then((res) => {
          if (!isLatest()) return;
          applySocietyResult(res.data?.insideSociety && res.data.society ? res.data.society : null);
        })
        .catch(() => {
          // Society detection is an enhancement; failure or cancellation must not block the user.
        });

      await Promise.allSettled([geocodeTask, societyTask]);
      if (isLatest()) {
        setIsResolving(false);
        abortControllerRef.current = null;
      }
    },
    [applySocietyResult],
  );

  // Called on every pan/move: cancel the in-flight lookup now, send a new one once the map settles.
  const scheduleLookup = useCallback(
    (lat: number, lng: number) => {
      // The same centre re-reported (e.g. Leaflet's moveend after an iframe resize) is not a
      // new selection: re-querying it would cancel/restart a valid lookup and can loop.
      const key = coordKey(lat, lng);
      if (key === lastLookupKeyRef.current) return;
      lastLookupKeyRef.current = key;
      cancelPendingLookup();
      lookupSeqRef.current++; // invalidate any response already on its way back
      setCoords({ lat, lng });
      setIsResolving(true);
      setNotice(null);
      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null;
        void fetchAddress(lat, lng);
      }, MAP_LOOKUP_DEBOUNCE_MS);
    },
    [cancelPendingLookup, fetchAddress],
  );

  const iframeRef = useRef<any>(null);

  // Use GPS / browser location to fly to real current location
  const handleUseCurrentLocation = async (isInitialMount = false) => {
    setIsGpsLoading(true);
    setNotice(null);
    try {
      const loc = await detectUserCoordinates();
      if (!mountedRef.current) return;
      cancelPendingLookup();
      setCoords({ lat: loc.latitude, lng: loc.longitude });
      if (!isInitialMount) {
        triggerHaptic("medium");
      }
      if (Platform.OS === "web" && iframeRef.current?.contentWindow) {
        iframeRef.current.contentWindow.postMessage(
          { type: "FLY_TO", lat: loc.latitude, lng: loc.longitude },
          "*",
        );
      }
      await fetchAddress(loc.latitude, loc.longitude);
    } catch (err: any) {
      if (!mountedRef.current) return;
      setNotice(
        err?.message === "LOCATION_PERMISSION_DENIED"
          ? "Location permission is off. Drag the map to your address or enter it manually."
          : "Could not detect your location. Drag the map to your address or enter it manually.",
      );
      // Never leave "Acquiring live address..." on screen once GPS has given up. We do not
      // reverse-geocode the default centre: that would present a city the user is not in.
      if (isInitialMount) {
        setResolvedAddress((prev) =>
          prev.fullFormatted === ACQUIRING_TEXT
            ? { ...prev, displayTitle: "Select your location", fullFormatted: "Drag the map to your address or confirm to enter it manually" }
            : prev,
        );
      }
    } finally {
      if (mountedRef.current) setIsGpsLoading(false);
    }
  };

  // On mount: if an address is already selected, center on it; otherwise detect live GPS
  useEffect(() => {
    if (selectedAddress?.latitude && selectedAddress?.longitude) {
      setCoords({ lat: selectedAddress.latitude, lng: selectedAddress.longitude });
      void fetchAddress(selectedAddress.latitude, selectedAddress.longitude);
    } else {
      void handleUseCurrentLocation(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Listen to map pan events from the Leaflet iframe (web only)
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const g = globalThis as any;
    if (!g.window) return;
    const handleMsg = (e: any) => {
      // Only trust messages from our own map iframe.
      if (!iframeRef.current || e.source !== iframeRef.current.contentWindow) return;
      const data = e.data;
      if (!data || data.type !== "ZOASSIST_MAP_CENTER") return;
      if (!isValidCoordinate(data.lat, data.lng)) return;
      scheduleLookup(Number(data.lat.toFixed(6)), Number((data.lng as number).toFixed(6)));
    };
    g.window.addEventListener("message", handleMsg);
    return () => g.window.removeEventListener("message", handleMsg);
  }, [scheduleLookup]);

  // Save the address and update universal location store
  const handleSaveAddress = async () => {
    if (isSaving) return;
    if (!flatOrHouse.trim()) {
      setFormError("Please enter your flat, house, or floor number.");
      return;
    }

    if (bookingFor === "SOMEONE_ELSE") {
      if (!contactName.trim()) {
        setFormError("Please enter the contact person's name.");
        return;
      }
      if (contactPhone.trim().replace(/\D/g, "").length < 10) {
        setFormError("Please enter a valid 10-digit mobile number for the contact person.");
        return;
      }
    }

    setIsSaving(true);
    setFormError(null);
    try {
      const { data } = await serviceAreaApi.check(coords.lat, coords.lng);

      const newAddress: SavedAddress = {
        id: `addr-${Date.now()}`,
        label,
        flatOrHouse: flatOrHouse.trim(),
        societyOrBuilding: societyOrBuilding.trim(),
        locality: resolvedAddress.locality,
        city: resolvedAddress.city,
        state: resolvedAddress.state,
        pinCode: resolvedAddress.pinCode,
        landmark: landmark.trim(),
        latitude: coords.lat,
        longitude: coords.lng,
        isDefault: isDefault || savedAddresses.length === 0,
        gateInstructions: serviceInstructions.trim(),
        serviceInstructions: serviceInstructions.trim(),
        bookingFor,
        contactName: contactName.trim(),
        contactPhone: contactPhone.trim(),
      };

      // Save to backend if authenticated
      if (firebaseToken) {
        try {
          const res = await userApi.saveAddress(newAddress, firebaseToken);
          if (res.data?.id) {
            newAddress.id = res.data.id;
          }
        } catch {}
      }

      // Save to local store
      setSelectedAddress(newAddress);
      addSavedAddress(newAddress);
      setServiceability(data);

      setShowAddressForm(false);
      triggerHaptic("success");

      if (data.isServiceable) {
        if (router.canGoBack()) {
          router.back();
        } else {
          router.replace("/(tabs)/home");
        }
      } else {
        router.replace("/coming-soon");
      }
    } catch {
      setFormError("Could not confirm serviceability. Please try again.");
    } finally {
      setIsSaving(false);
    }
  };

  const initialMapHtml = useMemo(() => {
    return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
  <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
  <style>
    * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    html, body, #map { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #f1f5f9; cursor: grab; }
    html, body, #map:active { cursor: grabbing; }
    .leaflet-control-zoom { display: none !important; }
    .leaflet-control-attribution { font: 10px/1.4 -apple-system, sans-serif; background: rgba(255,255,255,0.8) !important; }
    #map-error { display: none; position: absolute; top: 12px; left: 12px; right: 12px; z-index: 1000;
      padding: 8px 10px; border-radius: 10px; background: #fffbeb; border: 1px solid #fde68a;
      color: #92400e; font: 12px/1.4 -apple-system, sans-serif; pointer-events: none; }
  </style>
</head>
<body>
  <div id="map"></div>
  <div id="map-error" role="alert">Map tiles could not load. You can still confirm the location and enter your address.</div>
  <script>
    function showMapError() {
      var el = document.getElementById('map-error');
      if (el) el.style.display = 'block';
    }
    function hideMapError() {
      var el = document.getElementById('map-error');
      if (el) el.style.display = 'none';
    }
  </script>
  <script>
    if (typeof L === 'undefined') { showMapError(); throw new Error('Leaflet failed to load'); }
    var lastNotified = null;
    function notifyCenter(lat, lng) {
      var key = lat.toFixed(6) + ',' + lng.toFixed(6);
      if (key === lastNotified) return; // e.g. moveend fired by a container resize
      lastNotified = key;
      var payload = JSON.stringify({ type: 'ZOASSIST_MAP_CENTER', lat: lat, lng: lng });
      if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
        window.ReactNativeWebView.postMessage(payload);
      }
      if (window.parent && window.parent.postMessage) {
        window.parent.postMessage({ type: 'ZOASSIST_MAP_CENTER', lat: lat, lng: lng }, '*');
      }
    }

    var isProgrammatic = false;
    var map = L.map('map', {
      center: [${coords.lat}, ${coords.lng}],
      zoom: 16,
      zoomControl: false,
      attributionControl: true
    });
    map.attributionControl.setPrefix(false);
    // OpenStreetMap standard tiles: keyless, no watermark; attribution is mandatory.
    var tiles = L.tileLayer(${JSON.stringify(OSM_TILE_URL_TEMPLATE)}, {
      maxZoom: 19,
      attribution: ${JSON.stringify(`<a href="${OSM_COPYRIGHT_URL}" target="_blank" rel="noopener noreferrer">${OSM_ATTRIBUTION}</a>`)}
    }).addTo(map);
    var tileLoaded = false;
    var tileErrors = 0;
    tiles.on('tileload', function() { tileLoaded = true; tileErrors = 0; hideMapError(); });
    tiles.on('tileerror', function() {
      tileErrors++;
      if (!tileLoaded || tileErrors >= 4) showMapError();
    });

    var moveTimeout;
    map.on('moveend', function() {
      if (isProgrammatic) {
        isProgrammatic = false;
        return;
      }
      clearTimeout(moveTimeout);
      moveTimeout = setTimeout(function() {
        var c = map.getCenter();
        notifyCenter(c.lat, c.lng);
      }, 120);
    });

    map.on('dragstart', function() {
      isProgrammatic = false;
    });

    window.flyToLocation = function(lat, lng) {
      isProgrammatic = true;
      map.flyTo([lat, lng], 16, { animate: true, duration: 0.8 });
    };

    window.addEventListener('message', function(e) {
      var data = e.data;
      if (typeof data === 'string') {
        try { data = JSON.parse(data); } catch(err) {}
      }
      if (data && data.type === 'FLY_TO') {
        window.flyToLocation(data.lat, data.lng);
      }
    });

    // Click anywhere on map to instantly adjust pin
    map.on('click', function(e) {
      isProgrammatic = false;
      map.panTo(e.latlng, { animate: true, duration: 0.4 });
      notifyCenter(e.latlng.lat, e.latlng.lng);
    });
  </script>
</body>
</html>`;
  }, []); // Computed ONCE on mount so iframe never flickers or reloads!

  return (
    <SafeAreaView style={styles.container} edges={["top", "bottom"]}>
      {/* Top Header */}
      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => router.back()}
          style={styles.backBtn}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <Ionicons name="arrow-back" size={22} color={INK} />
        </TouchableOpacity>
        <View style={{ flex: 1, marginLeft: 8 }}>
          <Text style={styles.headerTitle}>Select Location on Map</Text>
          <Text style={styles.headerSubtitle}>Move pin to your exact building or entrance</Text>
        </View>
      </View>

      {/* Map View Area */}
      <View style={styles.mapArea}>
        {Platform.OS === "web" ? (
          <iframe
            ref={iframeRef}
            title="Interactive Map"
            srcDoc={initialMapHtml}
            style={{ width: "100%", height: "100%", border: "none" } as any}
          />
        ) : (
          <InteractiveTileMap
            center={coords}
            polygonBoundary={detectedSociety?.boundary?.coordinates?.[0]}
            onCenterChange={(newCoords) => scheduleLookup(newCoords.lat, newCoords.lng)}
            initialZoom={16}
            style={{ flex: 1, width: "100%", height: "100%" }}
          />
        )}

        {/* Gated Society Floating Pill */}
        {detectedSociety && (
          <View pointerEvents="none" style={styles.societyFloatingPill}>
            <Ionicons name="shield-checkmark" size={14} color="#0D5C58" />
            <Text style={styles.societyFloatingText}>
              Gated Society: {detectedSociety.name}
            </Text>
          </View>
        )}

        {/* Central Map Pin Target Overlay */}
        <View pointerEvents="none" style={styles.pinOverlay}>
          <View style={styles.pinCircle}>
            <Ionicons name="location" size={36} color={BRAND} />
          </View>
          <View style={styles.pinShadow} />
        </View>

        {/* Non-blocking notice (GPS / lookup problems); never a modal Alert */}
        {notice && (
          <View style={styles.noticeBanner} accessibilityRole="alert">
            <Ionicons name="information-circle" size={16} color="#92400E" />
            <Text style={styles.noticeText}>{notice}</Text>
            <TouchableOpacity
              onPress={() => setNotice(null)}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              accessibilityRole="button"
              accessibilityLabel="Dismiss notice"
            >
              <Ionicons name="close" size={16} color="#92400E" />
            </TouchableOpacity>
          </View>
        )}

        {/* Locate Me GPS Button */}
        <TouchableOpacity
          style={styles.gpsFab}
          onPress={() => void handleUseCurrentLocation(false)}
          disabled={isGpsLoading}
          activeOpacity={0.85}
          accessibilityRole="button"
          accessibilityLabel="Locate with GPS"
        >
          {isGpsLoading ? (
            <ActivityIndicator size="small" color={BRAND} />
          ) : (
            <Ionicons name="locate" size={22} color={BRAND} />
          )}
        </TouchableOpacity>
      </View>

      {/* Floating Bottom Location Card */}
      <View style={styles.bottomSheet}>
        <View style={styles.addressInfoRow}>
          <View style={styles.iconCircle}>
            <Ionicons name="location-sharp" size={20} color={BRAND} />
          </View>
          <View style={{ flex: 1, paddingRight: 4 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Text style={styles.addressTitle} numberOfLines={1}>
                {cleanAddressDisplay(resolvedAddress.displayTitle, "Selected Location")}
              </Text>
              <View style={styles.resolvingSlot}>
                {(isResolving || isGpsLoading) && <ActivityIndicator size="small" color={BRAND} />}
              </View>
            </View>
            <Text style={styles.addressSub} numberOfLines={2}>
              {cleanAddressDisplay(
                resolvedAddress.fullFormatted,
                "Adjust pin to your entrance · Tap to enter details",
              )}
            </Text>
          </View>
        </View>

        <PrimaryButton
          label="Confirm Location & Enter Details"
          onPress={() => {
            triggerHaptic("medium");
            setShowAddressForm(true);
          }}
          style={{ marginTop: 12 }}
        />
      </View>

      {/* Complete Address Details Modal */}
      <Modal visible={showAddressForm} animationType="slide" transparent>
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <View>
                <Text style={styles.modalTitle}>Complete Address Details</Text>
                <Text style={styles.modalSubtitle} numberOfLines={1}>
                  {[resolvedAddress.locality, [resolvedAddress.city, resolvedAddress.pinCode].filter(Boolean).join(" ")]
                    .filter(Boolean)
                    .join(", ") || "Pinned location · enter your address below"}
                </Text>
              </View>
              <TouchableOpacity
                onPress={() => setShowAddressForm(false)}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              >
                <Ionicons name="close" size={22} color={INK} />
              </TouchableOpacity>
            </View>

            <ScrollView contentContainerStyle={styles.formScroll} keyboardShouldPersistTaps="handled">
              {formError ? <Text style={styles.formErrorText}>{formError}</Text> : null}

              {/* Booking For Toggle */}
              <Text style={styles.inputLabel}>Who is this booking for?</Text>
              <View style={styles.tagRow}>
                <TouchableOpacity
                  style={[styles.tagPill, bookingFor === "SELF" && styles.tagPillActive]}
                  onPress={() => {
                    triggerHaptic("light");
                    setBookingFor("SELF");
                  }}
                >
                  <Ionicons name="person" size={14} color={bookingFor === "SELF" ? "#fff" : "#475569"} />
                  <Text style={[styles.tagPillText, bookingFor === "SELF" && styles.tagPillTextActive]}>
                    For Myself
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.tagPill, bookingFor === "SOMEONE_ELSE" && styles.tagPillActive]}
                  onPress={() => {
                    triggerHaptic("light");
                    setBookingFor("SOMEONE_ELSE");
                  }}
                >
                  <Ionicons name="people" size={14} color={bookingFor === "SOMEONE_ELSE" ? "#fff" : "#475569"} />
                  <Text style={[styles.tagPillText, bookingFor === "SOMEONE_ELSE" && styles.tagPillTextActive]}>
                    Someone Else
                  </Text>
                </TouchableOpacity>
              </View>

              {bookingFor === "SOMEONE_ELSE" && (
                <View style={styles.contactDetailsBox}>
                  <Text style={styles.inputLabel}>Recipient Contact Name *</Text>
                  <TextInput
                    style={styles.textInput}
                    value={contactName}
                    onChangeText={setContactName}
                    placeholder="e.g. Rahul Sharma"
                    placeholderTextColor={MUTED}
                  />

                  <Text style={styles.inputLabel}>Recipient Phone Number *</Text>
                  <TextInput
                    style={styles.textInput}
                    value={contactPhone}
                    onChangeText={setContactPhone}
                    placeholder="e.g. 9876543210"
                    placeholderTextColor={MUTED}
                    keyboardType="phone-pad"
                    maxLength={14}
                  />
                  <Text style={styles.helperText}>
                    Our service specialist will call this contact when arriving at the doorstep.
                  </Text>
                </View>
              )}

              {/* Tag Selector: Home / Work / Other */}
              <Text style={styles.inputLabel}>Save address as</Text>
              <View style={styles.tagRow}>
                {(["Home", "Work", "Other"] as const).map((t) => (
                  <TouchableOpacity
                    key={t}
                    style={[styles.tagPill, label === t && styles.tagPillActive]}
                    onPress={() => {
                      triggerHaptic("light");
                      setLabel(t);
                    }}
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

              {/* Flat / House No */}
              <Text style={styles.inputLabel}>House / Flat / Floor No. *</Text>
              <TextInput
                style={styles.textInput}
                value={flatOrHouse}
                onChangeText={setFlatOrHouse}
                placeholder="e.g. Flat 402, Tower B"
                placeholderTextColor={MUTED}
              />

              {/* Apartment / Building / Society */}
              <Text style={styles.inputLabel}>Apartment / Society / Building name</Text>
              <TextInput
                style={styles.textInput}
                value={societyOrBuilding}
                onChangeText={setSocietyOrBuilding}
                placeholder="e.g. Paramount Golf Foreste"
                placeholderTextColor={MUTED}
              />

              {/* Nearby Landmark */}
              <Text style={styles.inputLabel}>Nearby Landmark (Optional)</Text>
              <TextInput
                style={styles.textInput}
                value={landmark}
                onChangeText={setLandmark}
                placeholder="e.g. Near Pari Chowk Metro"
                placeholderTextColor={MUTED}
              />

              {/* Service & Gate Instructions */}
              <Text style={styles.inputLabel}>Instructions for Service Specialist (Optional)</Text>
              <TextInput
                style={[styles.textInput, styles.textArea]}
                value={serviceInstructions}
                onChangeText={setServiceInstructions}
                placeholder="e.g. Ring bell twice, shoe rack outside entrance"
                placeholderTextColor={MUTED}
                multiline
                numberOfLines={2}
              />

              {/* Make Default Checkbox */}
              <TouchableOpacity
                style={styles.defaultCheckboxRow}
                onPress={() => setIsDefault((prev) => !prev)}
                activeOpacity={0.8}
              >
                <Ionicons
                  name={isDefault || savedAddresses.length === 0 ? "checkbox" : "square-outline"}
                  size={20}
                  color={isDefault || savedAddresses.length === 0 ? BRAND : MUTED}
                />
                <Text style={styles.defaultCheckboxLabel}>Make this my default service address</Text>
              </TouchableOpacity>

              <PrimaryButton
                label="Save Address & Continue"
                onPress={handleSaveAddress}
                loading={isSaving}
                style={{ marginTop: 14 }}
              />
            </ScrollView>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: SURFACE },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: "#fff",
    borderBottomWidth: 1,
    borderBottomColor: LINE,
  },
  backBtn: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  headerTitle: { fontSize: 16, fontFamily: "Inter_700Bold", color: INK },
  headerSubtitle: { fontSize: 11, fontFamily: "Inter_400Regular", color: MUTED, marginTop: 1 },

  mapArea: { flex: 1, position: "relative", backgroundColor: "#E2E8F0" },
  // Constant footprint: showing/hiding the spinner must not resize the map iframe.
  resolvingSlot: { width: 20, height: 20, alignItems: "center", justifyContent: "center" },
  noticeBanner: {
    position: "absolute",
    left: 16,
    right: 16,
    bottom: 76,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    backgroundColor: "#FFFBEB",
    borderWidth: 1,
    borderColor: "#FDE68A",
  },
  noticeText: { flex: 1, fontSize: 12, fontFamily: "Inter_500Medium", color: "#92400E" },
  mobileMapPlaceholder: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: "#F1F5F9",
  },
  mapNoticeText: { fontSize: 15, fontFamily: "Inter_700Bold", color: INK, marginTop: 8 },
  mapCoordText: { fontSize: 12, fontFamily: "Inter_400Regular", color: MUTED, marginTop: 4 },

  pinOverlay: {
    position: "absolute",
    top: "50%",
    left: "50%",
    marginLeft: -16,
    marginTop: -32,
    alignItems: "center",
  },
  pinCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  pinShadow: {
    width: 14,
    height: 4,
    borderRadius: 7,
    backgroundColor: "rgba(15, 23, 42, 0.25)",
    marginTop: -2,
  },

  nudgePad: {
    position: "absolute",
    top: 14,
    left: 14,
    backgroundColor: "rgba(255, 255, 255, 0.95)",
    borderRadius: 14,
    padding: 6,
    alignItems: "center",
    gap: 4,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 6,
    elevation: 4,
  },
  nudgeBtn: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: "#F8FAFC",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: LINE,
  },

  gpsFab: {
    position: "absolute",
    bottom: 16,
    right: 16,
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "#fff",
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.15,
    shadowRadius: 8,
    elevation: 6,
    borderWidth: 1,
    borderColor: LINE,
  },

  bottomSheet: {
    backgroundColor: "#fff",
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 20,
    borderTopWidth: 1,
    borderTopColor: LINE,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: -3 },
    shadowOpacity: 0.08,
    shadowRadius: 10,
    elevation: 10,
  },
  addressInfoRow: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  iconCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "#E6F4F1",
    alignItems: "center",
    justifyContent: "center",
  },
  addressTitle: { flexShrink: 1, fontSize: 15, fontFamily: "Inter_700Bold", color: INK },
  addressSub: { fontSize: 12, fontFamily: "Inter_400Regular", color: MUTED, marginTop: 2, lineHeight: 16 },
  resolvingText: { fontSize: 13, fontFamily: "Inter_500Medium", color: BRAND },

  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(15, 23, 42, 0.6)",
    justifyContent: "flex-end",
  },
  modalContent: {
    backgroundColor: "#fff",
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 20,
    maxHeight: "85%",
  },
  modalHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderBottomColor: LINE,
  },
  modalTitle: { fontSize: 17, fontFamily: "Inter_700Bold", color: INK },
  modalSubtitle: { fontSize: 12, fontFamily: "Inter_400Regular", color: MUTED, marginTop: 2 },
  formScroll: { paddingTop: 14, paddingBottom: 24 },
  formErrorText: {
    fontSize: 12,
    fontFamily: "Inter_600SemiBold",
    color: "#EF4444",
    backgroundColor: "#FEE2E2",
    padding: 10,
    borderRadius: 8,
    marginBottom: 12,
  },
  defaultCheckboxRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: 14,
    marginBottom: 4,
    paddingVertical: 4,
  },
  defaultCheckboxLabel: {
    fontSize: 13,
    fontFamily: "Inter_500Medium",
    color: INK,
  },
  inputLabel: { fontSize: 12, fontFamily: "Inter_600SemiBold", color: INK, marginTop: 10, marginBottom: 6 },
  tagRow: { flexDirection: "row", gap: 10, marginBottom: 6 },
  tagPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: "#F1F5F9",
  },
  tagPillActive: { backgroundColor: BRAND },
  tagPillText: { fontSize: 12, fontFamily: "Inter_600SemiBold", color: "#475569" },
  tagPillTextActive: { color: "#fff" },
  textInput: {
    backgroundColor: "#F8FAFC",
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    color: INK,
  },
  textArea: { minHeight: 60, textAlignVertical: "top" },
  contactDetailsBox: {
    backgroundColor: "#F8FAF9",
    borderWidth: 1,
    borderColor: "#E2E8F0",
    borderRadius: 12,
    padding: 12,
    marginVertical: 8,
  },
  helperText: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    color: "#64748B",
    marginTop: 6,
    lineHeight: 15,
  },
  societyFloatingPill: {
    position: "absolute",
    top: 14,
    alignSelf: "center",
    backgroundColor: "#F0FDFA",
    borderWidth: 1.5,
    borderColor: "#99F6E4",
    borderRadius: 20,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 6,
    gap: 6,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 3,
  },
  societyFloatingText: {
    fontSize: 12,
    fontFamily: "Inter_700Bold",
    color: "#0D5C58",
  },
});
