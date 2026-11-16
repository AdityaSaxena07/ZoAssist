import { useEffect } from "react";
import { useRouter } from "expo-router";
import { View, ActivityIndicator } from "react-native";
import { BRAND, SURFACE } from "@/ui";

export default function SignUpScreen() {
  const router = useRouter();

  useEffect(() => {
    // Passwordless mobile authentication unifies sign-up and sign-in into a single seamless OTP flow
    router.replace("/(auth)/sign-in");
  }, [router]);

  return (
    <View style={{ flex: 1, backgroundColor: SURFACE, justifyContent: "center", alignItems: "center" }}>
      <ActivityIndicator color={BRAND} />
    </View>
  );
}
