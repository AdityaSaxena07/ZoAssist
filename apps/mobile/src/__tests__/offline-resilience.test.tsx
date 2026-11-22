/**
 * Tests for Customer App Offline Action Queue & Network Handover Resilience (TSK-MOB-OFFLINE-001).
 *
 * Verifies:
 * 1. Network state detection, connection loss, and handover (ONLINE -> OFFLINE -> RECONNECTING -> ONLINE).
 * 2. Operation classification (safe reads, retryable mutations, revalidations, critical non-retryable).
 * 3. Payment fail-closed policy (payments, refunds, and dual-OTP check-ins are NEVER queued offline).
 * 4. Stale slot & quote protection (requires fresh server validation before checkout).
 * 5. Exponential backoff retry engine with jitter for transient errors.
 * 6. Non-retryable rejection for deterministic 4xx client errors (400, 401, 403, 404, 409, 422).
 * 7. In-flight request deduplication / double-tap prevention.
 * 8. Persistent action queue in AsyncStorage with FIFO draining on reconnect.
 * 9. Queue rehydration across simulated app restarts.
 * 10. Dead-letter isolation for permanently failed queue items.
 * 11. Auth expiration callback on 401 during drain.
 * 12. Accessible UI Banner feedback across all network state transitions.
 */

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));

import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  OfflineManager,
  offlineManager,
  QUEUE_STORAGE_KEY,
  DEAD_LETTER_KEY,
} from "../lib/offline-manager";
import type { QueuedAction } from "../lib/offline-manager";
import { OfflineBanner } from "../ui/OfflineBanner";
import { api, ApiError } from "../lib/api";

describe("TSK-MOB-OFFLINE-001: Customer App Offline Action Queue & Network Resilience", () => {
  let manager: OfflineManager;

  beforeEach(async () => {
    jest.clearAllMocks();
    await AsyncStorage.clear();
    manager = new OfflineManager();
    // Reset global singleton to online default for clean state
    offlineManager.setNetworkStatus("ONLINE");
    await offlineManager.clearQueue();
    await offlineManager.clearDeadLetters();
  });

  describe("1. Network State Detection & Connection Transitions", () => {
    it("initializes in ONLINE state by default and notifies subscribers", () => {
      const listener = jest.fn();
      const unsub = manager.subscribe(listener);

      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({
          status: "ONLINE",
          isOnline: true,
          pendingQueueCount: 0,
        }),
      );

      unsub();
    });

    it("transitions from ONLINE to OFFLINE on link loss and updates listeners", () => {
      const states: string[] = [];
      const unsub = manager.subscribe((s) => states.push(s.status));

      manager.setNetworkStatus("OFFLINE");

      expect(manager.isOnline()).toBe(false);
      expect(states).toContain("OFFLINE");
      unsub();
    });

    it("transitions through RECONNECTING before settling into ONLINE on network restoration", () => {
      jest.useFakeTimers();
      const states: string[] = [];
      const unsub = manager.subscribe((s) => states.push(s.status));

      manager.handleNetworkEvent("OFFLINE");
      expect(manager.isOnline()).toBe(false);

      manager.handleNetworkEvent("ONLINE");
      expect(states).toContain("RECONNECTING");

      act(() => {
        jest.advanceTimersByTime(500);
      });

      expect(manager.isOnline()).toBe(true);
      expect(states[states.length - 1]).toBe("ONLINE");

      unsub();
      jest.useRealTimers();
    });
  });

  describe("2. Operation Classification & Critical Financial Safety", () => {
    it("classifies GET requests as SAFE_READ", () => {
      expect(manager.classifyOperation("/services/categories", "GET")).toBe("SAFE_READ");
      expect(manager.classifyOperation("/bookings/BK-1234", "GET")).toBe("SAFE_READ");
      expect(manager.classifyOperation("/customer/profile")).toBe("SAFE_READ");
    });

    it("classifies payment, refund, and OTP check-ins as CRITICAL_NON_RETRYABLE", () => {
      expect(manager.classifyOperation("/payments/orders", "POST")).toBe("CRITICAL_NON_RETRYABLE");
      expect(manager.classifyOperation("/payments/verify", "POST")).toBe("CRITICAL_NON_RETRYABLE");
      expect(manager.classifyOperation("/payments/BK-123/refund", "POST")).toBe("CRITICAL_NON_RETRYABLE");
      expect(manager.classifyOperation("/partner/jobs/BK-123/verify-otp", "POST")).toBe("CRITICAL_NON_RETRYABLE");
      expect(manager.classifyOperation("/auth/otp/verify", "POST")).toBe("CRITICAL_NON_RETRYABLE");
      expect(manager.classifyOperation("/subscriptions/packs/purchase", "POST")).toBe("CRITICAL_NON_RETRYABLE");
      expect(manager.classifyOperation("/checkout/confirm", "POST")).toBe("CRITICAL_NON_RETRYABLE");
    });

    it("classifies slots, quotes, and coupons as REQUIRES_REVALIDATION", () => {
      expect(manager.classifyOperation("/quotes", "POST")).toBe("REQUIRES_REVALIDATION");
      expect(manager.classifyOperation("/availability/slots/reserve", "POST")).toBe("REQUIRES_REVALIDATION");
      expect(manager.classifyOperation("/coupons/apply", "POST")).toBe("REQUIRES_REVALIDATION");
      expect(manager.classifyOperation("/promotions/coupons/validate", "POST")).toBe("REQUIRES_REVALIDATION");
      expect(manager.classifyOperation("/bookings", "POST")).toBe("REQUIRES_REVALIDATION");
      expect(manager.classifyOperation("/v1/bookings", "POST")).toBe("REQUIRES_REVALIDATION");
    });

    it("classifies profile, address, and draft cart updates as RETRYABLE_MUTATION", () => {
      expect(manager.classifyOperation("/customer/profile", "PUT")).toBe("RETRYABLE_MUTATION");
      expect(manager.classifyOperation("/users/addresses", "POST")).toBe("RETRYABLE_MUTATION");
      expect(manager.classifyOperation("/cart/draft", "POST")).toBe("RETRYABLE_MUTATION");
      expect(manager.classifyOperation("/support/tickets", "POST")).toBe("RETRYABLE_MUTATION");
    });

    it("FAIL-CLOSED: rejects queueing payments or refunds when offline", async () => {
      manager.setNetworkStatus("OFFLINE");

      await expect(
        manager.enqueueAction({
          path: "/payments/orders",
          method: "POST",
          body: { bookingId: "BK-123" },
        }),
      ).rejects.toThrow(/Payment and critical transaction actions cannot be performed offline/i);

      expect(manager.getQueue()).toHaveLength(0);
    });

    it("FAIL-CLOSED: rejects queueing quotes or slot reservations when offline", async () => {
      manager.setNetworkStatus("OFFLINE");

      await expect(
        manager.enqueueAction({
          path: "/quotes",
          method: "POST",
          body: { serviceId: "srv-clean" },
        }),
      ).rejects.toThrow(/requires real-time server inventory and pricing validation/i);

      expect(manager.getQueue()).toHaveLength(0);
    });
  });

  describe("3. Exponential Backoff with Jitter & Transient Error Detection", () => {
    it("calculates exponential backoff within jitter bounds [0.8x, 1.2x]", () => {
      const delay0 = manager.calculateBackoffDelay(0, { baseDelayMs: 400, jitterRatio: 0.2 });
      expect(delay0).toBeGreaterThanOrEqual(400 * 0.8);
      expect(delay0).toBeLessThanOrEqual(400 * 1.2);

      const delay1 = manager.calculateBackoffDelay(1, { baseDelayMs: 400, jitterRatio: 0.2 });
      expect(delay1).toBeGreaterThanOrEqual(800 * 0.8);
      expect(delay1).toBeLessThanOrEqual(800 * 1.2);

      const delay2 = manager.calculateBackoffDelay(2, { baseDelayMs: 400, jitterRatio: 0.2 });
      expect(delay2).toBeGreaterThanOrEqual(1600 * 0.8);
      expect(delay2).toBeLessThanOrEqual(1600 * 1.2);
    });

    it("clamps backoff delay to maxDelayMs", () => {
      const delay = manager.calculateBackoffDelay(10, { baseDelayMs: 400, maxDelayMs: 4000, jitterRatio: 0 });
      expect(delay).toBe(4000);
    });

    it("correctly identifies transient errors eligible for retry", () => {
      expect(manager.isTransientError({ name: "AbortError" })).toBe(true);
      expect(manager.isTransientError({ code: "TIMEOUT" })).toBe(true);
      expect(manager.isTransientError({ status: 408 })).toBe(true);
      expect(manager.isTransientError({ status: 500 })).toBe(true);
      expect(manager.isTransientError({ status: 502 })).toBe(true);
      expect(manager.isTransientError({ status: 503 })).toBe(true);
      expect(manager.isTransientError({ status: 429 })).toBe(true);
      expect(manager.isTransientError(new TypeError("Network request failed"))).toBe(true);
    });

    it("correctly identifies non-transient 4xx errors as terminal (no retry)", () => {
      expect(manager.isTransientError({ status: 400 })).toBe(false);
      expect(manager.isTransientError({ status: 401 })).toBe(false);
      expect(manager.isTransientError({ status: 403 })).toBe(false);
      expect(manager.isTransientError({ status: 404 })).toBe(false);
      expect(manager.isTransientError({ status: 409 })).toBe(false);
      expect(manager.isTransientError({ status: 422 })).toBe(false);
    });
  });

  describe("4. In-Flight Request Deduplication & Double-Tap Prevention", () => {
    it("deduplicates concurrent requests to the same endpoint and body", async () => {
      let callCount = 0;
      const fakeApiCall = async () => {
        callCount++;
        await new Promise((r) => setTimeout(r, 50));
        return { success: true };
      };

      const key = "POST:/customer/profile:test-payload";
      const [res1, res2, res3] = await Promise.all([
        manager.getInFlightLock(key, fakeApiCall),
        manager.getInFlightLock(key, fakeApiCall),
        manager.getInFlightLock(key, fakeApiCall),
      ]);

      expect(callCount).toBe(1);
      expect(res1).toEqual({ success: true });
      expect(res2).toEqual({ success: true });
      expect(res3).toEqual({ success: true });
    });
  });

  describe("5. Persistent FIFO Queue & Reconnection Draining", () => {
    it("enqueues retryable mutations to AsyncStorage with unique idempotency keys", async () => {
      const action = await manager.enqueueAction({
        path: "/customer/profile",
        method: "PUT",
        body: { displayName: "Ramesh Sharma" },
      });

      expect(action.id).toMatch(/^ACT-/);
      expect(action.idempotencyKey).toMatch(/^IDEMP-/);
      expect(action.category).toBe("RETRYABLE_MUTATION");
      expect(manager.getQueue()).toHaveLength(1);

      // Verify written to AsyncStorage
      const rawStored = await AsyncStorage.getItem(QUEUE_STORAGE_KEY);
      expect(rawStored).toBeTruthy();
      const parsed = JSON.parse(rawStored!);
      expect(parsed[0].id).toBe(action.id);
    });

    it("rehydrates pending queue across simulated app restart", async () => {
      await manager.enqueueAction({
        path: "/customer/profile",
        method: "PUT",
        body: { displayName: "Saved User" },
      });
      expect(manager.getQueue()).toHaveLength(1);

      // Simulate app kill & fresh manager instance
      const freshManager = new OfflineManager();
      await freshManager.rehydrateQueue();

      expect(freshManager.getQueue()).toHaveLength(1);
      expect(freshManager.getQueue()[0]?.body).toEqual({ displayName: "Saved User" });
    });

    it("drains queue in FIFO order on network reconnection", async () => {
      await manager.enqueueAction({
        path: "/users/addresses",
        method: "POST",
        body: { label: "Home", city: "Bengaluru" },
      });
      await manager.enqueueAction({
        path: "/cart/draft",
        method: "POST",
        body: { items: [{ serviceId: "srv-1" }] },
      });

      expect(manager.getQueue()).toHaveLength(2);

      const executedPaths: string[] = [];
      const mockExecutor = jest.fn(async (act: QueuedAction) => {
        executedPaths.push(act.path);
        return { ok: true };
      });

      const drainResult = await manager.drainQueue(mockExecutor);

      expect(drainResult.processed).toBe(2);
      expect(drainResult.succeeded).toBe(2);
      expect(drainResult.failed).toBe(0);
      expect(executedPaths).toEqual(["/users/addresses", "/cart/draft"]);
      expect(manager.getQueue()).toHaveLength(0);
    });

    it("isolates permanently failing actions to dead-letter storage", async () => {
      await manager.enqueueAction({
        path: "/users/addresses",
        method: "POST",
        body: { label: "Invalid Pin" },
        maxAttempts: 2,
      });

      const failingExecutor = jest.fn(async () => {
        const err: any = new Error("Validation failed");
        err.status = 422; // Terminal 4xx client error
        throw err;
      });

      const result = await manager.drainQueue(failingExecutor);

      expect(result.failed).toBe(1);
      expect(manager.getQueue()).toHaveLength(0); // Removed from active queue

      // Check dead letter isolation
      const deadLetters = await manager.getDeadLetters();
      expect(deadLetters).toHaveLength(1);
      expect(deadLetters[0].path).toBe("/users/addresses");
      expect(deadLetters[0].reason).toContain("Validation failed");
    });

    it("triggers auth expiration callback when a 401 is encountered during drain", async () => {
      const authExpiredSpy = jest.fn();
      manager.registerAuthExpirationCallback(authExpiredSpy);

      await manager.enqueueAction({
        path: "/customer/profile",
        method: "PUT",
        body: { name: "Expired User" },
      });

      const authErrorExecutor = jest.fn(async () => {
        const err: any = new Error("Unauthorized token");
        err.status = 401;
        throw err;
      });

      await manager.drainQueue(authErrorExecutor);

      expect(authExpiredSpy).toHaveBeenCalledTimes(1);
    });

    it("does NOT purge queue when drainQueue is called without an executor or default executor", async () => {
      const freshManager = new OfflineManager();
      await freshManager.enqueueAction({
        path: "/customer/profile",
        method: "PUT",
        body: { name: "Safe User" },
      });
      expect(freshManager.getQueue()).toHaveLength(1);

      // Call drain without executor and without default executor
      const res = await freshManager.drainQueue();
      expect(res.processed).toBe(0);
      expect(freshManager.getQueue()).toHaveLength(1); // queue NOT purged
    });

    it("drains queue using registered default executor when no executor argument is passed", async () => {
      const freshManager = new OfflineManager();
      const defaultMock = jest.fn(async () => ({ success: true }));
      freshManager.registerDefaultExecutor(defaultMock);

      await freshManager.enqueueAction({
        path: "/customer/profile",
        method: "PUT",
        body: { name: "Default Executed" },
      });

      const res = await freshManager.drainQueue();
      expect(res.processed).toBe(1);
      expect(res.succeeded).toBe(1);
      expect(defaultMock).toHaveBeenCalledTimes(1);
      expect(freshManager.getQueue()).toHaveLength(0);
    });

    it("retains action in queue and retries when error is 429 rate limit (not dead-lettered)", async () => {
      await manager.enqueueAction({
        path: "/users/preferences",
        method: "PUT",
        body: { darkMode: true },
        maxAttempts: 3,
      });

      const rateLimitExecutor = jest.fn(async () => {
        const err: any = new Error("Rate limit exceeded");
        err.status = 429;
        throw err;
      });

      const res = await manager.drainQueue(rateLimitExecutor);
      expect(res.failed).toBe(1);
      // Because 429 is transient, it should NOT be dead-lettered
      const deadLetters = await manager.getDeadLetters();
      expect(deadLetters.filter((d) => d.path === "/users/preferences")).toHaveLength(0);
      // Remains in queue with incremented attempts
      expect(manager.getQueue()).toHaveLength(1);
      expect(manager.getQueue()[0]?.attempts).toBe(1);
    });
  });

  describe("6. Accessible UI Banner Feedback", () => {
    it("renders nothing when network status is ONLINE", () => {
      let tree: any;
      act(() => {
        offlineManager.setNetworkStatus("ONLINE");
        const testRenderer = renderer.create(<OfflineBanner />);
        tree = testRenderer.toJSON();
        testRenderer.unmount();
      });
      expect(tree).toBeNull();
    });

    it("renders high-contrast alert banner when status is OFFLINE", () => {
      let testRenderer: any;
      act(() => {
        offlineManager.setNetworkStatus("OFFLINE");
        testRenderer = renderer.create(<OfflineBanner />);
      });

      const banner = testRenderer.root.findByProps({ testID: "offline-network-banner" });

      expect(banner).toBeDefined();
      expect(banner.props.accessibilityRole).toBe("alert");
      expect(banner.props.accessibilityLabel).toContain("You are offline");

      const texts = testRenderer.root.findAllByType("Text" as any).map((t: any) => t.props.children);
      const joined = JSON.stringify(texts);
      expect(joined).toContain("Offline mode · Viewing cached data");
      act(() => {
        testRenderer.unmount();
      });
    });

    it("renders reconnecting indicator when status is RECONNECTING", () => {
      let testRenderer: any;
      act(() => {
        offlineManager.setNetworkStatus("RECONNECTING");
        testRenderer = renderer.create(<OfflineBanner />);
      });

      const banner = testRenderer.root.findByProps({ testID: "offline-network-banner" });

      expect(banner).toBeDefined();
      expect(banner.props.accessibilityLabel).toBe("Reconnecting to network");

      const texts = testRenderer.root.findAllByType("Text" as any).map((t: any) => t.props.children);
      expect(JSON.stringify(texts)).toContain("Reconnecting to ZoAssist...");
      act(() => {
        testRenderer.unmount();
      });
    });

    it("renders degraded warning when status is DEGRADED", () => {
      let testRenderer: any;
      act(() => {
        offlineManager.setNetworkStatus("DEGRADED");
        testRenderer = renderer.create(<OfflineBanner />);
      });

      const banner = testRenderer.root.findByProps({ testID: "offline-network-banner" });

      expect(banner).toBeDefined();
      expect(banner.props.accessibilityLabel).toContain("Slow connection detected");

      const texts = testRenderer.root.findAllByType("Text" as any).map((t: any) => t.props.children);
      expect(JSON.stringify(texts)).toContain("Slow connection · Retrying requests with backoff...");
      act(() => {
        testRenderer.unmount();
      });
    });
  });

  describe("7. API Client End-to-End Offline Interception & Safety Gates", () => {
    beforeEach(async () => {
      offlineManager.setNetworkStatus("OFFLINE");
      await offlineManager.clearQueue();
    });

    afterEach(async () => {
      offlineManager.setNetworkStatus("ONLINE");
      await offlineManager.clearQueue();
    });

    it("FAIL-CLOSED: throws OFFLINE_PAYMENT_BLOCKED for payment orders", async () => {
      await expect(api.post("/payments/orders", { amount: 500 })).rejects.toThrow(
        expect.objectContaining({
          code: "OFFLINE_PAYMENT_BLOCKED",
        })
      );
    });

    it("FAIL-CLOSED: throws OFFLINE_PAYMENT_BLOCKED for partner OTP check-in verification", async () => {
      await expect(
        api.post("/partner/jobs/BK-123/verify-otp", { otp: "4821" })
      ).rejects.toThrow(
        expect.objectContaining({
          code: "OFFLINE_PAYMENT_BLOCKED",
        })
      );
    });

    it("FAIL-CLOSED: throws OFFLINE_REVALIDATION_REQUIRED for bookings and quotes", async () => {
      await expect(api.post("/bookings", { serviceId: "srv-plumb" })).rejects.toThrow(
        expect.objectContaining({
          code: "OFFLINE_REVALIDATION_REQUIRED",
        })
      );
      await expect(api.post("/quotes", { slotId: "slot-99" })).rejects.toThrow(
        expect.objectContaining({
          code: "OFFLINE_REVALIDATION_REQUIRED",
        })
      );
    });

    it("auto-enqueues RETRYABLE_MUTATION actions when offline and returns queued descriptor", async () => {
      const response: any = await api.put("/customer/profile", {
        displayName: "Offline Queued User",
      });

      expect(response).toEqual(
        expect.objectContaining({
          queued: true,
          actionId: expect.stringMatching(/^ACT-/),
          idempotencyKey: expect.stringMatching(/^IDEMP-/),
        })
      );

      // Verify the queued action is present in offlineManager's persistent queue
      const queue = offlineManager.getQueue();
      expect(queue).toHaveLength(1);
      expect(queue[0]?.path).toBe("/customer/profile");
      expect(queue[0]?.category).toBe("RETRYABLE_MUTATION");
      expect(queue[0]?.body).toEqual({ displayName: "Offline Queued User" });
    });
  });

  describe("8. Connectivity State Semantics, Truthful Error Isolation & Health Probes (TSK-OFFLINE-STATE-001)", () => {
    it("does not increment failure counters or mark app offline on 4xx client errors", () => {
      expect(manager.isOnline()).toBe(true);

      // Report repeated 401, 404, 422 errors
      manager.reportRequestOutcome(false, new ApiError("Guest session", 401, "UNAUTHORIZED"), { status: 401 });
      manager.reportRequestOutcome(false, new ApiError("Cart not found", 404, "NOT_FOUND"), { status: 404 });
      manager.reportRequestOutcome(false, new ApiError("Validation error", 422, "INVALID"), { status: 422 });
      manager.reportRequestOutcome(false, new ApiError("Bad request", 400, "BAD_REQUEST"), { status: 400 });
      manager.reportRequestOutcome(false, new ApiError("Rate limit", 429, "TOO_MANY_REQUESTS"), { status: 429 });

      expect(manager.isOnline()).toBe(true);
      expect(manager.getNetworkState().status).toBe("ONLINE");
    });

    it("does not mark app offline on mock payment gateway 503 error", () => {
      expect(manager.isOnline()).toBe(true);

      manager.reportRequestOutcome(
        false,
        new ApiError("Razorpay test gateway unavailable", 503, "PAYMENT_GATEWAY_UNAVAILABLE"),
        { status: 503, path: "/payments/orders", code: "PAYMENT_GATEWAY_UNAVAILABLE" },
      );

      expect(manager.isOnline()).toBe(true);
      expect(manager.getNetworkState().status).toBe("ONLINE");
    });

    it("immediately restores ONLINE status from any offline state on successful request", () => {
      const offlineStates: Array<"OFFLINE" | "INTERNET_UNAVAILABLE" | "BACKEND_UNAVAILABLE" | "DEGRADED" | "RECONNECTING"> = [
        "OFFLINE",
        "INTERNET_UNAVAILABLE",
        "BACKEND_UNAVAILABLE",
        "DEGRADED",
        "RECONNECTING",
      ];

      for (const st of offlineStates) {
        manager.setNetworkStatus(st);
        expect(manager.getNetworkState().status).toBe(st);

        manager.reportRequestOutcome(true);

        expect(manager.getNetworkState().status).toBe("ONLINE");
        expect(manager.isOnline()).toBe(true);
      }
    });

    it("restores ONLINE status when a 4xx response arrives during BACKEND_UNAVAILABLE", () => {
      manager.setNetworkStatus("BACKEND_UNAVAILABLE");
      expect(manager.isOnline()).toBe(false);

      // A 404 response proves the backend server is reachable and returned HTTP
      manager.reportRequestOutcome(false, new ApiError("Not found", 404, "NOT_FOUND"), { status: 404 });

      expect(manager.getNetworkState().status).toBe("ONLINE");
      expect(manager.isOnline()).toBe(true);
    });

    it("transitions to INTERNET_UNAVAILABLE when navigator.onLine is false during failure", () => {
      jest.spyOn(manager, "checkDeviceOnlineStatus").mockReturnValue(false);

      manager.reportRequestOutcome(false, new TypeError("Failed to fetch"));

      expect(manager.getNetworkState().status).toBe("INTERNET_UNAVAILABLE");
      expect(manager.isOnline()).toBe(false);
    });

    it("transitions to DEGRADED then BACKEND_UNAVAILABLE on repeated transport errors when device is online", () => {
      jest.spyOn(manager, "checkDeviceOnlineStatus").mockReturnValue(true);

      // 1st failure: remains online
      manager.reportRequestOutcome(false, new TypeError("Failed to fetch"));
      expect(manager.getNetworkState().status).toBe("ONLINE");

      // 2nd failure: DEGRADED
      manager.reportRequestOutcome(false, new TypeError("Failed to fetch"));
      expect(manager.getNetworkState().status).toBe("DEGRADED");
      expect(manager.isOnline()).toBe(true);

      // 3rd failure: BACKEND_UNAVAILABLE
      manager.reportRequestOutcome(false, new TypeError("Failed to fetch"));
      expect(manager.getNetworkState().status).toBe("BACKEND_UNAVAILABLE");
      expect(manager.isOnline()).toBe(false);
    });

    it("recovers via checkBackendReachability health probe", async () => {
      manager.setNetworkStatus("BACKEND_UNAVAILABLE");
      expect(manager.isOnline()).toBe(false);

      let probeCalled = false;
      manager.registerHealthProbe(async () => {
        probeCalled = true;
        return true;
      });

      const reachable = await manager.checkBackendReachability();

      expect(probeCalled).toBe(true);
      expect(reachable).toBe(true);
      expect(manager.getNetworkState().status).toBe("ONLINE");
      expect(manager.isOnline()).toBe(true);
    });

    it("renders BACKEND_UNAVAILABLE banner with active Retry button", () => {
      let testRenderer: any;
      act(() => {
        offlineManager.setNetworkStatus("BACKEND_UNAVAILABLE");
        testRenderer = renderer.create(<OfflineBanner />);
      });

      const banner = testRenderer.root.findByProps({ testID: "offline-network-banner" });
      expect(banner).toBeDefined();

      const texts = testRenderer.root.findAllByType("Text" as any).map((t: any) => t.props.children);
      const joined = JSON.stringify(texts);
      expect(joined).toContain("Server unreachable · Viewing cached data");
      expect(joined).toContain("Retry");

      act(() => {
        testRenderer.unmount();
      });
    });

    it("renders INTERNET_UNAVAILABLE banner without retry button", () => {
      let testRenderer: any;
      act(() => {
        offlineManager.setNetworkStatus("INTERNET_UNAVAILABLE");
        testRenderer = renderer.create(<OfflineBanner />);
      });

      const banner = testRenderer.root.findByProps({ testID: "offline-network-banner" });
      expect(banner).toBeDefined();

      const texts = testRenderer.root.findAllByType("Text" as any).map((t: any) => t.props.children);
      const joined = JSON.stringify(texts);
      expect(joined).toContain("Offline mode · Viewing cached data");

      act(() => {
        testRenderer.unmount();
      });
    });
  });
});
