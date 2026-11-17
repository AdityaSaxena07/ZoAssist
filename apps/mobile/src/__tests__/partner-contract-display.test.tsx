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
const mockGetEarnings = jest.fn();
const mockGetJobs = jest.fn();
jest.mock("@/lib/api", () => ({
  ApiError: function ApiError(this: any, status: number, message: string) {
    this.status = status;
    this.message = message;
  },
  partnerApi: {
    getJobDetails: (...a: unknown[]) => mockGetJobDetails(...a),
    getEarnings: (...a: unknown[]) => mockGetEarnings(...a),
    getJobs: (...a: unknown[]) => mockGetJobs(...a),
    updateStatus: jest.fn(),
    verifyOtpHandshake: jest.fn(),
    requestExtension: jest.fn(),
  },
}));

const mockStore: any = {
  partnerToken: "partner-session",
  partner: { uid: "p1", fullName: "Priya" },
  activeJob: null,
  updateActiveJobStatus: jest.fn(),
  setActiveJob: jest.fn(),
};
jest.mock("@/store", () => ({ usePartnerStore: () => mockStore }));

import PartnerActiveJobScreen from "../../app/partner/active-job";
import PartnerEarningsScreen from "../../app/partner/earnings";
import PartnerHistoryScreen from "../../app/partner/history";

function allText(tree: renderer.ReactTestRenderer): string {
  return tree.root
    .findAllByType(Text)
    .map((t: any) => {
      const c = t.props.children;
      return Array.isArray(c) ? c.join("") : String(c);
    })
    .join(" | ");
}

async function mount(el: React.ReactElement) {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {
    tree = renderer.create(el);
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  return tree;
}

const job = (status: string) => ({
  assignmentId: "ASG-1",
  bookingId: "ZA-JOB-1",
  status,
  scheduledDate: "2026-11-18",
  scheduledWindow: "12:00 - 15:00",
  locality: "4th Block, Koramangala",
  city: "Bengaluru",
});

describe("worker app uses the 2735d99 contract", () => {
  let appStateSpy: jest.SpyInstance;
  beforeEach(() => {
    jest.clearAllMocks();
    appStateSpy = jest.spyOn(AppState, "addEventListener").mockImplementation((() => ({ remove: jest.fn() })) as any);
  });
  afterEach(() => appStateSpy.mockRestore());

  it("keeps the service timer right on a phone whose clock is an hour slow", async () => {
    mockStore.activeJob = job("IN_PROGRESS");
    const serverNow = Date.now() + 60 * 60 * 1000; // phone clock is 1 h behind the server
    mockGetJobDetails.mockResolvedValue({
      data: {
        booking: {
          status: "IN_PROGRESS",
          startedAt: new Date(serverNow - 10 * 60 * 1000).toISOString(), // started 10 min ago (server time)
          address: { locality: "4th Block, Koramangala", city: "Bengaluru" },
        },
        assignment: { status: "IN_PROGRESS" },
        serverNow: new Date(serverNow).toISOString(),
      },
    });
    const tree = await mount(<PartnerActiveJobScreen />);
    const timer = tree.root.find((n: any) => n.props.testID === "service-timer");
    expect(String(timer.props.children)).toMatch(/^10:0\d$/);
    act(() => tree.unmount());
  });

  it("shows the customer's job instructions before arrival, and says when access notes will appear", async () => {
    mockStore.activeJob = job("EN_ROUTE");
    mockGetJobDetails.mockResolvedValue({
      data: {
        booking: {
          status: "PARTNER_EN_ROUTE",
          specialInstructions: "Please clean the balcony first",
          address: { locality: "4th Block, Koramangala", city: "Bengaluru" }, // flat + gate notes masked by server
        },
        assignment: { status: "EN_ROUTE" },
      },
    });
    const tree = await mount(<PartnerActiveJobScreen />);
    const t = allText(tree);
    expect(t).toContain("Please clean the balcony first");
    expect(t).toContain("Flat number and gate notes appear once you mark yourself arrived.");
    act(() => tree.unmount());
  });

  it("shows gate instructions once the server releases them on arrival", async () => {
    mockStore.activeJob = job("ARRIVED");
    mockGetJobDetails.mockResolvedValue({
      data: {
        booking: {
          status: "PARTNER_ARRIVED",
          address: { locality: "Koramangala", city: "Bengaluru", flatOrHouse: "Flat 402", gateInstructions: "Use the service lift, tower B" },
        },
        assignment: { status: "ARRIVED" },
      },
    });
    const tree = await mount(<PartnerActiveJobScreen />);
    expect(allText(tree)).toContain("Use the service lift, tower B");
    act(() => tree.unmount());
  });

  it("withdraws Start Trip and maps once the server reports the booking cancelled", async () => {
    mockStore.activeJob = job("ACCEPTED");
    mockGetJobDetails.mockResolvedValue({
      data: {
        booking: { status: "CANCELLED", address: { locality: "4th Block, Koramangala", city: "Bengaluru", latitude: 12.93, longitude: 77.62 } },
        assignment: { status: "ACCEPTED" },
      },
    });
    const tree = await mount(<PartnerActiveJobScreen />);
    const t = allText(tree);
    expect(t).toContain("This booking was cancelled");
    expect(t).not.toContain("Start Trip (Mark En Route)");
    expect(t).not.toContain("Tap Start Trip below");
    expect(t).not.toContain("Open Turn-by-Turn GPS Maps");
    act(() => tree.unmount());
  });

  it("explains total earnings with base and extension totals", async () => {
    mockGetEarnings.mockResolvedValue({
      data: {
        totalEarningsPaise: 27482, pendingPayoutPaise: 27482, incentivesTotalPaise: 0, deductionsTotalPaise: 278,
        baseTotalPaise: 19840, extensionsTotalPaise: 7920, completedJobsCount: 1,
        weeklyBreakdown: [], recentJobs: [],
      },
    });
    const tree = await mount(<PartnerEarningsScreen />);
    const t = allText(tree);
    expect(t).toContain("+₹198.40");
    expect(t).toContain("+₹79.20");
    act(() => tree.unmount());
  });

  it("flags jobs the server marks as dataIncomplete", async () => {
    mockGetJobs.mockResolvedValue({
      data: [{ assignmentId: "A2", bookingId: "ZA-X", status: "COMPLETED", serviceName: "Household Service", dataIncomplete: true }],
      pagination: { page: 1, totalPages: 1 },
    });
    const tree = await mount(<PartnerHistoryScreen />);
    expect(allText(tree)).toContain("Some booking details are missing for this visit.");
    act(() => tree.unmount());
  });
});
