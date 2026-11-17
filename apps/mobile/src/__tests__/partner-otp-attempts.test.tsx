import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";
import { AppState, Text, TextInput, TouchableOpacity } from "react-native";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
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
const mockVerifyOtp = jest.fn();
jest.mock("@/lib/api", () => {
  // Real ApiError semantics: remainingAttempts only when the server sent a valid count.
  function ApiError(this: any, message: string, status: number, code?: string, extras?: { remainingAttempts?: unknown }) {
    this.message = message;
    this.status = status;
    this.code = code;
    if (typeof extras?.remainingAttempts === "number") this.remainingAttempts = extras.remainingAttempts;
  }
  return {
    ApiError,
    partnerApi: {
      getJobDetails: (...a: unknown[]) => mockGetJobDetails(...a),
      verifyOtpHandshake: (...a: unknown[]) => mockVerifyOtp(...a),
      updateStatus: jest.fn(),
      requestExtension: jest.fn(),
    },
  };
});

const mockStore: any = {
  partnerToken: "partner-session",
  activeJob: { assignmentId: "A1", bookingId: "ZA-JOB-1", status: "ARRIVED", scheduledDate: "2026-11-18", scheduledWindow: "12:00 - 15:00" },
  updateActiveJobStatus: jest.fn(),
  setActiveJob: jest.fn(),
};
jest.mock("@/store", () => ({ usePartnerStore: () => mockStore }));

import { ApiError } from "@/lib/api";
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

async function submitWrongStartOtp(error: unknown) {
  mockVerifyOtp.mockRejectedValue(error);
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {
    tree = renderer.create(<PartnerActiveJobScreen />);
  });
  const input = tree.root.findAllByType(TextInput)[0]!;
  await act(async () => input.props.onChangeText("1111"));
  const verify = tree.root.findAllByType(TouchableOpacity).find((n: any) => n.props.disabled === false && /Verify/i.test(allText({ root: n } as any)));
  expect(verify).toBeDefined();
  await act(async () => {
    await verify!.props.onPress();
  });
  return tree;
}

describe("worker start-OTP attempts", () => {
  let appStateSpy: jest.SpyInstance;
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetJobDetails.mockResolvedValue({
      data: { booking: { status: "PARTNER_ARRIVED", address: { locality: "Koramangala", city: "Bengaluru" } }, assignment: { status: "ARRIVED" } },
    });
    appStateSpy = jest.spyOn(AppState, "addEventListener").mockImplementation((() => ({ remove: jest.fn() })) as any);
  });
  afterEach(() => appStateSpy.mockRestore());

  it("shows the server's remaining attempts after a wrong code", async () => {
    const tree = await submitWrongStartOtp(
      new (ApiError as any)("Invalid check-in verification code. Please confirm with customer.", 400, undefined, { remainingAttempts: 2 }),
    );
    const t = allText(tree);
    expect(t).toContain("Invalid check-in verification code.");
    expect(t).toContain("2 attempts left.");
    act(() => tree.unmount());
  });

  it("tells the worker when no attempts remain", async () => {
    const tree = await submitWrongStartOtp(new (ApiError as any)("Too many failed attempts.", 429, undefined, { remainingAttempts: 0 }));
    expect(allText(tree)).toContain("No attempts left. Contact partner support to continue this visit.");
    act(() => tree.unmount());
  });

  it("shows no count when the server sends none", async () => {
    const tree = await submitWrongStartOtp(new (ApiError as any)("Invalid check-in verification code.", 400));
    expect(allText(tree)).not.toMatch(/attempts? left/);
    act(() => tree.unmount());
  });
});
