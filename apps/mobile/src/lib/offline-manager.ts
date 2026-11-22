/**
 * ZoAssist Customer App Offline Action Queue & Network Handover Resilience Engine
 * Task: TSK-MOB-OFFLINE-001 & TSK-OFFLINE-STATE-001
 *
 * Implements:
 * 1. Network connectivity state machine (ONLINE, OFFLINE, INTERNET_UNAVAILABLE, BACKEND_UNAVAILABLE, DEGRADED, RECONNECTING).
 * 2. Distinguishes client 4xx / payment gateway 503 errors from genuine transport / network outages.
 * 3. Operation classification (SAFE_READ, RETRYABLE_MUTATION, REQUIRES_REVALIDATION, CRITICAL_NON_RETRYABLE).
 * 4. Exponential backoff retry engine with randomized jitter (0.8x - 1.2x).
 * 5. Fail-closed financial safety: payments, refunds, and dual-OTP check-ins are NEVER queued offline.
 * 6. Persistent FIFO action queue via AsyncStorage with auto-rehydration on app restart.
 * 7. In-flight request deduplication to prevent double-tap mutations during network latency.
 * 8. Decoupled health probe for fast backend reachability checks (/v1/health).
 * 9. Immediate restoration of ONLINE status upon any successful server response.
 */

import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";

export type NetworkStatus =
  | "ONLINE"
  | "OFFLINE"
  | "INTERNET_UNAVAILABLE"
  | "BACKEND_UNAVAILABLE"
  | "DEGRADED"
  | "RECONNECTING";

export type OperationSafetyCategory =
  | "SAFE_READ"                 // Idempotent GET reads (can serve cached stale data)
  | "RETRYABLE_MUTATION"         // Idempotent background mutations (safe to queue offline)
  | "REQUIRES_REVALIDATION"      // State-dependent mutations (slots, quotes - must revalidate)
  | "CRITICAL_NON_RETRYABLE";    // Financial & Handover (payments, dual-OTP, refunds - NEVER queue)

export interface QueuedAction {
  id: string;
  path: string;
  method: string;
  body?: any;
  headers?: Record<string, string> | undefined;
  category: OperationSafetyCategory;
  idempotencyKey: string;
  createdAt: number;
  attempts: number;
  maxAttempts: number;
  lastError?: string | undefined;
}

export interface NetworkState {
  status: NetworkStatus;
  isOnline: boolean;
  isBackendReachable: boolean;
  lastChangedAt: number;
  pendingQueueCount: number;
}

export interface RetryOptions {
  maxRetries?: number;      // default: 3
  baseDelayMs?: number;     // default: 400ms
  maxDelayMs?: number;      // default: 4000ms
  jitterRatio?: number;     // default: 0.2 (+/- 20%)
}

export const QUEUE_STORAGE_KEY = "zoassist_offline_action_queue";
export const DEAD_LETTER_KEY = "zoassist_offline_dead_letter";

export class OfflineManager {
  private status: NetworkStatus = "ONLINE";
  private lastChangedAt: number = Date.now();
  private listeners: Set<(state: NetworkState) => void> = new Set();
  private queue: QueuedAction[] = [];
  private inFlightRequests: Map<string, Promise<any>> = new Map();
  private isDraining: boolean = false;
  private authExpirationCallback: (() => void) | null = null;
  private defaultExecutor: ((action: QueuedAction) => Promise<any>) | null = null;
  private consecutiveFailures: number = 0;
  private consecutiveBackendErrors: number = 0;
  private isBackendHealthy: boolean = true;
  private healthProbe: (() => Promise<boolean>) | null = null;
  private isProbing: boolean = false;
  private initPromise: Promise<any> | null = null;

  constructor() {
    this.initPlatformListeners();
    this.initPromise = this.rehydrateQueue();
  }

  // ─── Platform Network State Listeners ─────────────────────────────────────────

  private initPlatformListeners(): void {
    const win = typeof globalThis !== "undefined" ? (globalThis as any).window : undefined;
    const nav = typeof globalThis !== "undefined" ? (globalThis as any).navigator : undefined;
    if (Platform.OS === "web" && win) {
      try {
        if (nav && typeof nav.onLine === "boolean") {
          this.status = nav.onLine ? "ONLINE" : "OFFLINE";
        }
        win.addEventListener?.("online", () => this.handleNetworkEvent("ONLINE"));
        win.addEventListener?.("offline", () => this.handleNetworkEvent("OFFLINE"));
      } catch {
        // Safe fallback in non-browser or test runner environments
      }
    }
  }

  public checkDeviceOnlineStatus(): boolean {
    const nav = typeof globalThis !== "undefined" ? (globalThis as any).navigator : undefined;
    if (nav && typeof nav.onLine === "boolean") {
      return nav.onLine;
    }
    return true;
  }

  public setNetworkStatus(newStatus: NetworkStatus): void {
    const prevStatus = this.status;
    if (prevStatus === newStatus) return;

    this.status = newStatus;
    this.lastChangedAt = Date.now();
    this.notifyListeners();

    // Trigger auto-drain on reconnection to online
    if (newStatus === "ONLINE" && prevStatus !== "ONLINE") {
      void this.drainQueue();
    }
  }

  public handleNetworkEvent(event: "ONLINE" | "OFFLINE"): void {
    if (event === "ONLINE") {
      // Transition through RECONNECTING briefly to allow handshakes
      this.status = "RECONNECTING";
      this.lastChangedAt = Date.now();
      this.notifyListeners();

      if (this.healthProbe) {
        void this.checkBackendReachability();
      } else {
        setTimeout(() => {
          this.setNetworkStatus("ONLINE");
        }, 500);
      }
    } else {
      this.setNetworkStatus("OFFLINE");
    }
  }

  public getNetworkState(): NetworkState {
    return {
      status: this.status,
      isOnline: this.isOnline(),
      isBackendReachable: this.isBackendReachable(),
      lastChangedAt: this.lastChangedAt,
      pendingQueueCount: this.queue.length,
    };
  }

  public isOnline(): boolean {
    return this.status === "ONLINE" || this.status === "DEGRADED";
  }

  public isBackendReachable(): boolean {
    return this.status === "ONLINE" || this.status === "DEGRADED";
  }

  public registerHealthProbe(probe: () => Promise<boolean>): void {
    this.healthProbe = probe;
  }

  public async checkBackendReachability(): Promise<boolean> {
    if (this.isProbing) return this.isBackendHealthy;
    this.isProbing = true;
    try {
      if (this.healthProbe) {
        const healthy = await this.healthProbe();
        this.isBackendHealthy = healthy;
        if (healthy) {
          this.consecutiveFailures = 0;
          this.consecutiveBackendErrors = 0;
          this.setNetworkStatus("ONLINE");
          return true;
        } else {
          const isDeviceOnline = this.checkDeviceOnlineStatus();
          if (!isDeviceOnline) {
            this.setNetworkStatus("INTERNET_UNAVAILABLE");
          } else {
            this.setNetworkStatus("BACKEND_UNAVAILABLE");
          }
          return false;
        }
      }
      return this.isBackendHealthy;
    } catch {
      this.isBackendHealthy = false;
      const isDeviceOnline = this.checkDeviceOnlineStatus();
      if (!isDeviceOnline) {
        this.setNetworkStatus("INTERNET_UNAVAILABLE");
      } else {
        this.setNetworkStatus("BACKEND_UNAVAILABLE");
      }
      return false;
    } finally {
      this.isProbing = false;
    }
  }

  public reportRequestOutcome(
    success: boolean,
    error?: any,
    context?: { status?: number; path?: string; code?: string },
  ): void {
    if (success) {
      this.consecutiveFailures = 0;
      this.consecutiveBackendErrors = 0;
      this.isBackendHealthy = true;
      if (this.status !== "ONLINE") {
        this.setNetworkStatus("ONLINE");
      }
      return;
    }

    const httpStatus = context?.status ?? error?.status;
    const errorCode = context?.code ?? error?.code;
    const path = context?.path ?? "";
    const errorMessage = String(error?.message || "").toLowerCase();

    // 1. Client HTTP responses (4xx) prove that the backend server is reachable and responsive.
    // They must NEVER increment connectivity failure counters or trigger offline mode.
    if (typeof httpStatus === "number" && httpStatus >= 400 && httpStatus < 500) {
      this.consecutiveFailures = 0;
      this.consecutiveBackendErrors = 0;
      this.isBackendHealthy = true;
      // If we were previously marked as BACKEND_UNAVAILABLE or RECONNECTING, receiving a 4xx confirms connectivity restoration!
      if (this.status === "BACKEND_UNAVAILABLE" || this.status === "RECONNECTING") {
        this.setNetworkStatus("ONLINE");
      }
      return;
    }

    // 2. Gateway / mock payment provider configuration 503 errors
    // E.g. unconfigured Razorpay keys in local development / test mode
    if (
      httpStatus === 503 &&
      (errorCode === "PAYMENT_GATEWAY_UNAVAILABLE" ||
        errorMessage.includes("razorpay") ||
        errorMessage.includes("mock") ||
        path.includes("/payments"))
    ) {
      // Payment gateway configuration failure is an application-level status, not transport loss
      return;
    }

    // 3. Genuine transport drops, timeouts, DNS/socket failures, and 5xx backend server errors
    const isDeviceOnline = this.checkDeviceOnlineStatus();
    if (!isDeviceOnline) {
      this.consecutiveFailures += 1;
      this.setNetworkStatus("INTERNET_UNAVAILABLE");
      return;
    }

    this.consecutiveFailures += 1;
    this.consecutiveBackendErrors += 1;

    if (this.consecutiveBackendErrors >= 3 || this.consecutiveFailures >= 5) {
      this.isBackendHealthy = false;
      this.setNetworkStatus("BACKEND_UNAVAILABLE");
    } else if (this.consecutiveFailures >= 2 && this.status === "ONLINE") {
      this.setNetworkStatus("DEGRADED");
    }
  }

  public subscribe(listener: (state: NetworkState) => void): () => void {
    this.listeners.add(listener);
    listener(this.getNetworkState());
    return () => this.listeners.delete(listener);
  }

  private notifyListeners(): void {
    const state = this.getNetworkState();
    this.listeners.forEach((listener) => {
      try {
        listener(state);
      } catch {
        // Listener error suppression
      }
    });
  }

  public registerAuthExpirationCallback(cb: () => void): void {
    this.authExpirationCallback = cb;
  }

  public registerDefaultExecutor(executor: (action: QueuedAction) => Promise<any>): void {
    this.defaultExecutor = executor;
  }

  // ─── Operation Safety Classifier ──────────────────────────────────────────────

  /**
   * Classifies network operations by safety and retryability.
   * Ensures non-retryable financial operations are never queued.
   */
  public classifyOperation(path: string, method?: string): OperationSafetyCategory {
    const upperMethod = (method ?? "GET").toUpperCase();

    // Safe reads
    if (upperMethod === "GET" || upperMethod === "HEAD") {
      return "SAFE_READ";
    }

    const normalizedPath = path.toLowerCase();

    // 1. Critical Non-Retryable (Financial transactions, OTP check-in, refunds, pack purchases)
    // MUST NEVER BE QUEUED OFFLINE.
    if (
      normalizedPath.includes("/payments") ||
      normalizedPath.includes("/refund") ||
      normalizedPath.includes("/verify-otp") ||
      normalizedPath.includes("/otp/verify") ||
      normalizedPath.includes("/checkout/confirm") ||
      normalizedPath.includes("/bookings/confirm") ||
      normalizedPath.includes("/subscriptions/packs/purchase") ||
      normalizedPath.includes("/subscriptions/purchase")
    ) {
      return "CRITICAL_NON_RETRYABLE";
    }

    // 2. Mutations requiring fresh server validation (New bookings, quotes, slots, coupon redemption)
    // Stale quotes or slots cannot be replayed without fresh pricing/inventory checks.
    if (
      normalizedPath.includes("/quotes") ||
      normalizedPath.includes("/availability") ||
      normalizedPath.includes("/slots") ||
      normalizedPath.includes("/reschedule") ||
      normalizedPath.includes("/coupons/apply") ||
      normalizedPath.includes("/promotions/coupons/validate") ||
      (upperMethod === "POST" && (normalizedPath === "/bookings" || normalizedPath === "/v1/bookings" || normalizedPath.endsWith("/bookings")))
    ) {
      return "REQUIRES_REVALIDATION";
    }

    // 3. Retryable Idempotent Mutations (Profile preferences, saved addresses, draft cart, support tickets)
    if (
      normalizedPath.includes("/customer/profile") ||
      normalizedPath.includes("/users/profile") ||
      normalizedPath.includes("/users/addresses") ||
      normalizedPath.includes("/support/tickets") ||
      normalizedPath.includes("/cart/draft") ||
      normalizedPath.includes("/preferences")
    ) {
      return "RETRYABLE_MUTATION";
    }

    // Default for mutating POST/PUT/PATCH/DELETE
    return "RETRYABLE_MUTATION";
  }

  // ─── Exponential Backoff with Jitter Calculation ──────────────────────────────

  /**
   * Calculates exponential backoff delay with randomized jitter:
   * t = min(maxDelay, baseDelay * 2^attempt) * (1 +/- jitter)
   */
  public calculateBackoffDelay(
    attempt: number,
    options: RetryOptions = {},
  ): number {
    const {
      baseDelayMs = 400,
      maxDelayMs = 4000,
      jitterRatio = 0.2,
    } = options;

    const exponential = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt));
    const jitter = 1 + (Math.random() * 2 - 1) * jitterRatio; // [1 - ratio, 1 + ratio]
    return Math.round(exponential * jitter);
  }

  /**
   * Determines if an error is transient and safe to retry.
   * Client errors (400, 401, 403, 404, 409, 422) are terminal and NOT retryable.
   */
  public isTransientError(error: any): boolean {
    if (!error) return false;

    // Network timeout / connection drop
    if (error.name === "AbortError" || error.code === "TIMEOUT" || error.status === 408) {
      return true;
    }

    // TypeError from fetch (Network request failed, DNS failure, connection refused)
    if (error instanceof TypeError && error.message.toLowerCase().includes("network")) {
      return true;
    }

    // Rate-limit throttling (429) is transient and eligible for backoff retry
    if (error.status === 429) {
      return true;
    }

    // Server 5xx errors (500, 502, 503, 504)
    if (typeof error.status === "number" && error.status >= 500 && error.status <= 599) {
      return true;
    }

    return false;
  }

  // ─── In-Flight Deduplication & Double-Tap Prevention ───────────────────────────

  public getInFlightLock<T>(
    key: string,
    factory: () => Promise<T>,
  ): Promise<T> {
    const existing = this.inFlightRequests.get(key);
    if (existing) {
      return existing as Promise<T>;
    }

    const promise = factory().finally(() => {
      this.inFlightRequests.delete(key);
    });

    this.inFlightRequests.set(key, promise);
    return promise;
  }

  // ─── Persistent FIFO Action Queue ─────────────────────────────────────────────

  public async rehydrateQueue(): Promise<QueuedAction[]> {
    try {
      const raw = await AsyncStorage.getItem(QUEUE_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          this.queue = parsed;
          this.notifyListeners();
          return this.queue;
        }
      }
    } catch {
      // Rehydration failure fallback
    }
    return this.queue;
  }

  public async persistQueue(): Promise<void> {
    try {
      await AsyncStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(this.queue));
      this.notifyListeners();
    } catch {
      // Persistence error suppression
    }
  }

  public async enqueueAction(action: {
    path: string;
    method: string;
    body?: any;
    headers?: Record<string, string>;
    category?: OperationSafetyCategory;
    maxAttempts?: number;
  }): Promise<QueuedAction> {
    if (this.initPromise) {
      await this.initPromise;
    }
    const category = action.category ?? this.classifyOperation(action.path, action.method);

    // CRITICAL SECURITY INVARIANT: Non-retryable financial operations CANNOT be queued offline.
    if (category === "CRITICAL_NON_RETRYABLE") {
      throw new Error(
        "Payment and critical transaction actions cannot be performed offline. Please reconnect to the internet.",
      );
    }

    if (category === "REQUIRES_REVALIDATION") {
      throw new Error(
        "This action requires real-time server inventory and pricing validation. Please reconnect to continue.",
      );
    }

    const idempotencyKey = `IDEMP-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
    const queued: QueuedAction = {
      id: `ACT-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      path: action.path,
      method: action.method.toUpperCase(),
      body: action.body,
      headers: action.headers,
      category,
      idempotencyKey,
      createdAt: Date.now(),
      attempts: 0,
      maxAttempts: action.maxAttempts ?? 3,
    };

    this.queue.push(queued);
    await this.persistQueue();
    return queued;
  }

  public getQueue(): QueuedAction[] {
    return [...this.queue];
  }

  public async removeQueuedAction(id: string): Promise<void> {
    this.queue = this.queue.filter((a) => a.id !== id);
    await this.persistQueue();
  }

  public async clearQueue(): Promise<void> {
    this.queue = [];
    await this.persistQueue();
  }

  /**
   * Drains persistent action queue sequentially (FIFO) on network restoration.
   */
  public async drainQueue(
    executor?: (action: QueuedAction) => Promise<any>,
  ): Promise<{ processed: number; succeeded: number; failed: number }> {
    if (this.initPromise) {
      await this.initPromise;
    }
    const activeExecutor = executor ?? this.defaultExecutor;
    if (this.isDraining || this.queue.length === 0 || !this.isOnline() || !activeExecutor) {
      return { processed: 0, succeeded: 0, failed: 0 };
    }

    this.isDraining = true;
    let processed = 0;
    let succeeded = 0;
    let failed = 0;

    try {
      const snapshot = [...this.queue];

      for (const action of snapshot) {
        if (!this.isOnline()) break; // Pause drain if connection dropped mid-queue

        action.attempts += 1;
        processed += 1;

        try {
          await activeExecutor(action);
          // Remove succeeded action from queue
          this.queue = this.queue.filter((a) => a.id !== action.id);
          await this.persistQueue();
          succeeded += 1;
        } catch (err: any) {
          failed += 1;
          action.lastError = err?.message || "Execution error";

          // If terminal 4xx client error (excluding 429 rate limits), or max attempts exhausted:
          const is429 = err?.status === 429;
          const isTerminal =
            (!is429 && err?.status && err.status >= 400 && err.status < 500) ||
            action.attempts >= action.maxAttempts;

          if (isTerminal) {
            await this.isolateDeadLetter(action, err?.message);
            this.queue = this.queue.filter((a) => a.id !== action.id);
            await this.persistQueue();

            if (err?.status === 401 && this.authExpirationCallback) {
              this.authExpirationCallback();
            }
          } else {
            await this.persistQueue();
          }
        }
      }
    } finally {
      this.isDraining = false;
      this.notifyListeners();
    }

    return { processed, succeeded, failed };
  }

  private async isolateDeadLetter(action: QueuedAction, reason?: string): Promise<void> {
    try {
      const raw = await AsyncStorage.getItem(DEAD_LETTER_KEY);
      const deadLetters = raw ? JSON.parse(raw) : [];
      deadLetters.push({
        ...action,
        isolatedAt: Date.now(),
        reason: reason || "Exceeded max retries or rejected by server",
      });
      await AsyncStorage.setItem(DEAD_LETTER_KEY, JSON.stringify(deadLetters));
    } catch {
      // Suppression
    }
  }

  public async getDeadLetters(): Promise<any[]> {
    try {
      const raw = await AsyncStorage.getItem(DEAD_LETTER_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  }

  public async clearDeadLetters(): Promise<void> {
    try {
      await AsyncStorage.removeItem(DEAD_LETTER_KEY);
    } catch {
      // Suppression
    }
  }
}

export const offlineManager = new OfflineManager();
