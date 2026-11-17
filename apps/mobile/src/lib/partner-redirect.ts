import { useEffect } from "react";
import * as ExpoRouter from "expo-router";

// Test suites often mock expo-router with only useRouter; treat navigation as ready
// there. The choice is fixed per module load, so the hook order never changes.
const useNavigationReady: () => boolean =
  typeof ExpoRouter.useRootNavigationState === "function"
    ? () => Boolean(ExpoRouter.useRootNavigationState()?.key)
    : () => true;

/**
 * Redirects to `href` while `shouldRedirect` is true, but only once the root
 * navigator is mounted. Calling router.replace from a screen's first effect on a
 * cold start (app relaunch or web refresh on that route) throws "Attempted to
 * navigate before mounting the Root Layout component" and lands in the error
 * boundary.
 */
export function useRedirectWhen(shouldRedirect: boolean, href: string): void {
  const router = ExpoRouter.useRouter();
  const navigationReady = useNavigationReady();

  useEffect(() => {
    if (shouldRedirect && navigationReady) {
      router.replace(href as any);
    }
  }, [shouldRedirect, navigationReady, href, router]);
}
