import { useEffect, useState } from "react";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import * as SplashScreen from "expo-splash-screen";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { Ionicons } from "@expo/vector-icons";
import { Alert, Platform, View } from "react-native";

// Web Polyfill: react-native-web exports a no-op static alert() {}.
// Polyfill Alert.alert for Web so confirmation and action dialogs function cleanly in browsers.
if (Platform.OS === "web") {
  Alert.alert = (title, message, buttons) => {
    const text = [title, message].filter(Boolean).join("\n\n");
    const win = typeof globalThis !== "undefined" ? (globalThis as any).window : undefined;
    if (!win) return;
    if (!buttons || buttons.length <= 1) {
      win.alert(text);
      buttons?.[0]?.onPress?.();
      return;
    }
    const cancelBtn = buttons.find((b) => b.style === "cancel");
    const primaryBtn = buttons.find((b) => b.style !== "cancel") || buttons[0];
    const confirmed = win.confirm(text);
    if (confirmed) {
      primaryBtn?.onPress?.();
    } else {
      cancelBtn?.onPress?.();
    }
  };
}
import { onIdTokenChanged } from "firebase/auth";
import { auth } from "@/lib/firebase";
import { useAuthStore } from "@/store";
import {
  useFonts,
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
  Inter_800ExtraBold,
} from "@expo-google-fonts/inter";

import { ZAErrorBoundary, ZoAssistSplashScreen, OfflineBanner } from "@/ui";
import { WorkerOriginGuard } from "@/ui/WorkerOriginGuard";

// Prevent auto-hiding splash until fonts + auth are ready
SplashScreen.preventAutoHideAsync().catch(() => {});

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      staleTime: 60_000, // 60 seconds caching
      gcTime: 5 * 60_000,
      refetchOnWindowFocus: false, // Prevent redundant background fetches on web window focus
    },
  },
});

export default function RootLayout() {
  const { adoptFirebaseIdToken, clearUser, setLoading } = useAuthStore();
  const [fontTimeout, setFontTimeout] = useState(Platform.OS === "web");
  const [splashDone, setSplashDone] = useState(Platform.OS === "web");

  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
    Inter_800ExtraBold,
    ...Ionicons.font,
  });

  // Safety fallback: if fonts take longer than 1.5s, unblock startup to prevent white screen
  useEffect(() => {
    const timer = setTimeout(() => {
      setFontTimeout(true);
    }, 1500);
    return () => clearTimeout(timer);
  }, []);

  // Safety fallback: ensure splash screen always finishes promptly (fast on web)
  useEffect(() => {
    const timer = setTimeout(() => {
      setSplashDone(true);
    }, Platform.OS === "web" ? 500 : 3000);
    return () => clearTimeout(timer);
  }, []);

  const fontsReady = Boolean(fontsLoaded || fontError || fontTimeout);
  const isAppReady = Boolean(fontsReady && splashDone);

  // Ensure uniform typography on Web across inputs, buttons, and text without breaking icon fonts
  // and enable desktop mouse drag-to-scroll
  useEffect(() => {
    if (Platform.OS === "web") {
      const doc = typeof globalThis !== "undefined" ? (globalThis as any).document : undefined;
      const win = typeof globalThis !== "undefined" ? (globalThis as any).window : undefined;
      if (!doc) return;

      const fontId = "za-inter-web-font";
      if (!doc.getElementById(fontId)) {
        const link = doc.createElement("link");
        link.id = fontId;
        link.rel = "stylesheet";
        link.href =
          "https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800;900&display=swap";
        doc.head.appendChild(link);
      }

      const styleId = "za-global-font-override";
      if (!doc.getElementById(styleId)) {
        const style = doc.createElement("style");
        style.id = styleId;
        style.textContent = `
          body, input, textarea, select, button {
            font-family: 'Inter', -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
          }
          .grecaptcha-badge {
            visibility: hidden !important;
            opacity: 0 !important;
            pointer-events: none !important;
            display: none !important;
          }
          ::-webkit-scrollbar {
            width: 8px !important;
            height: 8px !important;
            display: block !important;
          }
          ::-webkit-scrollbar-track {
            background: #f1f5f9 !important;
          }
          ::-webkit-scrollbar-thumb {
            background: #cbd5e1 !important;
            border-radius: 4px !important;
          }
          ::-webkit-scrollbar-thumb:hover {
            background: #0D5C58 !important;
          }
          * {
            scrollbar-width: thin !important;
            scrollbar-color: #cbd5e1 #f1f5f9 !important;
          }
        `;
        doc.head.appendChild(style);
      }

      if (!win) return;

      // Desktop mouse-drag-to-scroll handler
      let isDown = false;
      let startY = 0;
      let startX = 0;
      let startScrollTop = 0;
      let startScrollLeft = 0;
      let scrollTarget: any = null;
      let dragDistance = 0;

      const findScrollableContainer = (node: any): any => {
        let current: any = node;
        while (current && current !== doc.body && current !== doc.documentElement) {
          try {
            const style = win.getComputedStyle(current);
            const overflowY = style.overflowY;
            const overflowX = style.overflowX;
            const canScrollY =
              (overflowY === "auto" || overflowY === "scroll") &&
              current.scrollHeight > current.clientHeight;
            const canScrollX =
              (overflowX === "auto" || overflowX === "scroll") &&
              current.scrollWidth > current.clientWidth;
            if (canScrollY || canScrollX) {
              return current;
            }
          } catch {
            // Ignore cross-origin / detached DOM read errors
          }
          current = current.parentElement;
        }

        const scrollingElem: any = doc.scrollingElement || doc.documentElement || doc.body;
        if (
          scrollingElem &&
          (scrollingElem.scrollHeight > scrollingElem.clientHeight ||
            scrollingElem.scrollWidth > scrollingElem.clientWidth)
        ) {
          return scrollingElem;
        }
        return null;
      };

      const onMouseDown = (e: any) => {
        if (e.button !== 0) return; // Only primary mouse button
        const target: any = e.target;
        if (!target) return;

        // Skip inputs, textareas, selects, options, contenteditables so selection/typing works normally
        const tag = target.tagName;
        if (
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          tag === "OPTION" ||
          target.isContentEditable
        ) {
          return;
        }

        const container = findScrollableContainer(target);
        if (!container) return;

        isDown = true;
        dragDistance = 0;
        startX = e.pageX;
        startY = e.pageY;
        startScrollLeft = container.scrollLeft;
        startScrollTop = container.scrollTop;
        scrollTarget = container;
      };

      const onMouseMove = (e: any) => {
        if (!isDown || !scrollTarget) return;
        const dx = e.pageX - startX;
        const dy = e.pageY - startY;
        const dist = Math.hypot(dx, dy);

        if (dist > 4) {
          dragDistance = dist;
          scrollTarget.scrollTop = startScrollTop - dy;
          scrollTarget.scrollLeft = startScrollLeft - dx;
        }
      };

      const onMouseUp = () => {
        isDown = false;
        scrollTarget = null;
      };

      const onClick = (e: any) => {
        if (dragDistance > 4) {
          e.preventDefault();
          e.stopPropagation();
          dragDistance = 0;
        }
      };

      win.addEventListener("mousedown", onMouseDown);
      win.addEventListener("mousemove", onMouseMove);
      win.addEventListener("mouseup", onMouseUp);
      win.addEventListener("click", onClick, true);

      return () => {
        win.removeEventListener("mousedown", onMouseDown);
        win.removeEventListener("mousemove", onMouseMove);
        win.removeEventListener("mouseup", onMouseUp);
        win.removeEventListener("click", onClick, true);
      };
    }
  }, []);

  useEffect(() => {
    if (!auth) {
      setLoading(false);
      return;
    }

    const unsubscribe = onIdTokenChanged(auth, async (firebaseUser) => {
      if (firebaseUser) {
        // Keeps the ZoAssist session token as the API credential once one exists;
        // the raw Firebase token is only used before a server session is issued.
        const token = await firebaseUser.getIdTokenResult();
        adoptFirebaseIdToken(
          firebaseUser.uid,
          firebaseUser.email,
          token.token,
          new Date(token.expirationTime).getTime(),
        );
      } else {
        // Do not wipe out valid persisted ZoAssist session when Firebase SDK has not rehydrated
        const currentSession = useAuthStore.getState();
        const hasValidSession = Boolean(
          currentSession.firebaseToken &&
          currentSession.tokenExpiresAt &&
          currentSession.tokenExpiresAt > Date.now()
        );
        if (!hasValidSession) {
          clearUser();
        }
      }
      setLoading(false);
    });

    return unsubscribe;
  }, [adoptFirebaseIdToken, clearUser, setLoading]);

  useEffect(() => {
    if (fontsReady) {
      SplashScreen.hideAsync().catch(() => {});
    }
  }, [fontsReady]);

  if (!isAppReady) {
    return (
      <View style={{ flex: 1, backgroundColor: "#083e3b" }}>
        <ZoAssistSplashScreen
          durationMs={Platform.OS === "web" ? 300 : 1800}
          onFinish={() => setSplashDone(true)}
        />
      </View>
    );
  }

  return (
    <ZAErrorBoundary>
      <GestureHandlerRootView style={{ flex: 1 }}>
        <QueryClientProvider client={queryClient}>
          <StatusBar style="dark" />
          <OfflineBanner />
          <WorkerOriginGuard />
          <Stack screenOptions={{ headerShown: false }}>
            <Stack.Screen name="index" />
            <Stack.Screen name="(tabs)" />
            <Stack.Screen name="(auth)" />
            <Stack.Screen name="coming-soon" />
            <Stack.Screen name="waitlist" />
            <Stack.Screen name="service-areas" />
            <Stack.Screen name="location/index" />
            <Stack.Screen name="location/map" />
            <Stack.Screen name="plans/index" />
            <Stack.Screen name="service/[serviceId]" />
            <Stack.Screen name="cart/index" />
            <Stack.Screen name="checkout/address" />
            <Stack.Screen name="checkout/schedule" />
            <Stack.Screen name="checkout/review" />
            <Stack.Screen name="checkout/confirmation" />
            <Stack.Screen name="booking/[bookingId]" />
            <Stack.Screen name="support/index" />
            <Stack.Screen name="demand-pools/[poolId]" />
            <Stack.Screen name="profile/devices" />
            <Stack.Screen name="profile/household" />
            <Stack.Screen name="partner/login" />
            <Stack.Screen name="partner/dashboard" />
            <Stack.Screen name="partner/active-job" />
            <Stack.Screen name="partner/earnings" />
          </Stack>
        </QueryClientProvider>
      </GestureHandlerRootView>
    </ZAErrorBoundary>
  );
}
