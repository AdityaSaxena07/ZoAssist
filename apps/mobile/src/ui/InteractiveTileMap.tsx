import React, { useState, useEffect, useRef, useMemo, useCallback } from "react";
import {
  View,
  Image,
  StyleSheet,
  PanResponder,
  Animated,
  TouchableOpacity,
  Text,
  ActivityIndicator,
  Platform,
  Linking,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Svg, { Polygon } from "react-native-svg";

interface LatLng {
  lat: number;
  lng: number;
}

/**
 * Keyless tile providers only. CARTO basemaps were removed: without an API key they
 * stamp an "API KEY REQUIRED" watermark across the map canvas.
 */
export type MapTileProvider = "OPEN_STREET_MAP";

export const DEFAULT_MAP_PROVIDER: MapTileProvider = "OPEN_STREET_MAP";

export interface MapProviderConfig {
  name: MapTileProvider;
  urlTemplate: string;
  /** Optional `{s}` rotation; empty when the template has no `{s}` placeholder. */
  subdomains: string[];
  attribution: string;
  /** Link required by the provider's attribution terms. */
  attributionUrl: string;
  maxZoom: number;
  minZoom: number;
}

export const OSM_TILE_URL_TEMPLATE = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
export const OSM_ATTRIBUTION = "© OpenStreetMap contributors";
export const OSM_COPYRIGHT_URL = "https://www.openstreetmap.org/copyright";

export const MAP_PROVIDERS: Record<MapTileProvider, MapProviderConfig> = {
  OPEN_STREET_MAP: {
    name: "OPEN_STREET_MAP",
    // OSM's canonical single host; the legacy a/b/c subdomains are deprecated.
    urlTemplate: OSM_TILE_URL_TEMPLATE,
    subdomains: [],
    attribution: OSM_ATTRIBUTION,
    attributionUrl: OSM_COPYRIGHT_URL,
    maxZoom: 19,
    minZoom: 1,
  },
};

export function getMapProvider(provider?: MapTileProvider | string | null): MapProviderConfig {
  return MAP_PROVIDERS[(provider ?? DEFAULT_MAP_PROVIDER) as MapTileProvider] ?? MAP_PROVIDERS[DEFAULT_MAP_PROVIDER];
}

export function resolveTileUrl(
  provider: MapProviderConfig,
  z: number,
  x: number,
  y: number,
  isRetina = false,
): string {
  const subdomains = provider.subdomains;
  const sub = subdomains.length > 0 ? subdomains[Math.abs(x + y) % subdomains.length]! : "";
  const r = isRetina ? "@2x" : "";
  return provider.urlTemplate
    .replace("{s}", sub)
    .replace("{z}", String(z))
    .replace("{x}", String(x))
    .replace("{y}", String(y))
    .replace("{r}", r);
}

/** Cap on remembered failed tile keys so a long session cannot grow the set unbounded. */
const MAX_FAILED_TILE_KEYS = 256;
/** Never show the initial loading spinner for longer than this. */
const LOADING_SPINNER_MAX_MS = 4000;

export interface ExternalMapNavigationOptions {
  latitude: number;
  longitude: number;
  label?: string;
}

export function getExternalMapUrl(opts: ExternalMapNavigationOptions): string {
  const { latitude, longitude, label = "Destination" } = opts;
  const encodedLabel = encodeURIComponent(label);
  if (Platform.OS === "ios") {
    return `maps://?daddr=${latitude},${longitude}&q=${encodedLabel}`;
  }
  if (Platform.OS === "android") {
    return `geo:${latitude},${longitude}?q=${latitude},${longitude}(${encodedLabel})`;
  }
  return `https://www.google.com/maps/dir/?api=1&destination=${latitude},${longitude}`;
}

export interface MapPartnerMarker {
  lat: number;
  lng: number;
  bearing?: number; // 0-360 degrees
  speedKmph?: number;
}

export interface MapDestinationMarker {
  lat: number;
  lng: number;
  label?: string;
}

interface InteractiveTileMapProps {
  center: LatLng;
  onCenterChange?: (coords: LatLng) => void;
  style?: any;
  minZoom?: number;
  maxZoom?: number;
  initialZoom?: number;
  polygonBoundary?: Array<{ lat: number; lng: number }> | Array<[number, number]>;
  partnerMarker?: MapPartnerMarker | undefined;
  destinationMarker?: MapDestinationMarker | undefined;
  provider?: MapTileProvider | undefined;
}

const TILE_SIZE = 256;

// Slippy map tile calculations (Web Mercator EPSG:3857)
function lon2tile(lon: number, zoom: number): number {
  return ((lon + 180) / 360) * Math.pow(2, zoom);
}

function lat2tile(lat: number, zoom: number): number {
  const rad = (lat * Math.PI) / 180;
  return (
    ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) *
    Math.pow(2, zoom)
  );
}

function tile2lon(x: number, zoom: number): number {
  return (x / Math.pow(2, zoom)) * 360 - 180;
}

function tile2lat(y: number, zoom: number): number {
  const n = Math.PI - (2 * Math.PI * y) / Math.pow(2, zoom);
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

export function InteractiveTileMap({
  center,
  onCenterChange,
  style,
  minZoom = 14,
  maxZoom = 18,
  initialZoom = 16,
  polygonBoundary,
  partnerMarker,
  destinationMarker,
  provider = DEFAULT_MAP_PROVIDER,
}: InteractiveTileMapProps) {
  const [zoom, setZoom] = useState(initialZoom);
  const [layoutSize, setLayoutSize] = useState({ width: 0, height: 0 });
  const providerConfig = getMapProvider(provider);

  // Tiles that failed to load are rendered as plain placeholders (no retry loop),
  // and the user gets a non-blocking notice instead of a spinner that never ends.
  const [failedTiles, setFailedTiles] = useState<ReadonlySet<string>>(() => new Set());
  const [spinnerTimedOut, setSpinnerTimedOut] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setSpinnerTimedOut(true), LOADING_SPINNER_MAX_MS);
    return () => clearTimeout(t);
  }, []);

  const handleTileError = useCallback((key: string) => {
    setFailedTiles((prev) => {
      if (prev.has(key)) return prev;
      const next = new Set(prev.size >= MAX_FAILED_TILE_KEYS ? [] : prev);
      next.add(key);
      return next;
    });
  }, []);

  // Center coordinate state in world pixels
  const centerLatRef = useRef(center.lat);
  const centerLngRef = useRef(center.lng);
  const [currentCenter, setCurrentCenter] = useState<LatLng>(center);

  // Pan offset animation
  const panOffset = useRef(new Animated.ValueXY({ x: 0, y: 0 })).current;
  const currentPan = useRef({ x: 0, y: 0 });

  // Keep internal center synced when external center prop changes significantly
  useEffect(() => {
    const latDiff = Math.abs(center.lat - centerLatRef.current);
    const lngDiff = Math.abs(center.lng - centerLngRef.current);
    if (latDiff > 0.0001 || lngDiff > 0.0001) {
      centerLatRef.current = center.lat;
      centerLngRef.current = center.lng;
      setCurrentCenter({ lat: center.lat, lng: center.lng });
      panOffset.setValue({ x: 0, y: 0 });
      currentPan.current = { x: 0, y: 0 };
    }
  }, [center.lat, center.lng]);

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: (_, gesture) =>
          Math.abs(gesture.dx) > 2 || Math.abs(gesture.dy) > 2,
        onPanResponderGrant: () => {
          panOffset.setOffset({
            x: currentPan.current.x,
            y: currentPan.current.y,
          });
          panOffset.setValue({ x: 0, y: 0 });
        },
        onPanResponderMove: (_, gesture) => {
          panOffset.setValue({ x: gesture.dx, y: gesture.dy });
        },
        onPanResponderRelease: (_, gesture) => {
          panOffset.flattenOffset();
          const totalDx = gesture.dx;
          const totalDy = gesture.dy;

          if (layoutSize.width === 0 || layoutSize.height === 0) return;

          // Compute new world center based on drag delta
          const actualWorldX = lon2tile(centerLngRef.current, zoom) * TILE_SIZE - totalDx;
          const actualWorldY = lat2tile(centerLatRef.current, zoom) * TILE_SIZE - totalDy;

          const newLng = tile2lon(actualWorldX / TILE_SIZE, zoom);
          const newLat = tile2lat(actualWorldY / TILE_SIZE, zoom);

          centerLatRef.current = newLat;
          centerLngRef.current = newLng;
          setCurrentCenter({ lat: newLat, lng: newLng });

          panOffset.setValue({ x: 0, y: 0 });
          currentPan.current = { x: 0, y: 0 };

          onCenterChange?.({
            lat: Number(newLat.toFixed(6)),
            lng: Number(newLng.toFixed(6)),
          });
        },
      }),
    [zoom, layoutSize, onCenterChange],
  );

  const handleZoomIn = () => {
    if (zoom < maxZoom) {
      setZoom((z) => z + 1);
      panOffset.setValue({ x: 0, y: 0 });
      currentPan.current = { x: 0, y: 0 };
    }
  };

  const handleZoomOut = () => {
    if (zoom > minZoom) {
      setZoom((z) => z - 1);
      panOffset.setValue({ x: 0, y: 0 });
      currentPan.current = { x: 0, y: 0 };
    }
  };

  // Calculate visible tiles for current center & zoom
  const tiles = useMemo(() => {
    if (layoutSize.width === 0 || layoutSize.height === 0) return [];

    const centerTileXExact = lon2tile(currentCenter.lng, zoom);
    const centerTileYExact = lat2tile(currentCenter.lat, zoom);

    const worldCenterX = centerTileXExact * TILE_SIZE;
    const worldCenterY = centerTileYExact * TILE_SIZE;

    const screenHalfW = layoutSize.width / 2;
    const screenHalfH = layoutSize.height / 2;

    const minX = Math.floor((worldCenterX - screenHalfW - 100) / TILE_SIZE);
    const maxX = Math.floor((worldCenterX + screenHalfW + 100) / TILE_SIZE);
    const minY = Math.floor((worldCenterY - screenHalfH - 100) / TILE_SIZE);
    const maxY = Math.floor((worldCenterY + screenHalfH + 100) / TILE_SIZE);

    const maxCoord = Math.pow(2, zoom);
    const tileList: Array<{
      key: string;
      url: string;
      left: number;
      top: number;
    }> = [];

    for (let x = minX; x <= maxX; x++) {
      for (let y = minY; y <= maxY; y++) {
        if (y < 0 || y >= maxCoord) continue;
        const normalizedX = ((x % maxCoord) + maxCoord) % maxCoord;

        // Position on screen relative to container center
        const screenX = x * TILE_SIZE - worldCenterX + screenHalfW;
        const screenY = y * TILE_SIZE - worldCenterY + screenHalfH;

        tileList.push({
          key: `${providerConfig.name}-${zoom}-${normalizedX}-${y}`,
          url: resolveTileUrl(providerConfig, zoom, normalizedX, y),
          left: screenX,
          top: screenY,
        });
      }
    }

    return tileList;
  }, [currentCenter, zoom, layoutSize, providerConfig]);

  const allVisibleTilesFailed =
    tiles.length > 0 && tiles.every((t) => failedTiles.has(t.key));

  // Project GeoJSON society polygon coordinates to screen pixel points
  const polygonPointsString = useMemo(() => {
    if (!polygonBoundary || polygonBoundary.length === 0 || layoutSize.width === 0 || layoutSize.height === 0) {
      return null;
    }
    const worldCenterX = lon2tile(currentCenter.lng, zoom) * TILE_SIZE;
    const worldCenterY = lat2tile(currentCenter.lat, zoom) * TILE_SIZE;
    const screenHalfW = layoutSize.width / 2;
    const screenHalfH = layoutSize.height / 2;

    return polygonBoundary
      .map((pt) => {
        const ptLng = Array.isArray(pt) ? pt[0] : (pt as any).lng ?? (pt as any).longitude;
        const ptLat = Array.isArray(pt) ? pt[1] : (pt as any).lat ?? (pt as any).latitude;
        const ptWorldX = lon2tile(ptLng, zoom) * TILE_SIZE;
        const ptWorldY = lat2tile(ptLat, zoom) * TILE_SIZE;
        const screenX = ptWorldX - worldCenterX + screenHalfW;
        const screenY = ptWorldY - worldCenterY + screenHalfH;
        return `${screenX.toFixed(1)},${screenY.toFixed(1)}`;
      })
      .join(" ");
  }, [polygonBoundary, currentCenter, zoom, layoutSize]);

  // Project Partner Live Navigation Marker (EPSG:3857 -> Screen XY) (ZA-CUS-015 / ZA-MAP-004)
  const partnerScreenCoords = useMemo(() => {
    if (!partnerMarker || layoutSize.width === 0 || layoutSize.height === 0) return null;
    const worldCenterX = lon2tile(currentCenter.lng, zoom) * TILE_SIZE;
    const worldCenterY = lat2tile(currentCenter.lat, zoom) * TILE_SIZE;
    const screenHalfW = layoutSize.width / 2;
    const screenHalfH = layoutSize.height / 2;

    const ptWorldX = lon2tile(partnerMarker.lng, zoom) * TILE_SIZE;
    const ptWorldY = lat2tile(partnerMarker.lat, zoom) * TILE_SIZE;
    return {
      x: ptWorldX - worldCenterX + screenHalfW,
      y: ptWorldY - worldCenterY + screenHalfH,
    };
  }, [partnerMarker, currentCenter, zoom, layoutSize]);

  // Project Customer Destination Pin (EPSG:3857 -> Screen XY)
  const destinationScreenCoords = useMemo(() => {
    if (!destinationMarker || layoutSize.width === 0 || layoutSize.height === 0) return null;
    const worldCenterX = lon2tile(currentCenter.lng, zoom) * TILE_SIZE;
    const worldCenterY = lat2tile(currentCenter.lat, zoom) * TILE_SIZE;
    const screenHalfW = layoutSize.width / 2;
    const screenHalfH = layoutSize.height / 2;

    const ptWorldX = lon2tile(destinationMarker.lng, zoom) * TILE_SIZE;
    const ptWorldY = lat2tile(destinationMarker.lat, zoom) * TILE_SIZE;
    return {
      x: ptWorldX - worldCenterX + screenHalfW,
      y: ptWorldY - worldCenterY + screenHalfH,
    };
  }, [destinationMarker, currentCenter, zoom, layoutSize]);

  return (
    <View
      style={[styles.container, style]}
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout;
        setLayoutSize({ width, height });
      }}
      {...panResponder.panHandlers}
    >
      {/* Tile Layer with smooth animated drag offset */}
      <Animated.View
        style={[
          styles.tileContainer,
          {
            transform: [
              { translateX: panOffset.x },
              { translateY: panOffset.y },
            ],
          },
        ]}
      >
        {tiles.map((t) =>
          failedTiles.has(t.key) ? (
            <View key={t.key} style={[styles.tile, { left: t.left, top: t.top }]} />
          ) : (
            <Image
              key={t.key}
              source={{ uri: t.url }}
              style={[
                styles.tile,
                {
                  left: t.left,
                  top: t.top,
                },
              ]}
              resizeMode="cover"
              onError={() => handleTileError(t.key)}
            />
          ),
        )}

        {/* Micro-Geofenced Society Boundary Polygon Overlay */}
        {polygonPointsString && (
          <Svg
            style={StyleSheet.absoluteFill}
            width={layoutSize.width}
            height={layoutSize.height}
            pointerEvents="none"
          >
            <Polygon
              points={polygonPointsString}
              fill="rgba(13, 92, 88, 0.16)"
              stroke="#0D5C58"
              strokeWidth={2.5}
              strokeDasharray="6, 4"
            />
          </Svg>
        )}

        {/* Customer Destination Marker */}
        {destinationScreenCoords && (
          <View
            style={[
              styles.destinationMarker,
              {
                left: destinationScreenCoords.x - 14,
                top: destinationScreenCoords.y - 28,
              },
            ]}
          >
            <Ionicons name="location" size={28} color="#DC2626" />
          </View>
        )}

        {/* Partner Heading-Rotated Live Navigation Marker (ZA-CUS-015 / ZA-MAP-004) */}
        {partnerScreenCoords && (
          <View
            style={[
              styles.partnerMarkerContainer,
              {
                left: partnerScreenCoords.x - 20,
                top: partnerScreenCoords.y - 20,
              },
            ]}
          >
            <View
              style={[
                styles.partnerBearingHalo,
                {
                  transform: [{ rotate: `${partnerMarker?.bearing ?? 0}deg` }],
                },
              ]}
            >
              <Ionicons name="navigate" size={24} color="#0D5C58" />
            </View>
          </View>
        )}
      </Animated.View>

      {/* Loading overlay while layout or tiles initialize */}
      {layoutSize.width === 0 && !spinnerTimedOut && (
        <View style={styles.loadingBox}>
          <ActivityIndicator size="small" color="#0D5C58" />
        </View>
      )}

      {/* Zoom Controls */}
      <View style={styles.zoomControls}>
        <TouchableOpacity
          style={[styles.zoomBtn, zoom >= maxZoom && styles.zoomBtnDisabled]}
          onPress={handleZoomIn}
          disabled={zoom >= maxZoom}
          activeOpacity={0.8}
        >
          <Ionicons name="add" size={20} color={zoom >= maxZoom ? "#94A3B8" : "#0D5C58"} />
        </TouchableOpacity>
        <View style={styles.zoomDivider} />
        <TouchableOpacity
          style={[styles.zoomBtn, zoom <= minZoom && styles.zoomBtnDisabled]}
          onPress={handleZoomOut}
          disabled={zoom <= minZoom}
          activeOpacity={0.8}
        >
          <Ionicons name="remove" size={20} color={zoom <= minZoom ? "#94A3B8" : "#0D5C58"} />
        </TouchableOpacity>
      </View>

      {/* Non-blocking notice when the basemap cannot be reached */}
      {allVisibleTilesFailed && (
        <View pointerEvents="none" style={styles.tileErrorBanner} accessibilityRole="alert">
          <Ionicons name="cloud-offline-outline" size={14} color="#92400E" />
          <Text style={styles.tileErrorText}>
            Map tiles could not load. You can still place the pin or enter your address.
          </Text>
        </View>
      )}

      {/* Provider attribution (required by OpenStreetMap tile usage terms) */}
      <TouchableOpacity
        style={styles.attributionBadge}
        onPress={() => void Linking.openURL(providerConfig.attributionUrl).catch(() => {})}
        accessibilityRole="link"
        accessibilityLabel={`Map data ${providerConfig.attribution}`}
        activeOpacity={0.7}
      >
        <Text style={styles.attributionText}>{providerConfig.attribution}</Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    overflow: "hidden",
    backgroundColor: "#F1F5F9",
    position: "relative",
  },
  loadingBox: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: "#F1F5F9",
  },
  tileContainer: {
    ...StyleSheet.absoluteFillObject,
  },
  tile: {
    position: "absolute",
    width: TILE_SIZE,
    height: TILE_SIZE,
    backgroundColor: "#E2E8F0",
  },
  zoomControls: {
    position: "absolute",
    top: 16,
    right: 16,
    backgroundColor: "#FFFFFF",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#E2E8F0",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.12,
    shadowRadius: 6,
    elevation: 4,
    overflow: "hidden",
  },
  zoomBtn: {
    width: 38,
    height: 38,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#FFFFFF",
  },
  zoomBtnDisabled: {
    opacity: 0.4,
  },
  zoomDivider: {
    height: 1,
    backgroundColor: "#F1F5F9",
  },
  attributionBadge: {
    position: "absolute",
    bottom: 6,
    left: 8,
    backgroundColor: "rgba(255, 255, 255, 0.7)",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  tileErrorBanner: {
    position: "absolute",
    top: 16,
    left: 16,
    right: 70,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#FFFBEB",
    borderWidth: 1,
    borderColor: "#FDE68A",
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  tileErrorText: {
    flex: 1,
    fontSize: 11,
    color: "#92400E",
    fontFamily: "Inter_500Medium",
  },
  attributionText: {
    fontSize: 9,
    color: "#64748B",
    fontFamily: "Inter_500Medium",
  },
  destinationMarker: {
    position: "absolute",
    width: 28,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 10,
  },
  partnerMarkerContainer: {
    position: "absolute",
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 20,
  },
  partnerBearingHalo: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "rgba(255, 255, 255, 0.95)",
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#0D5C58",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.35,
    shadowRadius: 4,
    elevation: 5,
    borderWidth: 2,
    borderColor: "#0D5C58",
  },
});
