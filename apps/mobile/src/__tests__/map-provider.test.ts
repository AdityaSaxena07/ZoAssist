/**
 * Map provider, tile resolution and backend host resolution (ZA-MAP-002 / TSK-MAP-REPAIR-001).
 *
 * - The basemap is OpenStreetMap standard raster tiles (keyless, no "API KEY REQUIRED"
 *   watermark) with the mandatory "© OpenStreetMap contributors" attribution.
 * - On web, any loopback / RFC 1918 API host (localhost, 127.x, 10.x, 172.16–31.x,
 *   192.168.x) is swapped for the page's own host, so a stale hotspot IP in .env
 *   (e.g. 172.20.10.4) no longer causes ERR_CONNECTION_REFUSED.
 * - Map lookups are cancellable: a superseded request rejects instead of resolving
 *   with data that could overwrite newer coordinates.
 */
import { Platform } from "react-native";
import {
  MAP_PROVIDERS,
  DEFAULT_MAP_PROVIDER,
  OSM_ATTRIBUTION,
  OSM_TILE_URL_TEMPLATE,
  getMapProvider,
  resolveTileUrl,
  getExternalMapUrl,
} from "../ui/InteractiveTileMap";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);
jest.mock("expo-location", () => ({}));

type ApiModule = typeof import("../lib/api");
type LocationModule = typeof import("../lib/location");

/** Fresh copies of api.ts + location.ts running as the given platform. */
function loadModules(os: "web" | "ios" | "android"): { api: ApiModule; location: LocationModule } {
  let api!: ApiModule;
  let location!: LocationModule;
  jest.isolateModules(() => {
    jest.doMock("react-native", () => ({ Platform: { OS: os, select: (o: any) => o[os] ?? o.default } }));
    api = require("../lib/api");
    location = require("../lib/location");
  });
  return { api, location };
}

/** A fetch that never settles on its own and rejects with AbortError when its signal aborts. */
function hangingFetch() {
  return jest.fn((_url: string, init?: { signal?: AbortSignal }) => {
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        const err = new Error("The operation was aborted.");
        err.name = "AbortError";
        reject(err);
      });
    });
  });
}

const g = globalThis as any;
let originalFetch: any;
let originalLocation: any;

beforeEach(() => {
  originalFetch = g.fetch;
  originalLocation = g.location;
});

afterEach(() => {
  g.fetch = originalFetch;
  g.location = originalLocation;
  jest.useRealTimers();
});

describe("Map provider catalogue (OpenStreetMap, keyless)", () => {
  it("defaults to OPEN_STREET_MAP", () => {
    expect(DEFAULT_MAP_PROVIDER).toBe("OPEN_STREET_MAP");
    expect(getMapProvider()).toBe(MAP_PROVIDERS.OPEN_STREET_MAP);
    expect(getMapProvider(undefined)).toBe(MAP_PROVIDERS.OPEN_STREET_MAP);
  });

  it("falls back to OpenStreetMap for an unknown or legacy CARTO provider name", () => {
    expect(getMapProvider("CARTO_VOYAGER")).toBe(MAP_PROVIDERS.OPEN_STREET_MAP);
    expect(getMapProvider("NOPE")).toBe(MAP_PROVIDERS.OPEN_STREET_MAP);
  });

  it("uses the standard OSM tile server with the mandatory attribution", () => {
    const osm = MAP_PROVIDERS.OPEN_STREET_MAP;
    expect(osm.urlTemplate).toBe("https://tile.openstreetmap.org/{z}/{x}/{y}.png");
    expect(OSM_TILE_URL_TEMPLATE).toBe(osm.urlTemplate);
    expect(osm.attribution).toBe("© OpenStreetMap contributors");
    expect(OSM_ATTRIBUTION).toBe(osm.attribution);
    expect(osm.attributionUrl).toBe("https://www.openstreetmap.org/copyright");
    expect(osm.minZoom).toBeGreaterThanOrEqual(1);
    expect(osm.maxZoom).toBe(19);
  });

  it("contains no provider that needs an API key (no CARTO basemaps)", () => {
    for (const config of Object.values(MAP_PROVIDERS)) {
      expect(config.urlTemplate).not.toMatch(/cartocdn|carto/i);
      expect(config.urlTemplate).not.toMatch(/api[_-]?key|access_token/i);
      expect(config.attribution).not.toMatch(/carto/i);
    }
    expect(Object.keys(MAP_PROVIDERS)).toEqual(["OPEN_STREET_MAP"]);
  });
});

describe("resolveTileUrl", () => {
  it("resolves an OpenStreetMap tile URL", () => {
    expect(resolveTileUrl(MAP_PROVIDERS.OPEN_STREET_MAP, 14, 11870, 7105)).toBe(
      "https://tile.openstreetmap.org/14/11870/7105.png",
    );
  });

  it("is deterministic for any x/y (no subdomain rotation on the canonical host)", () => {
    const osm = MAP_PROVIDERS.OPEN_STREET_MAP;
    for (const [x, y] of [[0, 0], [1, 0], [2, 3], [23740, 14210]] as const) {
      expect(resolveTileUrl(osm, 15, x, y)).toBe(`https://tile.openstreetmap.org/15/${x}/${y}.png`);
    }
  });

  it("rotates a/b/c subdomains when a template uses {s}", () => {
    const legacy = { ...MAP_PROVIDERS.OPEN_STREET_MAP, urlTemplate: "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", subdomains: ["a", "b", "c"] };
    expect(resolveTileUrl(legacy, 15, 0, 0)).toBe("https://a.tile.openstreetmap.org/15/0/0.png");
    expect(resolveTileUrl(legacy, 15, 1, 0)).toBe("https://b.tile.openstreetmap.org/15/1/0.png");
    expect(resolveTileUrl(legacy, 15, 2, 0)).toBe("https://c.tile.openstreetmap.org/15/2/0.png");
  });

  it("never leaves an unresolved placeholder in the URL", () => {
    const url = resolveTileUrl(MAP_PROVIDERS.OPEN_STREET_MAP, 16, 47480, 28420, true);
    expect(url).not.toMatch(/[{}]/);
  });
});

describe("resolveWebApiUrl — local/private API hosts follow the page host", () => {
  const { api } = loadModules("web");
  const { resolveWebApiUrl, isLocalOrPrivateHost } = api;

  it.each([
    "localhost",
    "127.0.0.1",
    "10.0.0.5",
    "10.255.255.254",
    "172.16.0.1",
    "172.20.10.4", // iPhone personal-hotspot subnet: the ERR_CONNECTION_REFUSED regression
    "172.31.255.1",
    "192.168.1.6",
    "192.168.0.100",
  ])("treats %s as local/private and swaps it for the page host", (host) => {
    expect(isLocalOrPrivateHost(host)).toBe(true);
    expect(resolveWebApiUrl(`http://${host}:4000/v1`, "localhost")).toBe("http://localhost:4000/v1");
    expect(resolveWebApiUrl(`http://${host}:4000/v1`, "192.168.1.20")).toBe("http://192.168.1.20:4000/v1");
  });

  it.each([
    "172.15.0.1", // just below 172.16/12
    "172.32.0.1", // just above 172.16/12
    "11.0.0.1",
    "192.169.1.1",
    "8.8.8.8",
    "10.0.0.256", // not a valid IPv4
    "api.zoassist.example",
  ])("leaves the non-private host %s exactly as configured", (host) => {
    expect(isLocalOrPrivateHost(host)).toBe(false);
    expect(resolveWebApiUrl(`http://${host}:4000/v1`, "localhost")).toBe(`http://${host}:4000/v1`);
  });

  it("fixes the stale hotspot IP for a browser on localhost and on the LAN", () => {
    expect(resolveWebApiUrl("http://172.20.10.4:4000/v1", "localhost", "http:")).toBe("http://localhost:4000/v1");
    expect(resolveWebApiUrl("http://172.20.10.4:4000/v1", "10.0.0.12", "http:")).toBe("http://10.0.0.12:4000/v1");
  });

  it("uses the page protocol and keeps the configured port and path", () => {
    expect(resolveWebApiUrl("http://localhost:4100/v1", "dev.local", "https:")).toBe("https://dev.local:4100/v1");
    expect(resolveWebApiUrl("http://10.1.2.3/api/v1/", "localhost", "http:")).toBe("http://localhost/api/v1");
  });

  it("ignores a non-http page protocol (e.g. file:) and keeps the configured one", () => {
    expect(resolveWebApiUrl("http://localhost:4000/v1", "localhost", "file:")).toBe("http://localhost:4000/v1");
  });

  it("uses a deployed https API exactly as configured", () => {
    expect(resolveWebApiUrl("https://api.zoassist.example/v1/", "app.zoassist.example", "https:")).toBe(
      "https://api.zoassist.example/v1",
    );
  });

  it("keeps the configured URL when there is no page host (SSR / tests)", () => {
    expect(resolveWebApiUrl("http://172.20.10.4:4000/v1")).toBe("http://172.20.10.4:4000/v1");
  });
});

describe("getBaseUrl is evaluated per call on web (never frozen at import)", () => {
  it("follows the current window host", () => {
    const { api } = loadModules("web");
    const configured = api.getBaseUrl();
    // Whatever is configured locally must be a local/private host for the swap to apply.
    const configuredHost = /^https?:\/\/([^/:]+)/.exec(configured)?.[1];
    if (!api.isLocalOrPrivateHost(configuredHost)) return;

    g.location = { hostname: "192.168.50.7", protocol: "http:" };
    expect(api.getBaseUrl()).toMatch(/^http:\/\/192\.168\.50\.7(:\d+)?\//);
    g.location = { hostname: "localhost", protocol: "http:" };
    expect(api.getBaseUrl()).toMatch(/^http:\/\/localhost(:\d+)?\//);
  });

  it("reverseGeocodeCoordinates targets the page host current at call time", async () => {
    const { api, location } = loadModules("web");
    const configuredHost = /^https?:\/\/([^/:]+)/.exec(api.getBaseUrl())?.[1];
    if (!api.isLocalOrPrivateHost(configuredHost)) return;

    g.location = { hostname: "10.9.8.7", protocol: "http:" };
    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({ data: { displayTitle: "Sector Beta 1", locality: "Beta 1", city: "Greater Noida" } }),
    }));
    g.fetch = fetchMock;

    const res = await location.reverseGeocodeCoordinates(28.4801, 77.5011);
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toMatch(
      /^http:\/\/10\.9\.8\.7(:\d+)?\/.*\/service-areas\/reverse-geocode\?lat=28\.4801&lng=77\.5011$/,
    );
    expect(res.displayTitle).toBe("Beta 1");
  });
});

describe("reverseGeocodeCoordinates cancellation (latest selection wins)", () => {
  it("rejects with AbortError when the caller aborts mid-flight (never returns stale data)", async () => {
    const { location } = loadModules("web");
    g.fetch = hangingFetch();
    const controller = new AbortController();
    const pending = location.reverseGeocodeCoordinates(28.5011, 77.4011, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("rejects immediately for an already-aborted signal without calling the network", async () => {
    const { location } = loadModules("web");
    const fetchMock = jest.fn();
    g.fetch = fetchMock;
    const controller = new AbortController();
    controller.abort();
    await expect(location.reverseGeocodeCoordinates(28.5022, 77.4022, controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("resolves to a safe descriptor (never raw coordinates) when the backend is unreachable", async () => {
    const { location } = loadModules("web");
    g.fetch = jest.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    const res = await location.reverseGeocodeCoordinates(28.5033, 77.4033);
    expect(res.displayTitle).toBe("Selected Location");
    expect(res.fullFormatted).not.toMatch(/28\.50|77\.40/);
  });

  it("times out a hung backend after 4.5s instead of spinning forever", async () => {
    jest.useFakeTimers();
    const { location } = loadModules("web");
    g.fetch = hangingFetch();
    const pending = location.reverseGeocodeCoordinates(28.5044, 77.4044);
    jest.advanceTimersByTime(4600);
    await expect(pending).resolves.toMatchObject({ displayTitle: "Selected Location" });
  });

  it("isAbortError recognises DOM aborts and cancelled API requests", () => {
    const { location } = loadModules("web");
    expect(location.isAbortError({ name: "AbortError" })).toBe(true);
    expect(location.isAbortError({ code: "ABORTED" })).toBe(true);
    expect(location.isAbortError(new Error("boom"))).toBe(false);
    expect(location.isAbortError(null)).toBe(false);
  });
});

describe("societyApi.detect cancellation", () => {
  it("aborts the in-flight fetch, rejects with ABORTED and does not retry", async () => {
    const { api } = loadModules("web");
    const fetchMock = hangingFetch();
    g.fetch = fetchMock;
    const controller = new AbortController();
    const pending = api.societyApi.detect(28.51, 77.41, controller.signal);
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: "ABORTED" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not share one cancellable request with another caller (no dedup across signals)", async () => {
    const { api } = loadModules("web");
    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({ data: { insideSociety: false, society: null } }),
    }));
    g.fetch = fetchMock;
    const a = new AbortController();
    const b = new AbortController();
    await Promise.all([api.societyApi.detect(28.52, 77.42, a.signal), api.societyApi.detect(28.52, 77.42, b.signal)]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("rejects an already-aborted request without touching the network", async () => {
    const { api } = loadModules("web");
    const fetchMock = jest.fn();
    g.fetch = fetchMock;
    const controller = new AbortController();
    controller.abort();
    await expect(api.societyApi.detect(28.53, 77.43, controller.signal)).rejects.toMatchObject({ code: "ABORTED" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("getExternalMapUrl", () => {
  const originalOS = Platform.OS;

  afterEach(() => {
    (Platform as any).OS = originalOS;
  });

  it("generates Apple Maps URL scheme on iOS", () => {
    (Platform as any).OS = "ios";
    expect(getExternalMapUrl({ latitude: 28.5355, longitude: 77.391, label: "Greenwood Society" })).toBe(
      "maps://?daddr=28.5355,77.391&q=Greenwood%20Society",
    );
  });

  it("generates Android geo URI scheme on Android", () => {
    (Platform as any).OS = "android";
    expect(getExternalMapUrl({ latitude: 28.5355, longitude: 77.391, label: "Greenwood Society" })).toBe(
      "geo:28.5355,77.391?q=28.5355,77.391(Greenwood%20Society)",
    );
  });

  it("generates Google Maps directions web URL on Web / other platforms", () => {
    (Platform as any).OS = "web";
    expect(getExternalMapUrl({ latitude: 28.5355, longitude: 77.391, label: "Greenwood Society" })).toBe(
      "https://www.google.com/maps/dir/?api=1&destination=28.5355,77.391",
    );
  });
});
