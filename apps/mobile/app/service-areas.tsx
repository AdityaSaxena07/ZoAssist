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

type ViewMode = "map" | "list";

export default function ServiceAreasScreen() {
  const router = useRouter();
  const { selectedAddress, setSelectedAddress, setServiceability } = useLocationStore();

  const [viewMode, setViewMode] = useState<ViewMode>("map");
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

  // Active / Live areas vs Planned / Coming soon areas
  const liveAreas = useMemo(() => areas.filter((a) => a.isActive && !a.isPaused && a.stateActive !== false && a.regionActive !== false), [areas]);
  const comingSoonAreas = useMemo(() => areas.filter((a) => !a.isActive || a.stateActive === false || a.regionActive === false), [areas]);
  const pausedAreas = useMemo(() => areas.filter((a) => a.isPaused), [areas]);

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

  // Handle address check
  const handleCheckAddress = async () => {
    if (!checkQuery.trim()) return;
    setIsChecking(true);
    setCheckResult(null);

    const q = checkQuery.trim();

    // Check locality / pincode against all active service areas first
    const matchedLiveArea = liveAreas.find((area) =>
      area.localities?.some(
        (l) =>
          l.name.toLowerCase().includes(q.toLowerCase()) ||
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
      return;
    }

    // Check against coming soon areas
    const matchedComingSoon = comingSoonAreas.find((area) =>
      area.displayName.toLowerCase().includes(q.toLowerCase()) ||
      area.localities?.some(
        (l) =>
          l.name.toLowerCase().includes(q.toLowerCase()) ||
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
      return;
    }

    // Fallback: outside configured zones
    setIsChecking(false);
    setCheckResult({
      status: "NOT_SERVICEABLE",
      title: "Area Outside Current Launch Perimeter",
      description: `"${q}" is not yet within our active or expansion routes. Tell us you'd like ZoAssist here and we'll prioritize your neighborhood!`,
      area: null,
    });
  };

  // Center coordinate for map view
  const mapCenter = useMemo(() => {
    if (currentArea?.boundingBox) {
      const { swLat, swLng, neLat, neLng } = currentArea.boundingBox;
      return {
        lat: (swLat + neLat) / 2,
        lng: (swLng + neLng) / 2,
      };
    }
    return { lat: 28.5355, lng: 77.3910 }; // Default NCR
  }, [currentArea]);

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
    html, body, #map { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #f8faf9; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    .leaflet-control-zoom { display: none !important; }
    .leaflet-control-attribution { font-size: 10px; background: rgba(255,255,255,0.85) !important; padding: 2px 6px; }
    .area-popup { font-size: 13px; line-height: 1.4; }
    .area-popup strong { font-size: 14px; color: #1a2e28; display: block; margin-bottom: 2px; }
    .badge-live { display: inline-block; background: #e6f4f1; color: #0f5c44; padding: 2px 6px; border-radius: 4px; font-weight: 600; font-size: 11px; margin-bottom: 6px; }
    .badge-soon { display: inline-block; background: #fef3c7; color: #d97706; padding: 2px 6px; border-radius: 4px; font-weight: 600; font-size: 11px; margin-bottom: 6px; }
  </style>
</head>
<body>
  <div id="map"></div>
  <script>
    var areas = ${areasJson};
    var map = L.map('map', {
      center: [${mapCenter.lat}, ${mapCenter.lng}],
      zoom: 11,
      zoomControl: false,
      attributionControl: true
    });
    map.attributionControl.setPrefix(false);

    L.tileLayer(${JSON.stringify(OSM_TILE_URL_TEMPLATE)}, {
      maxZoom: 19,
      attribution: ${JSON.stringify(`<a href="${OSM_COPYRIGHT_URL}" target="_blank" rel="noopener noreferrer">${OSM_ATTRIBUTION}</a>`)}
    }).addTo(map);

    var boundsGroup = [];

    areas.forEach(function(area) {
      if (!area.bbox) return;
      var sw = [area.bbox.swLat, area.bbox.swLng];
      var ne = [area.bbox.neLat, area.bbox.neLng];
      var bounds = [sw, ne];
      boundsGroup.push(sw, ne);

      var rect = L.rectangle(bounds, {
        color: area.color,
        weight: area.isLive ? 2.5 : 1.5,
        dashArray: area.isLive ? null : '6, 6',
        fillColor: area.color,
        fillOpacity: area.isLive ? 0.22 : 0.12
      }).addTo(map);

      var badgeClass = area.isLive ? 'badge-live' : 'badge-soon';
      var localitiesList = area.localities.length > 0 ? ('<div style="color: #64736e; font-size: 11px; margin-top: 4px;">Sectors: ' + area.localities.join(', ') + '</div>') : '';

      rect.bindPopup(
        '<div class="area-popup">' +
        '<strong>' + area.name + '</strong>' +
        '<span class="' + badgeClass + '">' + area.statusText + '</span>' +
        localitiesList +
        '</div>'
      );
    });

    if (boundsGroup.length > 0) {
      map.fitBounds(boundsGroup, { padding: [24, 24] });
    }

    window.addEventListener('message', function(e) {
      try {
        var msg = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
        if (msg && msg.type === 'FOCUS_AREA') {
          var target = areas.find(function(a) { return a.id === msg.areaId; });
          if (target && target.bbox) {
            map.fitBounds([[target.bbox.swLat, target.bbox.swLng], [target.bbox.neLat, target.bbox.neLng]], { padding: [30, 30] });
          }
        }
      } catch (err) {}
    });
  </script>
</body>
</html>`;
  }, [areas, mapCenter]);

  // Focus map when area is selected
  const handleSelectArea = (area: ServiceArea) => {
    const areaId = area.cityId || area.id;
    setSelectedAreaId(areaId);
    if (Platform.OS === "web" && iframeRef.current && iframeRef.current.contentWindow) {
      iframeRef.current.contentWindow.postMessage(
        JSON.stringify({ type: "FOCUS_AREA", areaId }),
        "*",
      );
    }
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
        <View style={styles.mapContainer}>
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
              <View style={[styles.legendDot, { backgroundColor: "#CBD5E1" }]} />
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

          {/* Quick Area Focus Bar */}
          <View style={styles.quickBar}>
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
        </View>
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
              const isLive = area.isActive && !area.isPaused && area.stateActive !== false && area.regionActive !== false;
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

  /* Map Container */
  mapContainer: { flex: 1 },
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

  mapFrame: { flex: 1, backgroundColor: "#E2E8F0" },

  quickBar: {
    backgroundColor: "#fff",
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: LINE,
  },
  quickBarContent: { paddingHorizontal: 16, gap: 8 },
  quickChip: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#F1F5F9",
    paddingHorizontal: 12,
    paddingVertical: 7,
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
