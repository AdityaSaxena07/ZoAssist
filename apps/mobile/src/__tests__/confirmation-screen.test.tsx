import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";
import { Text } from "react-native";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);

jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({ bookingId: "ZA-CONF-1" }),
}));

jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));

jest.mock("react-native-safe-area-context", () => {
  const { View } = require("react-native");
  return { SafeAreaView: View };
});

jest.mock("@/ui", () => {
  const { View, Text } = require("react-native");
  return {
    BRAND: "#0D5C58",
    INK: "#0F172A",
    MUTED: "#64748B",
    Card: ({ children }: any) => <View>{children}</View>,
    PrimaryButton: ({ label }: any) => <Text>{label}</Text>,
    SecondaryButton: ({ label }: any) => <Text>{label}</Text>,
  };
});

jest.mock("@/lib/api", () => ({ bookingApi: {} }));
jest.mock("@/store", () => ({
  useAuthStore: (sel: any) => sel({ firebaseToken: "session-token" }),
}));

let lastQueryOptions: any = null;
const mockQuery: { data: any; isLoading: boolean; error: any } = { data: null, isLoading: false, error: null };
jest.mock("@tanstack/react-query", () => ({
  useQuery: (opts: any) => {
    lastQueryOptions = opts;
    return mockQuery;
  },
}));

import CheckoutConfirmationScreen from "../../app/checkout/confirmation";

function bookingWith(status: string, paymentStatus?: string) {
  return {
    data: {
      id: "ZA-CONF-1",
      bookingId: "ZA-CONF-1",
      status,
      paymentStatus,
      scheduledDate: "2026-11-29",
      scheduledWindowStart: "09:00",
      scheduledWindowEnd: "12:00",
      totalPaise: 49900,
    },
  };
}

function texts(): string[] {
  let tree!: renderer.ReactTestRenderer;
  act(() => {
    tree = renderer.create(<CheckoutConfirmationScreen />);
  });
  return tree.root.findAllByType(Text).map((t: any) => {
    const c = t.props.children;
    return Array.isArray(c) ? c.filter((x: unknown) => typeof x === "string").join("") : String(c);
  });
}

describe("Checkout confirmation screen", () => {
  beforeEach(() => {
    mockQuery.data = null;
    mockQuery.isLoading = false;
    mockQuery.error = null;
    lastQueryOptions = null;
  });

  it("says Confirmed only when the server has confirmed the booking, with schedule and total", () => {
    mockQuery.data = bookingWith("CONFIRMED");
    const t = texts();
    expect(t).toContain("Booking Confirmed!");
    expect(t).toContain("Sun, 29 Nov · 9:00 AM – 12:00 PM");
    expect(t.some((x) => x.includes("499"))).toBe(true);
  });

  it("does not claim confirmation while payment is still pending, and keeps polling", () => {
    mockQuery.data = bookingWith("PENDING_PAYMENT");
    const t = texts();
    expect(t).toContain("Confirming your payment");
    expect(t).not.toContain("Booking Confirmed!");
    const interval = lastQueryOptions.refetchInterval({ state: { data: bookingWith("PENDING_PAYMENT") } });
    expect(interval).toBe(5000);
    expect(lastQueryOptions.refetchInterval({ state: { data: bookingWith("CONFIRMED") } })).toBe(false);
  });

  it("falls back to a neutral message when the status cannot be loaded", () => {
    mockQuery.error = new Error("offline");
    const t = texts();
    expect(t).toContain("Booking received");
    expect(t).not.toContain("Booking Confirmed!");
    expect(t).toContain("ZA-CONF-1");
  });

  it("shows the real outcome for a booking that could not be staffed when unpaid", () => {
    mockQuery.data = bookingWith("ASSIGNMENT_FAILED");
    const t = texts();
    expect(t).toContain("No Specialist Found");
    expect(t).not.toContain("Booking Confirmed!");
    expect(t).toContain("View Booking & Retry");
  });

  it("informs customer that payment is received and prompts to choose a new time slot when paid and assignment failed", () => {
    mockQuery.data = bookingWith("ASSIGNMENT_FAILED", "PAID");
    const t = texts();
    expect(t).toContain("Payment received – please choose a new time");
    expect(t).toContain(
      "Your payment is secure. All specialists in your area are currently booked for this time window. Please pick another convenient slot or request a refund.",
    );
    expect(t).not.toContain("No Specialist Found");
    expect(t).toContain("Choose New Time Slot");
  });
});
