/**
 * Which ZoAssist surface this bundle is serving (TSK-PAYMENT-WORKER-UX-001, P1).
 *
 * One Expo bundle serves both the customer and the worker (specialist) app. On web the serving
 * origin decides: the worker origin (scripts/worker-web-proxy.mjs, :8082 locally) injects
 * window.__ZOASSIST_APP_ROLE__ = "worker" and the customer app's URL. Native builds can set
 * EXPO_PUBLIC_APP_ROLE=worker. Nothing here hard-codes a port.
 */
import { Platform } from "react-native";

export type AppRole = "customer" | "worker";

function webGlobals(): { role?: unknown; customerUrl?: unknown } {
  if (Platform.OS !== "web") return {};
  const w = (globalThis as any).window;
  if (!w) return {};
  return { role: w.__ZOASSIST_APP_ROLE__, customerUrl: w.__ZOASSIST_CUSTOMER_WEB_URL__ };
}

export function getAppRole(): AppRole {
  if (webGlobals().role === "worker") return "worker";
  // Dot notation is required: Expo inlines EXPO_PUBLIC_* only in this form at build time.
  return process.env.EXPO_PUBLIC_APP_ROLE === "worker" ? "worker" : "customer";
}

export function isWorkerApp(): boolean {
  return getAppRole() === "worker";
}

/** Absolute URL of the customer web app when it lives on another origin, else null. */
export function getCustomerWebUrl(): string | null {
  const injected = webGlobals().customerUrl;
  if (typeof injected === "string" && /^https?:\/\//.test(injected)) return injected.replace(/\/$/, "");
  const env = process.env.EXPO_PUBLIC_CUSTOMER_WEB_URL;
  return typeof env === "string" && /^https?:\/\//.test(env) ? env.replace(/\/$/, "") : null;
}

/** Routes that belong to the worker surface. Everything else is customer-only. */
export function isWorkerPath(pathname: string | null | undefined): boolean {
  return typeof pathname === "string" && (pathname === "/partner" || pathname.startsWith("/partner/"));
}

/** Where the worker app should land: dashboard with a session, login without. */
export function workerHomePath(hasPartnerSession: boolean): "/partner/dashboard" | "/partner/login" {
  return hasPartnerSession ? "/partner/dashboard" : "/partner/login";
}

/**
 * Leave the worker app for the customer marketplace. On the worker origin this is a real
 * cross-origin navigation; elsewhere (native, single-origin dev) it is in-app routing.
 */
export function openCustomerApp(router: { replace: (href: any) => void }): void {
  const url = getCustomerWebUrl();
  if (Platform.OS === "web" && isWorkerApp() && url) {
    (globalThis as any).window?.location?.assign(`${url}/`);
    return;
  }
  router.replace("/(tabs)/home");
}
