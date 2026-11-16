/**
 * ZoAssist API client.
 * All requests go through this module — never call fetch() directly in components.
 *
 * Base URL is set via EXPO_PUBLIC_API_URL env var.
 * Auth tokens are injected by withAuth().
 */

import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";

// Development host LAN IP for physical device testing on local Wi-Fi:
export const DEFAULT_LAN_API_URL = "http://192.168.1.7:4000/v1";

const rawEnvUrl = (process.env["EXPO_PUBLIC_API_URL"] ?? "http://localhost:4000/v1").replace(/\/$/, "");

// On physical Android devices, 'localhost' refers to the phone's loopback, not the developer machine.
// Automatically resolve to the host machine's Wi-Fi IP address on Android.
export function getBaseUrl(): string {
  if (Platform.OS === "android" && (rawEnvUrl.includes("localhost") || rawEnvUrl.includes("127.0.0.1"))) {
    return DEFAULT_LAN_API_URL;
  }
  return rawEnvUrl;
}

export const BASE_URL = getBaseUrl();

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

let cachedDeviceId: string | null = null;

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
  options?: RequestInit & { token?: string | undefined; timeoutMs?: number },
): Promise<T> {
  const { token, timeoutMs = 10000, ...fetchOptions } = options ?? {};

  const deviceId = await getDeviceId().catch(() => "DEV-client");

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "x-device-id": deviceId,
    "x-platform": Platform.OS,
    "x-device-model": Platform.OS === "web" ? "Web Browser" : `${Platform.OS} Device`,
    ...(fetchOptions.headers as Record<string, string> | undefined),
  };

  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`${BASE_URL}${path}`, {
      ...fetchOptions,
      headers,
      signal: controller.signal,
    });

    const body = await response.json().catch(() => ({ error: "Empty response from server." }));

    if (!response.ok) {
      throw new ApiError(
        body.error ?? `Request failed with status ${response.status}`,
        response.status,
        body.code,
      );
    }

    return body as T;
  } catch (err: any) {
    if (err?.name === "AbortError") {
      throw new ApiError("Network request timed out. Server is unreachable.", 408, "TIMEOUT");
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// ─── Typed API methods ────────────────────────────────────────────────────────

export const api = {
  get: <T>(path: string, token?: string) =>
    request<T>(path, { method: "GET", ...(token ? { token } : {}) }),

  post: <T>(path: string, body: unknown, token?: string) =>
    request<T>(path, { method: "POST", body: JSON.stringify(body), ...(token ? { token } : {}) }),

  put: <T>(path: string, body: unknown, token?: string) =>
    request<T>(path, { method: "PUT", body: JSON.stringify(body), ...(token ? { token } : {}) }),

  delete: <T>(path: string, token?: string) =>
    request<T>(path, { method: "DELETE", ...(token ? { token } : {}) }),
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
  getSlots: (serviceAreaId: string, date: string) =>
    api.get<{ data: import("@zoassist/shared").AvailabilitySlot[] }>(
      `/availability?serviceAreaId=${encodeURIComponent(serviceAreaId)}&date=${date}`,
    ),
};


// ─── Quote endpoints ──────────────────────────────────────────────────────────

export const quoteApi = {
  getQuote: (body: {
    serviceAreaId: string;
    latitude: number;
    longitude: number;
    items: import("@zoassist/shared").CartItem[];
    couponCode?: string;
    poolId?: string;
    isPrioritySlot?: boolean;
    appliedUserPassId?: string;
  }) => api.post<{ data: import("@zoassist/shared").PriceQuote }>("/quotes", body),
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
  create: (body: unknown, token: string) =>
    api.post<{ data: import("@zoassist/shared").Subscription }>("/subscriptions", body, token),
  getMySubscriptions: (token: string) =>
    api.get<{ data: import("@zoassist/shared").Subscription[] }>("/subscriptions/my", token),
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
  purchasePack: (packId: string, token: string, paymentMethod?: string) =>
    api.post<{ data: any; message: string }>("/subscriptions/packs/purchase", { packId, paymentMethod }, token),
  getMyPasses: async (token: string) => {
    try {
      return await api.get<{ data: any[] }>("/subscriptions/passes/my", token);
    } catch {
      return { data: [] };
    }
  },
  getPassById: (userPassId: string, token: string) =>
    api.get<{ data: any }>(`/subscriptions/passes/${userPassId}`, token),
};

// ─── Booking endpoints ────────────────────────────────────────────────────────

export const bookingApi = {
  getAll: async (token: string) => {
    try {
      return await api.get<{ data: import("@zoassist/shared").Booking[] }>("/bookings", token);
    } catch {
      return { data: [] };
    }
  },
  getById: (bookingId: string, token: string) =>
    api.get<{ data: import("@zoassist/shared").Booking }>(`/bookings/${bookingId}`, token),
  getTracking: (bookingId: string, token: string) =>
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
  create: (body: unknown, token: string) =>
    api.post<{ data: { id: string; status: string } }>("/bookings", body, token),
  cancel: (bookingId: string, token: string) =>
    api.post<{ data: { id: string; status: string } }>(`/bookings/${bookingId}/cancel`, {}, token),
  submitReview: (
    bookingId: string,
    body: { rating: number; text?: string; issueCategories?: string[] },
    token: string,
  ) => api.post<{ data: unknown }>(`/bookings/${bookingId}/review`, body, token),
  getInvoice: (bookingId: string, token: string) =>
    api.get<{ data: unknown }>(`/bookings/${bookingId}/invoice`, token),
  getExtensionOptions: (bookingId: string, token: string) =>
    api.get<{ data: any }>(`/bookings/${bookingId}/extensions/options`, token),
  extend: (bookingId: string, body: { durationMinutes: number; reason?: string }, token: string) =>
    api.post<{ data: any }>(`/bookings/${bookingId}/extensions`, body, token),
  approveExtension: (bookingId: string, extensionId: string, token: string) =>
    api.post<{ data: any }>(`/bookings/${bookingId}/extensions/${extensionId}/approve`, {}, token),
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
  detect: (lat: number, lng: number) =>
    api.get<{ data: { insideSociety: boolean; society: any | null } }>(
      `/service-areas/detect-society?lat=${lat}&lng=${lng}`,
    ),
};

// ─── Payment endpoints ────────────────────────────────────────────────────────

export const paymentApi = {
  createOrder: (bookingId: string, token: string) =>
    api.post<{ data: { orderId: string; amountPaise: number; currency: string; keyId?: string; testMode?: boolean } }>(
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
    api.post<{ data: { bookingId: string; status: string } }>(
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
};

// ─── Waitlist endpoints ───────────────────────────────────────────────────────

export const waitlistApi = {
  register: (body: unknown) =>
    api.post<{ data: { message: string } }>("/waitlist", body),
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
