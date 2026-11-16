import { Platform } from "react-native";
import {
  MAP_PROVIDERS,
  resolveTileUrl,
  getExternalMapUrl,
  MapTileProvider,
} from "../ui/InteractiveTileMap";

describe("Map Provider Abstraction & Tile Resolution (ZA-MAP-002)", () => {
  describe("MAP_PROVIDERS catalog", () => {
    const expectedProviders: MapTileProvider[] = [
      "CARTO_VOYAGER",
      "CARTO_POSITRON",
      "OPEN_STREET_MAP",
      "CARTO_DARK_MATTER",
    ];

    it.each(expectedProviders)("defines valid config for provider %s", (providerKey) => {
      const config = MAP_PROVIDERS[providerKey];
      expect(config).toBeDefined();
      expect(config.name).toBe(providerKey);
      expect(config.urlTemplate).toContain("{z}");
      expect(config.urlTemplate).toContain("{x}");
      expect(config.urlTemplate).toContain("{y}");
      expect(config.subdomains.length).toBeGreaterThan(0);
      expect(config.attribution.length).toBeGreaterThan(0);
      expect(config.minZoom).toBeGreaterThanOrEqual(1);
      expect(config.maxZoom).toBeGreaterThanOrEqual(18);
    });
  });

  describe("resolveTileUrl", () => {
    it("resolves standard CARTO Voyager tile URL", () => {
      const config = MAP_PROVIDERS.CARTO_VOYAGER;
      const url = resolveTileUrl(config, 15, 23740, 14210);
      expect(url).toMatch(/^https:\/\/[abcd]\.basemaps\.cartocdn\.com\/rastertiles\/voyager\/15\/23740\/14210\.png$/);
    });

    it("resolves retina @2x tile URL when requested", () => {
      const config = MAP_PROVIDERS.CARTO_VOYAGER;
      const url = resolveTileUrl(config, 16, 47480, 28420, true);
      expect(url).toMatch(/^https:\/\/[abcd]\.basemaps\.cartocdn\.com\/rastertiles\/voyager\/16\/47480\/28420@2x\.png$/);
    });

    it("resolves OpenStreetMap tile URL correctly", () => {
      const config = MAP_PROVIDERS.OPEN_STREET_MAP;
      const url = resolveTileUrl(config, 14, 11870, 7105);
      expect(url).toMatch(/^https:\/\/[abc]\.tile\.openstreetmap\.org\/14\/11870\/7105\.png$/);
    });

    it("resolves CARTO Positron tile URL correctly", () => {
      const config = MAP_PROVIDERS.CARTO_POSITRON;
      const url = resolveTileUrl(config, 12, 2967, 1776);
      expect(url).toMatch(/^https:\/\/[abcd]\.basemaps\.cartocdn\.com\/light_all\/12\/2967\/1776\.png$/);
    });

    it("resolves CARTO Dark Matter tile URL correctly", () => {
      const config = MAP_PROVIDERS.CARTO_DARK_MATTER;
      const url = resolveTileUrl(config, 10, 741, 444);
      expect(url).toMatch(/^https:\/\/[abcd]\.basemaps\.cartocdn\.com\/dark_all\/10\/741\/444\.png$/);
    });

    it("deterministically rotates subdomains based on x and y coordinates", () => {
      const config = MAP_PROVIDERS.CARTO_VOYAGER;
      const url1 = resolveTileUrl(config, 15, 0, 0);
      const url2 = resolveTileUrl(config, 15, 1, 0);
      const url3 = resolveTileUrl(config, 15, 2, 0);
      const url4 = resolveTileUrl(config, 15, 3, 0);

      expect(url1).toContain("https://a.basemaps.cartocdn.com");
      expect(url2).toContain("https://b.basemaps.cartocdn.com");
      expect(url3).toContain("https://c.basemaps.cartocdn.com");
      expect(url4).toContain("https://d.basemaps.cartocdn.com");
    });
  });

  describe("getExternalMapUrl", () => {
    const originalOS = Platform.OS;

    afterEach(() => {
      (Platform as any).OS = originalOS;
    });

    it("generates Apple Maps URL scheme on iOS", () => {
      (Platform as any).OS = "ios";
      const url = getExternalMapUrl({
        latitude: 28.5355,
        longitude: 77.391,
        label: "Greenwood Society",
      });
      expect(url).toBe("maps://?daddr=28.5355,77.391&q=Greenwood%20Society");
    });

    it("generates Android geo URI scheme on Android", () => {
      (Platform as any).OS = "android";
      const url = getExternalMapUrl({
        latitude: 28.5355,
        longitude: 77.391,
        label: "Greenwood Society",
      });
      expect(url).toBe("geo:28.5355,77.391?q=28.5355,77.391(Greenwood%20Society)");
    });

    it("generates Google Maps directions web URL on Web / other platforms", () => {
      (Platform as any).OS = "web";
      const url = getExternalMapUrl({
        latitude: 28.5355,
        longitude: 77.391,
        label: "Greenwood Society",
      });
      expect(url).toBe("https://www.google.com/maps/dir/?api=1&destination=28.5355,77.391");
    });
  });
});
