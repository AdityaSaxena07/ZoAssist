/**
 * TSK-CHECKOUT-CONFIRMATION-RECOVERY-001: Mobile Fulfilment Recovery UX Tests
 *
 * Validates:
 *  - ASSIGNMENT_FAILED with PAID/PASS_COVERED displays reassuring "Payment received – please choose a new time" copy.
 *  - Recovery reassurance card displays "Your payment is secure" with "Choose New Time Slot" & "Request Refund".
 *  - Fulfilment recovery options are fetched via GET /v1/fulfilment-recovery/:id.
 *  - Confirming reschedule calls POST /v1/fulfilment-recovery/:id/reschedule when an active recovery case is present.
 */
import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";
import { Alert, AppState, Text } from "react-native";

let mockSearchParams: { bookingId?: string; action?: string } = { bookingId: "ZA-REC-101" };

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);

jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => mockSearchParams,
}));

jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));

jest.mock("react-native-safe-area-context", () => {
  const { View } = require("react-native");
  return { SafeAreaView: View };
});

jest.mock("@/ui", () => {
  const { View, Text, TouchableOpacity } = require("react-native");
  return {
    BRAND: "#0D5C58",
    INK: "#0F172A",
    MUTED: "#64748B",
    LINE: "#E2E8F0",
    SURFACE: "#F8FAF9",
    triggerHaptic: () => {},
    errorMessage: (e: any, fallback: string) => e?.message || fallback,
    InteractiveTileMap: () => null,
  };
});

jest.mock("@/store", () => ({
  useAuthStore: () => ({ firebaseToken: "test-token", uid: "cust-1", isLoading: false }),
}));

jest.mock("@/lib/partner-focus", () => ({
  useIsScreenFocused: () => true,
}));

const mockGetCaseApi = jest.fn();
const mockRecoveryRescheduleApi = jest.fn();
const mockBookingRescheduleApi = jest.fn();
const mockRetryDispatchApi = jest.fn();
const mockRequestRefundApi = jest.fn();
const mockGetSlotsApi = jest.fn().mockResolvedValue({ data: [] });

jest.mock("@/lib/api", () => ({
  BASE_URL: "https://api.zoassist.test",
  bookingApi: {
    getById: jest.fn(),
    reschedule: (...args: any[]) => mockBookingRescheduleApi(...args),
    retryDispatch: (...args: any[]) => mockRetryDispatchApi(...args),
  },
  fulfilmentRecoveryApi: {
    getCase: (...args: any[]) => mockGetCaseApi(...args),
    reschedule: (...args: any[]) => mockRecoveryRescheduleApi(...args),
  },
  paymentApi: {
    reconcile: jest.fn(),
    requestRefund: (...args: any[]) => mockRequestRefundApi(...args),
  },
  availabilityApi: {
    getSlots: (...args: any[]) => mockGetSlotsApi(...args),
  },
}));

let mockBookingData: any = null;
let mockRecoveryData: any = null;
const mockRefetch = jest.fn().mockResolvedValue({});

jest.mock("@tanstack/react-query", () => ({
  useQuery: (opts: any) => {
    const key = opts.queryKey?.[0];
    if (key === "booking") {
      return { data: mockBookingData, isLoading: false, error: null, refetch: mockRefetch, dataUpdatedAt: Date.now() };
    }
    if (key === "fulfilment-recovery") {
      return { data: mockRecoveryData, isLoading: false, error: null, refetch: mockRefetch };
    }
    return { data: null, isLoading: false, error: null, refetch: mockRefetch };
  },
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
}));

import BookingInvoiceDetailScreen from "../../app/booking/[bookingId]";

function texts(tree: renderer.ReactTestRenderer): string[] {
  return tree.root.findAllByType(Text).map((t: any) => {
    const c = t.props.children;
    return Array.isArray(c) ? c.filter((x: unknown) => typeof x === "string").join("") : String(c);
  });
}

function findByTestId(tree: renderer.ReactTestRenderer, id: string) {
  try {
    return tree.root.findByProps({ testID: id });
  } catch {
    return null;
  }
}

describe("Fulfilment Recovery UX & Reschedule Integration", () => {
  let appStateSpy: jest.SpyInstance;
  let activeTree: renderer.ReactTestRenderer | null = null;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Alert, "alert").mockImplementation(() => {});
    appStateSpy = jest.spyOn(AppState, "addEventListener").mockImplementation((() => ({ remove: jest.fn() })) as any);
    mockSearchParams = { bookingId: "ZA-REC-101" };
    mockBookingData = {
      data: {
        id: "ZA-REC-101",
        bookingId: "ZA-REC-101",
        status: "ASSIGNMENT_FAILED",
        paymentStatus: "PAID",
        scheduledDate: "2026-11-23",
        scheduledWindowStart: "09:00",
        scheduledWindowEnd: "12:00",
        totalPaise: 49900,
        address: { label: "Home", flatOrHouse: "101", locality: "Sector 50", city: "Noida" },
      },
    };
    mockRecoveryData = {
      exceptionId: "FX-101",
      bookingId: "ZA-REC-101",
      status: "OPEN",
      reason: "SPECIALIST_CAPACITY_EXHAUSTED",
      options: [
        {
          date: "2026-11-24",
          windowStart: "10:00",
          windowEnd: "12:00",
          catalogSlotId: "slot-24-10",
          availableWorkers: 3,
        },
      ],
      actions: {
        reschedule: true,
        refund: true,
        refundAmountPaise: 49900,
        retryDispatch: true,
      },
    };
    mockRecoveryRescheduleApi.mockResolvedValue({
      success: true,
      data: { bookingId: "ZA-REC-101", status: "CONFIRMED" },
    });
  });

  afterEach(() => {
    if (activeTree) {
      act(() => {
        activeTree?.unmount();
      });
      activeTree = null;
    }
    appStateSpy.mockRestore();
    jest.restoreAllMocks();
  });

  it("renders reassuring headline and recovery card for paid assignment-failed bookings", () => {
    act(() => {
      activeTree = renderer.create(<BookingInvoiceDetailScreen />);
    });

    const t = texts(activeTree!);
    expect(t).toContain("Payment received – please choose a new time");
    expect(t).toContain("RESCHEDULE NEEDED");
    expect(t).toContain("Your payment is secure");
    expect(t).toContain(
      "All specialists in your area are currently booked for this time window. Please pick another convenient slot or request a refund."
    );
    expect(t).toContain("Choose New Time Slot");
    expect(t).toContain("Request Full Refund");

    expect(findByTestId(activeTree!, "recovery-notice-card")).not.toBeNull();
    expect(findByTestId(activeTree!, "choose-new-slot-btn")).not.toBeNull();
    expect(findByTestId(activeTree!, "recovery-refund-btn")).not.toBeNull();
  });

  it("wires reschedule to fulfilmentRecoveryApi.reschedule when active recovery case is present", async () => {
    act(() => {
      activeTree = renderer.create(<BookingInvoiceDetailScreen />);
    });

    // Open reschedule modal via Choose New Time Slot button
    const openBtn = findByTestId(activeTree!, "choose-new-slot-btn");
    expect(openBtn).not.toBeNull();
    act(() => {
      openBtn.props.onPress();
    });

    // Select the recovery slot
    const slotCard = findByTestId(activeTree!, "reschedule-slot-slot-24-10");
    expect(slotCard).not.toBeNull();

    act(() => {
      slotCard.props.onPress();
    });

    // Submit reschedule
    const submitBtn = findByTestId(activeTree!, "confirm-reschedule-submit-btn");
    expect(submitBtn).not.toBeNull();

    await act(async () => {
      submitBtn.props.onPress();
    });

    // Confirms that fulfilmentRecoveryApi.reschedule was invoked with date and windowStart
    expect(mockRecoveryRescheduleApi).toHaveBeenCalledWith(
      "ZA-REC-101",
      {
        date: "2026-11-24",
        windowStart: "10:00",
      },
      "test-token"
    );
    // Standard bookingApi.reschedule must NOT have been called
    expect(mockBookingRescheduleApi).not.toHaveBeenCalled();
  });

  it("triggers refund request when Request Refund is clicked", async () => {
    mockRequestRefundApi.mockResolvedValue({
      success: true,
      bookingId: "ZA-REC-101",
      refundId: "ref_101",
      refundAmountPaise: 49900,
    });

    act(() => {
      activeTree = renderer.create(<BookingInvoiceDetailScreen />);
    });

    const refundBtn = findByTestId(activeTree!, "recovery-refund-btn");
    expect(refundBtn).not.toBeNull();

    await act(async () => {
      refundBtn.props.onPress();
    });

    expect(mockRequestRefundApi).toHaveBeenCalledWith("ZA-REC-101", "test-token");
  });
});
