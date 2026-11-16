import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";
import { AppState, Text } from "react-native";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);

jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
}));

jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("react-native-svg", () => {
  const { View } = require("react-native");
  return { __esModule: true, default: View, Circle: View };
});
jest.mock("react-native-safe-area-context", () => {
  const { View } = require("react-native");
  return { SafeAreaView: View };
});

const mockHaptic = jest.fn();
jest.mock("@/ui/tokens", () => ({
  BRAND: "#0D5C58",
  BRAND_DARK: "#0A4643",
  BRAND_LIGHT: "#E6F4F1",
  CARD: "#FFFFFF",
  INK: "#0F172A",
  LINE: "#E2E8F0",
  MUTED: "#64748B",
  SURFACE: "#F8FAFC",
  triggerHaptic: (...args: unknown[]) => mockHaptic(...args),
}));

const mockGetDashboard = jest.fn();
jest.mock("@/lib/api", () => ({
  // Defined inside the factory: jest.mock is hoisted above module-level classes.
  ApiError: function ApiError(this: any, status: number, message: string) {
    this.status = status;
    this.message = message;
  },
  partnerApi: {
    getDashboard: (...args: unknown[]) => mockGetDashboard(...args),
    setAvailability: jest.fn(),
    acceptJob: jest.fn(),
    rejectJob: jest.fn(),
  },
}));

const mockPartnerState: any = {
  partnerToken: "partner-session",
  partner: { fullName: "Priya", primaryService: "Cleaning", rating: 4.9 },
  isOnline: true,
  pendingOffer: null,
  activeJob: null,
  todayEarningsPaise: 0,
  todayCompletedCount: 0,
  setOnlineStatus: jest.fn(),
  setPendingOffer: jest.fn(),
  setActiveJob: jest.fn(),
  setTodayStats: jest.fn(),
  clearPartnerSession: jest.fn(),
};
jest.mock("@/store", () => ({ usePartnerStore: () => mockPartnerState }));

import { PartnerAcceptanceModal } from "../ui/PartnerAcceptanceModal";
import PartnerDashboardScreen from "../../app/partner/dashboard";

const offer = {
  assignmentId: "A1",
  bookingId: "ZA-OFFER-1",
  status: "OFFERED",
  serviceName: "Utensil Washing",
  itemsCount: 1,
  scheduledDate: "2026-11-29",
  scheduledWindow: "09:00 - 12:00",
  address: { locality: "Sector 50", city: "Noida" },
  estimatedEarningsPaise: 40000,
  // Device clock 60 s ahead of the server: expiresAt already looks past here.
  expiresAt: new Date(Date.now() - 60_000).toISOString(),
  remainingSeconds: 30,
};

function allText(tree: renderer.ReactTestRenderer): string {
  return tree.root
    .findAllByType(Text)
    .map((t: any) => {
      const c = t.props.children;
      return Array.isArray(c) ? c.join("") : String(c);
    })
    .join(" | ");
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

describe("Partner offer modal reliability", () => {
  beforeEach(() => mockHaptic.mockClear());

  it("shows the server's time left even when the phone clock is ahead, and does not expire early", () => {
    const onExpired = jest.fn();
    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(
        <PartnerAcceptanceModal offer={offer} visible onAccept={jest.fn()} onReject={jest.fn()} onExpired={onExpired} />,
      );
    });
    expect(allText(tree)).toContain("30");
    expect(onExpired).not.toHaveBeenCalled();
    act(() => tree.unmount());
  });

  it("buzzes once per offer, not on every dashboard poll", () => {
    let tree!: renderer.ReactTestRenderer;
    const props = { visible: true, onAccept: jest.fn(), onReject: jest.fn(), onExpired: jest.fn() };
    act(() => {
      tree = renderer.create(<PartnerAcceptanceModal offer={offer} {...props} />);
    });
    // Three polls deliver fresh copies of the same offer.
    for (const remainingSeconds of [25, 20, 15]) {
      act(() => {
        tree.update(<PartnerAcceptanceModal offer={{ ...offer, remainingSeconds }} {...props} />);
      });
    }
    expect(mockHaptic.mock.calls.filter((c) => c[0] === "medium")).toHaveLength(1);
    act(() => tree.unmount());
  });
});

describe("Partner dashboard reliability", () => {
  let appStateSpy: jest.SpyInstance;
  const appStateListeners: Array<(s: string) => void> = [];

  beforeEach(() => {
    mockGetDashboard.mockReset();
    mockPartnerState.pendingOffer = null;
    appStateListeners.length = 0;
    // React Native's Jest mock returns no subscription; the real API returns one.
    appStateSpy = jest.spyOn(AppState, "addEventListener").mockImplementation(((_: string, cb: (s: string) => void) => {
      appStateListeners.push(cb);
      return { remove: jest.fn() };
    }) as any);
  });

  afterEach(() => appStateSpy.mockRestore());

  it("tells an on-duty partner when the dashboard cannot be reached", async () => {
    mockGetDashboard.mockRejectedValue(new Error("Network request failed"));
    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(<PartnerDashboardScreen />);
    });
    await flush();
    expect(tree.root.findAll((n: any) => n.props.testID === "partner-connection-issue").length).toBeGreaterThan(0);
    expect(allText(tree)).toContain("New offers may be delayed");
    act(() => tree.unmount());
  });

  it("refreshes immediately when the app returns to the foreground", async () => {
    mockGetDashboard.mockResolvedValue({ data: { partner: { isOnline: true }, pendingOffer: null, activeJob: null } });
    const listeners = appStateListeners;
    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(<PartnerDashboardScreen />);
    });
    await flush();
    const before = mockGetDashboard.mock.calls.length;
    expect(listeners.length).toBeGreaterThan(0);
    await act(async () => {
      listeners.forEach((cb) => cb("active"));
      await Promise.resolve();
    });
    expect(mockGetDashboard.mock.calls.length).toBeGreaterThan(before);
    act(() => tree.unmount());
  });

  it("counts the offer banner down every second instead of jumping between polls", () => {
    jest.useFakeTimers();
    mockGetDashboard.mockReturnValue(new Promise(() => {}));
    mockPartnerState.pendingOffer = { ...offer, remainingSeconds: 40 };
    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(<PartnerDashboardScreen />);
    });
    expect(allText(tree)).toContain("40s left");
    act(() => {
      jest.advanceTimersByTime(3000);
    });
    expect(allText(tree)).toContain("37s left");
    act(() => tree.unmount());
    jest.useRealTimers();
  });
});
