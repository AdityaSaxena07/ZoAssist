import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { userApi } from "./api";

export const PUSH_TOKEN_STORAGE_KEY = "zoassist_push_token";

export interface PushPermissionResult {
  granted: boolean;
  canAskAgain: boolean;
  status: string;
}

/**
 * Requests push notification permissions using expo-notifications.
 * Returns safe fallback status on web or when native module is unavailable.
 */
export async function requestPushPermission(): Promise<PushPermissionResult> {
  if (Platform.OS === "web") {
    return { granted: false, canAskAgain: false, status: "unsupported" };
  }
  try {
    // Dynamic require so tests and web builds without expo-notifications native link do not throw
    const Notifications = require("expo-notifications");
    const { status: existingStatus, canAskAgain } = await Notifications.getPermissionsAsync();
    let finalStatus = existingStatus;
    if (existingStatus !== "granted" && canAskAgain) {
      const { status } = await Notifications.requestPermissionsAsync();
      finalStatus = status;
    }
    return {
      granted: finalStatus === "granted",
      canAskAgain: canAskAgain ?? false,
      status: finalStatus,
    };
  } catch {
    return { granted: false, canAskAgain: false, status: "error" };
  }
}

/**
 * Retrieves the device push token safely.
 */
export async function getDevicePushToken(): Promise<string | null> {
  if (Platform.OS === "web") return null;
  try {
    const Notifications = require("expo-notifications");
    const tokenData = await Notifications.getExpoPushTokenAsync().catch(() => null);
    return tokenData?.data || null;
  } catch {
    return null;
  }
}

/**
 * Registers device push token with backend and caches locally.
 */
export async function syncDeviceTokenOnAuth(authToken: string, explicitToken?: string): Promise<boolean> {
  try {
    const token = explicitToken || (await getDevicePushToken());
    if (!token) return false;

    const platform = Platform.OS === "ios" ? "ios" : Platform.OS === "android" ? "android" : "web";
    await userApi.registerDeviceToken({ token, platform }, authToken);
    await AsyncStorage.setItem(PUSH_TOKEN_STORAGE_KEY, token);
    return true;
  } catch {
    return false;
  }
}

/**
 * Safely deregisters device push token from backend on logout and removes from local storage.
 */
export async function deregisterDeviceTokenOnLogout(authToken?: string): Promise<boolean> {
  try {
    const storedToken = await AsyncStorage.getItem(PUSH_TOKEN_STORAGE_KEY);
    if (!storedToken) return true;

    if (authToken) {
      await userApi.removeDeviceToken({ token: storedToken }, authToken).catch(() => {});
    }
    await AsyncStorage.removeItem(PUSH_TOKEN_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}
