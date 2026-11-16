import React from "react";
import { View } from "react-native";
import { useRouter } from "expo-router";
import { ZoAssistSplashScreen } from "@/ui";
import { useAuthStore } from "@/store";

export default function SplashScreenRoute() {
  const router = useRouter();
  const { uid } = useAuthStore();

  return (
    <View style={{ flex: 1, backgroundColor: "#083E3B" }}>
      <ZoAssistSplashScreen
        durationMs={2200}
        onFinish={() => {
          if (!uid) {
            router.replace("/(auth)/sign-in");
          } else {
            router.replace("/(tabs)/home");
          }
        }}
      />
    </View>
  );
}
