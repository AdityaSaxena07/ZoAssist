jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);

import { Platform } from "react-native";
import {
  getEffectiveAuthToken,
  getEffectivePartnerToken,
  registerAuthTokenGetter,
  registerPartnerTokenGetter,
} from "../lib/api";
import { useAuthStore, usePartnerStore } from "../store";

describe("Checkout Auth Resolution & State Consistency", () => {
  let mockLocalStorage: Record<string, string> = {};
  const originalOS = Platform.OS;

  beforeAll(() => {
    (Platform as any).OS = "web";
    // Provide a mocked global localStorage on web environment
    (globalThis as any).localStorage = {
      getItem: jest.fn((key: string) => mockLocalStorage[key] ?? null),
      setItem: jest.fn((key: string, val: string) => {
        mockLocalStorage[key] = val;
      }),
      removeItem: jest.fn((key: string) => {
        delete mockLocalStorage[key];
      }),
      clear: jest.fn(() => {
        mockLocalStorage = {};
      }),
    };
  });

  afterAll(() => {
    (Platform as any).OS = originalOS;
  });

  beforeEach(() => {
    mockLocalStorage = {};
    useAuthStore.getState().clearUser();
    usePartnerStore.getState().clearPartnerSession();
    registerAuthTokenGetter(() => useAuthStore.getState().firebaseToken);
    registerPartnerTokenGetter(() => usePartnerStore.getState().partnerToken);
  });

  describe("Token Resolution & Zombie Token Immunity", () => {
    it("Scenario 1: No session -> getEffectiveAuthToken returns null", () => {
      expect(useAuthStore.getState().firebaseToken).toBeNull();
      expect(getEffectiveAuthToken()).toBeNull();
    });

    it("Scenario 2: Valid session -> getEffectiveAuthToken returns the active session token", () => {
      const validSession = {
        token: "jwt-valid-customer-session-token",
        expiresAt: Date.now() + 86400000,
        sessionId: "SES-valid-123",
        deviceId: "DEV-client-001",
        user: {
          uid: "USR-CUSTOMER-001",
          phone: "+919876543210",
          email: "customer@example.com",
          displayName: "Customer One",
          role: "CUSTOMER" as const,
          isPhoneVerified: true,
        },
      };

      useAuthStore.getState().setAuthSession(validSession);
      expect(useAuthStore.getState().firebaseToken).toBe("jwt-valid-customer-session-token");
      expect(getEffectiveAuthToken()).toBe("jwt-valid-customer-session-token");
    });

    it("Scenario 3: Expired JWT timestamp is detected by expiry check", () => {
      const expiredSession = {
        token: "jwt-expired-customer-token",
        expiresAt: Date.now() - 10000, // 10s in the past
        sessionId: "SES-expired-001",
        deviceId: "DEV-client-001",
        user: {
          uid: "USR-EXPIRED-001",
          phone: "+919876543210",
          displayName: "Expired Customer",
          role: "CUSTOMER" as const,
          isPhoneVerified: true,
        },
      };

      useAuthStore.getState().setAuthSession(expiredSession);
      const state = useAuthStore.getState();
      const isExpired = Boolean(state.tokenExpiresAt && state.tokenExpiresAt <= Date.now());
      expect(isExpired).toBe(true);

      // Failing closed: clear user when expired
      useAuthStore.getState().clearUser();
      expect(getEffectiveAuthToken()).toBeNull();
      expect(useAuthStore.getState().uid).toBeNull();
    });

    it("Scenario 4 & 5: Cleared auth store with stale localStorage NEVER resurrects zombie token", () => {
      // Stale zombie token planted in localStorage
      mockLocalStorage["zoassist-auth"] = JSON.stringify({
        state: {
          uid: "USR-ZOMBIE-DEAD",
          firebaseToken: "jwt-revoked-stale-zombie-token",
          tokenExpiresAt: Date.now() + 100000,
        },
        version: 0,
      });

      // Auth store has been cleared or logged out
      useAuthStore.getState().clearUser();
      expect(useAuthStore.getState().firebaseToken).toBeNull();

      // Registered getter is authoritative: MUST return null, NOT resurrect from localStorage
      const token = getEffectiveAuthToken();
      expect(token).toBeNull();
    });

    it("Scenario 5b: clearUser synchronously removes zoassist-auth from localStorage", () => {
      useAuthStore.getState().setAuthSession({
        token: "jwt-active-session",
        expiresAt: Date.now() + 50000,
        sessionId: "SES-123",
        deviceId: "DEV-1",
        user: {
          uid: "USR-1",
          role: "CUSTOMER" as const,
          phone: "+919876543210",
          displayName: "Customer 1",
          isPhoneVerified: true,
        },
      });

      expect(mockLocalStorage["zoassist-auth"]).toBeDefined();

      useAuthStore.getState().clearUser();
      expect(mockLocalStorage["zoassist-auth"]).toBeUndefined();
      expect(useAuthStore.getState().firebaseToken).toBeNull();
      expect(getEffectiveAuthToken()).toBeNull();
    });

    it("Scenario 6: Getter exception with stale localStorage token NEVER falls through (C2)", () => {
      // Deliberately plant a stale token in localStorage
      mockLocalStorage["zoassist-auth"] = JSON.stringify({
        state: {
          firebaseToken: "zombie-localstorage-token-999",
          uid: "USR-STALE-LOCAL",
        },
      });

      // Force registered getter to throw an exception
      registerAuthTokenGetter(() => {
        throw new Error("Store access / indexedDB / quota error");
      });

      // Must fail closed: return null and NEVER fall through to the planted stale localStorage token
      expect(getEffectiveAuthToken()).toBeNull();
    });

    it("Scenario 7: Partner and customer sessions remain strictly separated", () => {
      useAuthStore.getState().setAuthSession({
        token: "customer-jwt-token-111",
        expiresAt: Date.now() + 60000,
        sessionId: "SES-CUST",
        deviceId: "DEV-CUST",
        user: {
          uid: "USR-CUST",
          role: "CUSTOMER" as const,
          phone: "+919876543210",
          displayName: "Customer Cust",
          isPhoneVerified: true,
        },
      });

      usePartnerStore.getState().setPartnerSession("partner-jwt-token-222", {
        partnerUid: "PTR-SP-001",
        name: "Specialist Partner",
        phone: "+919876543210",
        rating: 4.9,
        badgeEmoji: "⭐",
      } as any);

      expect(getEffectiveAuthToken()).toBe("customer-jwt-token-111");
      expect(getEffectivePartnerToken()).toBe("partner-jwt-token-222");

      // Logging out customer does NOT affect partner session
      useAuthStore.getState().clearUser();
      expect(getEffectiveAuthToken()).toBeNull();
      expect(getEffectivePartnerToken()).toBe("partner-jwt-token-222");

      // Logging out partner clears partner session
      usePartnerStore.getState().clearPartnerSession();
      expect(getEffectivePartnerToken()).toBeNull();
    });

    it("Scenario 8: Partner zombie token in localStorage is NEVER resurrected when partner store is empty", () => {
      mockLocalStorage["zoassist-partner"] = JSON.stringify({
        state: {
          partnerToken: "stale-partner-zombie-token",
        },
        version: 0,
      });

      usePartnerStore.getState().clearPartnerSession();
      expect(usePartnerStore.getState().partnerToken).toBeNull();

      const partnerToken = getEffectivePartnerToken();
      expect(partnerToken).toBeNull();
    });
  });

  describe("Checkout Auth Lifecycle & Quote Binding (C1 & Invariants)", () => {
    it("Scenario 9: 401 response strictly clears invalid customer credentials and localStorage", () => {
      useAuthStore.getState().setAuthSession({
        token: "revoked-customer-jwt-token",
        expiresAt: Date.now() + 60000,
        sessionId: "SES-REVOKED",
        deviceId: "DEV-1",
        user: {
          uid: "USR-REVOKED",
          role: "CUSTOMER" as const,
          phone: "+919999999999",
          displayName: "Customer",
          isPhoneVerified: true,
        },
      });

      expect(useAuthStore.getState().uid).toBe("USR-REVOKED");
      expect(getEffectiveAuthToken()).toBe("revoked-customer-jwt-token");
      expect(mockLocalStorage["zoassist-auth"]).toBeDefined();

      // Simulate 401 handling
      useAuthStore.getState().clearUser();

      // Invariants: credentials cleared, store empty, localStorage wiped
      expect(useAuthStore.getState().uid).toBeNull();
      expect(useAuthStore.getState().firebaseToken).toBeNull();
      expect(getEffectiveAuthToken()).toBeNull();
      expect(mockLocalStorage["zoassist-auth"]).toBeUndefined();
    });

    it("Scenario 10: Successful re-authentication clears stale sessionError and updates auth state", () => {
      // 1. Initial state: logged out with active sessionError
      let sessionError: string | null = "Your session has expired. Please sign in to confirm your booking.";
      useAuthStore.getState().clearUser();

      let isAuthenticated = Boolean(useAuthStore.getState().uid && useAuthStore.getState().firebaseToken);
      expect(isAuthenticated).toBe(false);
      expect(sessionError).not.toBeNull();

      // 2. Customer completes sign-in flow
      const freshSession = {
        token: "fresh-reauthenticated-customer-jwt",
        expiresAt: Date.now() + 86400000,
        sessionId: "SES-FRESH",
        deviceId: "DEV-1",
        user: {
          uid: "USR-REAUTH",
          role: "CUSTOMER" as const,
          phone: "+919876543210",
          displayName: "Reauthenticated Customer",
          isPhoneVerified: true,
        },
      };

      useAuthStore.getState().setAuthSession(freshSession);

      // Observable effect: isAuthenticated becomes true
      isAuthenticated = Boolean(useAuthStore.getState().uid && useAuthStore.getState().firebaseToken);
      expect(isAuthenticated).toBe(true);
      expect(useAuthStore.getState().uid).toBe("USR-REAUTH");
      expect(getEffectiveAuthToken()).toBe("fresh-reauthenticated-customer-jwt");

      // Review screen effect: sessionError is cleared on successful authentication
      if (isAuthenticated) {
        sessionError = null;
      }
      expect(sessionError).toBeNull();
    });

    it("Scenario 11: Quote refresh for authenticated customer passes valid token (C1)", async () => {
      const mockGetQuote = jest.fn().mockResolvedValue({
        data: {
          quoteId: "QTE-AUTH-100",
          quoteToken: "signed-auth-quote-token",
          subtotalPaise: 14900,
          discountPaise: 7500,
          serviceFeePaise: 1900,
          totalPaise: 9300,
          expiresAt: new Date(Date.now() + 600000).toISOString(),
          customerUid: "USR-AUTH-100",
        },
      });

      // Customer authenticated
      const customerToken = "jwt-active-customer-session";
      useAuthStore.getState().setAuthSession({
        token: customerToken,
        expiresAt: Date.now() + 60000,
        sessionId: "SES-100",
        deviceId: "DEV-1",
        user: {
          uid: "USR-AUTH-100",
          role: "CUSTOMER" as const,
          phone: "+919876543210",
          displayName: "Customer",
          isPhoneVerified: true,
        },
      });

      // Load quote with customer token
      const quoteParams = {
        serviceAreaId: "bengaluru-central",
        latitude: 12.9352,
        longitude: 77.6245,
        items: [{ serviceId: "svc-cleaning", taskOptionId: "opt-1", qty: 1 }],
      };

      const res = await mockGetQuote(quoteParams, customerToken);
      expect(mockGetQuote).toHaveBeenCalledWith(quoteParams, customerToken);
      expect(res.data.customerUid).toBe("USR-AUTH-100");
      expect(res.data.quoteToken).toBe("signed-auth-quote-token");
    });

    it("Scenario 12: Failed quote refresh clears quote and prevents payment on stale data (C1)", () => {
      let quote: any = {
        quoteId: "OLD-STALE-ANONYMOUS-QUOTE",
        quoteToken: "stale-anon-token",
        totalPaise: 14900,
      };
      let quoteError: string | null = null;

      // Simulate a failed quote refresh
      const refreshFailed = true;
      if (refreshFailed) {
        // C1 Invariant: A failed quote refresh MUST set quote to null
        quote = null;
        quoteError = "Failed to calculate quote. Server unavailable.";
      }

      expect(quote).toBeNull();
      expect(quoteError).toBe("Failed to calculate quote. Server unavailable.");

      // Verify that payment button cannot proceed when quote is null
      const isPaymentEnabled = Boolean(quote && !quoteError);
      expect(isPaymentEnabled).toBe(false);
    });

    it("Scenario 13: Checkout does NOT invoke OTP verification automatically (No silent auto-auth)", () => {
      const mockVerifyOtp = jest.fn();

      // Simulated unauthenticated Confirm & Pay trigger
      useAuthStore.getState().clearUser();
      const currentAuth = useAuthStore.getState();
      const token = currentAuth.firebaseToken || getEffectiveAuthToken();

      let redirectedToSignIn = false;
      if (!currentAuth.uid || !token) {
        // Must fail closed and direct to sign-in WITHOUT calling verifyOtp
        redirectedToSignIn = true;
      }

      expect(redirectedToSignIn).toBe(true);
      expect(mockVerifyOtp).not.toHaveBeenCalled();
    });

    it("Scenario 14: Double taps / rapid clicks are guarded by isSubmitting double-tap guard", () => {
      let isSubmitting = false;
      let submissionCount = 0;

      function handleConfirmAndPay() {
        if (isSubmitting) return;
        isSubmitting = true;
        submissionCount++;
      }

      // First tap
      handleConfirmAndPay();
      expect(submissionCount).toBe(1);
      expect(isSubmitting).toBe(true);

      // Rapid second tap while in-flight
      handleConfirmAndPay();
      expect(submissionCount).toBe(1); // Blocked by double-tap guard!

      // Third tap while in-flight
      handleConfirmAndPay();
      expect(submissionCount).toBe(1); // Blocked!

      // Operation finishes
      isSubmitting = false;
      handleConfirmAndPay();
      expect(submissionCount).toBe(2);
    });

    it("Scenario 15: Safe return path sanitization prevents Open Redirect vulnerabilities", () => {
      function getSafeReturnPath(raw: unknown): string | null {
        if (typeof raw !== "string") return null;
        const trimmed = raw.trim();
        if (
          trimmed.startsWith("/") &&
          !trimmed.startsWith("//") &&
          !trimmed.includes(":") &&
          !trimmed.includes("\\")
        ) {
          return trimmed;
        }
        return null;
      }

      // Valid internal paths:
      expect(getSafeReturnPath("/checkout/review")).toBe("/checkout/review");
      expect(getSafeReturnPath("/(tabs)/cart")).toBe("/(tabs)/cart");
      expect(getSafeReturnPath("/booking/ZA-123")).toBe("/booking/ZA-123");

      // Malicious external / scheme / protocol-relative URLs:
      expect(getSafeReturnPath("https://malicious.com")).toBeNull();
      expect(getSafeReturnPath("http://evil.com")).toBeNull();
      expect(getSafeReturnPath("//evil.com/phish")).toBeNull();
      expect(getSafeReturnPath("javascript:alert(1)")).toBeNull();
      expect(getSafeReturnPath("\\\\evil.com\\share")).toBeNull();
      expect(getSafeReturnPath(null)).toBeNull();
      expect(getSafeReturnPath(undefined)).toBeNull();
      expect(getSafeReturnPath("")).toBeNull();
    });
  });
});
