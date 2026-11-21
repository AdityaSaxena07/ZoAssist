import { useEffect } from "react";
import { usePathname, useRootNavigationState, useRouter } from "expo-router";
import { usePartnerStore } from "@/store";
import { isWorkerApp, isWorkerPath, workerHomePath } from "@/lib/app-role";

/**
 * On the worker origin, keep navigation inside the worker app: "/", refreshes and stray links to
 * customer routes land on the worker dashboard (signed in) or worker login (signed out),
 * on the SAME origin. Renders nothing; a no-op for the customer app.
 */
export function WorkerOriginGuard() {
  const pathname = usePathname();
  const router = useRouter();
  const hasSession = usePartnerStore((s) => Boolean(s.partnerToken));
  const worker = isWorkerApp();
  // Navigating before the root navigator mounts throws; wait until it is ready.
  const navReady = Boolean(useRootNavigationState()?.key);

  useEffect(() => {
    if (!worker || !navReady || isWorkerPath(pathname)) return;
    router.replace(workerHomePath(hasSession) as any);
  }, [worker, navReady, pathname, hasSession, router]);

  return null;
}
