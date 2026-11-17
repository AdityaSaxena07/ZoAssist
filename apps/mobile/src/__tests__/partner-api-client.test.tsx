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
});
