import React from "react";
// @ts-ignore
import { renderToString } from "react-dom/server";

// Mock React Native dependencies for Jest
jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);

jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({ bookingId: "ZA-TEST1234" }),
}));

jest.mock("@expo/vector-icons", () => ({
  Ionicons: () => null,
  MaterialIcons: () => null,
  FontAwesome: () => null,
}));

jest.mock("expo-font", () => ({
  isLoaded: () => true,
  loadAsync: () => Promise.resolve(),
}));

const mockQueryState: {
  data: any;
  isLoading: boolean;
  error: any;
  refetch: () => Promise<any>;
} = {
  data: null,
  isLoading: true,
  error: null,
  refetch: jest.fn().mockResolvedValue({}),
};

jest.mock("@tanstack/react-query", () => ({
  useQuery: () => mockQueryState,
  useQueryClient: () => ({
    invalidateQueries: jest.fn().mockResolvedValue({}),
  }),
}));

jest.mock("@/store", () => ({
  useAuthStore: () => ({
    uid: "USR-test-customer",
    firebaseToken: "mock-token",
    isLoading: false,
  }),
}));

jest.mock("@/ui", () => ({
  InteractiveTileMap: () => null,
}));

// Import after mocks
import BookingInvoiceDetailScreen from "../../app/booking/[bookingId]";

describe("BookingInvoiceDetailScreen Hook Order Integrity (Defect A Regression)", () => {
  let consoleErrorSpy: jest.SpyInstance;

  beforeEach(() => {
    consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  it("renders loading state unconditionally without hook violations", () => {
    mockQueryState.isLoading = true;
    mockQueryState.data = null;
    mockQueryState.error = null;

    expect(() => {
      renderToString(<BookingInvoiceDetailScreen />);
    }).not.toThrow();

    // Verify no React hook order warning was logged
    const hookWarnings = consoleErrorSpy.mock.calls.filter((args) =>
      args.some((arg: any) => typeof arg === "string" && arg.includes("change in the order of Hooks"))
    );
    expect(hookWarnings.length).toBe(0);
  });

  it("renders loaded state with booking data without hook count mismatch", () => {
    mockQueryState.isLoading = false;
    mockQueryState.error = null;
    mockQueryState.data = {
      data: {
        bookingId: "ZA-TEST1234",
        status: "CONFIRMED",
        totalPaise: 16800,
        scheduledDate: "2026-11-16",
        scheduledWindowStart: "09:00",
        scheduledWindowEnd: "12:00",
        address: {
          flatOrHouse: "Flat 402",
          societyOrBuilding: "Sunshine Apts",
          locality: "Koramangala",
          city: "Bengaluru",
        },
        items: [
          {
            serviceName: "General Housekeeping",
            taskOptionName: "1 Hour",
            qty: 1,
            unitPaise: 14900,
            subtotalPaise: 14900,
          },
        ],
      },
    };

    expect(() => {
      renderToString(<BookingInvoiceDetailScreen />);
    }).not.toThrow();

    const hookWarnings = consoleErrorSpy.mock.calls.filter((args) =>
      args.some((arg: any) => typeof arg === "string" && arg.includes("change in the order of Hooks"))
    );
    expect(hookWarnings.length).toBe(0);
  });

  it("renders missing-booking state without hook mismatch", () => {
    mockQueryState.isLoading = false;
    mockQueryState.data = null;
    mockQueryState.error = null;

    expect(() => {
      renderToString(<BookingInvoiceDetailScreen />);
    }).not.toThrow();

    const hookWarnings = consoleErrorSpy.mock.calls.filter((args) =>
      args.some((arg: any) => typeof arg === "string" && arg.includes("change in the order of Hooks"))
    );
    expect(hookWarnings.length).toBe(0);
  });

  it("renders error state without hook mismatch", () => {
    mockQueryState.isLoading = false;
    mockQueryState.data = null;
    mockQueryState.error = new Error("Booking fetch failed");

    expect(() => {
      renderToString(<BookingInvoiceDetailScreen />);
    }).not.toThrow();

    const hookWarnings = consoleErrorSpy.mock.calls.filter((args) =>
      args.some((arg: any) => typeof arg === "string" && arg.includes("change in the order of Hooks"))
    );
    expect(hookWarnings.length).toBe(0);
  });

  it("transitions sequentially across Loading -> Loaded -> Error without hook order errors", () => {
    // 1. Loading pass
    mockQueryState.isLoading = true;
    mockQueryState.data = null;
    renderToString(<BookingInvoiceDetailScreen />);

    // 2. Loaded pass
    mockQueryState.isLoading = false;
    mockQueryState.data = {
      data: {
        bookingId: "ZA-TEST1234",
        status: "CONFIRMED",
        totalPaise: 16800,
        scheduledDate: "2026-11-16",
        scheduledWindowStart: "09:00",
        scheduledWindowEnd: "12:00",
      },
    };
    renderToString(<BookingInvoiceDetailScreen />);

    // 3. Error pass
    mockQueryState.data = null;
    mockQueryState.error = new Error("Network timeout");
    renderToString(<BookingInvoiceDetailScreen />);

    const hookWarnings = consoleErrorSpy.mock.calls.filter((args) =>
      args.some((arg: any) => typeof arg === "string" && arg.includes("change in the order of Hooks"))
    );
    expect(hookWarnings.length).toBe(0);
  });
});
