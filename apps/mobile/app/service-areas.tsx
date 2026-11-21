import React, { useState, useEffect, useMemo, useRef } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
  TextInput,
  Platform,
} from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { useQuery } from "@tanstack/react-query";
import { serviceAreaApi } from "@/lib/api";
import { useLocationStore } from "@/store";
import type { ServiceArea } from "@zoassist/shared";
import { OSM_TILE_URL_TEMPLATE, OSM_ATTRIBUTION, OSM_COPYRIGHT_URL } from "@/ui/InteractiveTileMap";

const BRAND = "#0f5c44";
const INK = "#1a2e28";
const MUTED = "#64736e";
const LINE = "#e2e8f0";
const SURFACE = "#f8faf9";
const LIVE_COLOR = "#0f5c44";
const COMING_SOON_COLOR = "#D97706";
const PAUSED_COLOR = "#DC2626";
const PLANNED_COLOR = "#64748B";

type ViewMode = "map" | "list";
type RegionKey = "all" | "delhi-ncr" | "bengaluru" | "mumbai";

interface RegionPreset {
  id: RegionKey;
  label: string;
  center: { lat: number; lng: number };
  zoom: number;
  sw: [number, number];
  ne: [number, number];
}

const REGION_PRESETS: RegionPreset[] = [
  {
    id: "delhi-ncr",
    label: "Delhi NCR",
    center: { lat: 28.5355, lng: 77.3910 },
    zoom: 10,
    sw: [28.36, 76.84],
    ne: [28.88, 77.62],
  },
  {
    id: "bengaluru",
    label: "Bengaluru",
    center: { lat: 12.9716, lng: 77.5946 },
    zoom: 11,
    sw: [12.8, 77.45],
    ne: [13.15, 77.75],
  },
  {
    id: "mumbai",
    label: "Mumbai",
    center: { lat: 19.0760, lng: 72.8777 },
    zoom: 11,
    sw: [18.89, 72.77],
    ne: [19.3, 73.05],
  },
];

export default function ServiceAreasScreen() {
  const router = useRouter();
  const { setSelectedAddress, setServiceability } = useLocationStore();

  const [viewMode, setViewMode] = useState<ViewMode>("map");
  const [selectedRegion, setSelectedRegion] = useState<RegionKey>("delhi-ncr");
  const [selectedAreaId, setSelectedAreaId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");

  // Address checker state
  const [checkQuery, setCheckQuery] = useState("");
  const [isChecking, setIsChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<{
    status: "LIVE" | "LIMITED" | "COMING_SOON" | "NOT_SERVICEABLE";
    title: string;
    description: string;
    area?: ServiceArea | null;
  } | null>(null);

  const iframeRef = useRef<any>(null);

  const { data: areasData, isLoading, refetch } = useQuery({
    queryKey: ["service-areas"],
    queryFn: () => serviceAreaApi.getAll(),
    staleTime: 5 * 60_000,
  });

  const areas: ServiceArea[] = useMemo(() => {
    return areasData?.data ?? [];
  }, [areasData]);

  // Active / Live areas vs Coming Soon vs Planned
  const liveAreas = useMemo(
    () =>
      areas.filter(
        (a) => a.isActive && !a.isPaused && a.stateActive !== false && a.regionActive !== false,
      ),
    [areas],
  );

  const comingSoonAreas = useMemo(
    () =>
      areas.filter(
        (a) =>
          (!a.isActive || a.stateActive === false || a.regionActive === false) &&
          (a.region === "Delhi NCR" || a.cityId === "noida" || a.cityId === "delhi" || a.cityId === "gurgaon"),
      ),
    [areas],
  );

  const plannedAreas = useMemo(
    () =>
      areas.filter(
        (a) =>
          !liveAreas.some((l) => l.cityId === a.cityId) &&
          !comingSoonAreas.some((c) => c.cityId === a.cityId),
      ),
    [areas, liveAreas, comingSoonAreas],
  );

  // Selected area for focus
  const currentArea = useMemo(() => {
    if (selectedAreaId) {
      return areas.find((a) => (a.cityId || a.id) === selectedAreaId) ?? null;
    }
    return liveAreas[0] ?? areas[0] ?? null;
  }, [selectedAreaId, areas, liveAreas]);

  // Filtered list for search
  const filteredAreas = useMemo(() => {
    if (!searchQuery.trim()) return areas;
    const q = searchQuery.toLowerCase().trim();
    return areas.filter((a) => {
      const matchName = a.displayName.toLowerCase().includes(q);
      const matchState = (a.state || "").toLowerCase().includes(q);
      const matchRegion = (a.region || "").toLowerCase().includes(q);
      const matchLocality = a.localities?.some(
        (l) => l.name.toLowerCase().includes(q) || (l.pinCode && l.pinCode.includes(q)),
      );
      return matchName || matchState || matchRegion || matchLocality;
    });
  }, [areas, searchQuery]);

  // Handle address check with comprehensive resolution
  const handleCheckAddress = async () => {
    if (!checkQuery.trim()) return;
    setIsChecking(true);
    setCheckResult(null);

    const q = checkQuery.trim();
    const qLower = q.toLowerCase();

    // 1. Check against active & live areas (by city name, cityId, locality, or pinCode)
    const matchedLiveArea = liveAreas.find(
      (area) =>
        area.displayName.toLowerCase().includes(qLower) ||
        (area.cityId && area.cityId.toLowerCase().includes(qLower)) ||
        area.localities?.some(
          (l) =>
            l.name.toLowerCase().includes(qLower) ||
            (l.pinCode && l.pinCode === q),
        ),
    );

    if (matchedLiveArea) {
      setIsChecking(false);
      setCheckResult({
        status: "LIVE",
        title: `ZoAssist is Live in ${matchedLiveArea.displayName}!`,
        description: `Your locality is actively covered under the ${matchedLiveArea.displayName} delivery zone. Instant and scheduled bookings are available.`,
        area: matchedLiveArea,
      });
      setSelectedAreaId(matchedLiveArea.cityId || matchedLiveArea.id);
      focusMapOnArea(matchedLiveArea);
      return;
    }

    // 2. Check explicitly for Ghaziabad & Chander Nagar
    if (
      qLower.includes("ghaziabad") ||
      qLower.includes("chander nagar") ||
      qLower.includes("indirapuram") ||
      qLower.includes("vaishali") ||
      q === "201011" ||
      q === "201014" ||
      q === "201010"
    ) {
      setIsChecking(false);
      setCheckResult({
        status: "COMING_SOON",
        title: "Expansion Planned for Ghaziabad & Chander Nagar",
        description: "ZoAssist is expanding service routes to Ghaziabad soon! Join the priority waitlist to get notified on launch day with an exclusive welcome pass.",
        area: null,
      });
      return;
    }

    // 3. Check against coming soon areas (Noida, Delhi, Gurgaon)
    const matchedComingSoon = comingSoonAreas.find(
      (area) =>
        area.displayName.toLowerCase().includes(qLower) ||
        (area.cityId && area.cityId.toLowerCase().includes(qLower)) ||
        area.localities?.some(
          (l) =>
            l.name.toLowerCase().includes(qLower) ||
            (l.pinCode && l.pinCode === q),
        ),
    );

    if (matchedComingSoon) {
      setIsChecking(false);
      setCheckResult({
        status: "COMING_SOON",
        title: `Coming Soon to ${matchedComingSoon.displayName}!`,
        description: `We are currently preparing our launch operations in ${matchedComingSoon.displayName}. Register your interest to get notified on opening day.`,
        area: matchedComingSoon,
      });
      setSelectedAreaId(matchedComingSoon.cityId || matchedComingSoon.id);
      focusMapOnArea(matchedComingSoon);
      return;
    }

    // 4. Check against planned zones (Mumbai, etc.)
    const matchedPlanned = plannedAreas.find(
      (area) =>
        area.displayName.toLowerCase().includes(qLower) ||
        (area.cityId && area.cityId.toLowerCase().includes(qLower)) ||
        area.localities?.some(
          (l) =>
            l.name.toLowerCase().includes(qLower) ||
            (l.pinCode && l.pinCode === q),
        ),
    );

    if (matchedPlanned) {
      setIsChecking(false);
      setCheckResult({
        status: "COMING_SOON",
        title: `Planned Expansion for ${matchedPlanned.displayName}`,
        description: `Operations for ${matchedPlanned.displayName} are under planning. Tell us you want domestic assistance here!`,
        area: matchedPlanned,
      });
      setSelectedAreaId(matchedPlanned.cityId || matchedPlanned.id);
      focusMapOnArea(matchedPlanned);
      return;
    }

    // 5. Fallback: outside configured zones
    setIsChecking(false);
    setCheckResult({
      status: "NOT_SERVICEABLE",
      title: "Area Outside Current Launch Perimeter",
      description: `"${q}" is not yet within our active or expansion routes. Tell us you'd like ZoAssist here and we'll prioritize your neighborhood!`,
      area: null,
    });
  };

  // Focus map on specific area
  const focusMapOnArea = (area: ServiceArea) => {
    const areaId = area.cityId || area.id;
    if (Platform.OS === "web" && iframeRef.current && iframeRef.current.contentWindow) {
      iframeRef.current.contentWindow.postMessage(
        JSON.stringify({ type: "FOCUS_AREA", areaId }),
        "*",
      );
    }
  };

  // Focus map on region
  const handleSelectRegion = (regionId: RegionKey) => {
    setSelectedRegion(regionId);
    if (Platform.OS === "web" && iframeRef.current && iframeRef.current.contentWindow) {
      iframeRef.current.contentWindow.postMessage(
        JSON.stringify({ type: "FOCUS_REGION", regionId }),
        "*",
      );
    }
  };

  // Bi-directional message listener for map iframe interactions
  useEffect(() => {
    if (Platform.OS !== "web" || typeof globalThis === "undefined") return;
    const win = (globalThis as any).window;
    if (!win || typeof win.addEventListener !== "function") return;

    const handleMessage = (e: any) => {
      try {
        const msg = typeof e.data === "string" ? JSON.parse(e.data) : e.data;
        if (msg && msg.type === "AREA_CLICKED" && msg.areaId) {
          setSelectedAreaId(msg.areaId);
        } else if (msg && msg.type === "BOOK_AREA" && msg.areaId) {
          const area = areas.find((a) => (a.cityId || a.id) === msg.areaId);
          if (area) handleSetLocation(area);
        } else if (msg && msg.type === "NOTIFY_AREA" && msg.areaName) {
          router.push({
            pathname: "/waitlist",
            params: { city: msg.areaName },
          });
        }
      } catch {}
    };

    win.addEventListener("message", handleMessage);
    return () => win.removeEventListener("message", handleMessage);
  }, [areas]);

  // Leaflet map HTML for web/iframe
  const mapHtml = useMemo(() => {
    const areasJson = JSON.stringify(
      areas.map((a) => {
        const isLive = a.isActive && !a.isPaused && a.stateActive !== false && a.regionActive !== false;
        const color = a.isPaused ? PAUSED_COLOR : isLive ? LIVE_COLOR : COMING_SOON_COLOR;
        const statusText = a.isPaused ? "Paused" : isLive ? "Live" : "Coming Soon";
        return {
          id: a.cityId || a.id,
          name: a.displayName,
          region: a.region || "Delhi NCR",
          statusText,
          isLive,
          color,
          bbox: a.boundingBox,
          localities: (a.localities || []).map((l) => l.name).slice(0, 8),
        };
      }),
    );

    return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
  <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
  <style>
    * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    html, body, #map { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #f1f5f9; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    .leaflet-control-zoom { display: none !important; }
    .leaflet-control-attribution { font-size: 10px; background: rgba(255,255,255,0.85) !important; padding: 2px 6px; }
    
    /* Custom City Marker Badges */
    .custom-city-marker {
      display: flex;
      align-items: center;
      justify-content: center;
      background: transparent;
      border: none;
    }
    .city-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 5px 12px;
      border-radius: 20px;
      box-shadow: 0 4px 12px rgba(0,0,0,0.22);
      cursor: pointer;
      white-space: nowrap;
      transition: transform 0.15s ease;
    }
    .city-pill:hover {
      transform: scale(1.05);
    }
    .city-pill-live {
      background: #0f5c44;
      color: #ffffff;
      border: 1.5px solid #ffffff;
    }
    .city-pill-soon {
      background: #d97706;
      color: #ffffff;
      border: 1.5px solid #ffffff;
    }
    .city-pill-planned {
      background: #64748b;
      color: #ffffff;
      border: 1.5px solid #ffffff;
    }
    .pulse-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #34d399;
      box-shadow: 0 0 0 0 rgba(52, 211, 153, 0.7);
      animation: pulse 1.8s infinite;
    }
    .soon-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #fde68a;
    }
    @keyframes pulse {
      0% { transform: scale(0.95); box-shadow: 0 0 0 0 rgba(52, 211, 153, 0.7); }
      70% { transform: scale(1); box-shadow: 0 0 0 8px rgba(52, 211, 153, 0); }
      100% { transform: scale(0.95); box-shadow: 0 0 0 0 rgba(52, 211, 153, 0); }
    }
    .city-name {
      font-weight: 700;
      font-size: 12px;
      letter-spacing: -0.2px;
    }
    .city-status {
      font-size: 9px;
      font-weight: 700;
      padding: 1px 5px;
      background: rgba(0,0,0,0.2);
      border-radius: 4px;
      letter-spacing: 0.3px;
    }

    /* Popup Styling */
    .area-popup { font-size: 13px; line-height: 1.4; padding: 2px; }
    .area-popup strong { font-size: 15px; color: #1a2e28; display: block; margin-bottom: 3px; font-weight: 700; }
    .badge-live { display: inline-block; background: #e6f4f1; color: #0f5c44; padding: 3px 8px; border-radius: 6px; font-weight: 700; font-size: 11px; margin-bottom: 6px; }
    .badge-soon { display: inline-block; background: #fef3c7; color: #d97706; padding: 3px 8px; border-radius: 6px; font-weight: 700; font-size: 11px; margin-bottom: 6px; }
    .popup-sectors { font-size: 11px; color: #64736e; margin-bottom: 8px; line-height: 15px; }
    .popup-btn {
      display: block;
      width: 100%;
      text-align: center;
      padding: 6px 12px;
      border-radius: 6px;
      font-weight: 700;
      font-size: 12px;
      cursor: pointer;
      text-decoration: none;
      color: #fff;
      border: none;
    }
    .popup-btn-live { background: #0f5c44; }
    .popup-btn-soon { background: #d97706; }
  </style>
</head>
<body>
  <div id="map"></div>
  <script>
    var areas = ${areasJson};
    
    // Initial Center: Delhi NCR Cluster (Greater Noida focus)
    var map = L.map('map', {
      center: [28.5355, 77.4500],
      zoom: 11,
      zoomControl: false,
      attributionControl: true
    });
    map.attributionControl.setPrefix(false);

    L.tileLayer(${JSON.stringify(OSM_TILE_URL_TEMPLATE)}, {
      maxZoom: 19,
      attribution: ${JSON.stringify(`<a href="${OSM_COPYRIGHT_URL}" target="_blank" rel="noopener noreferrer">${OSM_ATTRIBUTION}</a>`)}
    }).addTo(map);

    var layerMap = {};

    areas.forEach(function(area) {
      if (!area.bbox) return;
      var sw = [area.bbox.swLat, area.bbox.swLng];
      var ne = [area.bbox.neLat, area.bbox.neLng];
      var bounds = [sw, ne];
      var centerLat = (area.bbox.swLat + area.bbox.neLat) / 2;
      var centerLng = (area.bbox.swLng + area.bbox.neLng) / 2;

      // Draw bounding box rectangle
      var rect = L.rectangle(bounds, {
        color: area.color,
        weight: area.isLive ? 2.5 : 1.5,
        dashArray: area.isLive ? null : '6, 6',
        fillColor: area.color,
        fillOpacity: area.isLive ? 0.22 : 0.12
      }).addTo(map);

      // Create Custom Marker Pill
      var pillClass = area.isLive ? 'city-pill-live' : (area.statusText === 'Coming Soon' ? 'city-pill-soon' : 'city-pill-planned');
      var dotClass = area.isLive ? 'pulse-dot' : 'soon-dot';
      var markerHtml = '<div class="city-pill ' + pillClass + '" id="marker-' + area.id + '">' +
        '<span class="' + dotClass + '"></span>' +
        '<span class="city-name">' + area.name + '</span>' +
        '<span class="city-status">' + area.statusText.toUpperCase() + '</span>' +
        '</div>';

      var markerIcon = L.divIcon({
        html: markerHtml,
        className: 'custom-city-marker',
        iconSize: [140, 32],
        iconAnchor: [70, 16]
      });

      var marker = L.marker([centerLat, centerLng], { icon: markerIcon }).addTo(map);

      var badgeClass = area.isLive ? 'badge-live' : 'badge-soon';
      var sectorsText = area.localities.length > 0 ? ('<div class="popup-sectors"><strong>Covered Sectors:</strong> ' + area.localities.join(', ') + '</div>') : '';
      var btnText = area.isLive ? ('Book in ' + area.name) : 'Notify Me When Available';
      var btnClass = area.isLive ? 'popup-btn-live' : 'popup-btn-soon';
      var actionType = area.isLive ? 'BOOK_AREA' : 'NOTIFY_AREA';

      var popupHtml = '<div class="area-popup">' +
        '<strong>' + area.name + '</strong>' +
        '<span class="' + badgeClass + '">' + area.statusText + '</span>' +
        sectorsText +
        '<button class="popup-btn ' + btnClass + '" onclick="window.parent.postMessage(JSON.stringify({ type: \\'' + actionType + '\\', areaId: \\'' + area.id + '\\', areaName: \\'' + area.name + '\\' }), \\'*\\')">' +
        btnText +
        '</button>' +
        '</div>';

      rect.bindPopup(popupHtml);
      marker.bindPopup(popupHtml);

      function handleSelect() {
        try {
          window.parent.postMessage(JSON.stringify({ type: 'AREA_CLICKED', areaId: area.id }), '*');
        } catch (e) {}
      }

      rect.on('click', handleSelect);
      marker.on('click', handleSelect);

      layerMap[area.id] = { rect: rect, marker: marker, bounds: bounds };
    });

    // Fit Initial View to Delhi NCR Cluster
    var ncrBounds = [];
    areas.forEach(function(a) {
      if ((a.region === 'Delhi NCR' || a.id === 'greater-noida' || a.id === 'noida') && a.bbox) {
        ncrBounds.push([a.bbox.swLat, a.bbox.swLng], [a.bbox.neLat, a.bbox.neLng]);
      }
    });
    if (ncrBounds.length > 0) {
      map.fitBounds(ncrBounds, { padding: [30, 30] });
    }

    // Message Listener for focusing areas or regions
    window.addEventListener('message', function(e) {
      try {
        var msg = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
        if (!msg) return;

        if (msg.type === 'FOCUS_AREA') {
          var entry = layerMap[msg.areaId];
          if (entry) {
            map.flyToBounds(entry.bounds, { padding: [40, 40], duration: 1.2 });
            entry.rect.openPopup();
          }
        } else if (msg.type === 'FOCUS_REGION') {
          if (msg.regionId === 'delhi-ncr') {
            if (ncrBounds.length > 0) map.flyToBounds(ncrBounds, { padding: [30, 30], duration: 1.2 });
          } else if (msg.regionId === 'bengaluru') {
            var blr = layerMap['bengaluru'];
            if (blr) map.flyToBounds(blr.bounds, { padding: [40, 40], duration: 1.2 });
          } else if (msg.regionId === 'mumbai') {
            var mum = layerMap['mumbai'];
            if (mum) map.flyToBounds(mum.bounds, { padding: [40, 40], duration: 1.2 });
          }
        }
      } catch (err) {}
    });
  </script>
</body>
</html>`;
  }, [areas]);

  // Focus map when area is selected
  const handleSelectArea = (area: ServiceArea) => {
    const areaId = area.cityId || area.id;
    setSelectedAreaId(areaId);
    focusMapOnArea(area);
  };

  const handleSetLocation = (area: ServiceArea) => {
    const primaryLocality = area.localities?.[0]?.name || area.displayName;
    const pinCode = area.localities?.[0]?.pinCode || "";

    setSelectedAddress({
      id: `area-${area.cityId || area.id}`,
      label: area.displayName,
      flatOrHouse: "",
      societyOrBuilding: "",
      locality: primaryLocality,
      city: area.displayName,
      state: area.state || "Uttar Pradesh",
      pinCode,
      landmark: "",
      serviceInstructions: "",
      latitude: (area.boundingBox.swLat + area.boundingBox.neLat) / 2,
      longitude: (area.boundingBox.swLng + area.boundingBox.neLng) / 2,
      isDefault: true,
    });

    setServiceability({
      isServiceable: true,
      comingSoon: false,
      isPaused: false,
      serviceArea: area,
      message: `Selected ${area.displayName}`,
    });

    router.replace("/(tabs)/home");
  };

  return (
    <SafeAreaView style={styles.container}>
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
        <View style={{ flex: 1, alignItems: "center" }}>
          <Text style={styles.headerTitle}>Where We Serve</Text>
          <Text style={styles.headerSub}>Real-Time Service Coverage</Text>
        </View>
        <TouchableOpacity
          style={styles.backBtn}
          onPress={() => refetch()}
          accessibilityRole="button"
          accessibilityLabel="Refresh coverage data"
        >
          <Ionicons name="refresh" size={20} color={BRAND} />
        </TouchableOpacity>
      </View>

      {/* Mode Switcher */}
      <View style={styles.tabBar}>
        <TouchableOpacity
          style={[styles.tabBtn, viewMode === "map" && styles.tabBtnActive]}
          onPress={() => setViewMode("map")}
          accessibilityRole="tab"
          accessibilityState={{ selected: viewMode === "map" }}
        >
          <Ionicons
            name="map"
            size={16}
            color={viewMode === "map" ? "#fff" : MUTED}
            style={{ marginRight: 6 }}
          />
          <Text style={[styles.tabText, viewMode === "map" && styles.tabTextActive]}>Coverage Map</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.tabBtn, viewMode === "list" && styles.tabBtnActive]}
          onPress={() => setViewMode("list")}
          accessibilityRole="tab"
          accessibilityState={{ selected: viewMode === "list" }}
        >
          <Ionicons
            name="list"
            size={16}
            color={viewMode === "list" ? "#fff" : MUTED}
            style={{ marginRight: 6 }}
          />
          <Text style={[styles.tabText, viewMode === "list" && styles.tabTextActive]}>
            All Areas ({areas.length})
          </Text>
        </TouchableOpacity>
      </View>

      {/* Address Checker Card */}
      <View style={styles.checkerCard}>
        <View style={styles.checkerHeader}>
          <Ionicons name="search" size={16} color={BRAND} />
          <Text style={styles.checkerTitle}>Check Your Area Coverage</Text>
        </View>

        <View style={styles.checkerInputRow}>
          <TextInput
            style={styles.checkerInput}
            value={checkQuery}
            onChangeText={setCheckQuery}
            placeholder="Enter locality, sector, or pincode..."
            placeholderTextColor="#94A3B8"
            onSubmitEditing={handleCheckAddress}
            returnKeyType="search"
          />
          <TouchableOpacity
            style={styles.checkBtn}
            onPress={handleCheckAddress}
            disabled={isChecking}
            activeOpacity={0.85}
          >
            {isChecking ? (
              <ActivityIndicator color="#fff" size="small" />
            ) : (
              <Text style={styles.checkBtnText}>Check</Text>
            )}
          </TouchableOpacity>
        </View>

        {/* Checker Result Notice */}
        {checkResult && (
          <View
            style={[
              styles.resultNotice,
              checkResult.status === "LIVE" && styles.resultLive,
              checkResult.status === "COMING_SOON" && styles.resultComingSoon,
              checkResult.status === "NOT_SERVICEABLE" && styles.resultUnavailable,
            ]}
          >
            <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
              <Ionicons
                name={
                  checkResult.status === "LIVE"
                    ? "checkmark-circle"
                    : checkResult.status === "COMING_SOON"
                    ? "time"
                    : "alert-circle"
                }
                size={20}
                color={
                  checkResult.status === "LIVE"
                    ? "#065F46"
                    : checkResult.status === "COMING_SOON"
                    ? "#92400E"
                    : "#991B1B"
                }
              />
              <View style={{ flex: 1 }}>
                <Text
                  style={[
                    styles.resultTitle,
                    checkResult.status === "LIVE" && { color: "#065F46" },
                    checkResult.status === "COMING_SOON" && { color: "#92400E" },
                    checkResult.status === "NOT_SERVICEABLE" && { color: "#991B1B" },
                  ]}
                >
                  {checkResult.title}
                </Text>
                <Text style={styles.resultDesc}>{checkResult.description}</Text>

                {/* Direct CTA depending on status */}
                {checkResult.status === "LIVE" && checkResult.area && (
                  <TouchableOpacity
                    style={styles.resultActionBtn}
                    onPress={() => handleSetLocation(checkResult.area!)}
                    activeOpacity={0.85}
                  >
                    <Text style={styles.resultActionText}>Book Service in {checkResult.area.displayName}</Text>
                    <Ionicons name="arrow-forward" size={14} color="#fff" />
                  </TouchableOpacity>
                )}

                {(checkResult.status === "COMING_SOON" || checkResult.status === "NOT_SERVICEABLE") && (
                  <TouchableOpacity
                    style={[styles.resultActionBtn, { backgroundColor: COMING_SOON_COLOR }]}
                    onPress={() =>
                      router.push({
                        pathname: "/waitlist",
                        params: {
                          locality: checkQuery,
                          city: checkResult.area?.displayName || "Delhi NCR",
                        },
                      })
                    }
                    activeOpacity={0.85}
                  >
                    <Ionicons name="notifications" size={14} color="#fff" style={{ marginRight: 6 }} />
                    <Text style={styles.resultActionText}>Notify Me When Live</Text>
                  </TouchableOpacity>
                )}
              </View>
            </View>
          </View>
        )}
      </View>

      {/* Main Content Area */}
      {isLoading ? (
        <View style={styles.loadingWrapper}>
          <ActivityIndicator size="large" color={BRAND} />
          <Text style={styles.loadingText}>Loading verified service coverage...</Text>
        </View>
      ) : viewMode === "map" ? (
        <ScrollView style={styles.mapScrollView} contentContainerStyle={styles.mapScrollContent} showsVerticalScrollIndicator={false}>
          {/* Region Switcher Pills */}
          <View style={styles.regionBar}>
            {REGION_PRESETS.map((reg) => {
              const isSelected = selectedRegion === reg.id;
              return (
                <TouchableOpacity
                  key={reg.id}
                  style={[styles.regionChip, isSelected && styles.regionChipSelected]}
                  onPress={() => handleSelectRegion(reg.id)}
                  activeOpacity={0.8}
                >
                  <Ionicons
                    name="navigate"
                    size={12}
                    color={isSelected ? BRAND : MUTED}
                    style={{ marginRight: 4 }}
                  />
                  <Text style={[styles.regionChipText, isSelected && styles.regionChipTextSelected]}>
                    {reg.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          {/* Legend Banner */}
          <View style={styles.legendBar}>
            <View style={styles.legendItem}>
              <View style={[styles.legendDot, { backgroundColor: LIVE_COLOR }]} />
              <Text style={styles.legendText}>Active & Live</Text>
            </View>
            <View style={styles.legendItem}>
              <View
                style={[
                  styles.legendDot,
                  { backgroundColor: COMING_SOON_COLOR, borderWidth: 1, borderColor: "#B45309" },
                ]}
              />
              <Text style={styles.legendText}>Coming Soon</Text>
            </View>
            <View style={styles.legendItem}>
              <View style={[styles.legendDot, { backgroundColor: PLANNED_COLOR }]} />
              <Text style={styles.legendText}>Planned Zone</Text>
            </View>
          </View>

          {/* Map Frame */}
          <View style={styles.mapFrame}>
            <iframe
              ref={iframeRef}
              title="Coverage Map"
              srcDoc={mapHtml}
              style={{ width: "100%", height: "100%", border: "none" } as any}
            />
          </View>

          {/* Map Tile Offline / Graceful Notice */}
          <View style={styles.mapNoteBar}>
            <Ionicons name="information-circle-outline" size={13} color={MUTED} />
            <Text style={styles.mapNoteText}>
              Interactive tiles via OpenStreetMap. Tap any city marker or card below to explore sectors.
            </Text>
          </View>

          {/* Quick Area Focus Bar */}
          <View style={styles.quickBar}>
            <Text style={styles.quickBarLabel}>Jump to city:</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.quickBarContent}>
              {areas.map((a) => {
                const isSelected = (a.cityId || a.id) === (currentArea?.cityId || currentArea?.id);
                const isLive = a.isActive && !a.isPaused && a.stateActive !== false && a.regionActive !== false;
                return (
                  <TouchableOpacity
                    key={a.cityId || a.id}
                    style={[styles.quickChip, isSelected && styles.quickChipSelected]}
                    onPress={() => handleSelectArea(a)}
                    activeOpacity={0.8}
                  >
                    <View
                      style={[
                        styles.quickDot,
                        { backgroundColor: isLive ? LIVE_COLOR : COMING_SOON_COLOR },
                      ]}
                    />
                    <Text style={[styles.quickText, isSelected && styles.quickTextSelected]}>
                      {a.displayName}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>

          {/* Coverage Directory Showcase Section */}
          <View style={styles.directorySection}>
            <View style={styles.directoryHeader}>
              <Ionicons name="shield-checkmark" size={18} color={BRAND} />
              <View style={{ flex: 1 }}>
                <Text style={styles.directoryTitle}>Verified Service Zones & Localities</Text>
                <Text style={styles.directorySubtitle}>
                  Real-time status across verified delivery perimeters
                </Text>
              </View>
            </View>

            {/* 1. Active & Live Zones */}
            <View style={styles.groupSection}>
              <View style={styles.groupHeader}>
                <View style={[styles.groupDot, { backgroundColor: LIVE_COLOR }]} />
                <Text style={styles.groupTitle}>Active & Live Now ({liveAreas.length} zones)</Text>
              </View>

              {liveAreas.map((area) => (
                <View key={area.cityId || area.id} style={styles.showcaseCard}>
                  <View style={styles.showcaseCardTop}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.showcaseCity}>{area.displayName}</Text>
                      <Text style={styles.showcaseMeta}>
                        {area.region || area.state} · {area.state}
                      </Text>
                    </View>
                    <View style={[styles.statusBadge, styles.statusBadgeLive]}>
                      <View style={[styles.statusBadgeDot, { backgroundColor: LIVE_COLOR }]} />
                      <Text style={[styles.statusBadgeText, { color: LIVE_COLOR }]}>Live Now</Text>
                    </View>
                  </View>

                  {/* Sectors */}
                  {area.localities && area.localities.length > 0 && (
                    <View style={styles.showcaseSectorsWrap}>
                      <Text style={styles.showcaseSectorsLabel}>Covered Sectors:</Text>
                      <View style={styles.localitiesGrid}>
                        {area.localities.slice(0, 6).map((loc) => (
                          <View key={loc.name} style={styles.localityPill}>
                            <Text style={styles.localityPillText}>
                              {loc.name} {loc.pinCode ? `(${loc.pinCode})` : ""}
                            </Text>
                          </View>
                        ))}
                      </View>
                    </View>
                  )}

                  <View style={styles.showcaseActions}>
                    <TouchableOpacity
                      style={styles.showcasePrimaryBtn}
                      onPress={() => handleSetLocation(area)}
                      activeOpacity={0.85}
                    >
                      <Ionicons name="checkmark-circle" size={15} color="#fff" style={{ marginRight: 6 }} />
                      <Text style={styles.showcasePrimaryBtnText}>Book Service in {area.displayName}</Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={styles.showcaseSecondaryBtn}
                      onPress={() => handleSelectArea(area)}
                      activeOpacity={0.85}
                    >
                      <Ionicons name="locate-outline" size={14} color={BRAND} style={{ marginRight: 4 }} />
                      <Text style={styles.showcaseSecondaryBtnText}>View on Map</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              ))}
            </View>

            {/* 2. Expansion Zones (Coming Soon) */}
            <View style={styles.groupSection}>
              <View style={styles.groupHeader}>
                <View style={[styles.groupDot, { backgroundColor: COMING_SOON_COLOR }]} />
                <Text style={styles.groupTitle}>Expansion Zones — Opening Soon ({comingSoonAreas.length} zones)</Text>
              </View>

              {comingSoonAreas.map((area) => (
                <View key={area.cityId || area.id} style={styles.showcaseCard}>
                  <View style={styles.showcaseCardTop}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.showcaseCity}>{area.displayName}</Text>
                      <Text style={styles.showcaseMeta}>
                        {area.region || area.state} · {area.state}
                      </Text>
                    </View>
                    <View style={[styles.statusBadge, styles.statusBadgeSoon]}>
                      <View style={[styles.statusBadgeDot, { backgroundColor: COMING_SOON_COLOR }]} />
                      <Text style={[styles.statusBadgeText, { color: COMING_SOON_COLOR }]}>Coming Soon</Text>
                    </View>
                  </View>

                  {/* Sectors */}
                  {area.localities && area.localities.length > 0 && (
                    <View style={styles.showcaseSectorsWrap}>
                      <Text style={styles.showcaseSectorsLabel}>Planned Sectors:</Text>
                      <View style={styles.localitiesGrid}>
                        {area.localities.slice(0, 6).map((loc) => (
                          <View key={loc.name} style={styles.localityPill}>
                            <Text style={styles.localityPillText}>
                              {loc.name} {loc.pinCode ? `(${loc.pinCode})` : ""}
                            </Text>
                          </View>
                        ))}
                      </View>
                    </View>
                  )}

                  <View style={styles.showcaseActions}>
                    <TouchableOpacity
                      style={[styles.showcasePrimaryBtn, { backgroundColor: COMING_SOON_COLOR }]}
                      onPress={() =>
                        router.push({
                          pathname: "/waitlist",
                          params: { city: area.displayName },
                        })
                      }
                      activeOpacity={0.85}
                    >
                      <Ionicons name="notifications-outline" size={15} color="#fff" style={{ marginRight: 6 }} />
                      <Text style={styles.showcasePrimaryBtnText}>Notify Me When Live</Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={styles.showcaseSecondaryBtn}
                      onPress={() => handleSelectArea(area)}
                      activeOpacity={0.85}
                    >
                      <Ionicons name="locate-outline" size={14} color={BRAND} style={{ marginRight: 4 }} />
                      <Text style={styles.showcaseSecondaryBtnText}>View on Map</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              ))}
            </View>

            {/* 3. Planned Zones */}
            {plannedAreas.length > 0 && (
              <View style={styles.groupSection}>
                <View style={styles.groupHeader}>
                  <View style={[styles.groupDot, { backgroundColor: PLANNED_COLOR }]} />
                  <Text style={styles.groupTitle}>Planned Metros ({plannedAreas.length} zones)</Text>
                </View>

                {plannedAreas.map((area) => (
                  <View key={area.cityId || area.id} style={styles.showcaseCard}>
                    <View style={styles.showcaseCardTop}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.showcaseCity}>{area.displayName}</Text>
                        <Text style={styles.showcaseMeta}>
                          {area.region || area.state} · Operations Under Development
                        </Text>
                      </View>
                      <View style={[styles.statusBadge, { backgroundColor: "#F1F5F9" }]}>
                        <View style={[styles.statusBadgeDot, { backgroundColor: PLANNED_COLOR }]} />
                        <Text style={[styles.statusBadgeText, { color: PLANNED_COLOR }]}>Planned Zone</Text>
                      </View>
                    </View>

                    <View style={styles.showcaseActions}>
                      <TouchableOpacity
                        style={[styles.showcasePrimaryBtn, { backgroundColor: PLANNED_COLOR }]}
                        onPress={() =>
                          router.push({
                            pathname: "/waitlist",
                            params: { city: area.displayName },
                          })
                        }
                        activeOpacity={0.85}
                      >
                        <Ionicons name="mail-outline" size={15} color="#fff" style={{ marginRight: 6 }} />
                        <Text style={styles.showcasePrimaryBtnText}>Register Interest</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                ))}
              </View>
            )}
          </View>
        </ScrollView>
      ) : (
        /* List View */
        <ScrollView contentContainerStyle={styles.listContainer} showsVerticalScrollIndicator={false}>
          {/* Search Filter */}
          <View style={styles.searchBar}>
            <Ionicons name="filter" size={16} color={MUTED} />
            <TextInput
              style={styles.searchInput}
              value={searchQuery}
              onChangeText={setSearchQuery}
              placeholder="Filter by city, sector, or pincode..."
              placeholderTextColor="#94A3B8"
            />
            {searchQuery ? (
              <TouchableOpacity onPress={() => setSearchQuery("")}>
                <Ionicons name="close-circle" size={16} color={MUTED} />
              </TouchableOpacity>
            ) : null}
          </View>

          {filteredAreas.length === 0 ? (
            <View style={styles.emptyState}>
              <Ionicons name="location-outline" size={48} color="#94A3B8" />
              <Text style={styles.emptyTitle}>No matching service areas</Text>
              <Text style={styles.emptySub}>
                We couldn't find a zone matching "{searchQuery}". Want us to launch there?
              </Text>
              <TouchableOpacity
                style={styles.emptyBtn}
                onPress={() =>
                  router.push({
                    pathname: "/waitlist",
                    params: { locality: searchQuery },
                  })
                }
              >
                <Text style={styles.emptyBtnText}>Register Interest for "{searchQuery}"</Text>
              </TouchableOpacity>
            </View>
          ) : (
            filteredAreas.map((area) => {
              const isLive = area.isActive && !area.isPaused && area.stateActive !== false && aRegionActive(area);
              const isPaused = area.isPaused;
              const localities = area.localities || [];
              const servicesCount = area.serviceIds?.length || 0;

              return (
                <View key={area.cityId || area.id} style={styles.areaCard}>
                  <View style={styles.areaCardHeader}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.areaName}>{area.displayName}</Text>
                      <Text style={styles.areaMeta}>
                        {area.region || area.state || "Delhi NCR"} · {area.state || "India"}
                      </Text>
                    </View>

                    <View
                      style={[
                        styles.statusBadge,
                        isLive && styles.statusBadgeLive,
                        !isLive && !isPaused && styles.statusBadgeSoon,
                        isPaused && styles.statusBadgePaused,
                      ]}
                    >
                      <View
                        style={[
                          styles.statusBadgeDot,
                          {
                            backgroundColor: isPaused
                              ? PAUSED_COLOR
                              : isLive
                              ? LIVE_COLOR
                              : COMING_SOON_COLOR,
                          },
                        ]}
                      />
                      <Text
                        style={[
                          styles.statusBadgeText,
                          isLive && { color: LIVE_COLOR },
                          !isLive && !isPaused && { color: COMING_SOON_COLOR },
                          isPaused && { color: PAUSED_COLOR },
                        ]}
                      >
                        {isPaused ? "Paused" : isLive ? "Live Now" : "Coming Soon"}
                      </Text>
                    </View>
                  </View>

                  {/* Localities / Sectors */}
                  {localities.length > 0 && (
                    <View style={styles.localitiesSection}>
                      <Text style={styles.localitiesTitle}>Covered Sectors & Neighborhoods:</Text>
                      <View style={styles.localitiesGrid}>
                        {localities.slice(0, 8).map((loc) => (
                          <View key={loc.name} style={styles.localityPill}>
                            <Text style={styles.localityPillText}>
                              {loc.name} {loc.pinCode ? `(${loc.pinCode})` : ""}
                            </Text>
                          </View>
                        ))}
                        {localities.length > 8 && (
                          <View style={[styles.localityPill, { backgroundColor: "#E2E8F0" }]}>
                            <Text style={styles.localityPillText}>+{localities.length - 8} more</Text>
                          </View>
                        )}
                      </View>
                    </View>
                  )}

                  {/* Services Offering */}
                  <View style={styles.servicesRow}>
                    <Ionicons name="sparkles-outline" size={14} color={BRAND} />
                    <Text style={styles.servicesText}>
                      {isLive
                        ? `${servicesCount > 0 ? servicesCount : "Full range of"} domestic task categories available`
                        : "Domestic cleaning, kitchen & housekeeping planned"}
                    </Text>
                  </View>

                  {/* Actions */}
                  <View style={styles.cardActions}>
                    {isLive ? (
                      <TouchableOpacity
                        style={styles.cardPrimaryBtn}
                        onPress={() => handleSetLocation(area)}
                        activeOpacity={0.85}
                      >
                        <Ionicons name="checkmark-sharp" size={15} color="#fff" style={{ marginRight: 6 }} />
                        <Text style={styles.cardPrimaryBtnText}>Select as Service Location</Text>
                      </TouchableOpacity>
                    ) : (
                      <TouchableOpacity
                        style={[styles.cardPrimaryBtn, { backgroundColor: COMING_SOON_COLOR }]}
                        onPress={() =>
                          router.push({
                            pathname: "/waitlist",
                            params: {
                              city: area.displayName,
                              locality: area.localities?.[0]?.name || "",
                            },
                          })
                        }
                        activeOpacity={0.85}
                      >
                        <Ionicons name="notifications-outline" size={15} color="#fff" style={{ marginRight: 6 }} />
                        <Text style={styles.cardPrimaryBtnText}>Notify Me When Available</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                </View>
              );
            })
          )}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

function aRegionActive(area: ServiceArea): boolean {
  return area.regionActive !== false;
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
  headerTitle: { fontSize: 17, fontFamily: "Inter_700Bold", color: INK },
  headerSub: { fontSize: 11, fontFamily: "Inter_500Medium", color: MUTED, marginTop: 1 },

  tabBar: {
    flexDirection: "row",
    backgroundColor: "#fff",
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: LINE,
    gap: 8,
  },
  tabBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 9,
    borderRadius: 10,
    backgroundColor: "#F1F5F9",
  },
  tabBtnActive: { backgroundColor: BRAND },
  tabText: { fontSize: 13, fontFamily: "Inter_600SemiBold", color: MUTED },
  tabTextActive: { color: "#fff" },

  /* Address Checker */
  checkerCard: {
    backgroundColor: "#fff",
    marginHorizontal: 16,
    marginTop: 12,
    marginBottom: 8,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: LINE,
    padding: 12,
    gap: 10,
  },
  checkerHeader: { flexDirection: "row", alignItems: "center", gap: 6 },
  checkerTitle: { fontSize: 13, fontFamily: "Inter_700Bold", color: INK },
  checkerInputRow: { flexDirection: "row", gap: 8 },
  checkerInput: {
    flex: 1,
    backgroundColor: "#F8FAF9",
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    color: INK,
  },
  checkBtn: {
    backgroundColor: BRAND,
    paddingHorizontal: 16,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  checkBtnText: { color: "#fff", fontSize: 13, fontFamily: "Inter_700Bold" },

  resultNotice: {
    borderRadius: 10,
    padding: 12,
    borderWidth: 1,
    marginTop: 2,
  },
  resultLive: { backgroundColor: "#ECFDF5", borderColor: "#A7F3D0" },
  resultComingSoon: { backgroundColor: "#FFFBEB", borderColor: "#FDE68A" },
  resultUnavailable: { backgroundColor: "#FEF2F2", borderColor: "#FECACA" },

  resultTitle: { fontSize: 13, fontFamily: "Inter_700Bold", marginBottom: 2 },
  resultDesc: { fontSize: 12, fontFamily: "Inter_400Regular", color: "#475569", lineHeight: 17 },
  resultActionBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: BRAND,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 8,
    marginTop: 8,
    alignSelf: "flex-start",
  },
  resultActionText: { color: "#fff", fontSize: 12, fontFamily: "Inter_700Bold", marginRight: 4 },

  /* Map Container & Scroll */
  mapScrollView: { flex: 1 },
  mapScrollContent: { paddingBottom: 40 },

  regionBar: {
    flexDirection: "row",
    paddingHorizontal: 16,
    paddingVertical: 8,
    backgroundColor: "#fff",
    borderBottomWidth: 1,
    borderBottomColor: LINE,
    gap: 8,
  },
  regionChip: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 14,
    backgroundColor: "#F1F5F9",
    borderWidth: 1,
    borderColor: LINE,
  },
  regionChipSelected: {
    backgroundColor: "#E6F4F1",
    borderColor: BRAND,
  },
  regionChipText: { fontSize: 11, fontFamily: "Inter_600SemiBold", color: MUTED },
  regionChipTextSelected: { color: BRAND },

  legendBar: {
    flexDirection: "row",
    justifyContent: "space-around",
    backgroundColor: "#fff",
    paddingVertical: 8,
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    borderBottomColor: LINE,
  },
  legendItem: { flexDirection: "row", alignItems: "center", gap: 6 },
  legendDot: { width: 10, height: 10, borderRadius: 5 },
  legendText: { fontSize: 11, fontFamily: "Inter_500Medium", color: MUTED },

  mapFrame: {
    height: 330,
    backgroundColor: "#E2E8F0",
    marginHorizontal: 16,
    marginTop: 10,
    borderRadius: 16,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: LINE,
  },
  mapNoteBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 20,
    marginTop: 6,
    marginBottom: 4,
  },
  mapNoteText: { fontSize: 10, fontFamily: "Inter_400Regular", color: MUTED },

  quickBar: {
    paddingHorizontal: 16,
    paddingVertical: 6,
    gap: 6,
  },
  quickBarLabel: { fontSize: 11, fontFamily: "Inter_600SemiBold", color: MUTED },
  quickBarContent: { gap: 8 },
  quickChip: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#fff",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: LINE,
    gap: 6,
  },
  quickChipSelected: {
    backgroundColor: "#E6F4F1",
    borderColor: BRAND,
  },
  quickDot: { width: 8, height: 8, borderRadius: 4 },
  quickText: { fontSize: 12, fontFamily: "Inter_600SemiBold", color: INK },
  quickTextSelected: { color: BRAND },

  /* Directory Section */
  directorySection: {
    marginTop: 14,
    paddingHorizontal: 16,
    gap: 12,
  },
  directoryHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingBottom: 4,
    borderBottomWidth: 1,
    borderBottomColor: LINE,
  },
  directoryTitle: { fontSize: 14, fontFamily: "Inter_700Bold", color: INK },
  directorySubtitle: { fontSize: 11, fontFamily: "Inter_400Regular", color: MUTED },

  groupSection: { gap: 8, marginTop: 4 },
  groupHeader: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 2 },
  groupDot: { width: 8, height: 8, borderRadius: 4 },
  groupTitle: { fontSize: 12, fontFamily: "Inter_700Bold", color: INK },

  showcaseCard: {
    backgroundColor: "#fff",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: LINE,
    padding: 14,
    gap: 10,
  },
  showcaseCardTop: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 10,
  },
  showcaseCity: { fontSize: 15, fontFamily: "Inter_700Bold", color: INK },
  showcaseMeta: { fontSize: 11, fontFamily: "Inter_400Regular", color: MUTED, marginTop: 1 },
  showcaseSectorsWrap: { gap: 4 },
  showcaseSectorsLabel: { fontSize: 10, fontFamily: "Inter_600SemiBold", color: MUTED },
  showcaseActions: { flexDirection: "row", gap: 8, marginTop: 2 },
  showcasePrimaryBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: BRAND,
    paddingVertical: 9,
    paddingHorizontal: 12,
    borderRadius: 8,
  },
  showcasePrimaryBtnText: { color: "#fff", fontSize: 12, fontFamily: "Inter_700Bold" },
  showcaseSecondaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#F1F5F9",
    borderWidth: 1,
    borderColor: LINE,
    paddingVertical: 9,
    paddingHorizontal: 12,
    borderRadius: 8,
  },
  showcaseSecondaryBtnText: { color: BRAND, fontSize: 12, fontFamily: "Inter_600SemiBold" },

  /* List Container */
  listContainer: { padding: 16, paddingBottom: 40, gap: 12 },
  searchBar: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#fff",
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 8,
    marginBottom: 4,
  },
  searchInput: { flex: 1, fontSize: 13, fontFamily: "Inter_400Regular", color: INK },

  areaCard: {
    backgroundColor: "#fff",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: LINE,
    padding: 16,
    gap: 12,
  },
  areaCardHeader: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 10 },
  areaName: { fontSize: 16, fontFamily: "Inter_700Bold", color: INK },
  areaMeta: { fontSize: 12, fontFamily: "Inter_400Regular", color: MUTED, marginTop: 2 },

  statusBadge: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 12,
    gap: 5,
  },
  statusBadgeLive: { backgroundColor: "#ECFDF5" },
  statusBadgeSoon: { backgroundColor: "#FFFBEB" },
  statusBadgePaused: { backgroundColor: "#FEF2F2" },
  statusBadgeDot: { width: 6, height: 6, borderRadius: 3 },
  statusBadgeText: { fontSize: 11, fontFamily: "Inter_700Bold" },

  localitiesSection: { gap: 6 },
  localitiesTitle: { fontSize: 11, fontFamily: "Inter_600SemiBold", color: MUTED },
  localitiesGrid: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  localityPill: {
    backgroundColor: "#F1F5F9",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  localityPillText: { fontSize: 11, fontFamily: "Inter_500Medium", color: INK },

  servicesRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  servicesText: { fontSize: 12, fontFamily: "Inter_400Regular", color: BRAND },

  cardActions: { marginTop: 4 },
  cardPrimaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: BRAND,
    paddingVertical: 10,
    borderRadius: 10,
  },
  cardPrimaryBtnText: { color: "#fff", fontSize: 13, fontFamily: "Inter_700Bold" },

  /* Loading & Empty */
  loadingWrapper: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32, gap: 12 },
  loadingText: { fontSize: 13, fontFamily: "Inter_500Medium", color: MUTED },
  emptyState: { alignItems: "center", justifyContent: "center", padding: 32, gap: 10 },
  emptyTitle: { fontSize: 16, fontFamily: "Inter_700Bold", color: INK },
  emptySub: { fontSize: 13, fontFamily: "Inter_400Regular", color: MUTED, textAlign: "center", lineHeight: 18 },
  emptyBtn: { backgroundColor: BRAND, paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10, marginTop: 4 },
  emptyBtnText: { color: "#fff", fontSize: 13, fontFamily: "Inter_700Bold" },
});
