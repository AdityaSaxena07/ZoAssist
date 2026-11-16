import { useEffect, useState } from "react";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import * as SplashScreen from "expo-splash-screen";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { Ionicons } from "@expo/vector-icons";
import { Platform, View } from "react-native";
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

import { ZAErrorBoundary, ZoAssistSplashScreen } from "@/ui";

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
  const { setUser, clearUser, setLoading } = useAuthStore();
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
  useEffect(() => {
    if (Platform.OS === "web") {
      const doc = typeof globalThis !== "undefined" ? (globalThis as any).document : undefined;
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
        `;
        doc.head.appendChild(style);
      }
    }
  }, []);

  useEffect(() => {
    if (!auth) {
      setLoading(false);
      return;
    }

    const unsubscribe = onIdTokenChanged(auth, async (firebaseUser) => {
      if (firebaseUser) {
        const token = await firebaseUser.getIdTokenResult();
        setUser(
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
  }, [setUser, clearUser, setLoading]);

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
          <Stack screenOptions={{ headerShown: false }}>
            <Stack.Screen name="index" />
            <Stack.Screen name="(tabs)" />
            <Stack.Screen name="(auth)" />
            <Stack.Screen name="coming-soon" />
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
