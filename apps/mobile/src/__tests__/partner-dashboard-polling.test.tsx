import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";
import { AppState } from "react-native";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);

// Controllable focus: the test blurs and re-focuses the dashboard like a stack navigator.
let mockFocusEffect: (() => void | (() => void)) | null = null;
let mockBlur: (() => void) | void = undefined;
jest.mock("expo-router", () => {
  const ReactInner = require("react");
  // expo-router's router is a stable object; an unstable mock would re-run effects.
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
  return {
    useRouter: () => router,
    useFocusEffect: (cb: () => void | (() => void)) => {
      ReactInner.useEffect(() => {
        mockFocusEffect = cb;
        mockBlur = cb();
        return () => {
          if (typeof mockBlur === "function") mockBlur();
        };
      }, [cb]);
    },
  };
});
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("react-native-svg", () => {
  const { View } = require("react-native");
  return { __esModule: true, default: View, Circle: View };
});
jest.mock("react-native-safe-area-context", () => {
  const { View } = require("react-native");
  return { SafeAreaView: View };
});
jest.mock("@/ui/tokens", () => ({
  BRAND: "#0D5C58", BRAND_DARK: "#0A4643", BRAND_LIGHT: "#E6F4F1", CARD: "#FFFFFF",
  INK: "#0F172A", LINE: "#E2E8F0", MUTED: "#64748B", SURFACE: "#F8FAFC",
  triggerHaptic: () => {},
}));
const mockGetDashboard = jest.fn();
jest.mock("@/lib/api", () => ({
  ApiError: function ApiError() {},
  partnerApi: { getDashboard: (...a: unknown[]) => mockGetDashboard(...a), setAvailability: jest.fn(), acceptJob: jest.fn(), rejectJob: jest.fn() },
}));
const mockStore: any = {
  partnerToken: "partner-session",
  partner: { fullName: "Priya", primaryService: "utensil-washing", verificationStatus: "APPROVED" },
  isOnline: true,
  pendingOffer: null,
  activeJob: null,
  todayEarningsPaise: 0,
  todayCompletedCount: 0,
  setOnlineStatus: jest.fn(),
  setPendingOffer: jest.fn(),
  setActiveJob: jest.fn(),
  setTodayStats: jest.fn(),
  setWeeklyStats: jest.fn(),
  clearPartnerSession: jest.fn(),
};
jest.mock("@/store", () => ({ usePartnerStore: () => mockStore }));

import PartnerDashboardScreen from "../../app/partner/dashboard";

async function advance(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
    await Promise.resolve();
  });
}

describe("dashboard polling", () => {
  let appStateSpy: jest.SpyInstance;
  beforeEach(() => {
    jest.useFakeTimers();
    mockGetDashboard.mockReset();
    mockGetDashboard.mockResolvedValue({ data: { partner: { isOnline: true }, pendingOffer: null, activeJob: null } });
    appStateSpy = jest.spyOn(AppState, "addEventListener").mockImplementation((() => ({ remove: jest.fn() })) as any);
  });
  afterEach(() => {
    appStateSpy.mockRestore();
    jest.useRealTimers();
  });

  it("polls only while visible and refreshes once on return", async () => {
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<PartnerDashboardScreen />);
    });
    const afterMount = mockGetDashboard.mock.calls.length;

    await advance(15_000); // visible: 3 polls
    const visiblePolls = mockGetDashboard.mock.calls.length - afterMount;
    expect(visiblePolls).toBe(3);

    // Worker opens the active job: the dashboard stays mounted but loses focus.
    await act(async () => {
      if (typeof mockBlur === "function") mockBlur();
    });
    const beforeHidden = mockGetDashboard.mock.calls.length;
    await advance(15_000);
    expect(mockGetDashboard.mock.calls.length - beforeHidden).toBe(0);

    // Back on the dashboard: one immediate refresh, then polling resumes.
    await act(async () => {
      mockBlur = mockFocusEffect!();
    });
    expect(mockGetDashboard.mock.calls.length - beforeHidden).toBe(1);
    await advance(5_000);
    expect(mockGetDashboard.mock.calls.length - beforeHidden).toBe(2);

    act(() => tree.unmount());
  });
});
