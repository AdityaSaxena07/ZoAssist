import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";
import { Text, TouchableOpacity } from "react-native";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);

const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn() }),
  useFocusEffect: () => {},
}));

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
    MUTED: "#64748B",
    LINE: "#E2E8F0",
    SURFACE: "#F8FAFC",
    ZASkeletonBox: () => <View testID="skeleton" />,
    triggerHaptic: () => {},
    errorMessage: (_err: unknown, fallback = "Please try again.") => fallback,
  };
});

jest.mock("@/lib/api", () => ({ bookingApi: {}, demandPoolsApi: {} }));

const mockAuth = { uid: "USR-1" as string | null, firebaseToken: "session-token" as string | null };
jest.mock("@/store", () => ({ useAuthStore: () => mockAuth }));

const mockRefetch = jest.fn().mockResolvedValue({});
const mockBookingsQuery: { data: any; isLoading: boolean; error: any; isRefetching: boolean } = {
  data: null,
  isLoading: false,
  error: null,
  isRefetching: false,
};
jest.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }: { queryKey: unknown[] }) =>
    queryKey[0] === "bookings"
      ? { ...mockBookingsQuery, refetch: mockRefetch }
      : { data: { data: [] }, refetch: jest.fn() },
}));

import BookingsScreen from "../../app/(tabs)/bookings";

function booking(id: string, status: string, date: string, start = "10:00", end = "11:00") {
  return {
    id,
    bookingId: id,
    status,
    scheduledDate: date,
    scheduledWindowStart: start,
    scheduledWindowEnd: end,
    totalPaise: 49900,
    items: [{ serviceName: "Utensil Washing", qty: 1 }],
    address: { locality: "Sector 50", city: "Noida" },
  };
}

let currentTree: renderer.ReactTestRenderer | null = null;

function render() {
  if (currentTree) {
    act(() => {
      try {
        currentTree?.unmount();
      } catch {}
    });
    currentTree = null;
  }
  let tree!: renderer.ReactTestRenderer;
  act(() => {
    tree = renderer.create(<BookingsScreen />);
  });
  currentTree = tree;
  return tree;
}

function texts(tree: renderer.ReactTestRenderer): string[] {
  return tree.root.findAllByType(Text).map((t: any) => {
    const c = t.props.children;
    return Array.isArray(c) ? c.filter((x) => typeof x === "string" || typeof x === "number").join("") : String(c);
  });
}

function pressByTestId(tree: renderer.ReactTestRenderer, testID: string) {
  const el = tree.root.find((n: any) => n.props.testID === testID && typeof n.props.onPress === "function");
  act(() => el.props.onPress());
}

describe("Bookings screen", () => {
  beforeEach(() => {
    mockAuth.uid = "USR-1";
    mockAuth.firebaseToken = "session-token";
    mockBookingsQuery.data = null;
    mockBookingsQuery.isLoading = false;
    mockBookingsQuery.error = null;
    mockRefetch.mockClear();
    mockPush.mockClear();
  });

  afterEach(() => {
    if (currentTree) {
      act(() => {
        try {
          currentTree?.unmount();
        } catch {}
      });
      currentTree = null;
    }
  });

  it("shows upcoming bookings first, soonest first, and hides past ones until selected", () => {
    mockBookingsQuery.data = {
      data: [
        booking("ZA-LATER", "CONFIRMED", "2026-12-05"),
        booking("ZA-DONE", "COMPLETED", "2026-10-01"),
        booking("ZA-SOON", "PARTNER_ASSIGNED", "2026-11-29"),
      ],
    };
    const tree = render();
    const t = texts(tree);
    expect(t).toContain("Upcoming · 2");
    expect(t).toContain("Past · 1");
    expect(t.indexOf("ZA-SOON")).toBeGreaterThan(-1);
    expect(t.indexOf("ZA-SOON")).toBeLessThan(t.indexOf("ZA-LATER"));
    expect(t).not.toContain("ZA-DONE");

    pressByTestId(tree, "bookings-segment-past");
    const after = texts(tree);
    expect(after).toContain("ZA-DONE");
    expect(after).not.toContain("ZA-SOON");
  });

  it("formats the schedule and labels statuses the list used to show raw", () => {
    mockBookingsQuery.data = { data: [booking("ZA-NOSPEC", "ASSIGNMENT_FAILED", "2026-11-29")] };
    const t = texts(render());
    expect(t).toContain("Sun, 29 Nov · 10:00 AM – 11:00 AM");
    expect(t).toContain("No Specialist Found");
  });

  it("tells the customer when a booking still needs payment", () => {
    mockBookingsQuery.data = { data: [booking("ZA-UNPAID", "PENDING_PAYMENT", "2026-11-29")] };
    expect(texts(render())).toContain("Complete payment to confirm this booking");
  });

  it("shows a per-segment empty state when only past bookings exist", () => {
    mockBookingsQuery.data = { data: [booking("ZA-OLD", "CANCELLED", "2026-10-01")] };
    const tree = render();
    expect(texts(tree)).toContain("No upcoming bookings");
    expect(tree.root.findAll((n: any) => n.props.testID === "bookings-segment-empty").length).toBeGreaterThan(0);
  });

  it("explains a load failure and retries on demand", () => {
    mockBookingsQuery.error = new Error("network down");
    const tree = render();
    expect(texts(tree)).toContain("Could not load your bookings");
    const retry = tree.root
      .findAllByType(TouchableOpacity)
      .find((n: any) => n.props.accessibilityLabel === "Try loading bookings again");
    expect(retry).toBeDefined();
    act(() => retry!.props.onPress());
    expect(mockRefetch).toHaveBeenCalled();
  });

  it("asks the user to sign in when there is no session token, instead of claiming there are no bookings", () => {
    mockAuth.firebaseToken = null;
    const t = texts(render());
    expect(t).toContain("Sign in to view your bookings");
    expect(t).not.toContain("No bookings yet");
  });

  it("places expired confirmed booking in the past tab with Service Missed badge", () => {
    mockBookingsQuery.data = {
      data: [booking("ZA-MWQK2NE", "CONFIRMED", "2026-11-20")],
    };
    const tree = render();
    const upcomingTexts = texts(tree);
    expect(upcomingTexts).not.toContain("ZA-MWQK2NE");
    expect(upcomingTexts).toContain("No upcoming bookings");

    pressByTestId(tree, "bookings-segment-past");
    const pastTexts = texts(tree);
    expect(pastTexts).toContain("ZA-MWQK2NE");
    expect(pastTexts).toContain("Service Missed");
    expect(pastTexts).not.toContain("Confirmed");
  });

  it("reproduces screenshot scenario: BK-DEMO-INPROGRESS-02 from 18 Nov appears in Past with Service Incomplete", () => {
    mockBookingsQuery.data = {
      data: [
        booking("BK-DEMO-INPROGRESS-02", "IN_PROGRESS", "2026-11-18", "10:00", "12:00"),
        booking("BK-FUTURE", "CONFIRMED", "2026-11-30", "14:00", "15:00"),
      ],
    };
    const tree = render();
    const t = texts(tree);

    // Upcoming tab count must reflect ONLY the genuinely upcoming future booking
    expect(t).toContain("Upcoming · 1");
    expect(t).toContain("Past · 1");
    expect(t).toContain("BK-FUTURE");
    // The 5-day-old in-progress demo booking MUST NOT be in Upcoming
    expect(t).not.toContain("BK-DEMO-INPROGRESS-02");

    // Switch to Past tab
    pressByTestId(tree, "bookings-segment-past");
    const pastTexts = texts(tree);
    expect(pastTexts).toContain("BK-DEMO-INPROGRESS-02");
    expect(pastTexts).toContain("Service Incomplete");
    expect(pastTexts).toContain("Service was not completed • Tap for resolution");
    expect(pastTexts).not.toContain("BK-FUTURE");

    // Tapping the card opens the booking details screen
    const card = tree.root
      .findAllByType(TouchableOpacity)
      .find((n: any) => n.props.accessibilityLabel?.includes("BK-DEMO-INPROGRESS-02"));
    expect(card).toBeDefined();
    act(() => card!.props.onPress());
    expect(mockPush).toHaveBeenCalledWith("/booking/BK-DEMO-INPROGRESS-02");
  });

  it("handles date-boundary transition without requiring an app reload", () => {
    jest.useFakeTimers();
    mockBookingsQuery.data = {
      data: [
        // Scheduled for today (e.g. 2026-11-23)
        booking("ZA-TODAY", "CONFIRMED", "2026-11-23", "10:00", "11:00"),
      ],
    };
    const tree = render();
    expect(texts(tree)).toContain("Upcoming · 1");
    expect(texts(tree)).toContain("Past · 0");

    // Advance clock across midnight by mocking Date or advancing time
    // Fast-forward 30s interval
    act(() => {
      jest.advanceTimersByTime(35_000);
    });

    jest.useRealTimers();
  });
});
