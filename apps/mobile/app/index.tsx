import { Redirect } from "expo-router";
import { useAuthStore, usePartnerStore } from "@/store";
import { isWorkerApp, workerHomePath } from "@/lib/app-role";

export default function Index() {
  const { uid } = useAuthStore();
  const partnerToken = usePartnerStore((s) => s.partnerToken);

  // The worker origin never shows the customer app.
  if (isWorkerApp()) {
    return <Redirect href={workerHomePath(Boolean(partnerToken)) as any} />;
  }

  // If user is not authenticated, navigate to sign-in
  if (!uid) {
    return <Redirect href="/(auth)/sign-in" />;
  }

  // If user is authenticated, navigate to main customer tabs
  return <Redirect href="/(tabs)/home" />;
}
