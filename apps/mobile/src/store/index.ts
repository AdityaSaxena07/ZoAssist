import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";
import type { UserProfile } from "@zoassist/shared";
import { triggerHaptic } from "../ui/tokens";
import { registerAuthTokenGetter, registerPartnerTokenGetter } from "../lib/api";

// ─── Auth store ────────────────────────────────────────────────────────────────

interface AuthState {
  uid: string | null;
  phone: string | null;
  email: string | null;
  displayName: string | null;
  role: import("@zoassist/shared").UserRole;
  firebaseToken: string | null;
  tokenExpiresAt: number | null; // Unix ms
  sessionId: string | null;
  deviceId: string | null;
  profile: UserProfile | null;
  isLoading: boolean;

  setUser: (uid: string, email: string | null, token: string, expiresAt: number, phone?: string | null, displayName?: string | null) => void;
  /**
   * Called on every Firebase ID-token change. Adopts the Firebase token only when no
   * ZoAssist server session exists; otherwise the session token (which carries the
   * role and is revocable from "Logged-in devices") stays the API credential.
   */
  adoptFirebaseIdToken: (uid: string, email: string | null, token: string, expiresAt: number) => void;
  setAuthSession: (session: import("@zoassist/shared").AuthSession) => void;
  setProfile: (profile: UserProfile) => void;
  setToken: (token: string, expiresAt: number) => void;
  clearUser: () => void;
  setLoading: (loading: boolean) => void;
  updateUserDetails: (updates: { displayName?: string | null | undefined; email?: string | null | undefined }) => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      uid: null,
      phone: null,
      email: null,
      displayName: null,
      role: "CUSTOMER",
      firebaseToken: null,
      tokenExpiresAt: null,
      sessionId: null,
      deviceId: null,
      profile: null,
      isLoading: true,

      setUser: (uid, email, token, expiresAt, phone = null, displayName = null) =>
        set({ uid, email, firebaseToken: token, tokenExpiresAt: expiresAt, phone, displayName, isLoading: false }),

      adoptFirebaseIdToken: (uid, email, token, expiresAt) =>
        set((state) =>
          state.sessionId
            ? { isLoading: false }
            : { uid, email, firebaseToken: token, tokenExpiresAt: expiresAt, phone: null, displayName: null, isLoading: false },
        ),

      setAuthSession: (session) => {
        if (Platform.OS === "web") {
          try {
            (globalThis as any).localStorage?.setItem(
              "zoassist-auth",
              JSON.stringify({
                state: {
                  uid: session.user.uid,
                  phone: session.user.phone,
                  email: session.user.email ?? null,
                  displayName: session.user.displayName ?? null,
                  role: session.user.role,
                  firebaseToken: session.token,
                  tokenExpiresAt: session.expiresAt,
                  sessionId: session.sessionId ?? null,
                  deviceId: session.deviceId ?? null,
                  profile: null,
                },
                version: 0,
              }),
            );
          } catch {}
        }
        set({
          uid: session.user.uid,
          phone: session.user.phone,
          email: session.user.email ?? null,
          displayName: session.user.displayName ?? null,
          role: session.user.role,
          firebaseToken: session.token,
          tokenExpiresAt: session.expiresAt,
          sessionId: session.sessionId ?? null,
          deviceId: session.deviceId ?? null,
          isLoading: false,
        });
      },

      setProfile: (profile) => set({ profile }),

      setToken: (token, expiresAt) =>
        set({ firebaseToken: token, tokenExpiresAt: expiresAt }),

      clearUser: () => {
        if (Platform.OS === "web") {
          try {
            (globalThis as any).localStorage?.removeItem("zoassist-auth");
          } catch {}
        }
        set({
          uid: null,
          phone: null,
          email: null,
          displayName: null,
          role: "CUSTOMER",
          firebaseToken: null,
          tokenExpiresAt: null,
          sessionId: null,
          deviceId: null,
          profile: null,
          isLoading: false,
        });
      },

      setLoading: (isLoading) => set({ isLoading }),
      updateUserDetails: (updates) =>
        set((state) => ({
          displayName: updates.displayName !== undefined ? updates.displayName : state.displayName,
          email: updates.email !== undefined ? updates.email : state.email,
        })),
    }),
    {
      name: "zoassist-auth",
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (state) => ({
        uid: state.uid,
        phone: state.phone,
        email: state.email,
        displayName: state.displayName,
        role: state.role,
        firebaseToken: state.firebaseToken,
        tokenExpiresAt: state.tokenExpiresAt,
        sessionId: state.sessionId,
        deviceId: state.deviceId,
        profile: state.profile,
      }),
      onRehydrateStorage: () => (state) => {
        if (state) {
          state.setLoading(false);
        }
      },
    },
  ),
);

// Register the getter so all api.* requests automatically inject active auth token
registerAuthTokenGetter(() => useAuthStore.getState().firebaseToken);

// ─── Location store ────────────────────────────────────────────────────────────

import type { SavedAddress, ServiceArea, ServiceabilityResult } from "@zoassist/shared";

interface LocationState {
  selectedAddress: SavedAddress | null;
  savedAddresses: SavedAddress[];
  serviceability: ServiceabilityResult | null;
  activeServiceArea: ServiceArea | null;

  setSelectedAddress: (address: SavedAddress | null) => void;
  setSavedAddresses: (addresses: SavedAddress[]) => void;
  addSavedAddress: (address: SavedAddress) => void;
  updateSavedAddress: (address: SavedAddress) => void;
  removeSavedAddress: (id: string) => void;
  setDefaultSavedAddress: (id: string) => void;
  setServiceability: (result: ServiceabilityResult | null) => void;
  clearLocation: () => void;
}

export const useLocationStore = create<LocationState>()(
  persist(
    (set) => ({
      selectedAddress: null,
      savedAddresses: [],
      serviceability: null,
      activeServiceArea: null,

      setSelectedAddress: (address) =>
        set({ selectedAddress: address }),

      setSavedAddresses: (addresses) => {
        if (!addresses || addresses.length === 0) {
          set({ savedAddresses: [], selectedAddress: null });
          return;
        }
        // Normalize: exactly one address should be default
        const defaultIndex = addresses.findIndex((a) => a.isDefault);
        const resolvedDefaultIndex = defaultIndex >= 0 ? defaultIndex : 0;
        const normalized = addresses.map((a, idx) => ({
          ...a,
          isDefault: idx === resolvedDefaultIndex,
        }));

        set((state) => ({
          savedAddresses: normalized,
          selectedAddress:
            state.selectedAddress && normalized.some((a) => a.id === state.selectedAddress?.id)
              ? normalized.find((a) => a.id === state.selectedAddress?.id)!
              : normalized[resolvedDefaultIndex] ?? null,
        }));
      },

      addSavedAddress: (address) =>
        set((state) => {
          const isFirst = state.savedAddresses.length === 0;
          const makeDefault = Boolean(address.isDefault || isFirst);

          const existingFiltered = state.savedAddresses.filter((a) => a.id !== address.id);
          const normalizedExisting = existingFiltered.map((a) => ({
            ...a,
            isDefault: makeDefault ? false : a.isDefault,
          }));

          const newEntry: SavedAddress = {
            ...address,
            isDefault: makeDefault,
          };

          const nextSaved = [newEntry, ...normalizedExisting];

          return {
            savedAddresses: nextSaved,
            selectedAddress: newEntry,
          };
        }),

      updateSavedAddress: (address) =>
        set((state) => {
          const makeDefault = Boolean(address.isDefault);
          const updatedSaved = state.savedAddresses.map((a) => {
            if (a.id === address.id) {
              return { ...address, isDefault: makeDefault || a.isDefault };
            }
            return makeDefault ? { ...a, isDefault: false } : a;
          });

          return {
            savedAddresses: updatedSaved,
            selectedAddress:
              state.selectedAddress?.id === address.id
                ? { ...address, isDefault: makeDefault || state.selectedAddress.isDefault }
                : state.selectedAddress,
          };
        }),

      removeSavedAddress: (id) =>
        set((state) => {
          const nextSaved = state.savedAddresses.filter((a) => a.id !== id);
          const hasDefault = nextSaved.some((a) => a.isDefault);
          const normalized = nextSaved.map((a, idx) => ({
            ...a,
            isDefault: hasDefault ? a.isDefault : idx === 0,
          }));

          const nextSelected =
            state.selectedAddress?.id === id
              ? normalized.find((a) => a.isDefault) ?? normalized[0] ?? null
              : state.selectedAddress;

          return {
            savedAddresses: normalized,
            selectedAddress: nextSelected,
          };
        }),

      setDefaultSavedAddress: (id) =>
        set((state) => {
          const updated = state.savedAddresses.map((a) => ({
            ...a,
            isDefault: a.id === id,
          }));
          const newDefault = updated.find((a) => a.id === id) ?? null;
          return {
            savedAddresses: updated,
            selectedAddress: newDefault ?? state.selectedAddress,
          };
        }),

      setServiceability: (result) => {
        set({
          serviceability: result,
          activeServiceArea: result?.serviceArea ?? null,
        });
        if (result?.serviceArea?.cityId && typeof useCartStore?.getState === "function") {
          useCartStore.getState().setServiceAreaId(result.serviceArea.cityId);
        }
      },

      clearLocation: () =>
        set({ selectedAddress: null, savedAddresses: [], serviceability: null, activeServiceArea: null }),
    }),
    {
      name: "zoassist-location",
      storage: createJSONStorage(() => AsyncStorage),
    },
  ),
);

// ─── Cart store (persisted across restarts) ───────────────────────────────────

import type { CartItem } from "@zoassist/shared";

interface CartState {
  serviceAreaId: string | null;
  items: CartItem[];
  specialInstructions: string;

  setServiceAreaId: (serviceAreaId: string) => void;
  addItem: (item: CartItem, serviceAreaId?: string) => void;
  updateItem: (serviceId: string, taskOptionId: string, qty: number) => void;
  updateItemOption: (serviceId: string, oldOptionId: string, newOptionId: string) => void;
  removeItem: (serviceId: string, taskOptionId: string) => void;
  setInstructions: (text: string) => void;
  clearCart: () => void;
  itemCount: () => number;
}

export const useCartStore = create<CartState>()(
  persist(
    (set, get) => ({
      serviceAreaId: null,
      items: [],
      specialInstructions: "",

      setServiceAreaId: (serviceAreaId) => set({ serviceAreaId }),

      addItem: (item, serviceAreaId) => {
        triggerHaptic("medium");
        const existingSameOption = get().items.find(
          (i) => i.serviceId === item.serviceId && i.taskOptionId === item.taskOptionId,
        );
        const existingSameService = get().items.find(
          (i) => i.serviceId === item.serviceId,
        );

        if (existingSameOption) {
          set((state) => ({
            serviceAreaId: serviceAreaId || state.serviceAreaId,
            items: state.items.map((i) =>
              i.serviceId === item.serviceId && i.taskOptionId === item.taskOptionId
                ? {
                    ...i,
                    qty: i.qty + item.qty,
                    addOnIds: Array.from(new Set([...i.addOnIds, ...item.addOnIds])),
                  }
                : i,
            ),
          }));
        } else if (existingSameService) {
          set((state) => ({
            serviceAreaId: serviceAreaId || state.serviceAreaId,
            items: state.items.map((i) =>
              i.serviceId === item.serviceId
                ? {
                    serviceId: item.serviceId,
                    taskOptionId: item.taskOptionId,
                    qty: item.qty,
                    addOnIds: Array.from(new Set([...i.addOnIds, ...item.addOnIds])),
                  }
                : i,
            ),
          }));
        } else {
          set((state) => ({
            serviceAreaId: serviceAreaId || state.serviceAreaId,
            items: [...state.items, item],
          }));
        }
      },

      updateItemOption: (serviceId, oldOptionId, newOptionId) => {
        triggerHaptic("light");
        set((state) => ({
          items: state.items.map((i) =>
            i.serviceId === serviceId && i.taskOptionId === oldOptionId
              ? { ...i, taskOptionId: newOptionId, qty: 1 }
              : i,
          ),
        }));
      },

      updateItem: (serviceId, taskOptionId, qty) => {
        triggerHaptic("light");
        if (qty <= 0) {
          get().removeItem(serviceId, taskOptionId);
          return;
        }
        set((state) => ({
          items: state.items.map((i) =>
            i.serviceId === serviceId && i.taskOptionId === taskOptionId ? { ...i, qty } : i,
          ),
        }));
      },

      removeItem: (serviceId, taskOptionId) => {
        triggerHaptic("light");
        set((state) => ({
          items: state.items.filter(
            (i) => !(i.serviceId === serviceId && i.taskOptionId === taskOptionId),
          ),
        }));
      },

      setInstructions: (text) => set({ specialInstructions: text }),

      clearCart: () => {
        triggerHaptic("medium");
        set({ serviceAreaId: null, items: [], specialInstructions: "" });
      },

      itemCount: () => get().items.reduce((sum, i) => sum + i.qty, 0),
    }),
    {
      name: "zoassist-cart",
      storage: createJSONStorage(() => AsyncStorage),
    },
  ),
);

// ─── Checkout store ────────────────────────────────────────────────────────────
// Persisted: address, slot and pool details survive app restarts (the quote does
// not). Screens must treat a restored slot as possibly stale; see checkout/schedule.

import type { PriceQuote } from "@zoassist/shared";

export type CheckoutAddress = SavedAddress;

export interface CheckoutSlot {
  id: string;
  date: string;
  windowStart: string;
  windowEnd: string;
  isInstant?: boolean | undefined;
  bookingType?: "INSTANT" | "SCHEDULED" | undefined;
  isMonthly?: boolean;
  frequency?: "DAILY_7_DAYS" | "MON_TO_SAT";
  mealSlots?: {
    meal1: string;
    meal2?: string;
  };
}

interface CheckoutState {
  address: CheckoutAddress | null;
  slot: CheckoutSlot | null;
  quote: PriceQuote | null;
  poolId: string | null;
  poolCommitmentId: string | null;
  isPrioritySlot: boolean;
  checkoutAttemptKey: string | null;
  createdBookingId: string | null;
  setAddress: (address: CheckoutAddress) => void;
  setSlot: (slot: CheckoutSlot | null) => void;
  setQuote: (quote: PriceQuote | null) => void;
  setCreatedBookingId: (bookingId: string | null) => void;
  getOrCreateAttemptKey: () => string;
  clearCheckoutAttempt: () => void;
  setPoolDetails: (details: { poolId?: string | null; poolCommitmentId?: string | null; isPrioritySlot?: boolean }) => void;
  reset: () => void;
}

export const useCheckoutStore = create<CheckoutState>()(
  persist(
    (set, get) => ({
      address: null,
      slot: null,
      quote: null,
      poolId: null,
      poolCommitmentId: null,
      isPrioritySlot: false,
      checkoutAttemptKey: null,
      createdBookingId: null,
      setAddress: (address) => set({ address, quote: null, checkoutAttemptKey: null, createdBookingId: null }),
      setSlot: (slot) => set({ slot, checkoutAttemptKey: null, createdBookingId: null }),
      setQuote: (quote) => set({ quote }),
      setCreatedBookingId: (createdBookingId) => set({ createdBookingId }),
      getOrCreateAttemptKey: () => {
        const current = get().checkoutAttemptKey;
        if (current && current.length >= 8 && current.length <= 64) {
          return current;
        }
        const newKey = `chk_att_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
        set({ checkoutAttemptKey: newKey });
        return newKey;
      },
      clearCheckoutAttempt: () => set({ checkoutAttemptKey: null, createdBookingId: null }),
      setPoolDetails: (details) =>
        set((state) => ({
          poolId: details.poolId !== undefined ? details.poolId : state.poolId,
          poolCommitmentId: details.poolCommitmentId !== undefined ? details.poolCommitmentId : state.poolCommitmentId,
          isPrioritySlot: details.isPrioritySlot !== undefined ? details.isPrioritySlot : state.isPrioritySlot,
          quote: null,
          checkoutAttemptKey: null,
          createdBookingId: null,
        })),
      reset: () =>
        set({
          address: null,
          slot: null,
          quote: null,
          poolId: null,
          poolCommitmentId: null,
          isPrioritySlot: false,
          checkoutAttemptKey: null,
          createdBookingId: null,
        }),
    }),
    {
      name: "zoassist-checkout",
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (state) => ({
        address: state.address,
        slot: state.slot,
        poolId: state.poolId,
        poolCommitmentId: state.poolCommitmentId,
        isPrioritySlot: state.isPrioritySlot,
        checkoutAttemptKey: state.checkoutAttemptKey,
        createdBookingId: state.createdBookingId,
      }),
    },
  ),
);

// ─── Partner Store (ZA-PAR-001 - ZA-PAR-010) ───────────────────────────────────

export interface PartnerProfileSummary {
  uid: string;
  fullName: string;
  phone: string;
  primaryService: string;
  gender?: string;
  zones?: string[];
  skills?: string[];
  verificationStatus: string;
  isOnline: boolean;
  rating: number | null;
  reviewCount?: number;
  completedBookings: number;
  lastOnlineAt?: string;
  /** Synthetic local-development account: the worker app labels it DEMO everywhere. */
  isDemoAccount?: boolean;
}

export interface PartnerPendingOffer {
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
}

export interface PartnerActiveJob {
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
  booking?: any;
}

interface PartnerState {
  partnerToken: string | null;
  partner: PartnerProfileSummary | null;
  isOnline: boolean;
  pendingOffer: PartnerPendingOffer | null;
  activeJob: PartnerActiveJob | null;
  todayEarningsPaise: number;
  todayCompletedCount: number;
  weeklyEarningsPaise?: number;
  weeklyCompletedCount?: number;
  isLoading: boolean;

  setPartnerSession: (token: string, partner: PartnerProfileSummary) => void;
  setOnlineStatus: (isOnline: boolean) => void;
  setPendingOffer: (offer: PartnerPendingOffer | null) => void;
  setActiveJob: (job: PartnerActiveJob | null) => void;
  updateActiveJobStatus: (status: PartnerActiveJob["status"]) => void;
  setTodayStats: (stats: { earnedTodayPaise: number; completedJobsCount: number }) => void;
  setWeeklyStats?: (stats: { weeklyEarningsPaise: number; weeklyCompletedCount: number }) => void;
  clearPartnerSession: () => void;
  setLoading: (loading: boolean) => void;
}

export const usePartnerStore = create<PartnerState>()(
  persist(
    (set) => ({
      partnerToken: null,
      partner: null,
      isOnline: false,
      pendingOffer: null,
      activeJob: null,
      todayEarningsPaise: 0,
      todayCompletedCount: 0,
      weeklyEarningsPaise: 0,
      weeklyCompletedCount: 0,
      isLoading: false,

      setPartnerSession: (token, partner) => {
        if (Platform.OS === "web") {
          try {
            (globalThis as any).localStorage?.setItem(
              "zoassist-partner",
              JSON.stringify({
                state: {
                  partnerToken: token,
                  partner,
                },
                version: 0,
              }),
            );
          } catch {}
        }
        set({
          partnerToken: token,
          partner,
          isOnline: partner.isOnline ?? true,
          isLoading: false,
        });
      },

      setOnlineStatus: (isOnline) => set({ isOnline }),

      setPendingOffer: (pendingOffer) => set({ pendingOffer }),

      setActiveJob: (activeJob) => set({ activeJob }),

      updateActiveJobStatus: (status) =>
        set((state) => ({
          activeJob: state.activeJob ? { ...state.activeJob, status } : null,
        })),

      setTodayStats: (stats) =>
        set({
          todayEarningsPaise: stats.earnedTodayPaise,
          todayCompletedCount: stats.completedJobsCount,
        }),

      setWeeklyStats: (stats) =>
        set({
          weeklyEarningsPaise: stats.weeklyEarningsPaise,
          weeklyCompletedCount: stats.weeklyCompletedCount,
        }),

      clearPartnerSession: () => {
        if (Platform.OS === "web") {
          try {
            (globalThis as any).localStorage?.removeItem("zoassist-partner");
          } catch {}
        }
        set({
          partnerToken: null,
          partner: null,
          isOnline: false,
          pendingOffer: null,
          activeJob: null,
          todayEarningsPaise: 0,
          todayCompletedCount: 0,
          isLoading: false,
        });
      },

      setLoading: (isLoading) => set({ isLoading }),
    }),
    {
      name: "zoassist-partner",
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (state) => ({
        partnerToken: state.partnerToken,
        partner: state.partner,
        isOnline: state.isOnline,
        activeJob: state.activeJob,
        todayEarningsPaise: state.todayEarningsPaise,
        todayCompletedCount: state.todayCompletedCount,
      }),
      onRehydrateStorage: () => (state) => {
        if (state) {
          state.setLoading(false);
        }
      },
    },
  ),
);

// Register partner token getter for API client
registerPartnerTokenGetter(() => usePartnerStore.getState().partnerToken);
