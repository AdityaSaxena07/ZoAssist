import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";
import { AppState, Linking, Text, TouchableOpacity } from "react-native";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);
const mockPush = jest.fn();
let mockParams: Record<string, string> = {};
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn(), canGoBack: () => true }),
  useLocalSearchParams: () => mockParams,
}));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("react-native-safe-area-context", () => {
  const { View } = require("react-native");
  return { SafeAreaView: View };
});
jest.mock("@/ui/tokens", () => ({
  BRAND: "#0D5C58", BRAND_DARK: "#0A4643", BRAND_LIGHT: "#E6F4F1", CARD: "#FFFFFF",
  INK: "#0F172A", LINE: "#E2E8F0", MUTED: "#64748B", SURFACE: "#F8FAFC",
  triggerHaptic: () => {},
}));
const mockGetJobDetails = jest.fn();
jest.mock("@/lib/api", () => ({
  ApiError: function ApiError() {},
  partnerApi: { getJobDetails: (...a: unknown[]) => mockGetJobDetails(...a), updateStatus: jest.fn(), verifyOtpHandshake: jest.fn(), requestExtension: jest.fn() },
}));
const mockStore: any = {
  partnerToken: "partner-session",
  activeJob: { assignmentId: "A1", bookingId: "ZA-JOB-7", status: "ACCEPTED", scheduledDate: "2026-11-18", scheduledWindow: "12:00 - 15:00" },
  updateActiveJobStatus: jest.fn(),
  setActiveJob: jest.fn(),
};
jest.mock("@/store", () => ({ usePartnerStore: () => mockStore }));

import { partnerSupportPhone, EMERGENCY_NUMBER } from "../lib/partner-support";
import PartnerSupportScreen from "../../app/partner/support";
import PartnerActiveJobScreen from "../../app/partner/active-job";

function allText(tree: renderer.ReactTestRenderer): string {
  return tree.root
    .findAllByType(Text)
    .map((t: any) => {
      const c = t.props.children;
      return Array.isArray(c) ? c.filter((x: unknown) => typeof x === "string").join("") : String(c);
    })
    .join(" | ");
}

describe("partnerSupportPhone", () => {
  it("returns a number only when one is configured", () => {
    expect(partnerSupportPhone(undefined)).toBeNull();
    expect(partnerSupportPhone("")).toBeNull();
    expect(partnerSupportPhone("call us")).toBeNull();
    expect(partnerSupportPhone("+91 80 4000 0000")).toBe("+91 80 4000 0000");
    expect(EMERGENCY_NUMBER).toBe("112");
  });
});

describe("worker support screen", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockParams = {};
  });

  it("offers the national emergency number and calls it", async () => {
    const openSpy = jest.spyOn(Linking, "openURL").mockResolvedValue(true as any);
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<PartnerSupportScreen />);
    });
    const btn = tree.root.findAll((n: any) => n.type === TouchableOpacity && n.props.testID === "partner-emergency-call")[0]!;
    await act(async () => btn.props.onPress());
    expect(openSpy).toHaveBeenCalledWith("tel:112");
    openSpy.mockRestore();
    act(() => tree.unmount());
  });

  it("shows the job reference, and says plainly when no partner support line is configured", async () => {
    mockParams = { bookingId: "ZA-JOB-7" };
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<PartnerSupportScreen />);
    });
    const t = allText(tree);
    expect(t).toContain("ZA-JOB-7");
    expect(t).toContain("In-app partner support isn't available yet.");
    expect(t).not.toMatch(/refund|Where is my specialist/i);
    act(() => tree.unmount());
  });
});

describe("active job SOS", () => {
  it("opens the worker safety screen for this job, not the customer help centre", async () => {
    mockGetJobDetails.mockResolvedValue({ data: { booking: { status: "CONFIRMED", address: { locality: "Koramangala", city: "Bengaluru" } } } });
    const spy = jest.spyOn(AppState, "addEventListener").mockImplementation((() => ({ remove: jest.fn() })) as any);
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<PartnerActiveJobScreen />);
    });
    const sos = tree.root.findAll((n: any) => n.type === TouchableOpacity && /SOS/.test(allText({ root: n } as any)))[0]!;
    await act(async () => sos.props.onPress());
    expect(mockPush).toHaveBeenCalledWith({ pathname: "/partner/support", params: { bookingId: "ZA-JOB-7" } });
    expect(mockPush).not.toHaveBeenCalledWith("/support");
    spy.mockRestore();
    act(() => tree.unmount());
  });
});
