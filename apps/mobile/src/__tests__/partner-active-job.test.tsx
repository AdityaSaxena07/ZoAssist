import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";
import { AppState, Text, TouchableOpacity } from "react-native";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);
const mockReplace = jest.fn();
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), replace: mockReplace, back: jest.fn() }),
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
const mockUpdateStatus = jest.fn();
jest.mock("@/lib/api", () => ({
  ApiError: function ApiError(this: any, status: number, message: string) {
    this.status = status;
    this.message = message;
  },
  partnerApi: {
    getJobDetails: (...a: unknown[]) => mockGetJobDetails(...a),
    updateStatus: (...a: unknown[]) => mockUpdateStatus(...a),
    verifyOtpHandshake: jest.fn(),
    requestExtension: jest.fn(),
  },
}));

const mockStore: any = {
  partnerToken: "partner-session",
  activeJob: null,
  updateActiveJobStatus: jest.fn((status: string) => {
    mockStore.activeJob = { ...mockStore.activeJob, status };
  }),
  setActiveJob: jest.fn(),
};
jest.mock("@/store", () => ({ usePartnerStore: () => mockStore }));

import PartnerActiveJobScreen from "../../app/partner/active-job";

const job = (status: string) => ({
  assignmentId: "ASG-1",
  bookingId: "ZA-JOB-1",
  status,
  scheduledDate: "2026-11-18",
  scheduledWindow: "12:00 - 15:00",
  locality: "4th Block, Koramangala",
  city: "Bengaluru",
});

function details(overrides: Record<string, unknown> = {}, assignmentStatus?: string) {
  return {
    data: {
      booking: {
        bookingId: "ZA-JOB-1",
        status: "CONFIRMED",
        items: [{ serviceName: "Utensil Washing" }],
        address: { locality: "4th Block, Koramangala", city: "Bengaluru", latitude: 12.93, longitude: 77.62 },
        ...overrides,
      },
      ...(assignmentStatus ? { assignment: { status: assignmentStatus } } : {}),
    },
  };
}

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
    await Promise.resolve();
  });
}

async function render() {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {
    tree = renderer.create(<PartnerActiveJobScreen />);
  });
  await flush();
  return tree;
}

describe("Partner active job reliability", () => {
  let appStateSpy: jest.SpyInstance;
  const appStateListeners: Array<(s: string) => void> = [];

  beforeEach(() => {
    mockGetJobDetails.mockReset();
    mockUpdateStatus.mockReset();
    mockReplace.mockClear();
    mockStore.updateActiveJobStatus.mockClear();
    appStateListeners.length = 0;
    appStateSpy = jest.spyOn(AppState, "addEventListener").mockImplementation(((_: string, cb: (s: string) => void) => {
      appStateListeners.push(cb);
      return { remove: jest.fn() };
    }) as any);
  });
  afterEach(() => appStateSpy.mockRestore());

  it("shows service time since the real start after reopening the screen, not 00:00", async () => {
    mockStore.activeJob = job("IN_PROGRESS");
    const startedAt = new Date(Date.now() - (75 * 60 + 5) * 1000).toISOString();
    mockGetJobDetails.mockResolvedValue(details({ status: "IN_PROGRESS", startedAt }, "IN_PROGRESS"));
    const tree = await render();
    const timer = tree.root.find((n: any) => n.props.testID === "service-timer");
    expect(String(timer.props.children)).toMatch(/^1:15:0\d$/);
    act(() => tree.unmount());
  });

  it("submits a status change once even when the button is tapped twice quickly", async () => {
    mockStore.activeJob = job("ACCEPTED");
    mockGetJobDetails.mockResolvedValue(details());
    let resolveUpdate!: () => void;
    mockUpdateStatus.mockReturnValue(new Promise<void>((r) => (resolveUpdate = r)));
    const tree = await render();
    const startTrip = tree.root
      .findAllByType(TouchableOpacity)
      .find((n: any) => allText({ root: n } as any).includes("Start Trip"));
    expect(startTrip).toBeDefined();
    await act(async () => {
      startTrip!.props.onPress();
      startTrip!.props.onPress();
    });
    expect(mockUpdateStatus).toHaveBeenCalledTimes(1);
    await act(async () => resolveUpdate());
    act(() => tree.unmount());
  });

  it("tells the partner when the job cannot be loaded, and retries", async () => {
    mockStore.activeJob = job("ACCEPTED");
    mockGetJobDetails.mockRejectedValueOnce(new Error("Network request failed")).mockResolvedValue(details());
    const tree = await render();
    expect(allText(tree)).toContain("Couldn't refresh this job");
    const retry = tree.root.findAllByType(TouchableOpacity).find((n: any) => n.props.accessibilityLabel === "Retry loading job");
    await act(async () => retry!.props.onPress());
    await flush();
    expect(mockGetJobDetails).toHaveBeenCalledTimes(2);
    expect(allText(tree)).not.toContain("Couldn't refresh this job");
    act(() => tree.unmount());
  });

  it("notices a customer cancellation instead of letting the partner travel to it", async () => {
    mockStore.activeJob = job("EN_ROUTE");
    mockGetJobDetails.mockResolvedValue(details({ status: "CANCELLED" }, "CANCELLED"));
    const tree = await render();
    expect(tree.root.findAll((n: any) => n.props.testID === "job-ended-banner").length).toBeGreaterThan(0);
    expect(allText(tree)).toContain("This booking was cancelled");
    act(() => tree.unmount());
  });

  it("does not report a recorded arrival as failed when only the follow-up refresh fails", async () => {
    mockStore.activeJob = job("EN_ROUTE");
    mockGetJobDetails.mockResolvedValueOnce(details({ status: "PARTNER_EN_ROUTE" }, "EN_ROUTE")).mockRejectedValue(new Error("offline"));
    mockUpdateStatus.mockResolvedValue({ success: true });
    const tree = await render();
    const arrived = tree.root
      .findAllByType(TouchableOpacity)
      .find((n: any) => allText({ root: n } as any).includes("I Have Arrived"));
    await act(async () => arrived!.props.onPress());
    await flush();
    expect(mockStore.updateActiveJobStatus).toHaveBeenCalledWith("ARRIVED");
    const t = allText(tree);
    expect(t).not.toContain("Failed to update status to Arrived");
    // The old code surfaced the refresh error ("offline") as if arrival had failed.
    expect(t).not.toContain("offline");
    act(() => tree.unmount());
  });

  it("re-checks the job when the app returns to the foreground", async () => {
    mockStore.activeJob = job("ACCEPTED");
    mockGetJobDetails.mockResolvedValue(details());
    const tree = await render();
    const before = mockGetJobDetails.mock.calls.length;
    await act(async () => {
      appStateListeners.forEach((cb) => cb("active"));
    });
    await flush();
    expect(mockGetJobDetails.mock.calls.length).toBeGreaterThan(before);
    act(() => tree.unmount());
  });
});
