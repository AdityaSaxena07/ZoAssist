/**
 * API client connectivity and error details (Task 1).
 * Each URL case loads a fresh copy of the module with its own env and platform,
 * because the base URL is read from EXPO_PUBLIC_API_URL at import time.
 */
jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);

type ApiModule = typeof import("../lib/api");

function loadApi(opts: { os: "web" | "ios" | "android"; envUrl?: string; pageHostname?: string }): ApiModule {
  const originalEnv = process.env["EXPO_PUBLIC_API_URL"];
  if (opts.envUrl === undefined) delete process.env["EXPO_PUBLIC_API_URL"];
  else process.env["EXPO_PUBLIC_API_URL"] = opts.envUrl;
  const g = globalThis as any;
  const originalLocation = g.location;
  g.location = opts.pageHostname ? { hostname: opts.pageHostname } : undefined;

  let mod!: ApiModule;
  jest.isolateModules(() => {
    jest.doMock("react-native", () => ({ Platform: { OS: opts.os, select: (o: any) => o[opts.os] ?? o.default } }));
    mod = require("../lib/api");
  });

  if (originalEnv === undefined) delete process.env["EXPO_PUBLIC_API_URL"];
  else process.env["EXPO_PUBLIC_API_URL"] = originalEnv;
  g.location = originalLocation;
  return mod;
}

// EXPO_PUBLIC_* variables are inlined by babel-preset-expo at compile time, so the
// URL rule is tested through the pure resolver; the env wiring is verified in a
// browser (Expo web on 8082 with EXPO_PUBLIC_API_URL=http://localhost:4100/v1).
describe("web API base URL (resolveWebApiUrl)", () => {
  const { resolveWebApiUrl } = loadApi({ os: "web" });

  it("keeps a configured non-default port (isolated backend on 4100)", () => {
    expect(resolveWebApiUrl("http://localhost:4100/v1", "localhost")).toBe("http://localhost:4100/v1");
  });

  it("keeps the configured port when opened from another LAN device", () => {
    expect(resolveWebApiUrl("http://localhost:4100/v1", "192.168.1.20")).toBe("http://192.168.1.20:4100/v1");
    expect(resolveWebApiUrl("http://192.168.1.6:4100/v1", "localhost")).toBe("http://localhost:4100/v1");
  });

  it("uses an explicit non-local URL exactly as configured", () => {
    expect(resolveWebApiUrl("https://api.zoassist.example/v1/", "app.zoassist.example")).toBe("https://api.zoassist.example/v1");
  });

  it("default dev URL is unchanged: current host on port 4000", () => {
    expect(resolveWebApiUrl("http://localhost:4000/v1", "localhost")).toBe("http://localhost:4000/v1");
    expect(resolveWebApiUrl("http://localhost:4000/v1", "192.168.1.20")).toBe("http://192.168.1.20:4000/v1");
  });

  it("without a page location, returns the configured URL", () => {
    expect(resolveWebApiUrl("http://localhost:4100/v1")).toBe("http://localhost:4100/v1");
  });
});

describe("getBaseUrl by platform (build default URL)", () => {
  it("web uses the page host with the default port", () => {
    const g = globalThis as any;
    const saved = g.location;
    g.location = { hostname: "localhost" };
    expect(loadApi({ os: "web" }).getBaseUrl()).toBe("http://localhost:4000/v1");
    g.location = saved;
  });

  it("native resolution is unchanged (Android localhost -> LAN address)", () => {
    const android = loadApi({ os: "android" });
    expect(android.getBaseUrl()).toBe(android.DEFAULT_LAN_API_URL);
  });
});

describe("ApiError details", () => {
  const { ApiError, api } = loadApi({ os: "ios", envUrl: "http://10.0.0.5:4100/v1" });

  afterEach(() => {
    (global as any).fetch = undefined;
  });

  it("keeps status, message and code as before", () => {
    const e = new ApiError("Nope", 409, "ALREADY_ACCEPTED");
    expect(e).toBeInstanceOf(Error);
    expect([e.message, e.status, e.code, e.name]).toEqual(["Nope", 409, "ALREADY_ACCEPTED", "ApiError"]);
    expect(e.remainingAttempts).toBeUndefined();
  });

  it("preserves the server's remainingAttempts on a failed request", async () => {
    (global as any).fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ error: "Invalid check-in verification code.", remainingAttempts: 2 }),
    });
    await expect(api.post("/partner/jobs/ZA-1/verify-otp", { otp: "0000", type: "START" })).rejects.toMatchObject({
      status: 400,
      message: "Invalid check-in verification code.",
      remainingAttempts: 2,
    });
  });

  it("never fabricates attempts when the server sends none or an invalid value", async () => {
    for (const body of [{ error: "Bad" }, { error: "Bad", remainingAttempts: "2" }, { error: "Bad", remainingAttempts: -1 }]) {
      (global as any).fetch = jest.fn().mockResolvedValue({ ok: false, status: 400, json: async () => body });
      const err: any = await api.post("/x", {}).catch((e) => e);
      expect(err.status).toBe(400);
      expect(err.remainingAttempts).toBeUndefined();
    }
  });

  it("preserves structured error metadata (missing prerequisites, code, details)", async () => {
    (global as any).fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({
        error: "Cannot submit KYC. Missing required onboarding information.",
        code: "KYC_PREREQUISITES_MISSING",
        missing: [
          "Complete profile details (full name, phone, primary service)",
          "At least one identity document (e.g. Aadhaar, PAN)",
        ],
      }),
    });
    const err: any = await api.post("/partner/kyc/submit", {}).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(400);
    expect(err.code).toBe("KYC_PREREQUISITES_MISSING");
    expect(err.data?.missing).toEqual([
      "Complete profile details (full name, phone, primary service)",
      "At least one identity document (e.g. Aadhaar, PAN)",
    ]);
  });

  it("partnerApi.requestExtension sends durationMinutes to match backend schema", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: { bookingId: "ZA-100", extension: {}, message: "OK" } }),
    });
    (global as any).fetch = fetchMock;

    const { partnerApi } = loadApi({ os: "ios", envUrl: "http://10.0.0.5:4100/v1" });
    await partnerApi.requestExtension("ZA-100", 30, "Job requires additional drying time", "partner-token");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const callArgs = fetchMock.mock.calls[0];
    const url = callArgs[0];
    const reqOpts = callArgs[1];
    expect(url).toContain("/partner/jobs/ZA-100/request-extension");
    const sentBody = JSON.parse(reqOpts.body);
    expect(sentBody.durationMinutes).toBe(30);
    expect(sentBody.extensionMinutes).toBeUndefined();
    expect(sentBody.reason).toBe("Job requires additional drying time");
  });

  it("partnerApi.updateLocation sends bearingDegrees and speedKmph to match backend schema", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true, recordedAt: "2026-11-19T10:00:00Z" }),
    });
    (global as any).fetch = fetchMock;

    const { partnerApi } = loadApi({ os: "ios", envUrl: "http://10.0.0.5:4100/v1" });
    await partnerApi.updateLocation(
      {
        bookingId: "ZA-100",
        latitude: 28.5355,
        longitude: 77.391,
        bearingDegrees: 180,
        speedKmph: 35,
        accuracyMetres: 8,
      },
      "partner-token",
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const sentBody = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sentBody.bearingDegrees).toBe(180);
    expect(sentBody.speedKmph).toBe(35);
    expect(sentBody.bearing).toBeUndefined();
    expect(sentBody.speed).toBeUndefined();
    expect(sentBody.accuracyMetres).toBe(8);
  });
});

describe("Token isolation across partner and customer endpoints", () => {
  afterEach(() => {
    (global as any).fetch = undefined;
  });

  it("partner requests with active customer session but no partner session NEVER send customer token", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: { partnerUid: "P-1" } }),
    });
    (global as any).fetch = fetchMock;

    const mod = loadApi({ os: "ios", envUrl: "http://10.0.0.5:4100/v1" });
    mod.registerAuthTokenGetter(() => "active-customer-jwt-token");
    mod.registerPartnerTokenGetter(() => null);

    await mod.partnerApi.getDashboard();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const headers = fetchMock.mock.calls[0][1].headers;
    expect(headers["Authorization"]).toBeUndefined();
  });

  it("partner requests with active partner session send partner Authorization header", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: { partnerUid: "P-1" } }),
    });
    (global as any).fetch = fetchMock;

    const mod = loadApi({ os: "ios", envUrl: "http://10.0.0.5:4100/v1" });
    mod.registerAuthTokenGetter(() => "active-customer-jwt-token");
    mod.registerPartnerTokenGetter(() => "active-partner-jwt-token");

    await mod.partnerApi.getDashboard();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const headers = fetchMock.mock.calls[0][1].headers;
    expect(headers["Authorization"]).toBe("Bearer active-partner-jwt-token");
  });

  it("customer requests with active partner session but no customer session NEVER send partner token", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: [] }),
    });
    (global as any).fetch = fetchMock;

    const mod = loadApi({ os: "ios", envUrl: "http://10.0.0.5:4100/v1" });
    mod.registerAuthTokenGetter(() => null);
    mod.registerPartnerTokenGetter(() => "active-partner-jwt-token");

    await mod.api.get("/bookings");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const headers = fetchMock.mock.calls[0][1].headers;
    expect(headers["Authorization"]).toBeUndefined();
  });

  it("customer requests with active customer session send customer Authorization header", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: [] }),
    });
    (global as any).fetch = fetchMock;

    const mod = loadApi({ os: "ios", envUrl: "http://10.0.0.5:4100/v1" });
    mod.registerAuthTokenGetter(() => "active-customer-jwt-token");
    mod.registerPartnerTokenGetter(() => "active-partner-jwt-token");

    await mod.api.get("/bookings");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const headers = fetchMock.mock.calls[0][1].headers;
    expect(headers["Authorization"]).toBe("Bearer active-customer-jwt-token");
  });

  it("explicit token overrides implicit session on both partner and customer endpoints", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: {} }),
    });
    (global as any).fetch = fetchMock;

    const mod = loadApi({ os: "ios", envUrl: "http://10.0.0.5:4100/v1" });
    mod.registerAuthTokenGetter(() => "implicit-customer-token");
    mod.registerPartnerTokenGetter(() => "implicit-partner-token");

    await mod.api.get("/partner/dashboard", "explicit-override-partner");
    expect(fetchMock.mock.calls[0][1].headers["Authorization"]).toBe("Bearer explicit-override-partner");

    await mod.api.get("/bookings", "explicit-override-customer");
    expect(fetchMock.mock.calls[1][1].headers["Authorization"]).toBe("Bearer explicit-override-customer");
  });

  it("missing partner credentials fail closed without attaching Authorization header", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true }),
    });
    (global as any).fetch = fetchMock;

    const mod = loadApi({ os: "ios", envUrl: "http://10.0.0.5:4100/v1" });
    mod.registerAuthTokenGetter(() => "customer-token-should-not-leak");
    mod.registerPartnerTokenGetter(() => null);

    await mod.api.post("/partner/location", { bookingId: "B-1", latitude: 12.9, longitude: 77.6 });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const headers = fetchMock.mock.calls[0][1].headers;
    expect(headers["Authorization"]).toBeUndefined();
    expect(headers["x-platform"]).toBe("ios");
  });

  it("partnerApi schedule methods call correct endpoints with partner token", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: { partnerUid: "P-1" } }),
    });
    (global as any).fetch = fetchMock;

    const mod = loadApi({ os: "ios" });
    mod.registerPartnerTokenGetter(() => "active-partner-jwt-token");

    // getSchedule
    await mod.partnerApi.getSchedule();
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/v1\/partner\/schedule$/);
    expect(fetchMock.mock.calls[0][1].method).toBe("GET");
    expect(fetchMock.mock.calls[0][1].headers["Authorization"]).toBe("Bearer active-partner-jwt-token");

    // updateSchedule
    await mod.partnerApi.updateSchedule({ bufferMinutes: 20 });
    expect(fetchMock.mock.calls[1][0]).toMatch(/\/v1\/partner\/schedule$/);
    expect(fetchMock.mock.calls[1][1].method).toBe("PUT");
    expect(fetchMock.mock.calls[1][1].headers["Authorization"]).toBe("Bearer active-partner-jwt-token");
    expect(fetchMock.mock.calls[1][1].body).toBe(JSON.stringify({ bufferMinutes: 20 }));

    // addScheduleOverride
    await mod.partnerApi.addScheduleOverride({ date: "2026-12-25", type: "HOLIDAY" });
    expect(fetchMock.mock.calls[2][0]).toMatch(/\/v1\/partner\/schedule\/overrides$/);
    expect(fetchMock.mock.calls[2][1].method).toBe("POST");
    expect(fetchMock.mock.calls[2][1].headers["Authorization"]).toBe("Bearer active-partner-jwt-token");
    expect(fetchMock.mock.calls[2][1].body).toBe(JSON.stringify({ date: "2026-12-25", type: "HOLIDAY" }));

    // deleteScheduleOverride
    await mod.partnerApi.deleteScheduleOverride("2026-12-25");
    expect(fetchMock.mock.calls[3][0]).toMatch(/\/v1\/partner\/schedule\/overrides\/2026-12-25$/);
    expect(fetchMock.mock.calls[3][1].method).toBe("DELETE");
    expect(fetchMock.mock.calls[3][1].headers["Authorization"]).toBe("Bearer active-partner-jwt-token");

    // getScheduleReservations
    await mod.partnerApi.getScheduleReservations("2026-12-25");
    expect(fetchMock.mock.calls[4][0]).toMatch(/\/v1\/partner\/schedule\/reservations\?date=2026-12-25$/);
    expect(fetchMock.mock.calls[4][1].method).toBe("GET");
    expect(fetchMock.mock.calls[4][1].headers["Authorization"]).toBe("Bearer active-partner-jwt-token");
  });
});
