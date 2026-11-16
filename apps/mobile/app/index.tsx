import { Redirect } from "expo-router";
import { useAuthStore } from "@/store";

export default function Index() {
  const { uid } = useAuthStore();

  // If user is not authenticated, navigate to sign-in
  if (!uid) {
    return <Redirect href="/(auth)/sign-in" />;
  }

  // If user is authenticated, navigate to main customer tabs
  return <Redirect href="/(tabs)/home" />;
}
