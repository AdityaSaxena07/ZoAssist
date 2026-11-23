/**
 * The worker app states only what the server records: no invented payout schedule,
 * no "credited" claims, and no default rating stored at sign-in.
 */
import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";
import { AppState, Text, TextInput, TouchableOpacity } from "react-native";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => false }),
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

const mockGetEarnings = jest.fn();
const mockGetJobs = jest.fn();
const mockRequestOtp = jest.fn();
const mockVerifyOtp = jest.fn();
jest.mock("@/lib/api", () => ({
  ApiError: class ApiError extends Error {},
  partnerApi: {
    getEarnings: (...a: unknown[]) => mockGetEarnings(...a),
    getJobs: (...a: unknown[]) => mockGetJobs(...a),
    requestOtp: (...a: unknown[]) => mockRequestOtp(...a),
    verifyOtp: (...a: unknown[]) => mockVerifyOtp(...a),
    getDemoConfig: jest.fn().mockResolvedValue({ enabled: false }),
    demoLogin: jest.fn().mockResolvedValue({ partner: { uid: "p1" }, token: "test" }),
  },
}));

const mockStore: any = {
  partnerToken: "partner-session",
  partner: { uid: "p1", fullName: "Priya" },
  setPartnerSession: jest.fn(),
};
jest.mock("@/store", () => ({ usePartnerStore: () => mockStore }));

import PartnerEarningsScreen from "../../app/partner/earnings";
import PartnerHistoryScreen from "../../app/partner/history";
import PartnerLoginScreen from "../../app/partner/login";
import { formatRating } from "../lib/partner-profile";

function texts(tree: renderer.ReactTestRenderer): string {
  return tree.root
    .findAllByType(Text)
    .map((t: any) => {
      const c = t.props.children;
      return Array.isArray(c) ? c.filter((x: unknown) => typeof x === "string").join("") : String(c ?? "");
    })
    .join(" | ");
}

async function mount(el: React.ReactElement) {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {
    tree = renderer.create(el);
  });
  await act(async () => {
    for (let i = 0; i < 4; i++) await Promise.resolve();
  });
  return tree;
}

describe("Worker payout and rating honesty", () => {
  let appStateSpy: jest.SpyInstance;
  beforeEach(() => {
    appStateSpy = jest.spyOn(AppState, "addEventListener").mockImplementation((() => ({ remove: jest.fn() })) as any);
  });
  afterEach(() => appStateSpy.mockRestore());

  it("earnings never promises a payout day or transfer rail the server does not provide", async () => {
    mockGetEarnings.mockResolvedValue({
      data: {
        totalEarningsPaise: 27482, pendingPayoutPaise: 27482, incentivesTotalPaise: 0, deductionsTotalPaise: 278,
        baseTotalPaise: 19840, extensionsTotalPaise: 7920, completedJobsCount: 1, weeklyBreakdown: [], recentJobs: [],
      },
    });
    const tree = await mount(<PartnerEarningsScreen />);
    const t = texts(tree);
    expect(t).toContain("₹274.82");
    for (const promise of ["every Monday", "NEFT", "IMPS", "credited"]) expect(t).not.toContain(promise);
    expect(t).toContain("confirmed by ZoAssist");
    act(() => tree.unmount());
  });

  it("history's empty state does not describe earnings as credited", async () => {
    mockGetJobs.mockResolvedValue({ data: [], pagination: { page: 1, totalPages: 1 } });
    const tree = await mount(<PartnerHistoryScreen />);
    expect(texts(tree).toLowerCase()).not.toContain("credited");
    act(() => tree.unmount());
  });

  it("sign-in stores no default rating when the server sends none", async () => {
    mockRequestOtp.mockResolvedValue({ success: true, cooldownSec: 30 });
    mockVerifyOtp.mockResolvedValue({
      success: true,
      data: {
        token: "partner-jwt",
        partner: { uid: "PTR-NEW", fullName: "New Partner", phone: "+919811111111", verificationStatus: "APPROVED" },
      },
    });
    const tree = await mount(<PartnerLoginScreen />);
    const phone = tree.root.findAllByType(TextInput)[0]!;
    await act(async () => phone.props.onChangeText("9811111111"));
    // login.tsx wires these buttons as onPress={handleRequestOtp} / onPress={handleVerifyOtp}.
    const buttonFor = (handler: string) =>
      tree.root.findAll((n: any) => n.type === TouchableOpacity && n.props.onPress?.name === handler)[0]!;
    await act(async () => buttonFor("handleRequestOtp").props.onPress());
    await act(async () => {
      for (let i = 0; i < 4; i++) await Promise.resolve();
    });
    const otp = tree.root.findAllByType(TextInput).find((i: any) => i.props.placeholder === "• • • • • •")!;
    expect(otp).toBeDefined();
    await act(async () => otp.props.onChangeText("482913"));
    await act(async () => buttonFor("handleVerifyOtp").props.onPress());
    await act(async () => {
      for (let i = 0; i < 4; i++) await Promise.resolve();
    });

    expect(mockStore.setPartnerSession).toHaveBeenCalledTimes(1);
    const [, stored] = mockStore.setPartnerSession.mock.calls[0];
    expect(stored.rating).not.toBe(4.9);
    expect(formatRating(stored.rating).label).toBe("No ratings yet");
    act(() => tree.unmount());
  });
});
