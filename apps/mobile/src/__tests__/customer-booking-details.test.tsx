import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";
import { AppState, Text } from "react-native";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);

let mockBlur: (() => void) | void = undefined;
jest.mock("expo-router", () => {
  const ReactInner = require("react");
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
  return {
    useRouter: () => router,
    useLocalSearchParams: () => ({ bookingId: "ZA-C2-1" }),
    useFocusEffect: (cb: () => void | (() => void)) => {
      ReactInner.useEffect(() => {
        mockBlur = cb();
        return () => {
          if (typeof mockBlur === "function") mockBlur();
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
  return { InteractiveTileMap: (props: any) => <View testID="tile-map" {...props} /> };
});
jest.mock("@/lib/api", () => ({ bookingApi: {}, paymentApi: {} }));
jest.mock("@/store", () => ({
  useAuthStore: () => ({ firebaseToken: "customer-session", uid: "USR-1", isLoading: false }),
}));

let lastQueryOptions: any = null;
const mockRefetch = jest.fn();
const mockQuery: { data: any; isLoading: boolean; error: any; dataUpdatedAt: number } = {
  data: null,
  isLoading: false,
  error: null,
  dataUpdatedAt: 0,
};
jest.mock("@tanstack/react-query", () => ({
  useQuery: (opts: any) => {
    if (opts?.refetchInterval || opts?.queryKey?.[0] === "booking") {
      lastQueryOptions = opts;
    }
    return { ...mockQuery, refetch: mockRefetch };
  },
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
}));

import BookingDetailsScreen from "../../app/booking/[bookingId]";
import { arrivalEtaText, bookingHeaderFor, bookingPollIntervalMs, paymentSummaryFor } from "../lib/customer-booking";

function booking(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      id: "ZA-C2-1",
      bookingId: "ZA-C2-1",
      status: "CONFIRMED",
      paymentStatus: "PAID",
      scheduledDate: "2026-11-29",
      scheduledWindowStart: "10:00",
      scheduledWindowEnd: "12:00",
      totalPaise: 49900,
      subtotalPaise: 49900,
      items: [{ serviceName: "Utensil Washing", taskOptionName: "Standard", qty: 1, linePaise: 49900 }],
      address: { label: "Home", flatOrHouse: "A-101", locality: "Koramangala", city: "Bengaluru" },
      ...overrides,
    },
  };
}

function render() {
  let tree!: renderer.ReactTestRenderer;
  act(() => {
    tree = renderer.create(<BookingDetailsScreen />);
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

const has = (tree: renderer.ReactTestRenderer, id: string) => tree.root.findAll((n: any) => n.props.testID === id).length > 0;

describe("customer booking details", () => {
  let appStateSpy: jest.SpyInstance;
  beforeEach(() => {
    mockQuery.data = null;
    mockQuery.error = null;
    mockQuery.isLoading = false;
    mockQuery.dataUpdatedAt = new Date(2026, 10, 19, 10, 42).getTime();
    mockRefetch.mockClear();
    appStateSpy = jest.spyOn(AppState, "addEventListener").mockImplementation((() => ({ remove: jest.fn() })) as any);
  });
  afterEach(() => appStateSpy.mockRestore());

  it("pending payment is never shown as confirmed", () => {
    mockQuery.data = booking({ status: "PENDING_PAYMENT", paymentStatus: "ORDER_CREATED" });
    const t = allText(render());
    expect(t).toContain("Payment Pending");
    expect(t).toContain("Amount Due");
    expect(t).not.toContain("Booking Confirmed");
    expect(t).not.toContain("Paid online");
  });

  it("confirmed and paid", () => {
    mockQuery.data = booking();
    const t = allText(render());
    expect(t).toContain("Booking Confirmed");
    expect(t).toContain("Amount Paid");
    expect(t).toContain("Paid online.");
    expect(t).toContain("Updated 10:42 AM");
    expect(t).toContain("Sun, 29 Nov · 10:00 AM – 12:00 PM");
  });

  it("assigned worker without a rating shows no invented rating", () => {
    mockQuery.data = booking({ status: "PARTNER_ASSIGNED", assignedPartner: { name: "Priya" } });
    const t = allText(render());
    expect(t).toContain("Specialist Assigned");
    expect(t).toContain("Priya");
    expect(t).not.toContain("4.9");
  });

  it("in progress", () => {
    mockQuery.data = booking({ status: "IN_PROGRESS" });
    expect(allText(render())).toContain("Service In Progress");
  });

  it("completed test booking says no payment was taken", () => {
    mockQuery.data = booking({ status: "COMPLETED", paymentStatus: "WAIVED" });
    const t = allText(render());
    expect(t).toContain("Service Completed");
    expect(t).toContain("Test booking: no payment was taken.");
    expect(t).not.toContain("Transaction Verified");
  });

  it("cancelled booking with a failed payment shows no tracking and claims no refund", () => {
    mockQuery.data = booking({ status: "CANCELLED", paymentStatus: "FAILED", assignedPartner: { name: "Priya" } });
    const tree = render();
    const t = allText(tree);
    expect(t).toContain("Booking Cancelled");
    expect(t).toContain("Payment Failed");
    expect(t).not.toMatch(/refund processed/i);
    expect(has(tree, "tile-map")).toBe(false);
    expect(t).not.toContain("Priya");
  });

  it("refunded booking is not shown as confirmed (old default branch)", () => {
    mockQuery.data = booking({ status: "REFUNDED", paymentStatus: "REFUNDED" });
    const t = allText(render());
    expect(t).toContain("Booking Refunded");
    // Status header and badge only ("Confirmed Subtotal" is an invoice price label).
    expect(t).not.toContain("Service Scheduled & Confirmed");
    expect(t).not.toContain("Booking Confirmed");
    expect(t).not.toMatch(/\| CONFIRMED \|/);
  });

  it("en route without ETA or location shows no invented ETA, heading, speed or map", () => {
    mockQuery.data = booking({ status: "PARTNER_EN_ROUTE", assignedPartner: { name: "Priya" }, address: { locality: "Koramangala", city: "Bengaluru" } });
    const tree = render();
    const t = allText(tree);
    expect(t).toContain("Specialist On The Way");
    expect(t).not.toMatch(/15.?20 mins|15m/);
    expect(t).not.toContain("North");
    expect(t).not.toContain("Transit");
    expect(has(tree, "tile-map")).toBe(false);
    expect(has(tree, "booking-no-location")).toBe(true);
  });

  it("en route with the server's ETA and location shows them", () => {
    mockQuery.data = booking({
      status: "PARTNER_EN_ROUTE",
      estimatedArrivalMinutes: 12,
      partnerLocation: { latitude: 12.93, longitude: 77.62, bearing: 90, speedKmph: 18 },
      address: { locality: "Koramangala", city: "Bengaluru", latitude: 12.94, longitude: 77.63 },
    });
    const tree = render();
    const t = allText(tree);
    expect(t).toContain("About 12 min");
    expect(has(tree, "tile-map")).toBe(true);
    const map = tree.root.find((n: any) => n.props.testID === "tile-map");
    expect(map.props.center).toEqual({ lat: 12.93, lng: 77.62 });
  });

  it("a failed refresh keeps the booking on screen with a retry notice", () => {
    mockQuery.data = booking({ status: "PARTNER_EN_ROUTE" });
    mockQuery.error = Object.assign(new Error("Network request failed"), { status: 0 });
    const tree = render();
    const t = allText(tree);
    expect(t).toContain("Specialist On The Way");
    expect(t).not.toContain("Booking Not Found");
    const notice = tree.root.find((n: any) => n.props.testID === "booking-stale-notice" && typeof n.props.onPress === "function");
    act(() => notice.props.onPress());
    expect(mockRefetch).toHaveBeenCalled();
  });

  it("without data, distinguishes a load failure from a missing booking", () => {
    mockQuery.error = Object.assign(new Error("offline"), { status: 0 });
    expect(allText(render())).toContain("Couldn't Load Booking");
    mockQuery.error = Object.assign(new Error("nope"), { status: 404 });
    expect(allText(render())).toContain("Booking Not Found");
  });

  it("polls gently, and stops while the screen is hidden", () => {
    mockQuery.data = booking({ status: "PARTNER_EN_ROUTE" });
    const tree = render();
    const interval = (status: string) => lastQueryOptions.refetchInterval({ state: { data: { data: { status } } } });
    expect(interval("PARTNER_EN_ROUTE")).toBe(10_000);
    expect(interval("CONFIRMED")).toBe(30_000);
    expect(interval("COMPLETED")).toBe(false);
    act(() => {
      if (typeof mockBlur === "function") mockBlur();
    });
    act(() => tree.update(<BookingDetailsScreen />));
    expect(lastQueryOptions.refetchInterval({ state: { data: { data: { status: "PARTNER_EN_ROUTE" } } } })).toBe(false);
    act(() => tree.unmount());
  });

  it("shows recovery reassurance and Choose New Time Slot for paid assignment-failed booking", () => {
    mockQuery.data = booking({ status: "ASSIGNMENT_FAILED", paymentStatus: "PAID" });
    const tree = render();
    const t = allText(tree);
    expect(t).toContain("Payment received – please choose a new time");
    expect(t).toContain("RESCHEDULE NEEDED");
    expect(t).toContain("Your payment is secure");
    expect(t).toContain(
      "All specialists in your area are currently booked for this time window. Please pick another convenient slot or request a refund.",
    );
    expect(t).toContain("Choose New Time Slot");
    expect(t).toContain("Request Full Refund");
    expect(t).not.toContain("No Specialist Found");
  });

  it("renders neutral Service Window Missed presentation for expired confirmed booking", () => {
    mockQuery.data = booking({
      bookingId: "ZA-MWQK2NE",
      status: "CONFIRMED",
      scheduledDate: "2026-11-20",
    });
    const tree = render();
    const t = allText(tree);
    expect(t).toContain("Service Window Missed");
    expect(t).toContain("SERVICE MISSED");
    expect(t).not.toContain("LIVE TRACKING");
    expect(t).not.toContain("LIVE SPECIALIST RADAR");
    expect(t).not.toContain("Booking Confirmed");
  });

  it("renders Service Incomplete resolution card and suppresses live tracking for past IN_PROGRESS booking BK-DEMO-INPROGRESS-02", () => {
    mockQuery.data = booking({
      bookingId: "BK-DEMO-INPROGRESS-02",
      status: "IN_PROGRESS",
      scheduledDate: "2026-11-18",
      scheduledWindowStart: "10:00",
      scheduledWindowEnd: "12:00",
      endOtp: "7392",
    });
    const tree = render();
    const t = allText(tree);
    expect(t).toContain("Service Incomplete");
    expect(t).toContain("NEEDS RESOLUTION");
    expect(t).toContain("This service was scheduled for");
    expect(t).toContain("and was not completed");
    expect(t).toContain("Get Help & Resolution");
    expect(t).not.toContain("LIVE TRACKING");
    expect(t).not.toContain("LIVE SPECIALIST RADAR");
    expect(t).not.toContain("Service is currently in progress at your address");
    expect(t).not.toContain("7392"); // End OTP suppressed
  });
});

describe("customer booking helpers", () => {
  it("every server status has its own header; unknown is not 'confirmed'", () => {
    for (const s of ["ASSIGNMENT_FAILED", "REFUND_PENDING", "REFUNDED", "CANCELLED"]) {
      expect(bookingHeaderFor(s).tone).toBe("ended");
    }
    expect(bookingHeaderFor("SOMETHING_NEW").title).toBe("Something new");
    expect(bookingHeaderFor("SOMETHING_NEW").tone).toBe("neutral");
  });

  it("header helper distinguishes paid assignment failure from unpaid assignment failure", () => {
    expect(bookingHeaderFor("ASSIGNMENT_FAILED", "PAID").title).toBe("Payment received – please choose a new time");
    expect(bookingHeaderFor("ASSIGNMENT_FAILED", "PAID").badge).toBe("RESCHEDULE NEEDED");
    expect(bookingHeaderFor("ASSIGNMENT_FAILED", "PASS_COVERED").title).toBe("Payment received – please choose a new time");
    expect(bookingHeaderFor("ASSIGNMENT_FAILED", undefined).title).toBe("No Specialist Found");
  });

  it("payment summary follows the payment status", () => {
    expect(paymentSummaryFor("COMPLETED", "PASS_COVERED").label).toBe("Covered by Visit Pack");
    expect(paymentSummaryFor("REFUND_PENDING", "PAID").note).toMatch(/only once the payment gateway confirms/);
    expect(paymentSummaryFor("CONFIRMED", undefined).note).toBe("Payment status not available.");
  });

  it("ETA comes only from the server", () => {
    expect(arrivalEtaText(undefined)).toBeNull();
    expect(arrivalEtaText(0)).toBeNull();
    expect(arrivalEtaText(7.6)).toBe("About 8 min");
    expect(bookingPollIntervalMs(undefined)).toBe(false);
  });
});
