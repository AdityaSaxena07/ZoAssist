import { auth } from "@/lib/firebase";
import { useAuthStore } from "@/store";

/**
 * Returns a valid Firebase ID token for API calls.
 * Firebase refreshes the token automatically when it is close to expiry, so we always
 * ask the SDK first and only fall back to the in-memory store copy.
 */
export async function getFreshToken(): Promise<string> {
  const current = auth?.currentUser;
  if (current) {
    return current.getIdToken();
  }
  const stored = useAuthStore.getState().firebaseToken;
  if (stored) return stored;
  throw new Error("You need to sign in to continue.");
}
