jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);

import { useAuthStore } from "../store";

/**
 * Firebase refreshes its ID token about hourly and fires onIdTokenChanged. That must
 * not replace the ZoAssist session token (role-bearing, revocable from "Logged-in
 * devices") or wipe the user's phone and name.
 */
describe("Auth store: Firebase ID-token refresh vs ZoAssist session", () => {
  beforeEach(() => {
    useAuthStore.getState().clearUser();
  });

  const session = {
    token: "zoassist-session-jwt",
    expiresAt: Date.now() + 30 * 24 * 3600 * 1000,
    sessionId: "SES-abc",
    deviceId: "DEV-1",
    user: {
      uid: "USR-1",
      phone: "+919876543210",
      email: null,
      displayName: "Asha",
      role: "CUSTOMER",
      isPhoneVerified: true,
    },
  } as any;

  it("keeps the ZoAssist session token and profile fields when Firebase refreshes", () => {
    useAuthStore.getState().setAuthSession(session);
    useAuthStore.getState().adoptFirebaseIdToken("firebase-uid", null, "firebase-id-token", Date.now() + 3600 * 1000);

    const state = useAuthStore.getState();
    expect(state.firebaseToken).toBe("zoassist-session-jwt");
    expect(state.sessionId).toBe("SES-abc");
    expect(state.phone).toBe("+919876543210");
    expect(state.displayName).toBe("Asha");
    expect(state.isLoading).toBe(false);
  });

  it("uses the Firebase token when no ZoAssist session exists yet", () => {
    useAuthStore.getState().adoptFirebaseIdToken("firebase-uid", "a@b.c", "firebase-id-token", 123);

    const state = useAuthStore.getState();
    expect(state.firebaseToken).toBe("firebase-id-token");
    expect(state.uid).toBe("firebase-uid");
    expect(state.tokenExpiresAt).toBe(123);
  });

  it("a session issued after the Firebase event replaces the Firebase token", () => {
    useAuthStore.getState().adoptFirebaseIdToken("firebase-uid", null, "firebase-id-token", 123);
    useAuthStore.getState().setAuthSession(session);
    useAuthStore.getState().adoptFirebaseIdToken("firebase-uid", null, "firebase-id-token-2", 456);

    expect(useAuthStore.getState().firebaseToken).toBe("zoassist-session-jwt");
  });
});
