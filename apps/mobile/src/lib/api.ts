/**
 * ZoAssist API client.
 * All requests go through this module — never call fetch() directly in components.
 *
 * Base URL is set via EXPO_PUBLIC_API_URL env var.
 * Auth tokens are injected by withAuth().
 */

import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";
import { offlineManager } from "./offline-manager";

// Development host LAN IP for physical device testing on local Wi-Fi:
export const DEFAULT_LAN_API_URL = "http://192.168.1.6:4000/v1";

// Dot notation: Expo inlines EXPO_PUBLIC_* at build time only in this form (bracket access is undefined on native builds).
const rawEnvUrl = (process.env.EXPO_PUBLIC_API_URL ?? "http://localhost:4000/v1").replace(/\/$/, "");

/**
 * Loopback and RFC 1918 private IPv4 hosts: localhost, 127.x.x.x, 10.x.x.x,
 * 172.16.x.x–172.31.x.x (e.g. a 172.20.10.x phone hotspot) and 192.168.x.x.
 */
const OCTET = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const LOCAL_API_HOST = new RegExp(
  `^(?:localhost|127\\.${OCTET}\\.${OCTET}\\.${OCTET}|10\\.${OCTET}\\.${OCTET}\\.${OCTET}|172\\.(?:1[6-9]|2\\d|3[01])\\.${OCTET}\\.${OCTET}|192\\.168\\.${OCTET}\\.${OCTET})$`,
  "i",
);

export function isLocalOrPrivateHost(host: string | undefined | null): boolean {
  return !!host && LOCAL_API_HOST.test(host);
}

/**
 * Web API URL. A local/private API host (localhost, 127.x, 10.x, 172.16–31.x,
 * 192.168.x) is swapped for the page's own hostname, so the web app keeps working
 * when the .env still points at an old LAN/hotspot IP, or when opened from another
 * device on the LAN. The page's protocol is used when given; the configured port
 * and path are always kept, so EXPO_PUBLIC_API_URL=http://localhost:4100/v1 reaches
 * an isolated backend on 4100. Any other URL (e.g. a deployed https API) is used
 * exactly as configured.
 */
export function resolveWebApiUrl(envUrl: string, pageHostname?: string, pageProtocol?: string): string {
  const trimmed = envUrl.replace(/\/$/, "");
  const match = /^(https?:)\/\/([^/:]+)(:\d+)?(\/.*)?$/i.exec(trimmed);
  if (!match) return trimmed;
  const [, protocol, host, port = "", path = ""] = match;
  if (pageHostname && isLocalOrPrivateHost(host)) {
    const effectiveProtocol = pageProtocol && /^https?:$/i.test(pageProtocol) ? pageProtocol.toLowerCase() : protocol;
    return `${effectiveProtocol}//${pageHostname}${port}${path}`;
  }
  return trimmed;
}

// On physical Android devices, 'localhost' refers to the phone's loopback, not the developer machine.
// Automatically resolve to the host machine's Wi-Fi IP address on Android.
export function getBaseUrl(): string {
  if (Platform.OS === "web") {
    const loc = typeof globalThis !== "undefined" ? (globalThis as any).location : undefined;
    return resolveWebApiUrl(rawEnvUrl, loc?.hostname || undefined, loc?.protocol || undefined);
  }
  if (Platform.OS === "android" && (rawEnvUrl.includes("localhost") || rawEnvUrl.includes("127.0.0.1"))) {
    return DEFAULT_LAN_API_URL;
  }
  return rawEnvUrl;
}

export const BASE_URL = getBaseUrl();

export class ApiError extends Error {
  /** Attempts left on a server-checked code (e.g. job OTPs); only when the server sends it. */
  public readonly remainingAttempts?: number;
  /** Structured response payload from the server (e.g. missing prerequisites, validation details). */
  public readonly data?: Record<string, any>;

  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
    extras?: { remainingAttempts?: unknown; data?: Record<string, any> },
  ) {
    super(message);
    this.name = "ApiError";
    const attempts = extras?.remainingAttempts;
    if (typeof attempts === "number" && Number.isInteger(attempts) && attempts >= 0) {
      this.remainingAttempts = attempts;
    }
    if (extras?.data && typeof extras.data === "object") {
      this.data = extras.data;
    }
  }
}

let cachedDeviceId: string | null = null;
let authTokenGetter: (() => string | null | undefined) | null = null;
let partnerTokenGetter: (() => string | null | undefined) | null = null;

export function registerAuthTokenGetter(getter: () => string | null | undefined): void {
  authTokenGetter = getter;
}

export function registerPartnerTokenGetter(getter: () => string | null | undefined): void {
  partnerTokenGetter = getter;
}

export function getEffectivePartnerToken(): string | null {
  if (partnerTokenGetter) {
    try {
      const token = partnerTokenGetter();
      if (token && typeof token === "string" && token.trim().length > 0) {
        return token.trim();
      }
      // If store is initialized and explicitly has no token, respect it.
      // Do NOT fall back to localStorage to resurrect stale/revoked sessions.
      return null;
    } catch {
      return null;
    }
  }

  // Fallback before store getter is registered
  if (Platform.OS === "web") {
    try {
      const storage = typeof globalThis !== "undefined" ? (globalThis as any).localStorage : undefined;
      if (storage && typeof storage.getItem === "function") {
        const raw = storage.getItem("zoassist-partner");
        if (raw) {
          const parsed = JSON.parse(raw);
          const token = parsed?.state?.partnerToken;
          if (token && typeof token === "string" && token.trim().length > 0) {
            return token.trim();
          }
        }
      }
    } catch {
      return null;
    }
  }

  return null;
}

export function getEffectiveAuthToken(): string | null {
  // 1. Check registered getter if available
  if (authTokenGetter) {
    try {
      const token = authTokenGetter();
      if (token && typeof token === "string" && token.trim().length > 0) {
        return token.trim();
      }
      // If store is initialized and explicitly has no token, respect it.
      // Do NOT fall back to localStorage to resurrect stale/revoked sessions.
      return null;
    } catch {
      return null;
    }
  }

  // 2. On web, check synchronous localStorage ONLY before authTokenGetter is registered
  if (Platform.OS === "web") {
    try {
      const storage = typeof globalThis !== "undefined" ? (globalThis as any).localStorage : undefined;
      if (storage && typeof storage.getItem === "function") {
        const raw = storage.getItem("zoassist-auth");
        if (raw) {
          const parsed = JSON.parse(raw);
          const token = parsed?.state?.firebaseToken;
          if (token && typeof token === "string" && token.trim().length > 0) {
            return token.trim();
          }
        }
      }
    } catch {
      return null;
    }
  }

  return null;
}

export async function getDeviceId(): Promise<string> {
  if (cachedDeviceId) return cachedDeviceId;
  try {
    const stored = await AsyncStorage.getItem("zoassist_device_id");
    if (stored) {
      cachedDeviceId = stored;
      return stored;
    }
    const newId = `DEV-${Math.random().toString(36).substring(2, 10)}${Date.now().toString(36).substring(4)}`;
    await AsyncStorage.setItem("zoassist_device_id", newId);
    cachedDeviceId = newId;
    return newId;
  } catch {
    return "DEV-fallback-client";
  }
}

async function request<T>(
  path: string,
  options?: RequestInit & {
    token?: string | undefined;
    timeoutMs?: number;
    skipRetry?: boolean;
    idempotencyKey?: string;
  },
): Promise<T> {
  const isWeb = Platform.OS === "web";
  const {
    token: explicitToken,
    timeoutMs = isWeb ? 5000 : 8000,
    skipRetry = false,
    idempotencyKey: explicitIdempKey,
    signal: callerSignal,
    ...fetchOptions
  } = options ?? {};
  if (callerSignal?.aborted) {
    throw new ApiError("Request was cancelled.", 0, "ABORTED");
  }
  const isPartnerPath = path.startsWith("/partner") || path.startsWith("partner/");
  const isGet = !fetchOptions.method || fetchOptions.method.toUpperCase() === "GET";
  const category = offlineManager.classifyOperation(path, fetchOptions.method);

  // 1. Fail-closed safety check when offline
  if (!offlineManager.isOnline()) {
    if (category === "CRITICAL_NON_RETRYABLE") {
      throw new ApiError(
        "Payment and sensitive transactions cannot be performed offline. Please reconnect to the internet.",
        0,
        "OFFLINE_PAYMENT_BLOCKED",
      );
    }
    if (category === "REQUIRES_REVALIDATION") {
      throw new ApiError(
        "This action requires real-time server inventory and pricing validation. Please reconnect to continue.",
        0,
        "OFFLINE_REVALIDATION_REQUIRED",
      );
    }
    if (category === "RETRYABLE_MUTATION") {
      let parsedBody: any = undefined;
      if (fetchOptions.body && typeof fetchOptions.body === "string") {
        try {
          parsedBody = JSON.parse(fetchOptions.body);
        } catch {
          parsedBody = fetchOptions.body;
        }
      }
      const queued = await offlineManager.enqueueAction({
        path,
        method: fetchOptions.method || "POST",
        ...(parsedBody !== undefined ? { body: parsedBody } : {}),
        ...(fetchOptions.headers ? { headers: fetchOptions.headers as Record<string, string> } : {}),
        category,
      });
      return {
        queued: true,
        actionId: queued.id,
        idempotencyKey: queued.idempotencyKey,
        message: "Action queued offline. Will sync when reconnected.",
      } as unknown as T;
    }
  }

  let effectiveToken = explicitToken && explicitToken.trim().length > 0 ? explicitToken.trim() : null;

  if (!effectiveToken) {
    if (isPartnerPath) {
      effectiveToken = getEffectivePartnerToken();
      // On native mobile, if still not found, check AsyncStorage partner store as fallback
      if (!effectiveToken && !isWeb) {
        try {
          const raw = await AsyncStorage.getItem("zoassist-partner");
          if (raw) {
            const parsed = JSON.parse(raw);
            const t = parsed?.state?.partnerToken;
            if (t && typeof t === "string" && t.trim().length > 0) {
              effectiveToken = t.trim();
            }
          }
        } catch {
          // ignore
        }
      }
    } else {
      effectiveToken = getEffectiveAuthToken();
      // On native mobile, if still not found, check AsyncStorage customer store as fallback
      if (!effectiveToken && !isWeb) {
        try {
          const raw = await AsyncStorage.getItem("zoassist-auth");
          if (raw) {
            const parsed = JSON.parse(raw);
            const t = parsed?.state?.firebaseToken;
            if (t && typeof t === "string" && t.trim().length > 0) {
              effectiveToken = t.trim();
            }
          }
        } catch {
          // ignore
        }
      }
    }
  }

  const headers: Record<string, string> = {
    ...(isGet ? {} : { "Content-Type": "application/json" }),
    ...(fetchOptions.headers as Record<string, string> | undefined),
  };

  // Only attach custom device headers when authenticated or doing mutations to minimize preflight overhead
  if (effectiveToken || !isGet) {
    const deviceId = await getDeviceId().catch(() => "DEV-client");
    headers["x-device-id"] = deviceId;
    headers["x-platform"] = Platform.OS;
    headers["x-device-model"] = isWeb ? "Web Browser" : `${Platform.OS} Device`;
  }

  // Extract body idempotencyKey if present to align header with body canonical key (CHK-03)
  let bodyIdempotencyKey: string | undefined;
  if (fetchOptions.body && typeof fetchOptions.body === "string" && fetchOptions.body.includes('"idempotencyKey"')) {
    try {
      const parsed = JSON.parse(fetchOptions.body);
      if (parsed && typeof parsed.idempotencyKey === "string" && parsed.idempotencyKey.trim().length >= 4) {
        bodyIdempotencyKey = parsed.idempotencyKey.trim();
      }
    } catch {
      // ignore
    }
  }

  // Attach idempotency key to all mutations to prevent duplicate transactions
  if (!isGet) {
    headers["x-idempotency-key"] =
      explicitIdempKey ||
      headers["x-idempotency-key"] ||
      bodyIdempotencyKey ||
      `IDEMP-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
  }

  if (effectiveToken) {
    headers["Authorization"] = `Bearer ${effectiveToken}`;
  }

  // In-flight deduplication lock (prevents rapid double-taps on the same path & payload)
  const dedupKey = `${fetchOptions.method || "GET"}:${path}:${fetchOptions.body ? String(fetchOptions.body) : ""}`;

  const run = async (): Promise<T> => {
    let attempt = 0;
    const maxAttempts = skipRetry || category === "CRITICAL_NON_RETRYABLE" ? 1 : 3;

    while (attempt < maxAttempts) {
      if (callerSignal?.aborted) {
        throw new ApiError("Request was cancelled.", 0, "ABORTED");
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const onCallerAbort = () => controller.abort();
      callerSignal?.addEventListener("abort", onCallerAbort);

      try {
        const baseUrl = getBaseUrl();
        const response = await fetch(`${baseUrl}${path}`, {
          ...fetchOptions,
          headers,
          signal: controller.signal,
        });

        const body = await response.json().catch(() => ({ error: "Empty response from server." }));

        if (!response.ok) {
          const apiError = new ApiError(
            body.error ?? `Request failed with status ${response.status}`,
            response.status,
            body.code,
            {
              remainingAttempts: body.remainingAttempts,
              data: body && typeof body === "object" ? body : undefined,
            },
          );

          // Check if transient 5xx error and we have retry budget remaining
          if (offlineManager.isTransientError(apiError) && attempt + 1 < maxAttempts) {
            attempt++;
            const delay = offlineManager.calculateBackoffDelay(attempt - 1);
            await new Promise((resolve) => setTimeout(resolve, delay));
            continue;
          }

          offlineManager.reportRequestOutcome(false, apiError, {
            status: response.status,
            path,
            code: body?.code,
          });

          throw apiError;
        }

        // Successful request confirms online connectivity
        offlineManager.reportRequestOutcome(true);
        return body as T;
      } catch (err: any) {
        // A caller-cancelled request (e.g. a superseded map lookup) is not a connectivity
        // signal: never retry it and never report it to the offline manager.
        if (callerSignal?.aborted) {
          throw new ApiError("Request was cancelled.", 0, "ABORTED");
        }
        // If abort timeout or network fetch failure
        const isAbort = err?.name === "AbortError";
        const isNetworkErr = err instanceof TypeError && err.message?.toLowerCase().includes("network");

        if (!(err instanceof ApiError)) {
          offlineManager.reportRequestOutcome(false, err, { path });
        }

        const normalizedError = isAbort
          ? new ApiError("Network request timed out. Server is unreachable.", 408, "TIMEOUT")
          : err;

        if (offlineManager.isTransientError(normalizedError) && attempt + 1 < maxAttempts) {
          attempt++;
          const delay = offlineManager.calculateBackoffDelay(attempt - 1);
          await new Promise((resolve) => setTimeout(resolve, delay));
          continue;
        }

        throw normalizedError;
      } finally {
        clearTimeout(timer);
        callerSignal?.removeEventListener("abort", onCallerAbort);
      }
    }

    throw new ApiError("Network request failed after maximum retry attempts.", 504, "MAX_RETRIES_EXCEEDED");
  };

  // A cancellable request owns its lifecycle, so it must not join (or be joined by)
  // another caller's in-flight promise.
  return callerSignal ? run() : offlineManager.getInFlightLock(dedupKey, run);
}

// Register default offline executor so reconnected queues automatically drain through request()
offlineManager.registerDefaultExecutor(async (action) => {
  return request(action.path, {
    method: action.method,
    body: action.body ? JSON.stringify(action.body) : undefined,
    headers: action.headers,
    idempotencyKey: action.idempotencyKey,
    skipRetry: true,
  });
});

// Register health probe to ping /health endpoint with a 3.5s timeout for fast reachability checks
offlineManager.registerHealthProbe(async () => {
  try {
    const baseUrl = getBaseUrl();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const res = await fetch(`${baseUrl}/health`, {
      method: "GET",
      signal: controller.signal,
      headers: { "Cache-Control": "no-cache" },
    });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
});

// ─── Typed API methods ────────────────────────────────────────────────────────

export const api = {
  get: <T>(path: string, token?: string, signal?: AbortSignal) =>
    request<T>(path, { method: "GET", ...(token ? { token } : {}), ...(signal ? { signal } : {}) }),

  post: <T>(path: string, body: unknown, token?: string) =>
    request<T>(path, { method: "POST", body: JSON.stringify(body), ...(token ? { token } : {}) }),

  put: <T>(path: string, body: unknown, token?: string) =>
    request<T>(path, { method: "PUT", body: JSON.stringify(body), ...(token ? { token } : {}) }),

  patch: <T>(path: string, body: unknown, token?: string) =>
    request<T>(path, { method: "PATCH", body: JSON.stringify(body), ...(token ? { token } : {}) }),

  delete: <T>(path: string, bodyOrToken?: unknown, token?: string) => {
    if (typeof bodyOrToken === "string") {
      return request<T>(path, { method: "DELETE", token: bodyOrToken });
    }
    return request<T>(path, {
      method: "DELETE",
      ...(bodyOrToken !== undefined ? { body: JSON.stringify(bodyOrToken) } : {}),
      ...(token ? { token } : {}),
    });
  },
};

import {
  FALLBACK_CATEGORIES,
  FALLBACK_SERVICES,
  FALLBACK_BUNDLES,
  FALLBACK_SERVICE_AREAS,
} from "./fallbackCatalogue";

// ─── Service area endpoints ───────────────────────────────────────────────────

export const serviceAreaApi = {
  getAll: async () => {
    try {
      return await api.get<{ data: import("@zoassist/shared").ServiceArea[] }>("/service-areas");
    } catch {
      return { data: FALLBACK_SERVICE_AREAS };
    }
  },
  check: async (lat: number, lng: number) => {
    try {
      return await api.get<{ data: import("@zoassist/shared").ServiceabilityResult }>(
        `/service-areas/check?lat=${lat}&lng=${lng}`,
      );
    } catch {
      return {
        data: {
          isServiceable: true,
          comingSoon: false,
          isPaused: false,
          serviceArea: FALLBACK_SERVICE_AREAS[0] ?? null,
          message: "Service available in your area.",
        },
      };
    }
  },
};

// ─── Catalogue endpoints ──────────────────────────────────────────────────────

export const catalogueApi = {
  getServices: async () => {
    try {
      return await api.get<{ data: import("@zoassist/shared").ServiceDefinition[]; currency: string }>("/services");
    } catch {
      return { data: FALLBACK_SERVICES, currency: "INR" };
    }
  },
  getService: async (serviceId: string) => {
    try {
      return await api.get<{ data: import("@zoassist/shared").ServiceDefinition }>(`/services/${serviceId}`);
    } catch {
      const match =
        FALLBACK_SERVICES.find((s) => s.slug === serviceId || s.id === serviceId) ??
        FALLBACK_SERVICES[0]!;
      return { data: match };
    }
  },
  getCategories: async () => {
    try {
      return await api.get<{ data: import("@zoassist/shared").ServiceCategory[] }>("/services/categories");
    } catch {
      return { data: FALLBACK_CATEGORIES };
    }
  },
  getBundles: async () => {
    try {
      return await api.get<{ data: import("@zoassist/shared").Bundle[] }>("/services/bundles");
    } catch {
      return { data: FALLBACK_BUNDLES };
    }
  },
};

// ─── Availability endpoints ───────────────────────────────────────────────────

export const availabilityApi = {
  getSlots: async (serviceAreaId: string, date: string) => {
    return api.get<{ data: import("@zoassist/shared").AvailabilitySlot[] }>(
      `/availability?serviceAreaId=${encodeURIComponent(serviceAreaId)}&date=${date}`,
    );
  },
  getWorkerSlots: async (
    serviceAreaId: string,
    date: string,
    durationMinutes?: number,
    serviceId?: string,
  ) => {
    try {
      const params = new URLSearchParams({ serviceAreaId, date });
      if (durationMinutes) params.append("durationMinutes", String(durationMinutes));
      if (serviceId) params.append("serviceId", serviceId);
      return await api.get<{
        success: boolean;
        data: Array<{
          windowStart: string;
          windowEnd: string;
          capacity: number;
          availableCapacity: number;
          isAvailable: boolean;
        }>;
      }>(`/availability/worker-slots?${params.toString()}`);
    } catch {
      return { success: false, data: [] };
    }
  },
};


// ─── Quote endpoints ──────────────────────────────────────────────────────────

export const quoteApi = {
  getQuote: (
    body: {
      serviceAreaId?: string;
      latitude: number;
      longitude: number;
      items: import("@zoassist/shared").CartItem[];
      couponCode?: string;
      poolId?: string;
      isPrioritySlot?: boolean;
      appliedUserPassId?: string;
    },
    token?: string,
  ) => api.post<{ data: import("@zoassist/shared").PriceQuote }>("/quotes", body, token),
};

// ─── Promotions & Banners endpoints ──────────────────────────────────────────

export const promotionsApi = {
  getBanners: async (areaId?: string) => {
    try {
      return await api.get<{ data: import("@zoassist/shared").PromotionBanner[] }>(
        areaId ? `/promotions/banners?areaId=${areaId}` : "/promotions/banners",
      );
    } catch {
      return { data: [] };
    }
  },
  validateCoupon: (body: {
    code: string;
    cartSubtotalPaise: number;
    serviceIds?: string[];
    serviceAreaId?: string;
  }) =>
    api.post<{
      valid: boolean;
      coupon?: import("@zoassist/shared").Coupon;
      discountPaise?: number;
      error?: string;
    }>("/promotions/coupons/validate", body),
};

// ─── Subscriptions & Plans endpoints ──────────────────────────────────────────

export const subscriptionsApi = {
  getPlans: async (serviceId?: string, frequency?: string) => {
    try {
      let url = "/subscriptions/plans";
      const params: string[] = [];
      if (serviceId) params.push(`serviceId=${serviceId}`);
      if (frequency) params.push(`frequency=${frequency}`);
      if (params.length > 0) url += `?${params.join("&")}`;
      return await api.get<{ data: import("@zoassist/shared").ServicePlan[] }>(url);
    } catch {
      return { data: [] };
    }
  },
  create: (
    body:
      | {
          planId: string;
          startDate: string;
          preferredSlot: string;
          serviceAreaId: string;
          preferredPartnerUid?: string;
          preferredGender?: string;
          cookPersons?: number;
          address: Record<string, unknown>;
        }
      | unknown,
    token: string,
  ) => api.post<{ data: import("@zoassist/shared").Subscription }>("/subscriptions", body, token),
  getMySubscriptions: (token: string) =>
    api.get<{ data: import("@zoassist/shared").Subscription[] }>("/subscriptions/my", token),
  // Lifecycle (TSK-SUBSCRIPTION-EXTENSION-LIFECYCLE-001): server enforces ownership and allowed transitions.
  pause: (id: string, token: string) => api.post<{ data: any }>(`/subscriptions/${encodeURIComponent(id)}/pause`, {}, token),
  resume: (id: string, token: string) => api.post<{ data: any }>(`/subscriptions/${encodeURIComponent(id)}/resume`, {}, token),
  cancel: (id: string, reason?: string, token?: string) =>
    api.post<{ data: any; cancelledVisitsCount?: number }>(`/subscriptions/${encodeURIComponent(id)}/cancel`, { reason }, token),
  getPartners: (params?: {
    serviceAreaId?: string | undefined;
    serviceId?: string | undefined;
    gender?: string | undefined;
    lat?: number | undefined;
    lng?: number | undefined;
    locality?: string | undefined;
  }) => {
    let url = "/subscriptions/partners";
    if (params) {
      const q: string[] = [];
      if (params.serviceAreaId) q.push(`serviceAreaId=${encodeURIComponent(params.serviceAreaId)}`);
      if (params.serviceId) q.push(`serviceId=${encodeURIComponent(params.serviceId)}`);
      if (params.gender && params.gender !== "ANY") q.push(`gender=${encodeURIComponent(params.gender)}`);
      if (params.lat !== undefined) q.push(`lat=${params.lat}`);
      if (params.lng !== undefined) q.push(`lng=${params.lng}`);
      if (params.locality) q.push(`locality=${encodeURIComponent(params.locality)}`);
      if (q.length > 0) url += `?${q.join("&")}`;
    }
    return api.get<{
      data: Array<{
        partnerUid: string;
        name: string;
        phone: string;
        gender: "FEMALE" | "MALE" | "OTHER";
        rating: number;
        reviewCount: number;
        completedBookings: number;
        experienceYears: number;
        bio: string;
        skills: string[];
        monthlyRatePaise: number;
        hourlyRatePaise: number;
        distanceKm?: number;
        isReachable?: boolean;
      }>;
    }>(url);
  },
  getPacks: async (serviceId?: string) => {
    try {
      const url = serviceId ? `/subscriptions/packs?serviceId=${encodeURIComponent(serviceId)}` : "/subscriptions/packs";
      return await api.get<{ data: any[] }>(url);
    } catch {
      return { data: [] };
    }
  },
  /** Server-priced gateway order for a visit pack (bound to this customer and pack). */
  createPackOrder: (packId: string, token: string) =>
    api.post<{
      data: { packOrderId: string; packId: string; orderId: string; amountPaise: number; currency: string; keyId: string; mode: "test" | "live" | null; merchantName?: string; description?: string };
    }>("/subscriptions/packs/orders", { packId }, token),
  /** Activates a pass only for a verified payment on an order from createPackOrder. */
  purchasePack: (
    packId: string,
    token: string,
    payment: { razorpayOrderId: string; razorpayPaymentId: string; razorpaySignature: string },
  ) => api.post<{ data: any; message: string }>("/subscriptions/packs/purchase", { packId, ...payment }, token),
  getMyPasses: async (token?: string) => {
    try {
      return await api.get<{ data: any[] }>("/subscriptions/passes/my", token);
    } catch {
      return { data: [] };
    }
  },
  getPassById: (userPassId: string, token?: string) =>
    api.get<{ data: any }>(`/subscriptions/passes/${userPassId}`, token),
};

// ─── Booking endpoints ────────────────────────────────────────────────────────

export const bookingApi = {
  getAll: async (token?: string) => {
    try {
      return await api.get<{ data: import("@zoassist/shared").Booking[] }>("/bookings", token);
    } catch {
      return { data: [] };
    }
  },
  getById: (bookingId: string, token?: string) =>
    api.get<{ data: import("@zoassist/shared").Booking }>(`/bookings/${bookingId}`, token),
  getGatePass: (bookingId: string, token?: string) =>
    api.get<{ data: import("@zoassist/shared").SocietyPass | null }>(`/bookings/${bookingId}/gate-pass`, token),
  updateGatePass: (
    bookingId: string,
    body: { towerOrBlock?: string; gateInstructions?: string; regenerateCode?: boolean },
    token?: string,
  ) =>
    api.post<{ data: import("@zoassist/shared").SocietyPass }>(`/bookings/${bookingId}/gate-pass`, body, token),
  getTracking: (bookingId: string, token?: string) =>
    api.get<{
      data: {
        bookingId: string;
        status: string;
        scheduledDate: string;
        scheduledWindow: string;
        assignedPartner: {
          partnerUid: string;
          name: string;
          phone: string;
          rating: number;
          avatarUrl?: string;
          verificationStatus?: string;
        } | null;
        liveTracking: {
          isActive: boolean;
          partnerLocation: { latitude: number; longitude: number } | null;
          updatedAt: string | null;
        };
      };
    }>(`/bookings/${bookingId}/tracking`, token),
  create: (body: unknown, token?: string) =>
    api.post<{ data: { id: string; status: string } }>("/bookings", body, token),
  getCancellationPreview: (bookingId: string, token?: string) =>
    api.get<{
      data: {
        tier: "TIER_1" | "TIER_2" | "TIER_3" | "TIER_4" | "WAIVED";
        tierDescription: string;
        cancellable: boolean;
        paidPaise: number;
        cancellationFeePaise: number;
        refundAmountPaise: number;
        feeBreakdown: {
          platformFeeRetainedPaise: number;
          partnerTravelCompensationPaise: number;
        };
        isPassCovered: boolean;
        passVisitsToRestore: number;
        minutesUntilSlot?: number;
        isInstant: boolean;
      };
    }>(`/bookings/${bookingId}/cancellation-preview`, token),
  cancel: (bookingId: string, token?: string) =>
    api.post<{
      data: {
        id: string;
        status: string;
        cancellationDetails?: {
          cancelledAt?: string;
          cancellationTier?: string;
          cancellationFeePaise?: number;
          refundAmountPaise?: number;
          refundId?: string | null;
          refundStatus?: string;
          creditNoteNumber?: string | null;
        };
      };
    }>(`/bookings/${bookingId}/cancel`, {}, token),
  submitReview: (
    bookingId: string,
    body: { rating: number; text?: string; issueCategories?: string[] },
    token?: string,
  ) => api.post<{ data: unknown }>(`/bookings/${bookingId}/review`, body, token),
  getInvoice: (bookingId: string, token?: string) =>
    api.get<{ data: unknown }>(`/bookings/${bookingId}/invoice`, token),
  getExtensionOptions: (bookingId: string, token?: string) =>
    api.get<{ data: any }>(`/bookings/${bookingId}/extensions/options`, token),
  extend: (bookingId: string, body: { durationMinutes: number; reason?: string }, token?: string) =>
    api.post<{ data: any }>(`/bookings/${bookingId}/extensions`, body, token),
  approveExtension: (bookingId: string, extensionId: string, token?: string) =>
    api.post<{ data: any }>(`/bookings/${bookingId}/extensions/${extensionId}/approve`, {}, token),
  declineExtension: (bookingId: string, extensionId: string, reason?: string, token?: string) =>
    api.post<{ data: any }>(`/bookings/${bookingId}/extensions/${extensionId}/decline`, { reason }, token),
  reschedule: (
    bookingId: string,
    body: {
      newDate: string;
      newWindowStart: string;
      newWindowEnd: string;
      newSlotId?: string;
      reason?: string;
    },
    token?: string,
  ) =>
    api.post<{
      success: boolean;
      message: string;
      data: {
        id: string;
        scheduledDate: string;
        scheduledWindow: string;
        status: string;
        rescheduleCount: number;
      };
    }>(`/bookings/${bookingId}/reschedule`, body, token),
  retryDispatch: (bookingId: string, token?: string) =>
    api.post<{
      success: boolean;
      message: string;
      data: {
        id: string;
        status: string;
      };
    }>(`/bookings/${bookingId}/retry-dispatch`, {}, token),
};

// ─── Fulfilment Recovery endpoints ─────────────────────────────────────────────

export interface RecoveryCaseOption {
  date: string;
  windowStart: string;
  windowEnd: string;
  catalogSlotId: string;
  availableWorkers: number;
}

export interface RecoveryCaseView {
  exceptionId: string;
  bookingId: string;
  status: string;
  reason: string;
  resolution: string | null;
  original: { date: string; windowStart: string };
  deadlineAt: string;
  bookingStatus: string | null;
  options: RecoveryCaseOption[];
  actions: {
    reschedule: boolean;
    refund: boolean;
    refundAmountPaise: number | null;
    retryDispatch: boolean;
  };
  events: any[];
}

export const fulfilmentRecoveryApi = {
  getCase: (bookingId: string, token: string) =>
    api.get<{ data: RecoveryCaseView }>(`/fulfilment-recovery/${bookingId}`, token),
  reschedule: (
    bookingId: string,
    body: { date: string; windowStart: string },
    token: string,
  ) =>
    api.post<{
      success: boolean;
      data: {
        bookingId: string;
        status: string;
        scheduledDate: string;
        scheduledWindowStart: string;
        scheduledWindowEnd: string;
      };
    }>(`/fulfilment-recovery/${bookingId}/reschedule`, body, token),
};

// ─── Society Geofencing & Community endpoints ─────────────────────────────────

export const societyApi = {
  search: (query?: string, serviceAreaId?: string) => {
    const params = new URLSearchParams();
    if (query) params.append("query", query);
    if (serviceAreaId) params.append("serviceAreaId", serviceAreaId);
    const qs = params.toString();
    return api.get<{ data: any[] }>(qs ? `/service-areas/societies?${qs}` : "/service-areas/societies");
  },
  getById: (societyId: string) =>
    api.get<{ data: any }>(`/service-areas/societies/${societyId}`),
  detect: (lat: number, lng: number, signal?: AbortSignal) =>
    api.get<{ data: { insideSociety: boolean; society: any | null } }>(
      `/service-areas/detect-society?lat=${lat}&lng=${lng}`,
      undefined,
      signal,
    ),
};

// ─── Public operator config (admin Settings, no auth) ─────────────────────────

export const configApi = {
  getPublic: () => api.get<{ data: Record<string, unknown> }>("/config/public"),
};

// ─── Payment endpoints ────────────────────────────────────────────────────────

export interface PaymentGatewayConfig {
  enabled: boolean;
  provider: "razorpay";
  /** "test" = Razorpay sandbox (no real money); null when payment is unavailable. */
  mode: "test" | "live" | null;
  code: string | null;
  message: string | null;
}

export const paymentApi = {
  /** Public, secret-free: can online payment run on this server, and in which mode? */
  config: () => api.get<{ data: PaymentGatewayConfig }>("/payments/config"),
  createOrder: (bookingId: string, token: string) =>
    api.post<{
      data: {
        bookingId: string;
        orderId: string;
        amountPaise: number;
        currency: string;
        keyId: string;
        mode: "test" | "live" | null;
        merchantName?: string;
        description?: string;
      };
    }>(
      "/payments/orders",
      { bookingId },
      token,
    ),
  verify: (
    body: {
      bookingId: string;
      razorpayOrderId?: string;
      razorpayPaymentId?: string;
      razorpaySignature?: string;
    },
    token: string,
  ) =>
    api.post<{ data: { bookingId: string; status: string; paymentStatus?: string } }>(
      "/payments/verify",
      body,
      token,
    ),
  getStatus: (bookingId: string, token: string) =>
    api.get<{ data: { status: string; amountPaise: number } }>(
      `/payments/${bookingId}`,
      token,
    ),
  reconcile: (bookingId: string, token: string) =>
    api.post<{
      reconciled: boolean;
      status: string;
      bookingId: string;
      message?: string;
    }>(`/payments/reconcile/${bookingId}`, {}, token),
  requestRefund: (bookingId: string, token: string) =>
    api.post<{
      success: boolean;
      bookingId: string;
      refundId: string;
      refundAmountPaise: number;
      message?: string;
    }>(`/payments/${bookingId}/refund`, {}, token),
};

// ─── Authentication endpoints ────────────────────────────────────────────────

export const authApi = {
  requestOtp: (phone: string, countryCode: string = "+91") =>
    api.post<{ data: import("@zoassist/shared").OtpRequestResult }>("/auth/otp/request", {
      phone,
      countryCode,
    }),
  verifyOtp: (phone: string, otp: string, displayName?: string, selectedUid?: string, createNewProfile?: boolean) =>
    api.post<{ data: import("@zoassist/shared").AuthSession; requiresProfileSelection?: boolean }>("/auth/otp/verify", {
      phone,
      otp,
      displayName,
      selectedUid,
      createNewProfile,
    }),
  firebaseSession: (body: {
    phone: string;
    idToken?: string;
    firebaseUid?: string;
    displayName?: string;
    selectedUid?: string;
    createNewProfile?: boolean;
  }) =>
    api.post<{ data: import("@zoassist/shared").AuthSession; requiresProfileSelection?: boolean }>("/auth/firebase-session", body),
  refreshSession: (token: string) =>
    api.post<{ data: import("@zoassist/shared").AuthSession }>("/auth/session/refresh", { token }),
  logout: (token?: string) => api.post<{ data: { success: boolean } }>("/auth/logout", {}, token),
  getSessions: (token: string) =>
    api.get<{
      data: {
        sessions: Array<{
          sessionId: string;
          deviceId: string;
          platform: string;
          deviceModel: string;
          appVersion: string;
          ipAddress: string;
          lastActiveAt: string;
          createdAt: string;
          isCurrentSession: boolean;
        }>;
        maxConcurrentDevices: number;
        activeCount: number;
      };
    }>("/auth/sessions", token),
  revokeSession: (sessionId: string, token: string) =>
    api.delete<{ data: { success: boolean; message: string; revokedSessionId: string } }>(
      `/auth/sessions/${sessionId}`,
      token,
    ),
  revokeMultipleSessions: (sessionIds: string[], token: string) =>
    api.post<{ data: { success: boolean; revokedCount: number; revokedSessionIds: string[]; message: string } }>(
      "/auth/sessions/revoke-multiple",
      { sessionIds },
      token,
    ),
  revokeAllSessions: (token: string) =>
    api.post<{ data: { success: boolean; revokedCount: number; message: string } }>(
      "/auth/sessions/revoke-all",
      {},
      token,
    ),
  getHouseholdProfiles: (token: string) =>
    api.get<{
      data: {
        profiles: Array<{
          uid: string;
          displayName: string;
          isPrimaryAccount: boolean;
          phone: string;
          profileType?: string;
          isCurrentProfile?: boolean;
        }>;
      };
    }>("/auth/profile/household", token),
  createHouseholdProfile: (displayName: string, token: string) =>
    api.post<{ data: import("@zoassist/shared").AuthSession }>(
      "/auth/profile/create",
      { displayName },
      token,
    ),
  selectProfile: (targetUid: string, token: string) =>
    api.post<{ data: import("@zoassist/shared").AuthSession }>(
      "/auth/profile/select",
      { targetUid },
      token,
    ),
};

// ─── User endpoints ───────────────────────────────────────────────────────────

export const userApi = {
  getProfile: (token: string) =>
    api.get<{ data: import("@zoassist/shared").UserProfile }>("/user/profile", token),
  updateProfile: (body: Partial<import("@zoassist/shared").UserProfile>, token: string) =>
    api.put<{ data: import("@zoassist/shared").UserProfile }>("/user/profile", body, token),
  getAddresses: (token: string) =>
    api.get<{ data: import("@zoassist/shared").SavedAddress[] }>("/user/addresses", token),
  saveAddress: (body: Partial<import("@zoassist/shared").SavedAddress>, token: string) =>
    api.post<{ data: import("@zoassist/shared").SavedAddress }>("/user/addresses", body, token),
  deleteAddress: (addressId: string, token: string) =>
    api.delete<{ data: { success: boolean } }>(`/user/addresses/${addressId}`, token),
  setDefaultAddress: (addressId: string, token: string) =>
    api.put<{ data: import("@zoassist/shared").SavedAddress[] }>(`/user/addresses/${addressId}/default`, {}, token),
  updateNotificationPreferences: (
    prefs: {
      bookingUpdates?: boolean;
      promotions?: boolean;
      reminders?: boolean;
      push?: boolean;
      sms?: boolean;
      whatsapp?: boolean;
      email?: boolean;
    },
    token: string,
  ) =>
    api.put<{ data: Record<string, boolean> }>("/user/notifications/preferences", prefs, token),
  registerDeviceToken: (payload: { token: string; platform?: "ios" | "android" | "web" }, token: string) =>
    api.post<{ data: { success: boolean; token: string } }>("/user/device-token", payload, token),
  removeDeviceToken: (payload: { token: string }, token: string) =>
    api.delete<{ data: { success: boolean } }>(
      `/user/device-token?token=${encodeURIComponent(payload.token)}`,
      payload,
      token,
    ),
  getNotifications: (options?: { limit?: number; skip?: number }, token?: string) => {
    const params = new URLSearchParams();
    if (options?.limit) params.set("limit", String(options.limit));
    if (options?.skip) params.set("skip", String(options.skip));
    const qs = params.toString();
    return api.get<import("@zoassist/shared").NotificationsFeedResponse>(
      `/user/notifications${qs ? `?${qs}` : ""}`,
      token,
    );
  },
  markNotificationRead: (notificationId: string, token: string) =>
    api.patch<{ data: { id: string; read: boolean } }>(`/user/notifications/${notificationId}/read`, {}, token),
  markAllNotificationsRead: (token: string) =>
    api.post<{ data: { updatedCount: number } }>("/user/notifications/read-all", {}, token),
};

// ─── Waitlist endpoints ───────────────────────────────────────────────────────

export interface WaitlistJoinPayload {
  customerUid?: string | undefined;
  name?: string | undefined;
  phone?: string | undefined;
  email?: string | undefined;
  city: string;
  locality: string;
  pinCode?: string | undefined;
  services?: string[] | undefined;
  consentGiven: true;
}

export const waitlistApi = {
  register: (body: WaitlistJoinPayload) =>
    api.post<{ data: { message: string; alreadyRegistered?: boolean } }>("/waitlist", body),
  join: (body: WaitlistJoinPayload) =>
    api.post<{ data: { message: string; alreadyRegistered?: boolean } }>("/waitlist", body),
  check: (params: { city: string; phone?: string; email?: string }) => {
    const q = new URLSearchParams();
    q.set("city", params.city);
    if (params.phone) q.set("phone", params.phone);
    if (params.email) q.set("email", params.email);
    return api.get<{ data: { isRegistered: boolean; locality: string | null; registeredAt: string | null } }>(
      `/waitlist/check?${q.toString()}`,
    );
  },
};

// ─── Support endpoints ────────────────────────────────────────────────────────

export interface SupportChatResponse {
  reply: string;
  intent: string;
  actionTaken: string | null;
  actionCard: {
    type: string;
    title: string;
    bookingId?: string;
    amount?: string;
    status?: string;
    description?: string;
    partnerName?: string;
    phone?: string;
    rating?: string;
    distance?: string;
    slot?: string;
    resolution?: string;
    voucherCode?: string;
    activeZones?: string;
    sla?: string;
    agentName?: string;
    role?: string;
    ticketId?: string;
    [key: string]: unknown;
  } | null;
  bookingId: string | null;
}

export const supportApi = {
  chat: (
    body: { message: string; bookingId?: string; history?: { sender: "user" | "agent"; text: string }[] },
    token: string,
  ) => api.post<{ data: SupportChatResponse }>("/support/chat", body, token),
  getTickets: (token: string) =>
    api.get<{ data: import("@zoassist/shared").SupportTicket[] }>("/support/tickets", token),
  createTicket: (body: unknown, token: string) =>
    api.post<{ data: import("@zoassist/shared").SupportTicket }>("/support/tickets", body, token),
  getTicket: (ticketId: string, token: string) =>
    api.get<{ data: import("@zoassist/shared").SupportTicket }>(`/support/tickets/${ticketId}`, token),
  escalate: (bookingId: string | undefined, token: string) =>
    api.post<{
      data: {
        ticketId: string;
        agentName: string;
        role: string;
        sla: string;
        phone: string;
        message: string;
      };
    }>("/support/escalate", { bookingId }, token),
};

// ─── Demand Pools endpoints ──────────────────────────────────────────────────

export const demandPoolsApi = {
  getPools: async (params?: {
    serviceAreaId?: string | undefined;
    locality?: string | undefined;
    society?: string | undefined;
    lat?: number | undefined;
    lng?: number | undefined;
  }) => {
    try {
      const searchParams = new URLSearchParams();
      if (params?.serviceAreaId) searchParams.set("serviceAreaId", params.serviceAreaId);
      if (params?.locality) searchParams.set("locality", params.locality);
      if (params?.society) searchParams.set("society", params.society);
      if (params?.lat !== undefined) searchParams.set("lat", String(params.lat));
      if (params?.lng !== undefined) searchParams.set("lng", String(params.lng));
      const query = searchParams.toString();
      return await api.get<{ data: import("@zoassist/shared").DemandPool[] }>(
        query ? `/demand-pools?${query}` : "/demand-pools",
      );
    } catch {
      return { data: [] };
    }
  },

  getPool: (poolId: string, token?: string) =>
    api.get<{
      data: {
        pool: import("@zoassist/shared").DemandPool;
        currentTier: import("@zoassist/shared").PoolTier;
        currentTierIndex: number;
        currentPricePaise: number;
        nextTier: import("@zoassist/shared").PoolTier | null;
        neededForNextTier: number;
        capacityRemaining: number;
        isAtCapacity: boolean;
        waitlistCount: number;
        isExpired: boolean;
        userCommitment?: import("@zoassist/shared").PoolCommitment | null;
        tierStatus?: any;
        capacityStatus?: any;
      };
    }>(`/demand-pools/${poolId}`, token),

  joinPool: (
    poolId: string,
    body: {
      address: import("@zoassist/shared").SavedAddress;
      isPrioritySlot?: boolean | undefined;
      preferredTimeSlot?: string | undefined;
      bookingId?: string | undefined;
    },
    token: string,
  ) =>
    api.post<{
      data: {
        commitment: import("@zoassist/shared").PoolCommitment;
        status: import("@zoassist/shared").PoolCommitmentStatus;
        tierStatus: any;
        isWaitlisted: boolean;
        waitlistPosition?: number;
        message: string;
      };
    }>(`/demand-pools/${poolId}/join`, body, token),

  getMyCommitments: (token: string) =>
    api.get<{ data: import("@zoassist/shared").PoolCommitment[] }>("/demand-pools/my-commitments", token),

  cancelCommitment: (poolId: string, token: string) =>
    api.post<{ data: { message: string } }>(`/demand-pools/${poolId}/cancel`, {}, token),
};

// ─── Health check ─────────────────────────────────────────────────────────────

export const healthApi = {
  ping: () => api.get<{ status: string }>("/health"),
};

// ─── Partner & Dispatch APIs (ZA-PAR-001 - ZA-PAR-010) ──────────────────────────

export interface PartnerAuthResponse {
  success: boolean;
  data: {
    token: string;
    partner: {
      uid: string;
      partnerUid: string;
      fullName: string;
      phone: string;
      role: string;
      verificationStatus: string;
      isOnline: boolean;
      rating: number;
      primaryService: string;
      /** Synthetic local-development account (seed/seed-demo-worker.ts). */
      isDemoAccount?: boolean;
    };
    expiresAt: number;
  };
}

export interface PartnerDashboardData {
  partner: {
    uid: string;
    fullName: string;
    phone: string;
    primaryService: string;
    gender?: string;
    zones?: string[];
    skills?: string[];
    verificationStatus: string;
    isOnline: boolean;
    rating: number;
    reviewCount?: number;
    completedBookings: number;
    lastOnlineAt?: string;
  };
  shift?: {
    isOnline: boolean;
    shiftStartedAt: string | null;
    shiftDurationMinutes: number;
  };
  pendingOffer: null | {
    assignmentId: string;
    bookingId: string;
    status: string;
    serviceName: string;
    itemsCount: number;
    scheduledDate: string;
    scheduledWindow: string;
    address: { locality: string; city: string };
    estimatedEarningsPaise: number;
    expiresAt: string;
    remainingSeconds: number;
  };
  activeJob: null | {
    assignmentId: string;
    bookingId: string;
    status: "ACCEPTED" | "EN_ROUTE" | "ARRIVED" | "IN_PROGRESS" | "COMPLETED";
    scheduledDate: string;
    scheduledWindow: string;
    locality?: string | undefined;
    city?: string | undefined;
    customerName?: string | undefined;
    customerPhone?: string | undefined;
    exactAddress?: string | undefined;
    booking: any;
  };
  nextScheduledAssignment?: null | {
    assignmentId: string;
    bookingId: string;
    status: string;
    serviceName: string;
    scheduledDate: string;
    scheduledWindow: string;
    locality: string;
    city: string;
  };
  todayStats: {
    completedCount?: number;
    completedJobsCount?: number;
    earningsPaise?: number;
    earnedTodayPaise?: number;
    grossServicePaise?: number;
  };
  weeklyStats?: {
    completedCount: number;
    earningsPaise: number;
  };
  monthlyStats?: {
    completedCount: number;
    earningsPaise: number;
  };
  performance?: {
    rating: number;
    reviewCount: number;
    completedBookings: number;
    completionRate: number;
    onTimeRate: number;
  };
  recentActivity?: Array<{
    bookingId: string;
    serviceName: string;
    scheduledDate: string;
    status: string;
    netEarningsPaise: number;
    completedAt?: string | null;
  }>;
  alerts?: Array<{
    type: "INFO" | "WARNING" | "ERROR";
    code: string;
    title: string;
    message: string;
    action?: string;
  }>;
}

export interface PartnerEarningsData {
  partnerUid: string;
  totalEarningsPaise: number;
  todayEarningsPaise?: number;
  weeklyEarningsPaise?: number;
  monthlyEarningsPaise?: number;
  pendingPayoutPaise: number;
  paidPayoutPaise?: number;
  /** Of pending: already in a payout being processed. */
  inPayoutPaise?: number;
  completedJobsCount: number;
  /** Completed visits that are never paid out (test/demo, waived, refunded or failed payment). */
  excludedJobsCount?: number;
  excludedEarningsPaise?: number;
  incentivesTotalPaise: number;
  deductionsTotalPaise: number;
  weeklyBreakdown: Array<{
    weekLabel: string;
    jobsCount: number;
    earningsPaise: number;
  }>;
  monthlyBreakdown?: Array<{
    monthLabel: string;
    jobsCount: number;
    earningsPaise: number;
  }>;
  payoutHistory?: Array<{
    payoutId: string;
    netPayoutPaise: number;
    status: string;
    periodStart: string;
    periodEnd: string;
    paidAt?: string | null;
    utr?: string | null;
  }>;
  recentJobs: Array<{
    bookingId: string;
    serviceName: string;
    scheduledDate: string;
    completedAt: string | null;
    baseFarePaise: number;
    extensionsFarePaise: number;
    incentivesPaise: number;
    deductionsPaise: number;
    netEarningsPaise: number;
    status: string;
  }>;
}

function formatE164Phone(phone: string): string {
  const trimmed = phone.trim();
  if (trimmed.startsWith("+")) return trimmed;
  const digits = trimmed.replace(/\D/g, "");
  return `+91${digits.slice(-10)}`;
}

export const partnerApi = {
  requestOtp: (phone: string) =>
    api.post<{ success: boolean; message: string; cooldownSec: number; devOtp?: string; demoAccount?: boolean }>(
      "/partner/auth/request-otp",
      { phone: formatE164Phone(phone) },
    ),

  verifyOtp: async (phone: string, otp: string, deviceId?: string) => {
    const effectiveDeviceId = deviceId || (await getDeviceId());
    return api.post<PartnerAuthResponse>("/partner/auth/verify-otp", {
      phone: formatE164Phone(phone),
      otp,
      deviceId: effectiveDeviceId,
    });
  },

  getDemoConfig: () =>
    api.get<{
      enabled: boolean;
      phone?: string;
      formattedPhone?: string;
      fullPhone?: string;
      name?: string;
      primaryService?: string;
      otp?: string;
      isSeeded?: boolean;
      seedCommand?: string;
    }>("/partner/auth/demo-config"),

  demoLogin: async (deviceId?: string) => {
    const effectiveDeviceId = deviceId || (await getDeviceId());
    return api.post<PartnerAuthResponse>("/partner/auth/demo-login", {
      deviceId: effectiveDeviceId,
      platform: Platform.OS,
    });
  },

  getDashboard: (token?: string) =>
    api.get<{ data: PartnerDashboardData }>("/partner/dashboard", token || getEffectivePartnerToken() || undefined),

  getJobs: (
    params?: { status?: string; page?: number; limit?: number } | string,
    token?: string,
  ) => {
    let effectiveToken = token;
    let queryString = "";
    if (typeof params === "string") {
      effectiveToken = params;
    } else if (params && typeof params === "object") {
      const q = new URLSearchParams();
      if (params.status) q.append("status", params.status);
      if (params.page) q.append("page", String(params.page));
      if (params.limit) q.append("limit", String(params.limit));
      const s = q.toString();
      if (s) queryString = `?${s}`;
    }
    return api.get<{ data: any[]; pagination?: any }>(
      `/partner/jobs${queryString}`,
      effectiveToken || getEffectivePartnerToken() || undefined,
    );
  },

  getProfile: (token?: string) =>
    api.get<{ data: any }>("/partner/profile", token || getEffectivePartnerToken() || undefined),

  updateProfile: (data: any, token?: string) =>
    api.put<{ data: any }>("/partner/profile", data, token || getEffectivePartnerToken() || undefined),

  getJobDetails: (bookingId: string, token?: string) =>
    api.get<{ data: any }>(`/partner/jobs/${bookingId}`, token || getEffectivePartnerToken() || undefined),

  acceptJob: (bookingId: string, token?: string) =>
    api.post<{ data: { assignmentId: string; bookingId: string; status: string; acceptedAt: string } }>(
      `/partner/jobs/${bookingId}/accept`,
      {},
      token || getEffectivePartnerToken() || undefined,
    ),

  rejectJob: (bookingId: string, reason?: string, token?: string) =>
    api.post<{ data: { assignmentId: string; bookingId: string; status: string; rejectedAt: string; reassigned: boolean } }>(
      `/partner/jobs/${bookingId}/reject`,
      { reason },
      token || getEffectivePartnerToken() || undefined,
    ),

  updateStatus: (
    bookingId: string,
    status: "EN_ROUTE" | "ARRIVED" | "IN_PROGRESS" | "COMPLETED",
    note?: string,
    token?: string,
  ) =>
    api.post<{ data: { bookingId: string; status: string } }>(
      `/partner/jobs/${bookingId}/status`,
      { status, note },
      token || getEffectivePartnerToken() || undefined,
    ),

  getGatePass: (bookingId: string, token?: string) =>
    api.get<{ data: import("@zoassist/shared").SocietyPass | null }>(
      `/partner/jobs/${bookingId}/gate-pass`,
      token || getEffectivePartnerToken() || undefined,
    ),

  clearGatePass: (bookingId: string, token?: string) =>
    api.post<{ data: import("@zoassist/shared").SocietyPass }>(
      `/partner/jobs/${bookingId}/gate-pass/clear`,
      {},
      token || getEffectivePartnerToken() || undefined,
    ),

  verifyOtpHandshake: (bookingId: string, otp: string, type: "START" | "END", token?: string) =>
    api.post<{ success: boolean; newStatus: string; startedAt?: string; completedAt?: string }>(
      `/partner/jobs/${bookingId}/verify-otp`,
      { otp, type },
      token || getEffectivePartnerToken() || undefined,
    ),

  updateLocation: (
    body: {
      bookingId: string;
      latitude: number;
      longitude: number;
      bearingDegrees?: number;
      bearing?: number;
      speedKmph?: number;
      speed?: number;
      accuracyMetres?: number;
      estimatedArrivalMinutes?: number;
    },
    token?: string,
  ) => {
    const bearingDegrees = body.bearingDegrees ?? body.bearing;
    const speedKmph = body.speedKmph ?? body.speed;
    const payload: Record<string, unknown> = {
      bookingId: body.bookingId,
      latitude: body.latitude,
      longitude: body.longitude,
      ...(bearingDegrees !== undefined ? { bearingDegrees } : {}),
      ...(speedKmph !== undefined ? { speedKmph } : {}),
      ...(body.accuracyMetres !== undefined ? { accuracyMetres: body.accuracyMetres } : {}),
      ...(body.estimatedArrivalMinutes !== undefined
        ? { estimatedArrivalMinutes: body.estimatedArrivalMinutes }
        : {}),
    };
    return api.post<{ success: boolean; recordedAt?: string }>(
      "/partner/location",
      payload,
      token || getEffectivePartnerToken() || undefined,
    );
  },

  getAvailability: (token?: string) =>
    api.get<{ data: { partnerUid: string; isOnline: boolean; dutySchedule?: any } }>(
      "/partner/availability",
      token || getEffectivePartnerToken() || undefined,
    ),

  setAvailability: (isAvailable: boolean, token?: string) =>
    api.post<{ data: { partnerUid: string; isOnline: boolean; updatedShiftTime: string } }>(
      "/partner/availability",
      { isAvailable },
      token || getEffectivePartnerToken() || undefined,
    ),

  getEarnings: (token?: string) =>
    api.get<{ data: PartnerEarningsData }>("/partner/earnings", token || getEffectivePartnerToken() || undefined),

  requestExtension: (
    bookingId: string,
    durationMinutes: 15 | 30 | 45 | 60 | number,
    reason?: string,
    token?: string,
  ) =>
    api.post<{ data: { bookingId: string; extension: any; message: string } }>(
      `/partner/jobs/${encodeURIComponent(bookingId)}/request-extension`,
      { durationMinutes, ...(reason ? { reason } : {}) },
      token || getEffectivePartnerToken() || undefined,
    ),

  getSchedule: (token?: string) =>
    api.get<{ data: WorkerScheduleData }>(
      "/partner/schedule",
      token || getEffectivePartnerToken() || undefined,
    ),

  updateSchedule: (payload: Partial<WorkerScheduleData>, token?: string) =>
    api.put<{ data: WorkerScheduleData }>(
      "/partner/schedule",
      payload,
      token || getEffectivePartnerToken() || undefined,
    ),

  addScheduleOverride: (override: WorkerDateOverride, token?: string) =>
    api.post<{ data: WorkerScheduleData }>(
      "/partner/schedule/overrides",
      override,
      token || getEffectivePartnerToken() || undefined,
    ),

  deleteScheduleOverride: (date: string, token?: string) =>
    api.delete<{ data: WorkerScheduleData }>(
      `/partner/schedule/overrides/${encodeURIComponent(date)}`,
      token || getEffectivePartnerToken() || undefined,
    ),

  getScheduleReservations: (date?: string, token?: string) => {
    const qs = date ? `?date=${encodeURIComponent(date)}` : "";
    return api.get<{ data: WorkerSlotReservationItem[] }>(
      `/partner/schedule/reservations${qs}`,
      token || getEffectivePartnerToken() || undefined,
    );
  },
};

export interface WorkerWeeklyShift {
  dayOfWeek: number;
  isWorking: boolean;
  shifts: Array<{ start: string; end: string }>;
}

export interface WorkerDateOverride {
  date: string;
  type: "OFF" | "HOLIDAY" | "LEAVE" | "CUSTOM_HOURS";
  shifts?: Array<{ start: string; end: string }>;
  reason?: string;
}

export interface WorkerScheduleData {
  partnerUid: string;
  serviceAreaId: string;
  weeklySchedule: WorkerWeeklyShift[];
  dateOverrides: WorkerDateOverride[];
  bufferMinutes: number;
  maxDailyBookings: number;
  isActive: boolean;
}

export interface WorkerSlotReservationItem {
  reservationId: string;
  bookingId: string | null;
  partnerUid: string;
  serviceAreaId: string;
  date: string;
  windowStart: string;
  windowEnd: string;
  startMinutes: number;
  endMinutes: number;
  bufferStartMinutes: number;
  bufferEndMinutes: number;
  status: "HELD" | "CONFIRMED" | "RELEASED" | "EXPIRED";
}
