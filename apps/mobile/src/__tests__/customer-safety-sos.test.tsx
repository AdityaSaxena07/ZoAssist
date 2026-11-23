import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";
import { Linking, Text, TouchableOpacity } from "react-native";
import { EMERGENCY_NUMBER, triggerEmergencyDialer } from "../lib/safety";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);

const mockPush = jest.fn();
const mockBack = jest.fn();
let mockParams: Record<string, string> = { bookingId: "ZA-TEST-SAFE-01" };
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn(), back: mockBack, canGoBack: () => true }),
  useLocalSearchParams: () => mockParams,
}));

jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("react-native-safe-area-context", () => {
  const { View } = require("react-native");
  return { SafeAreaView: View };
});

jest.mock("@/ui/tokens", () => ({
  BRAND: "#0D5C58",
  BRAND_DARK: "#0A4643",
  BRAND_LIGHT: "#E6F4F1",
  CARD: "#FFFFFF",
  INK: "#0F172A",
  LINE: "#E2E8F0",
  MUTED: "#64748B",
  SURFACE: "#F8FAFC",
  FONTS: {
    regular: "Inter_400Regular",
    medium: "Inter_500Medium",
    semiBold: "Inter_600SemiBold",
    bold: "Inter_700Bold",
    extraBold: "Inter_800ExtraBold",
  },
  triggerHaptic: jest.fn(),
}));

const mockAuth = {
  firebaseToken: "test-firebase-token",
  uid: "cust-safe-uid",
  phone: "+919999999999",
  displayName: "Test Customer",
};
jest.mock("@/store", () => ({
  useAuthStore: () => mockAuth,
}));

const mockBookingData = {
  bookingId: "ZA-TEST-SAFE-01",
  status: "PARTNER_EN_ROUTE",
  scheduledDate: "2026-11-29",
  scheduledWindowStart: "10:00",
  scheduledWindowEnd: "12:00",
  totalPaise: 49900,
  startOtp: "4321",
  endOtp: "8765",
  items: [{ serviceName: "Deep Home Cleaning", pricePaise: 49900 }],
  assignedPartnerId: "sp-01",
};

jest.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }: { queryKey: (string | undefined)[] }) => {
    if (queryKey[0] === "support-customer-bookings") {
      return { data: { data: [mockBookingData] }, refetch: jest.fn(), error: null };
    }
    return { data: { data: mockBookingData }, refetch: jest.fn(), error: null };
  },
  useQueryClient: () => ({
    invalidateQueries: jest.fn(),
  }),
}));

jest.mock("@/lib/api", () => ({
  bookingApi: {
    getAll: jest.fn().mockResolvedValue({ data: [mockBookingData] }),
    getById: jest.fn().mockResolvedValue({ data: mockBookingData }),
    cancel: jest.fn(),
    submitReview: jest.fn(),
  },
  paymentApi: {
    getBreakdown: jest.fn().mockResolvedValue({ data: {} }),
  },
  supportApi: {
    chat: jest.fn().mockResolvedValue({ data: { reply: "Test response" } }),
    escalate: jest.fn().mockResolvedValue({ data: { ticketId: "TKT-1", agentName: "Agent" } }),
  },
}));

describe("Customer Safety SOS (TSK-SAF-001 / ZA-SAF-001)", () => {
  let openUrlSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    openUrlSpy = jest.spyOn(Linking, "openURL").mockResolvedValue(true as any);
  });

  afterEach(() => {
    openUrlSpy.mockRestore();
  });

  describe("triggerEmergencyDialer Utility", () => {
    it("targets India national emergency number 112 directly", async () => {
      expect(EMERGENCY_NUMBER).toBe("112");
      const result = await triggerEmergencyDialer();
      expect(result.dialerOpened).toBe(true);
      expect(result.targetUri).toBe("tel:112");
      expect(openUrlSpy).toHaveBeenCalledTimes(1);
      expect(openUrlSpy).toHaveBeenCalledWith("tel:112");
    });

    it("triggers dialer immediately and unconditionally even when offline or fetch fails", async () => {
      // Mock global fetch rejection to simulate device being offline
      const originalFetch = global.fetch;
      global.fetch = jest.fn().mockRejectedValue(new Error("Network request failed - device offline"));

      const result = await triggerEmergencyDialer({
        bookingId: "ZA-TEST-SAFE-01",
        role: "customer",
        apiBaseUrl: "http://localhost:4000/v1",
        authToken: "mock-token",
      });

      // Dialer MUST open without being delayed or blocked by the network failure
      expect(result.dialerOpened).toBe(true);
      expect(openUrlSpy).toHaveBeenCalledWith("tel:112");

      global.fetch = originalFetch;
    });

    it("does not claim call completion, returning dialerOpened: true and targetUri", async () => {
      const result = await triggerEmergencyDialer();
      expect(result).toHaveProperty("dialerOpened", true);
      expect(result).toHaveProperty("targetUri", "tel:112");
      expect(result).toHaveProperty("timestamp");
      expect(typeof result.timestamp).toBe("string");
    });
  });

  describe("Customer Support Screen SOS Entry Point", () => {
    it(
      "renders the Emergency SOS banner on the Customer Support screen and calls 112 on press",
      async () => {
        const SupportScreen = require("../../app/support/index").default;
        let tree: renderer.ReactTestRenderer;
        await act(async () => {
          tree = renderer.create(<SupportScreen />);
        });

        const sosBanner = tree!.root.findAll(
          (n: any) => n.type === TouchableOpacity && n.props.testID === "customer-emergency-sos-banner"
        )[0];

        expect(sosBanner).toBeDefined();
        expect(sosBanner.props.accessibilityRole).toBe("button");
        expect(sosBanner.props.accessibilityLabel).toContain("Emergency SOS: Call 112");

        await act(async () => {
          sosBanner.props.onPress();
        });

        expect(openUrlSpy).toHaveBeenCalledWith("tel:112");
      },
      15000,
    );
  });

  describe("Customer Booking Screen SOS Entry Point", () => {
    it("renders SOS buttons on active booking and triggers 112 on press", async () => {
      const BookingDetailScreen = require("../../app/booking/[bookingId]").default;
      let tree: renderer.ReactTestRenderer;
      await act(async () => {
        tree = renderer.create(<BookingDetailScreen />);
      });

      // Nav SOS button
      const navSosBtn = tree!.root.findAll(
        (n: any) => n.type === TouchableOpacity && n.props.testID === "customer-emergency-sos-nav-btn"
      )[0];
      expect(navSosBtn).toBeDefined();
      expect(navSosBtn.props.accessibilityRole).toBe("button");
      expect(navSosBtn.props.accessibilityLabel).toBe("Emergency SOS: Call 112");

      await act(async () => {
        navSosBtn.props.onPress();
      });
      expect(openUrlSpy).toHaveBeenCalledWith("tel:112");

      // In-content Emergency banner
      const bannerSosBtn = tree!.root.findAll(
        (n: any) => n.type === TouchableOpacity && n.props.testID === "customer-emergency-sos-banner"
      )[0];
      expect(bannerSosBtn).toBeDefined();
      expect(bannerSosBtn.props.accessibilityRole).toBe("button");

      await act(async () => {
        bannerSosBtn.props.onPress();
      });
      expect(openUrlSpy).toHaveBeenCalledWith("tel:112");
    });
  });
});
