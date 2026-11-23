import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";
import { Text } from "react-native";

jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
  usePathname: () => "/(tabs)",
}));

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

jest.mock("@expo/vector-icons", () => ({
  Ionicons: () => null,
}));

jest.mock("@/lib/api", () => ({
  bookingApi: { getAll: jest.fn() },
  catalogueApi: { getServices: jest.fn().mockResolvedValue({ data: [] }) },
}));

const mockBookingsData: { data: any[] } = { data: [] };

jest.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }: { queryKey: unknown[] }) => {
    if (queryKey[0] === "bookings") {
      return { data: mockBookingsData };
    }
    return { data: { data: [] } };
  },
}));

jest.mock("@/store", () => ({
  useAuthStore: () => ({ uid: "USR-TEST-1", firebaseToken: "token-123" }),
  useCartStore: (selector: any) => selector({ items: [] }),
}));

import { FloatingBottomBar } from "../ui/FloatingBottomBar";

function render() {
  let tree!: renderer.ReactTestRenderer;
  act(() => {
    tree = renderer.create(<FloatingBottomBar />);
  });
  return tree;
}

function texts(tree: renderer.ReactTestRenderer): string[] {
  return tree.root.findAllByType(Text).map((t: any) => {
    const c = t.props.children;
    return Array.isArray(c) ? c.filter((x) => typeof x === "string" || typeof x === "number").join("") : String(c);
  });
}

describe("FloatingBottomBar Date-Aware Expired Booking Suppression (P1)", () => {
  const originalDateNow = Date.now;

  beforeAll(() => {
    // Lock current date to 2026-11-23 14:30:00 IST (UTC: 2026-11-23T09:00:00.000Z)
    const fixedTime = new Date("2026-11-23T09:00:00.000Z").getTime();
    global.Date.now = jest.fn(() => fixedTime);
  });

  afterAll(() => {
    global.Date.now = originalDateNow;
  });

  it("does NOT display 'LIVE' or 'Track' for booking ZA-MWQK2NE scheduled for yesterday", () => {
    // Example from user screenshot:
    // Booking ID: ZA-MWQK2NE, service date: Nov 22, 2026, current date: Nov 23, 2026
    mockBookingsData.data = [
      {
        id: "ZA-MWQK2NE",
        bookingId: "ZA-MWQK2NE",
        status: "CONFIRMED",
        scheduledDate: "2026-11-22",
        scheduledWindowStart: "10:00",
        scheduledWindowEnd: "11:00",
      },
    ];

    const tree = render();
    const t = texts(tree);

    // Expired booking must NOT show active bottom bar
    expect(t).not.toContain("LIVE");
    expect(t).not.toContain("Track");
    expect(t).not.toContain("Booking Confirmed");
  });

  it("does NOT display 'LIVE' or 'Track' for past IN_PROGRESS booking BK-DEMO-INPROGRESS-02 scheduled for 18 Nov", () => {
    mockBookingsData.data = [
      {
        id: "BK-DEMO-INPROGRESS-02",
        bookingId: "BK-DEMO-INPROGRESS-02",
        status: "IN_PROGRESS",
        scheduledDate: "2026-11-18",
        scheduledWindowStart: "10:00",
        scheduledWindowEnd: "12:00",
      },
    ];

    const tree = render();
    const t = texts(tree);

    expect(t).not.toContain("LIVE");
    expect(t).not.toContain("Track");
    expect(t).not.toContain("Service in Progress");
  });

  it("displays 'LIVE' and 'Track' for a valid active booking scheduled for today", () => {
    mockBookingsData.data = [
      {
        id: "ZA-TODAY-ACTIVE",
        bookingId: "ZA-TODAY-ACTIVE",
        status: "CONFIRMED",
        scheduledDate: "2026-11-23",
        scheduledWindowStart: "16:00",
        scheduledWindowEnd: "17:00",
      },
    ];

    const tree = render();
    const t = texts(tree);

    expect(t).toContain("LIVE");
    expect(t).toContain("Track");
    expect(t).toContain("Booking Confirmed");
  });
});
