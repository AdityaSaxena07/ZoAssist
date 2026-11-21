import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";
import { AppState, Text } from "react-native";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);
const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn() }),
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
jest.mock("@/ui/tokens", () => ({
  BRAND: "#0D5C58", BRAND_DARK: "#0A4643", BRAND_LIGHT: "#E6F4F1", CARD: "#FFFFFF",
  INK: "#0F172A", LINE: "#E2E8F0", MUTED: "#64748B", SURFACE: "#F8FAFC",
  triggerHaptic: () => {},
}));

const mockGetDashboard = jest.fn();
const mockAcceptJob = jest.fn();
const mockRejectJob = jest.fn();
jest.mock("@/lib/api", () => ({
  // Same constructor signature as the real ApiError(message, status, code).
  ApiError: function ApiError(this: any, message: string, status: number, code?: string) {
    this.message = message;
    this.status = status;
    this.code = code;
  },
  partnerApi: {
    getDashboard: (...a: unknown[]) => mockGetDashboard(...a),
    acceptJob: (...a: unknown[]) => mockAcceptJob(...a),
    rejectJob: (...a: unknown[]) => mockRejectJob(...a),
    setAvailability: jest.fn(),
  },
}));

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
  expiresAt: new Date(Date.now() + 40_000).toISOString(),
  remainingSeconds: 40,
};

const mockStore: any = {};
jest.mock("@/store", () => ({ usePartnerStore: () => mockStore }));

import { ApiError } from "@/lib/api";
import { PartnerAcceptanceModal } from "../ui/PartnerAcceptanceModal";
import PartnerDashboardScreen from "../../app/partner/dashboard";
import { offerGoneMessage } from "../lib/partner-job";

function apiError(status: number, code?: string) {
  return new (ApiError as any)("server said no", status, code);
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

describe("offerGoneMessage", () => {
  it("maps the accept/reject failure codes that mean the offer no longer exists", () => {
    expect(offerGoneMessage(410, "accept")).toMatch(/expired/);
    expect(offerGoneMessage(409, "accept")).toMatch(/another specialist/);
    expect(offerGoneMessage(404, "reject")).toMatch(/no longer available/);
    expect(offerGoneMessage(500, "accept")).toBeNull();
    expect(offerGoneMessage(403, "accept")).toBeNull();
  });
});

describe("dashboard offer flow", () => {
  let appStateSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    Object.assign(mockStore, {
      partnerToken: "partner-session",
      partner: { fullName: "Priya", primaryService: "utensil-washing", verificationStatus: "APPROVED" },
      isOnline: true,
      pendingOffer: offer,
      activeJob: null,
      todayEarningsPaise: 0,
      todayCompletedCount: 0,
      setOnlineStatus: jest.fn(),
      setPendingOffer: jest.fn(),
      setActiveJob: jest.fn(),
      setTodayStats: jest.fn(),
      setWeeklyStats: jest.fn(),
      clearPartnerSession: jest.fn(),
    });
    mockGetDashboard.mockReturnValue(new Promise(() => {})); // keep the screen on the offer
    appStateSpy = jest.spyOn(AppState, "addEventListener").mockImplementation((() => ({ remove: jest.fn() })) as any);
  });
  afterEach(() => appStateSpy.mockRestore());

  async function renderAndGetModal() {
    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(<PartnerDashboardScreen />);
    });
    return { tree, modal: () => tree.root.findByType(PartnerAcceptanceModal) };
  }

  it("closes an offer that expired on the server, explains why and re-syncs", async () => {
    mockAcceptJob.mockRejectedValue(apiError(410, "OFFER_EXPIRED"));
    const { tree, modal } = await renderAndGetModal();
    const callsBefore = mockGetDashboard.mock.calls.length;
    await act(async () => {
      await modal().props.onAccept("ZA-OFFER-1");
    });
    expect(mockStore.setPendingOffer).toHaveBeenCalledWith(null);
    expect(modal().props.visible).toBe(false);
    expect(allText(tree)).toContain("That offer expired before it could be accepted.");
    expect(mockGetDashboard.mock.calls.length).toBeGreaterThan(callsBefore);
    expect(mockPush).not.toHaveBeenCalled();
    act(() => tree.unmount());
  });

  it("tells the partner when another specialist took the job", async () => {
    mockAcceptJob.mockRejectedValue(apiError(409, "ALREADY_ACCEPTED"));
    const { tree, modal } = await renderAndGetModal();
    await act(async () => {
      await modal().props.onAccept("ZA-OFFER-1");
    });
    expect(allText(tree)).toContain("taken by another specialist");
    act(() => tree.unmount());
  });

  it("closes the offer when declining fails because it had already closed", async () => {
    mockRejectJob.mockRejectedValue(apiError(404));
    const { tree, modal } = await renderAndGetModal();
    await act(async () => {
      await modal().props.onReject("ZA-OFFER-1");
    });
    expect(modal().props.visible).toBe(false);
    expect(allText(tree)).toContain("That offer is no longer available.");
    act(() => tree.unmount());
  });

  it("leaves other failures to the offer modal so the partner can retry", async () => {
    mockAcceptJob.mockRejectedValue(apiError(500));
    const { tree, modal } = await renderAndGetModal();
    let thrown: unknown = null;
    await act(async () => {
      try {
        await modal().props.onAccept("ZA-OFFER-1");
      } catch (e) {
        thrown = e;
      }
    });
    expect(thrown).not.toBeNull();
    expect(tree.root.findAll((n: any) => n.props.testID === "partner-offer-notice")).toHaveLength(0);
    act(() => tree.unmount());
  });
});

describe("offerGoneMessage — Stage 47 accept conflict codes", () => {
  const { offerGoneMessage } = require("../lib/partner-job");
  it("says plainly when another specialist won the race", () => {
    expect(offerGoneMessage(409, "accept", "OFFER_TAKEN")).toBe("Another specialist accepted this job first.");
  });
  it("explains a worker who already has an active job", () => {
    expect(offerGoneMessage(409, "accept", "ALREADY_ASSIGNED")).toMatch(/already have an active job/);
  });
  it("keeps the generic 409 message for unknown codes", () => {
    expect(offerGoneMessage(409, "accept")).toMatch(/no longer available/);
  });
});
