import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";
import {
  requestPushPermission,
  getDevicePushToken,
  syncDeviceTokenOnAuth,
  deregisterDeviceTokenOnLogout,
  PUSH_TOKEN_STORAGE_KEY,
} from "../lib/push-notifications";
import { userApi } from "../lib/api";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

jest.mock("../lib/api", () => ({
  userApi: {
    registerDeviceToken: jest.fn().mockResolvedValue({ data: { success: true } }),
    removeDeviceToken: jest.fn().mockResolvedValue({ data: { success: true } }),
  },
}));

const mockGetPermissionsAsync = jest.fn();
const mockRequestPermissionsAsync = jest.fn();
const mockGetExpoPushTokenAsync = jest.fn();

jest.mock("expo-notifications", () => ({
  getPermissionsAsync: () => mockGetPermissionsAsync(),
  requestPermissionsAsync: () => mockRequestPermissionsAsync(),
  getExpoPushTokenAsync: () => mockGetExpoPushTokenAsync(),
}));

describe("Push Notification Token Lifecycle (TSK-NOTIF-DELIVERY-001)", () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    await AsyncStorage.clear();
    Platform.OS = "ios";
  });

  describe("Permission Handling", () => {
    it("returns granted: true when permission was already granted", async () => {
      mockGetPermissionsAsync.mockResolvedValueOnce({
        status: "granted",
        canAskAgain: true,
      });

      const result = await requestPushPermission();
      expect(result.granted).toBe(true);
      expect(result.status).toBe("granted");
      expect(mockRequestPermissionsAsync).not.toHaveBeenCalled();
    });

    it("prompts for permission if undetermined and returns granted when accepted", async () => {
      mockGetPermissionsAsync.mockResolvedValueOnce({
        status: "undetermined",
        canAskAgain: true,
      });
      mockRequestPermissionsAsync.mockResolvedValueOnce({
        status: "granted",
      });

      const result = await requestPushPermission();
      expect(result.granted).toBe(true);
      expect(mockRequestPermissionsAsync).toHaveBeenCalled();
    });

    it("handles permission denial gracefully without throwing", async () => {
      mockGetPermissionsAsync.mockResolvedValueOnce({
        status: "denied",
        canAskAgain: false,
      });

      const result = await requestPushPermission();
      expect(result.granted).toBe(false);
      expect(result.status).toBe("denied");
      expect(mockRequestPermissionsAsync).not.toHaveBeenCalled();
    });

    it("returns unsupported status on web platform", async () => {
      Platform.OS = "web";
      const result = await requestPushPermission();
      expect(result.granted).toBe(false);
      expect(result.status).toBe("unsupported");
    });
  });

  describe("Token Retrieval & Registration", () => {
    it("retrieves expo push token string successfully", async () => {
      mockGetExpoPushTokenAsync.mockResolvedValueOnce({
        data: "ExponentPushToken[mock-token-12345]",
      });

      const token = await getDevicePushToken();
      expect(token).toBe("ExponentPushToken[mock-token-12345]");
    });

    it("returns null on token fetch error or simulator", async () => {
      mockGetExpoPushTokenAsync.mockRejectedValueOnce(new Error("Simulator not supported"));

      const token = await getDevicePushToken();
      expect(token).toBeNull();
    });

    it("registers push token with backend and caches in AsyncStorage", async () => {
      mockGetExpoPushTokenAsync.mockResolvedValueOnce({
        data: "ExponentPushToken[mock-token-abcde]",
      });

      const success = await syncDeviceTokenOnAuth("auth-jwt-token");
      expect(success).toBe(true);

      expect(userApi.registerDeviceToken).toHaveBeenCalledWith(
        { token: "ExponentPushToken[mock-token-abcde]", platform: "ios" },
        "auth-jwt-token",
      );

      const cached = await AsyncStorage.getItem(PUSH_TOKEN_STORAGE_KEY);
      expect(cached).toBe("ExponentPushToken[mock-token-abcde]");
    });

    it("accepts an explicit token override when provided", async () => {
      const explicitToken = "fcm-explicit-device-token-999";
      const success = await syncDeviceTokenOnAuth("auth-jwt-token", explicitToken);
      expect(success).toBe(true);

      expect(userApi.registerDeviceToken).toHaveBeenCalledWith(
        { token: explicitToken, platform: "ios" },
        "auth-jwt-token",
      );

      const cached = await AsyncStorage.getItem(PUSH_TOKEN_STORAGE_KEY);
      expect(cached).toBe(explicitToken);
    });
  });

  describe("Token Deregistration on Logout", () => {
    it("calls userApi.removeDeviceToken and removes cached token on logout", async () => {
      await AsyncStorage.setItem(PUSH_TOKEN_STORAGE_KEY, "token-to-remove");

      const success = await deregisterDeviceTokenOnLogout("auth-jwt-token");
      expect(success).toBe(true);

      expect(userApi.removeDeviceToken).toHaveBeenCalledWith(
        { token: "token-to-remove" },
        "auth-jwt-token",
      );

      const remaining = await AsyncStorage.getItem(PUSH_TOKEN_STORAGE_KEY);
      expect(remaining).toBeNull();
    });

    it("completes cleanly if no token was previously stored", async () => {
      const success = await deregisterDeviceTokenOnLogout("auth-jwt-token");
      expect(success).toBe(true);
      expect(userApi.removeDeviceToken).not.toHaveBeenCalled();
    });

    it("still removes local token if server deregistration fails", async () => {
      await AsyncStorage.setItem(PUSH_TOKEN_STORAGE_KEY, "token-to-remove");
      (userApi.removeDeviceToken as jest.Mock).mockRejectedValueOnce(new Error("Network timeout"));

      const success = await deregisterDeviceTokenOnLogout("auth-jwt-token");
      expect(success).toBe(true);

      const remaining = await AsyncStorage.getItem(PUSH_TOKEN_STORAGE_KEY);
      expect(remaining).toBeNull();
    });
  });
});
