import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";
import { Alert, AppState, Text } from "react-native";

/**
 * TSK-SUBSCRIPTION-EXTENSION-LIFECYCLE-001 (Stage 50) — customer mobile:
 *  - Active Subscription card on the Plans screen (pause / resume / cancel)
 *  - Partner-requested extension review card on the booking screen (accept / decline)
 */

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);
jest.mock("expo-router", () => {
  const ReactInner = require("react");
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
  return {
    useRouter: () => router,
    useLocalSearchParams: () => ({ bookingId: "ZA-S50-1" }),
    useFocusEffect: (cb: () => void | (() => void)) => {
      ReactInner.useEffect(() => {
        const cleanup = cb();
        return () => {
          if (typeof cleanup === "function") cleanup();
        };
      }, [cb]);
    },
  };
});
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("react-native-safe-area-context", () => {
  const { View } = require("react-native");
  return { SafeAreaView: View };
});
jest.mock("@/ui", () => {
  const { View } = require("react-native");
  return {
    BRAND: "#0D5C58",
    INK: "#0F172A",
    LINE: "#E2E8F0",
    MUTED: "#64748B",
    Card: ({ children, style }: any) => <View style={style}>{children}</View>,
    InteractiveTileMap: (props: any) => <View testID="tile-map" {...props} />,
    errorMessage: (_e: unknown, fallback = "error") => fallback,
  };
});
jest.mock("@/lib/checkout-payment", () => ({
  isGatewayUnavailableError: () => false,
  loadRazorpayWebCheckout: jest.fn(),
  payForBooking: jest.fn(),
}));

const mockPause = jest.fn();
const mockResume = jest.fn();
const mockCancel = jest.fn();
const mockApprove = jest.fn();
const mockDecline = jest.fn();
jest.mock("@/lib/api", () => ({
  BASE_URL: "http://localhost:4000/v1",
  ApiError: function ApiError(this: any, message: string, httpStatus: number, code?: string) {
    this.message = message;
    this.status = httpStatus;
    this.code = code;
  },
  subscriptionsApi: {
    getPlans: jest.fn(),
    getPacks: jest.fn(),
    getMyPasses: jest.fn(),
    getPartners: jest.fn(),
    getMySubscriptions: jest.fn(),
    pause: (...a: unknown[]) => mockPause(...a),
    resume: (...a: unknown[]) => mockResume(...a),
    cancel: (...a: unknown[]) => mockCancel(...a),
  },
  bookingApi: {
    getById: jest.fn(),
    approveExtension: (...a: unknown[]) => mockApprove(...a),
    declineExtension: (...a: unknown[]) => mockDecline(...a),
  },
  paymentApi: {},
  availabilityApi: { getSlots: jest.fn(() => Promise.resolve({ data: [] })) },
}));
jest.mock("@/store", () => ({
  useAuthStore: () => ({ firebaseToken: "customer-session", uid: "USR-S50", isLoading: false }),
  useLocationStore: () => ({ selectedAddress: null, activeServiceArea: null }),
}));

/** Per-queryKey fake server state for useQuery. */
const mockQueryData: Record<string, any> = {};
const mockRefetchers: Record<string, jest.Mock> = {};
const mockInvalidate = jest.fn();
jest.mock("@tanstack/react-query", () => ({
  useQuery: (opts: any) => {
    const key = String(opts.queryKey?.[0]);
    if (!mockRefetchers[key]) mockRefetchers[key] = jest.fn(() => Promise.resolve());
    return { data: mockQueryData[key], isLoading: false, error: null, dataUpdatedAt: 0, refetch: mockRefetchers[key] };
  },
  useQueryClient: () => ({ invalidateQueries: mockInvalidate }),
}));

import PlansScreen from "../../app/plans/index";
import BookingDetailsScreen from "../../app/booking/[bookingId]";
import { ActiveSubscriptionCard, manageableSubscriptions, type CustomerSubscription } from "../ui/ActiveSubscriptionCard";
import { PendingExtensionCard, findPendingPartnerExtension, type BookingExtension } from "../ui/PendingExtensionCard";

// ─── helpers ──────────────────────────────────────────────────────────────────

function subscription(overrides: Partial<CustomerSubscription> = {}): CustomerSubscription {
  return {
    _id: "sub-s50-1",
    planName: "Weekly Home Care",
    status: "ACTIVE",
    billingFrequency: "WEEKLY",
    visitsTotal: 8,
    visitsCompleted: 3,
    preferredSlot: "09:00 AM",
    pricePaise: 349900,
    assignedPartner: { name: "Sunita Devi", rating: 4.8 },
    ...overrides,
  };
}

function pendingExtension(overrides: Partial<BookingExtension> = {}): BookingExtension {
  return {
    extensionId: "EXT-S50-1",
    durationMinutes: 30,
    totalAdditionalPaise: 13900,
    previousWindowEnd: "12:00",
    newWindowEnd: "12:30",
    requestedBy: "PARTNER",
    status: "PENDING",
    reason: "Kitchen needs deep degreasing",
    ...overrides,
  };
}

function bookingData(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      id: "ZA-S50-1",
      bookingId: "ZA-S50-1",
      status: "IN_PROGRESS",
      paymentStatus: "PAID",
      scheduledDate: "2026-11-29",
      scheduledWindowStart: "10:00",
      scheduledWindowEnd: "12:00",
      totalPaise: 49900,
      subtotalPaise: 49900,
      items: [{ serviceName: "Housekeeping", taskOptionName: "2 hours", qty: 1, linePaise: 49900 }],
      address: { label: "Home", flatOrHouse: "B-502", locality: "Alpha 1", city: "Greater Noida" },
      assignedPartner: { name: "Sunita Devi", partnerUid: "ptr-1" },
      extensions: [pendingExtension()],
      ...overrides,
    },
  };
}

function mount(el: React.ReactElement) {
  let tree!: renderer.ReactTestRenderer;
  act(() => {
    tree = renderer.create(el);
  });
  return tree;
}

function allText(tree: renderer.ReactTestRenderer): string {
  return tree.root
    .findAllByType(Text)
    .map((t: any) => {
      const c = t.props.children;
      return Array.isArray(c) ? c.filter((x: unknown) => typeof x === "string" || typeof x === "number").join("") : String(c);
    })
    .join(" | ");
}

const byId = (tree: renderer.ReactTestRenderer, id: string) =>
  tree.root.findAll((n: any) => n.props.testID === id && typeof n.props.onPress === "function")[0] ??
  tree.root.findAll((n: any) => n.props.testID === id)[0];
const has = (tree: renderer.ReactTestRenderer, id: string) => tree.root.findAll((n: any) => n.props.testID === id).length > 0;
/** Text rendered by the element with this testID (itself a Text, or the Texts inside it). */
const textOf = (tree: renderer.ReactTestRenderer, id: string) => {
  const node = tree.root.findAll((n: any) => n.props.testID === id)[0];
  const texts = node.type === Text ? [node] : node.findAllByType(Text);
  return texts
    .map((t: any) => {
      const c = t.props.children;
      return Array.isArray(c) ? c.join("") : String(c);
    })
    .join("");
};

async function press(tree: renderer.ReactTestRenderer, id: string) {
  await act(async () => {
    byId(tree, id).props.onPress();
    jest.runOnlyPendingTimers();
  });
}

/** Presses the named button of the most recent Alert.alert confirmation. */
async function chooseAlertButton(alertSpy: jest.SpyInstance, text: string) {
  const call = alertSpy.mock.calls[alertSpy.mock.calls.length - 1];
  const buttons = (call?.[2] ?? []) as { text: string; onPress?: () => void }[];
  const btn = buttons.find((b) => b.text === text);
  if (!btn) throw new Error(`No alert button "${text}" in ${JSON.stringify(buttons.map((b) => b.text))}`);
  await act(async () => {
    btn.onPress?.();
    jest.runOnlyPendingTimers();
  });
}

let alertSpy: jest.SpyInstance;
let appStateSpy: jest.SpyInstance;

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  for (const k of Object.keys(mockQueryData)) delete mockQueryData[k];
  for (const k of Object.keys(mockRefetchers)) delete mockRefetchers[k];
  alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  appStateSpy = jest.spyOn(AppState, "addEventListener").mockImplementation((() => ({ remove: jest.fn() })) as any);
  mockPause.mockResolvedValue({ data: { status: "PAUSED" } });
  mockResume.mockResolvedValue({ data: { status: "ACTIVE" } });
  mockCancel.mockResolvedValue({ data: { status: "CANCELLED" }, cancelledVisitsCount: 5 });
  mockApprove.mockResolvedValue({ data: { extension: { status: "APPROVED" } } });
  mockDecline.mockResolvedValue({ data: { extension: { status: "REJECTED" } } });
});
afterEach(() => {
  act(() => {
    jest.runOnlyPendingTimers();
  });
  jest.useRealTimers();
  alertSpy.mockRestore();
  appStateSpy.mockRestore();
});

// ─── Active Subscription card ─────────────────────────────────────────────────

describe("Active Subscription card", () => {
  it("renders plan, ACTIVE badge, cadence, remaining visits and specialist", () => {
    const tree = mount(<ActiveSubscriptionCard subscription={subscription()} token="tok" onChanged={jest.fn()} />);
    const t = allText(tree);
    expect(t).toContain("Weekly Home Care");
    expect(textOf(tree, "subscription-status-badge")).toBe("ACTIVE");
    expect(t).toContain("Weekly billing");
    expect(textOf(tree, "subscription-visits")).toBe("5 of 8 visits remaining");
    expect(t).toContain("Sunita Devi");
    expect(has(tree, "subscription-pause")).toBe(true);
    expect(has(tree, "subscription-resume")).toBe(false);
    expect(has(tree, "subscription-cancel")).toBe(true);
  });

  it("PAUSED shows the amber badge and Resume instead of Pause", () => {
    const tree = mount(
      <ActiveSubscriptionCard subscription={subscription({ status: "PAUSED" })} token="tok" onChanged={jest.fn()} />,
    );
    expect(textOf(tree, "subscription-status-badge")).toBe("PAUSED");
    const badge = tree.root.findAll((n: any) => n.props.testID === "subscription-status-badge")[0];
    expect(JSON.stringify(badge.props.style)).toContain("#FEF3C7");
    expect(has(tree, "subscription-resume")).toBe(true);
    expect(has(tree, "subscription-pause")).toBe(false);
  });

  it("Pause asks for confirmation, calls the API with id + token, then refetches", async () => {
    const onChanged = jest.fn();
    const tree = mount(<ActiveSubscriptionCard subscription={subscription()} token="tok" onChanged={onChanged} />);
    await press(tree, "subscription-pause");
    expect(alertSpy).toHaveBeenCalledWith("Pause plan?", expect.any(String), expect.any(Array));
    expect(mockPause).not.toHaveBeenCalled();
    await chooseAlertButton(alertSpy, "Pause Plan");
    expect(mockPause).toHaveBeenCalledWith("sub-s50-1", "tok");
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("dismissing the confirmation does nothing", async () => {
    const onChanged = jest.fn();
    const tree = mount(<ActiveSubscriptionCard subscription={subscription()} token="tok" onChanged={onChanged} />);
    await press(tree, "subscription-cancel");
    await chooseAlertButton(alertSpy, "Keep Plan");
    expect(mockCancel).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("Resume calls the resume API and refetches", async () => {
    const onChanged = jest.fn();
    const tree = mount(
      <ActiveSubscriptionCard subscription={subscription({ status: "PAUSED" })} token="tok" onChanged={onChanged} />,
    );
    await press(tree, "subscription-resume");
    await chooseAlertButton(alertSpy, "Resume Plan");
    expect(mockResume).toHaveBeenCalledWith("sub-s50-1", "tok");
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("Cancel is destructive-confirmed, calls cancel(id, undefined, token) and reports visits cancelled", async () => {
    const onChanged = jest.fn();
    const tree = mount(<ActiveSubscriptionCard subscription={subscription()} token="tok" onChanged={onChanged} />);
    await press(tree, "subscription-cancel");
    const buttons = alertSpy.mock.calls[alertSpy.mock.calls.length - 1][2];
    expect(buttons.find((b: any) => b.text === "Cancel Plan").style).toBe("destructive");
    await chooseAlertButton(alertSpy, "Cancel Plan");
    expect(mockCancel).toHaveBeenCalledWith("sub-s50-1", undefined, "tok");
    expect(alertSpy).toHaveBeenLastCalledWith("Plan cancelled", "5 upcoming visits cancelled.");
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("shows the server's error and still refetches when an action is rejected", async () => {
    const { ApiError } = jest.requireMock("@/lib/api");
    mockPause.mockRejectedValueOnce(new ApiError("Only an active subscription can be paused.", 409, "SUBSCRIPTION_NOT_ACTIVE"));
    const onChanged = jest.fn();
    const tree = mount(<ActiveSubscriptionCard subscription={subscription()} token="tok" onChanged={onChanged} />);
    await press(tree, "subscription-pause");
    await chooseAlertButton(alertSpy, "Pause Plan");
    expect(alertSpy).toHaveBeenLastCalledWith("Couldn't update your plan", expect.any(String));
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("ignores a second confirmation while the first action is in flight", async () => {
    let release!: () => void;
    mockPause.mockImplementationOnce(() => new Promise((r) => (release = () => r({ data: {} }))));
    const tree = mount(<ActiveSubscriptionCard subscription={subscription()} token="tok" onChanged={jest.fn()} />);
    await press(tree, "subscription-pause");
    await chooseAlertButton(alertSpy, "Pause Plan");
    expect(byId(tree, "subscription-pause").props.disabled).toBe(true);
    expect(byId(tree, "subscription-cancel").props.disabled).toBe(true);
    await press(tree, "subscription-cancel");
    expect(mockCancel).not.toHaveBeenCalled();
    await act(async () => release());
    expect(mockPause).toHaveBeenCalledTimes(1);
  });

  it("manageableSubscriptions keeps only ACTIVE and PAUSED plans", () => {
    const list = [
      subscription({ _id: "a", status: "ACTIVE" }),
      subscription({ _id: "b", status: "PAUSED" }),
      subscription({ _id: "c", status: "CANCELLED" }),
      subscription({ _id: "d", status: "PENDING" }),
      subscription({ _id: "e", status: "COMPLETED" }),
    ];
    expect(manageableSubscriptions(list).map((s) => s._id)).toEqual(["a", "b"]);
    expect(manageableSubscriptions(undefined)).toEqual([]);
  });
});

describe("Plans screen subscription management", () => {
  it("renders a card per active/paused subscription from GET /subscriptions/my and refetches after an action", async () => {
    mockQueryData["my-subscriptions"] = {
      data: [
        subscription({ _id: "sub-active", planName: "Weekly Home Care" }),
        subscription({ _id: "sub-paused", planName: "Monthly Cook", status: "PAUSED", billingFrequency: "MONTHLY" }),
        subscription({ _id: "sub-cancelled", planName: "Old Plan", status: "CANCELLED" }),
      ],
    };
    const tree = mount(<PlansScreen />);
    expect(has(tree, "active-subscription-sub-active")).toBe(true);
    expect(has(tree, "active-subscription-sub-paused")).toBe(true);
    expect(has(tree, "active-subscription-sub-cancelled")).toBe(false);

    const pausedCard = tree.root.findAll((n: any) => n.props.testID === "active-subscription-sub-paused")[0];
    const resumeBtn = pausedCard.findAll((n: any) => n.props.testID === "subscription-resume" && typeof n.props.onPress === "function")[0];
    await act(async () => resumeBtn.props.onPress());
    await chooseAlertButton(alertSpy, "Resume Plan");
    expect(mockResume).toHaveBeenCalledWith("sub-paused", "customer-session");
    expect(mockRefetchers["my-subscriptions"]).toHaveBeenCalled();
  });

  it("renders no subscription card when the customer has none", () => {
    mockQueryData["my-subscriptions"] = { data: [] };
    const tree = mount(<PlansScreen />);
    expect(tree.root.findAll((n: any) => String(n.props.testID ?? "").startsWith("active-subscription-"))).toHaveLength(0);
  });
});

// ─── Partner-requested extension card ─────────────────────────────────────────

describe("Pending extension review card", () => {
  it("findPendingPartnerExtension only surfaces a PENDING partner request during IN_PROGRESS", () => {
    expect(findPendingPartnerExtension(bookingData().data)?.extensionId).toBe("EXT-S50-1");
    expect(findPendingPartnerExtension(bookingData({ status: "PARTNER_ARRIVED" }).data)).toBeNull();
    expect(findPendingPartnerExtension(bookingData({ extensions: [pendingExtension({ requestedBy: "CUSTOMER" })] }).data)).toBeNull();
    expect(findPendingPartnerExtension(bookingData({ extensions: [pendingExtension({ status: "REJECTED" })] }).data)).toBeNull();
    expect(findPendingPartnerExtension(null)).toBeNull();
  });

  it("shows duration, reason, formatted price and new finish time", () => {
    const tree = mount(
      <PendingExtensionCard bookingId="ZA-S50-1" extension={pendingExtension()} token="tok" onResolved={jest.fn()} />,
    );
    const t = allText(tree);
    expect(t).toContain("Specialist Requested Extra Time");
    expect(textOf(tree, "pending-extension-duration")).toBe("+30 min");
    expect(textOf(tree, "pending-extension-reason")).toBe("Kitchen needs deep degreasing");
    expect(textOf(tree, "pending-extension-price")).toMatch(/139/);
    expect(textOf(tree, "pending-extension-window")).toBe("12:30");
  });

  it("Accept & Extend approves the extension and refreshes the booking", async () => {
    const onResolved = jest.fn();
    const tree = mount(
      <PendingExtensionCard bookingId="ZA-S50-1" extension={pendingExtension()} token="tok" onResolved={onResolved} />,
    );
    await press(tree, "pending-extension-approve");
    expect(mockApprove).toHaveBeenCalledWith("ZA-S50-1", "EXT-S50-1", "tok");
    expect(mockDecline).not.toHaveBeenCalled();
    expect(onResolved).toHaveBeenCalledTimes(1);
  });

  it("Decline declines the extension and refreshes the booking", async () => {
    const onResolved = jest.fn();
    const tree = mount(
      <PendingExtensionCard bookingId="ZA-S50-1" extension={pendingExtension()} token="tok" onResolved={onResolved} />,
    );
    await press(tree, "pending-extension-decline");
    expect(mockDecline).toHaveBeenCalledWith("ZA-S50-1", "EXT-S50-1", undefined, "tok");
    expect(mockApprove).not.toHaveBeenCalled();
    expect(onResolved).toHaveBeenCalledTimes(1);
  });

  it("disables both buttons while a decision is in flight (no double submit)", async () => {
    let release!: () => void;
    mockApprove.mockImplementationOnce(() => new Promise((r) => (release = () => r({ data: {} }))));
    const tree = mount(
      <PendingExtensionCard bookingId="ZA-S50-1" extension={pendingExtension()} token="tok" onResolved={jest.fn()} />,
    );
    await press(tree, "pending-extension-approve");
    expect(byId(tree, "pending-extension-approve").props.disabled).toBe(true);
    expect(byId(tree, "pending-extension-decline").props.disabled).toBe(true);
    await press(tree, "pending-extension-decline");
    await press(tree, "pending-extension-approve");
    await act(async () => release());
    expect(mockApprove).toHaveBeenCalledTimes(1);
    expect(mockDecline).not.toHaveBeenCalled();
  });

  it("reports a server rejection (e.g. service no longer in progress) and still refreshes", async () => {
    const { ApiError } = jest.requireMock("@/lib/api");
    mockApprove.mockRejectedValueOnce(new ApiError("Extensions can only be answered while the service is in progress.", 409, "BOOKING_NOT_IN_PROGRESS"));
    const onResolved = jest.fn();
    const tree = mount(
      <PendingExtensionCard bookingId="ZA-S50-1" extension={pendingExtension()} token="tok" onResolved={onResolved} />,
    );
    await press(tree, "pending-extension-approve");
    expect(alertSpy).toHaveBeenLastCalledWith("Couldn't update the request", expect.any(String));
    expect(onResolved).toHaveBeenCalledTimes(1);
  });
});

describe("Booking screen pending extension banner", () => {
  it("renders the review card for an IN_PROGRESS booking with a partner's pending extension; approve refreshes", async () => {
    mockQueryData["booking"] = bookingData();
    const tree = mount(<BookingDetailsScreen />);
    expect(has(tree, "pending-extension-card")).toBe(true);
    await press(tree, "pending-extension-approve");
    expect(mockApprove).toHaveBeenCalledWith("ZA-S50-1", "EXT-S50-1", "customer-session");
    expect(mockInvalidate).toHaveBeenCalledWith({ queryKey: ["booking", "ZA-S50-1"] });
    expect(mockRefetchers["booking"]).toHaveBeenCalled();
  });

  it("decline from the booking screen calls declineExtension", async () => {
    mockQueryData["booking"] = bookingData();
    const tree = mount(<BookingDetailsScreen />);
    await press(tree, "pending-extension-decline");
    expect(mockDecline).toHaveBeenCalledWith("ZA-S50-1", "EXT-S50-1", undefined, "customer-session");
  });

  it("hides the card when nothing is pending or the service is not in progress", () => {
    mockQueryData["booking"] = bookingData({ extensions: [pendingExtension({ status: "APPROVED" })] });
    expect(has(mount(<BookingDetailsScreen />), "pending-extension-card")).toBe(false);
    mockQueryData["booking"] = bookingData({ status: "COMPLETED" });
    expect(has(mount(<BookingDetailsScreen />), "pending-extension-card")).toBe(false);
  });
});
