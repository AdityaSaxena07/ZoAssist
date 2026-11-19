/**
 * TSK-WORKER-APP-003: partner dashboard, history and earnings send the partner's
 * own token on every request, fail closed without one, end the session on 401,
 * and show only a server-established rating.
 *
 * Why the explicit token matters: when a partner call has no token, api.ts falls
 * back to other stored credentials (a customer session on the same device). So a
 * screen that omits the token, or sends a blank one, must make no request at all.
 */
import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";
import { AppState, Switch, Text } from "react-native";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);

// expo-router's router is a stable object; no useRootNavigationState, so
// useRedirectWhen treats navigation as ready and redirects immediately.
const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
jest.mock("expo-router", () => ({
  useRouter: () => mockRouter,
  useFocusEffect: () => {},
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

// The offer modal is replaced by a probe that exposes its accept/reject handlers.
let mockModalProps: any = null;
jest.mock("@/ui/PartnerAcceptanceModal", () => ({
  PartnerAcceptanceModal: (props: any) => {
    mockModalProps = props;
    return null;
  },
}));

const mockApi = {
  getDashboard: jest.fn(),
  setAvailability: jest.fn(),
  acceptJob: jest.fn(),
  rejectJob: jest.fn(),
  getJobs: jest.fn(),
  getEarnings: jest.fn(),
};
jest.mock("@/lib/api", () => {
  class ApiError extends Error {
    status: number;
    constructor(message: string, status: number) {
      super(message);
      this.status = status;
    }
  }
  return {
    ApiError,
    partnerApi: {
      getDashboard: (...a: unknown[]) => mockApi.getDashboard(...a),
      setAvailability: (...a: unknown[]) => mockApi.setAvailability(...a),
      acceptJob: (...a: unknown[]) => mockApi.acceptJob(...a),
      rejectJob: (...a: unknown[]) => mockApi.rejectJob(...a),
      getJobs: (...a: unknown[]) => mockApi.getJobs(...a),
      getEarnings: (...a: unknown[]) => mockApi.getEarnings(...a),
    },
  };
});

const mockStore: any = {};
function resetStore(partnerToken: string | null) {
  Object.assign(mockStore, {
    partnerToken,
    // A stale login-time rating in the store must never reach the screen.
    partner: { fullName: "Priya", primaryService: "utensil-washing", verificationStatus: "APPROVED", rating: 4.9 },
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
  });
}
jest.mock("@/store", () => ({ usePartnerStore: () => mockStore }));

import { ApiError } from "@/lib/api";
import PartnerDashboardScreen from "../../app/partner/dashboard";
import PartnerHistoryScreen from "../../app/partner/history";
import PartnerEarningsScreen from "../../app/partner/earnings";

const TOKEN = "partner-jwt-abc";

const EARNINGS = {
  partnerUid: "P1",
  totalEarningsPaise: 0,
  pendingPayoutPaise: 0,
  completedJobsCount: 0,
  incentivesTotalPaise: 0,
  deductionsTotalPaise: 0,
  weeklyBreakdown: [],
  recentJobs: [],
};

function dashboardWith(performance: any) {
  return {
    data: {
      partner: { isOnline: true, verificationStatus: "APPROVED" },
      pendingOffer: null,
      activeJob: null,
      todayStats: { completedCount: 0, earningsPaise: 0 },
      ...(performance === undefined ? {} : { performance }),
    },
  };
}

function unauthorized() {
  return new (ApiError as any)("Session expired", 401);
}

async function render(element: React.ReactElement) {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {
    tree = renderer.create(element);
  });
  await act(async () => {
    await Promise.resolve();
  });
  return tree;
}

function allText(tree: renderer.ReactTestRenderer): string {
  return tree.root
    .findAllByType(Text)
    .map((n: any) => {
      const c = n.props.children;
      return Array.isArray(c) ? c.join("") : String(c ?? "");
    })
    .join(" | ");
}

function ratingCard(tree: renderer.ReactTestRenderer) {
  const card = tree.root.find((n: any) => n.props.testID === "partner-rating-card" && typeof n.type !== "string");
  return card
    .findAllByType(Text)
    .map((n: any) => String(n.props.children));
}

let appStateSpy: jest.SpyInstance;
let mounted: renderer.ReactTestRenderer[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  mockModalProps = null;
  resetStore(TOKEN);
  mockApi.getDashboard.mockResolvedValue(dashboardWith(undefined));
  mockApi.setAvailability.mockResolvedValue({ data: { isOnline: false } });
  mockApi.acceptJob.mockResolvedValue({ data: { assignmentId: "A1", bookingId: "BK-1" } });
  mockApi.rejectJob.mockResolvedValue({ data: {} });
  mockApi.getJobs.mockResolvedValue({ data: [] });
  mockApi.getEarnings.mockResolvedValue({ data: EARNINGS });
  appStateSpy = jest.spyOn(AppState, "addEventListener").mockImplementation((() => ({ remove: jest.fn() })) as any);
  mounted = [];
});

afterEach(() => {
  mounted.forEach((t) => act(() => t.unmount()));
  appStateSpy.mockRestore();
});

async function mount(element: React.ReactElement) {
  const tree = await render(element);
  mounted.push(tree);
  return tree;
}

describe("partner dashboard: explicit partner token", () => {
  it("sends the trimmed partner token on dashboard, availability, accept and reject", async () => {
    resetStore(`  ${TOKEN}  `);
    const tree = await mount(<PartnerDashboardScreen />);

    expect(mockApi.getDashboard).toHaveBeenCalled();
    for (const call of mockApi.getDashboard.mock.calls) expect(call).toEqual([TOKEN]);

    await act(async () => {
      await tree.root.findByType(Switch).props.onValueChange(false);
    });
    expect(mockApi.setAvailability).toHaveBeenCalledWith(false, TOKEN);

    await act(async () => {
      await mockModalProps.onAccept("BK-1");
    });
    expect(mockApi.acceptJob).toHaveBeenCalledWith("BK-1", TOKEN);

    await act(async () => {
      await mockModalProps.onReject("BK-2");
    });
    expect(mockApi.rejectJob).toHaveBeenCalledWith("BK-2", "Partner declined via mobile UI", TOKEN);
  });

  it("makes no request and redirects to partner login when the token is missing", async () => {
    resetStore(null);
    await mount(<PartnerDashboardScreen />);

    expect(mockApi.getDashboard).not.toHaveBeenCalled();
    expect(mockRouter.replace).toHaveBeenCalledWith("/partner/login");
    // Nothing to clear; clearing before rehydration could overwrite a stored session.
    expect(mockStore.clearPartnerSession).not.toHaveBeenCalled();
  });

  it("treats a blank token as no session: no request, session cleared, partner login", async () => {
    resetStore("   ");
    const tree = await mount(<PartnerDashboardScreen />);

    expect(mockApi.getDashboard).not.toHaveBeenCalled();
    expect(mockStore.clearPartnerSession).toHaveBeenCalled();
    expect(mockRouter.replace).toHaveBeenCalledWith("/partner/login");

    // Controls stay fail-closed too: no availability, accept or reject requests.
    await act(async () => {
      await tree.root.findByType(Switch).props.onValueChange(false);
      await mockModalProps.onAccept("BK-1");
      await mockModalProps.onReject("BK-1");
    });
    expect(mockApi.setAvailability).not.toHaveBeenCalled();
    expect(mockApi.acceptJob).not.toHaveBeenCalled();
    expect(mockApi.rejectJob).not.toHaveBeenCalled();
  });

  it("clears the session and goes to partner login when the dashboard returns 401", async () => {
    mockApi.getDashboard.mockRejectedValue(unauthorized());
    await mount(<PartnerDashboardScreen />);

    expect(mockStore.clearPartnerSession).toHaveBeenCalled();
    expect(mockRouter.replace).toHaveBeenCalledWith("/partner/login");
  });

  it("clears the session on 401 from availability, accept and reject", async () => {
    const tree = await mount(<PartnerDashboardScreen />);
    expect(mockStore.clearPartnerSession).not.toHaveBeenCalled();

    mockApi.setAvailability.mockRejectedValueOnce(unauthorized());
    await act(async () => {
      await tree.root.findByType(Switch).props.onValueChange(false);
    });
    expect(mockStore.clearPartnerSession).toHaveBeenCalledTimes(1);
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/partner/login");
    // The expired session is not shown as a shift error.
    expect(allText(tree)).not.toContain("Session expired");

    mockApi.acceptJob.mockRejectedValueOnce(unauthorized());
    await act(async () => {
      await mockModalProps.onAccept("BK-1");
    });
    expect(mockStore.clearPartnerSession).toHaveBeenCalledTimes(2);

    mockApi.rejectJob.mockRejectedValueOnce(unauthorized());
    await act(async () => {
      await mockModalProps.onReject("BK-1");
    });
    expect(mockStore.clearPartnerSession).toHaveBeenCalledTimes(3);
    expect(mockRouter.push).not.toHaveBeenCalledWith("/partner/active-job");
  });
});

describe("partner dashboard: honest rating", () => {
  it("shows New Specialist, never 4.9, when the server has no established rating", async () => {
    mockApi.getDashboard.mockResolvedValue(
      dashboardWith({ rating: null, reviewCount: 0, completedBookings: 0, completionRate: null, onTimeRate: null, hasEstablishedRating: false }),
    );
    const tree = await mount(<PartnerDashboardScreen />);

    expect(ratingCard(tree)).toEqual(["New Specialist", "No ratings yet"]);
    expect(allText(tree)).not.toContain("4.9");
  });

  it("hides a numeric rating the server marks as not established", async () => {
    mockApi.getDashboard.mockResolvedValue(
      dashboardWith({ rating: 4.9, reviewCount: 48, hasEstablishedRating: false }),
    );
    const tree = await mount(<PartnerDashboardScreen />);

    expect(ratingCard(tree)).toEqual(["New Specialist", "No ratings yet"]);
    expect(allText(tree)).not.toContain("4.9");
  });

  it("shows an established rating exactly as sent, with its review count", async () => {
    mockApi.getDashboard.mockResolvedValue(
      dashboardWith({ rating: 4.67, reviewCount: 12, hasEstablishedRating: true }),
    );
    const tree = await mount(<PartnerDashboardScreen />);

    expect(ratingCard(tree)).toEqual(["4.67", "Rating (12)"]);
  });

  it("shows a dash, not the stored login rating, before the first sync", async () => {
    mockApi.getDashboard.mockReturnValue(new Promise(() => {})); // never resolves
    const tree = await mount(<PartnerDashboardScreen />);

    expect(ratingCard(tree)).toEqual(["—", "Rating"]);
    expect(allText(tree)).not.toContain("4.9");
  });

  it("never displays completion or on-time rates, even from a legacy payload", async () => {
    mockApi.getDashboard.mockResolvedValue(
      dashboardWith({ rating: 4.5, reviewCount: 3, hasEstablishedRating: true, completionRate: 98, onTimeRate: 99 }),
    );
    const tree = await mount(<PartnerDashboardScreen />);
    const text = allText(tree);

    expect(text).not.toMatch(/98\s*%|99\s*%/);
    expect(text).not.toMatch(/completion rate|on-time/i);
  });
});

describe("partner history: explicit partner token", () => {
  it("sends the partner token with the jobs query", async () => {
    await mount(<PartnerHistoryScreen />);
    expect(mockApi.getJobs).toHaveBeenCalledWith({ status: "COMPLETED", limit: 50 }, TOKEN);
  });

  it.each([
    ["missing", null, false],
    ["blank", "  ", true],
  ])("makes no request and redirects to login when the token is %s", async (_label, token, cleared) => {
    resetStore(token as string | null);
    await mount(<PartnerHistoryScreen />);

    expect(mockApi.getJobs).not.toHaveBeenCalled();
    expect(mockRouter.replace).toHaveBeenCalledWith("/partner/login");
    expect(mockStore.clearPartnerSession).toHaveBeenCalledTimes(cleared ? 1 : 0);
  });

  it("clears the session and goes to partner login on 401", async () => {
    mockApi.getJobs.mockRejectedValue(unauthorized());
    const tree = await mount(<PartnerHistoryScreen />);

    expect(mockStore.clearPartnerSession).toHaveBeenCalled();
    expect(mockRouter.replace).toHaveBeenCalledWith("/partner/login");
    expect(allText(tree)).not.toContain("Session expired");
  });
});

describe("partner earnings: explicit partner token", () => {
  it("sends the partner token with the earnings request", async () => {
    await mount(<PartnerEarningsScreen />);
    expect(mockApi.getEarnings).toHaveBeenCalledWith(TOKEN);
  });

  it.each([
    ["missing", null, false],
    ["blank", "  ", true],
  ])("makes no request and redirects to login when the token is %s", async (_label, token, cleared) => {
    resetStore(token as string | null);
    await mount(<PartnerEarningsScreen />);

    expect(mockApi.getEarnings).not.toHaveBeenCalled();
    expect(mockRouter.replace).toHaveBeenCalledWith("/partner/login");
    expect(mockStore.clearPartnerSession).toHaveBeenCalledTimes(cleared ? 1 : 0);
  });

  it("clears the session and goes to partner login on 401", async () => {
    mockApi.getEarnings.mockRejectedValue(unauthorized());
    const tree = await mount(<PartnerEarningsScreen />);

    expect(mockStore.clearPartnerSession).toHaveBeenCalled();
    expect(mockRouter.replace).toHaveBeenCalledWith("/partner/login");
    expect(allText(tree)).not.toContain("Session expired");
  });
});
