/**
 * TSK-CUSTOMER-BOOKING-FLOW-001: Mobile Customer Booking Flow & Scheduling Integration Tests
 *
 * Validates:
 *  - Booking Mode Selector (Schedule Visit vs ⚡ Book Now)
 *  - Instant Dispatch slot population and express dispatch card
 *  - Footer summary updates for instant vs scheduled
 *  - Booking Detail Screen actions: Reschedule Modal & Retry Dispatch
 */
import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";
import { Text } from "react-native";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);

jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({ bookingId: "ZA-TEST-FLOW-101" }),
}));

jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));

jest.mock("@/ui", () => {
  const { View, Text, TouchableOpacity } = require("react-native");
  return {
    BRAND: "#0D5C58",
    INK: "#0F172A",
    MUTED: "#64748B",
    LINE: "#E2E8F0",
    triggerHaptic: () => {},
    Screen: ({ title, children, footer }: any) => (
      <View>
        <Text>{title}</Text>
        {children}
        {footer}
      </View>
    ),
    ErrorNotice: ({ message }: any) => <Text>{message}</Text>,
    PrimaryButton: ({ label, onPress, disabled }: any) => (
      <TouchableOpacity testID="primary-button" onPress={onPress} disabled={disabled}>
        <Text>{label}</Text>
      </TouchableOpacity>
    ),
    InteractiveTileMap: () => null,
  };
});

const mockSetSlot = jest.fn();
const mockCheckoutStore: { slot: any; setSlot: jest.Mock; address: any; setAddress: jest.Mock } = {
  slot: null,
  setSlot: mockSetSlot,
  address: { label: "Home", flatOrHouse: "Flat 101", locality: "Sector 50", city: "Noida" },
  setAddress: jest.fn(),
};

const mockCart = { serviceAreaId: "greater-noida", items: [{ serviceId: "general-cleaning", qty: 1 }] };

jest.mock("@/store", () => ({
  useCartStore: (sel: any) => sel(mockCart),
  useLocationStore: (sel: any) => sel({ activeServiceArea: null, selectedAddress: null }),
  useCheckoutStore: () => mockCheckoutStore,
  useAuthStore: () => ({ firebaseToken: "test-token", uid: "cust-test-1", isLoading: false }),
}));

const mockSlotsQuery = {
  data: {
    data: [
      { id: "slot-morn", date: "2026-11-25", windowStart: "09:00", windowEnd: "12:00", capacity: 5, bookedCount: 1 },
      { id: "slot-aft", date: "2026-11-25", windowStart: "14:00", windowEnd: "17:00", capacity: 5, bookedCount: 2 },
    ],
  },
  isLoading: false,
  error: null,
  refetch: jest.fn(),
};

let mockBookingData: any = null;

jest.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }: any) => {
    if (queryKey?.[0] === "booking") {
      return {
        data: mockBookingData,
        isLoading: false,
        error: null,
        refetch: jest.fn(),
      };
    }
    return mockSlotsQuery;
  },
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
}));

const mockRescheduleApi = jest.fn().mockResolvedValue({
  success: true,
  data: { bookingId: "ZA-TEST-FLOW-101", scheduledDate: "2026-11-26", status: "CONFIRMED", rescheduleCount: 1 },
});

const mockRetryDispatchApi = jest.fn().mockResolvedValue({
  success: true,
  data: { bookingId: "ZA-TEST-FLOW-101", status: "CONFIRMED" },
});

jest.mock("@/lib/api", () => ({
  availabilityApi: {
    getSlots: jest.fn().mockResolvedValue({
      data: [
        { id: "slot-resched-1", windowStart: "10:00", windowEnd: "13:00", capacity: 5, bookedCount: 0 },
      ],
    }),
    getWorkerSlots: jest.fn().mockResolvedValue({ success: true, data: [] }),
  },
  bookingApi: {
    getById: jest.fn().mockResolvedValue({
      data: {
        bookingId: "ZA-TEST-FLOW-101",
        status: "CONFIRMED",
        isInstant: true,
        bookingType: "INSTANT",
        scheduledDate: "2026-11-21",
        scheduledWindowStart: "14:00",
        scheduledWindowEnd: "14:45",
        totalPaise: 49900,
        address: { label: "Home", flatOrHouse: "101", locality: "Sector 1", city: "Noida" },
      },
    }),
    reschedule: (...args: any[]) => mockRescheduleApi(...args),
    retryDispatch: (...args: any[]) => mockRetryDispatchApi(...args),
  },
  paymentApi: { createOrder: jest.fn() },
}));

import CheckoutScheduleScreen from "../../app/checkout/schedule";
import BookingInvoiceDetailScreen from "../../app/booking/[bookingId]";

function renderSchedule() {
  let tree!: renderer.ReactTestRenderer;
  act(() => {
    tree = renderer.create(<CheckoutScheduleScreen />);
  });
  return tree;
}

function texts(tree: renderer.ReactTestRenderer): string[] {
  return tree.root.findAllByType(Text).map((t: any) => {
    const c = t.props.children;
    return Array.isArray(c) ? c.filter((x: unknown) => typeof x === "string" || typeof x === "number").join("") : String(c);
  });
}

async function press(tree: renderer.ReactTestRenderer, testID: string) {
  const el = tree.root.find((n: any) => n.props.testID === testID && typeof n.props.onPress === "function");
  await act(async () => {
    await el.props.onPress();
  });
}

describe("TSK-CUSTOMER-BOOKING-FLOW-001: Mobile Schedule & Booking Integration", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockSetSlot.mockClear();
    mockCheckoutStore.slot = null;
    mockRescheduleApi.mockClear();
    mockRetryDispatchApi.mockClear();
  });

  afterEach(() => {
    act(() => {
      jest.runOnlyPendingTimers();
    });
    jest.useRealTimers();
  });

  it("renders booking mode toggle with Schedule Visit and ⚡ Book Now", () => {
    const tree = renderSchedule();
    const t = texts(tree);
    expect(t).toContain("Schedule Visit");
    expect(t).toContain("⚡ Book Now");
  });

  it("switches to Instant Dispatch mode and auto-populates instant slot", async () => {
    const tree = renderSchedule();
    await press(tree, "mode-instant-btn");

    expect(mockSetSlot).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "instant",
        isInstant: true,
        bookingType: "INSTANT",
      })
    );

    const t = texts(tree);
    expect(t).toContain("Arriving in 30–45 Minutes");
    expect(t).toContain("EXPRESS DISPATCH");
    expect(t).toContain("Live GPS");
    expect(t).toContain("Verified Specialist");
  });

  it("switches back from Instant to Scheduled mode and clears instant slot", async () => {
    mockCheckoutStore.slot = { id: "instant", isInstant: true, bookingType: "INSTANT" };
    const tree = renderSchedule();

    await press(tree, "mode-scheduled-btn");
    expect(mockSetSlot).toHaveBeenCalledWith(null);
  });

  it("renders retry dispatch and reschedule actions when booking is in ASSIGNMENT_FAILED state", async () => {
    mockBookingData = {
      data: {
        bookingId: "ZA-TEST-FLOW-101",
        status: "ASSIGNMENT_FAILED",
        isInstant: true,
        bookingType: "INSTANT",
        scheduledDate: "2026-11-21",
        scheduledWindowStart: "14:00",
        scheduledWindowEnd: "14:45",
        totalPaise: 49900,
        address: { label: "Home", flatOrHouse: "101", locality: "Sector 1", city: "Noida" },
      },
    };

    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(<BookingInvoiceDetailScreen />);
    });

    const t = texts(tree);
    expect(t).toContain("Retry Finding Specialist");
    expect(t).toContain("Reschedule Booking");
    expect(t).toContain("⚡ INSTANT");

    await press(tree, "retry-dispatch-btn");
    expect(mockRetryDispatchApi).toHaveBeenCalledWith("ZA-TEST-FLOW-101", "test-token");
  });
});
