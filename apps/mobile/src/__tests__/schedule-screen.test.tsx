import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";
import { Text } from "react-native";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);

jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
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
  };
});

jest.mock("@/lib/api", () => ({ availabilityApi: {} }));

const mockSetSlot = jest.fn();
const mockCheckout: { slot: any; setSlot: jest.Mock; address: any; setAddress: jest.Mock } = {
  slot: null,
  setSlot: mockSetSlot,
  address: { label: "Home", flatOrHouse: "A-101", locality: "Sector 50" },
  setAddress: jest.fn(),
};
const mockCart = { serviceAreaId: "greater-noida", items: [{ serviceId: "utensil-washing", qty: 1 }] as any[] };
jest.mock("@/store", () => ({
  useCartStore: (sel: any) => sel(mockCart),
  useLocationStore: (sel: any) => sel({ activeServiceArea: null, selectedAddress: null }),
  useCheckoutStore: () => mockCheckout,
}));

const queriedKeys: unknown[][] = [];
const mockSlotsQuery: { data: any; isLoading: boolean; error: any } = { data: null, isLoading: false, error: null };
jest.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }: { queryKey: unknown[] }) => {
    queriedKeys.push(queryKey);
    return { ...mockSlotsQuery, refetch: jest.fn() };
  },
}));

import CheckoutScheduleScreen from "../../app/checkout/schedule";

function isoInDays(offset: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

let activeTree: renderer.ReactTestRenderer | null = null;

function render() {
  if (activeTree) {
    try {
      activeTree.unmount();
    } catch {}
    activeTree = null;
  }
  let tree!: renderer.ReactTestRenderer;
  act(() => {
    tree = renderer.create(<CheckoutScheduleScreen />);
  });
  activeTree = tree;
  return tree;
}

function texts(tree: renderer.ReactTestRenderer): string[] {
  return tree.root.findAllByType(Text).map((t: any) => {
    const c = t.props.children;
    return Array.isArray(c) ? c.filter((x: unknown) => typeof x === "string" || typeof x === "number").join("") : String(c);
  });
}

function press(tree: renderer.ReactTestRenderer, testID: string) {
  const el = tree.root.find((n: any) => n.props.testID === testID && typeof n.props.onPress === "function");
  act(() => el.props.onPress());
}

describe("Checkout schedule screen", () => {
  afterEach(() => {
    if (activeTree) {
      try {
        activeTree.unmount();
      } catch {}
      activeTree = null;
    }
  });

  beforeEach(() => {
    mockSetSlot.mockClear();
    mockCheckout.slot = null;
    mockCart.items = [{ serviceId: "utensil-washing", qty: 1 }];
    mockSlotsQuery.data = {
      data: [
        { id: "s1", date: isoInDays(1), windowStart: "09:00", windowEnd: "12:00", capacity: 10, bookedCount: 3 },
        { id: "s2", date: isoInDays(1), windowStart: "15:00", windowEnd: "18:00", capacity: 5, bookedCount: 4 },
      ],
    };
    queriedKeys.length = 0;
  });

  it("discards a restored slot from an earlier session and loads tomorrow instead", () => {
    mockCheckout.slot = { id: "old", date: "2025-01-01", windowStart: "09:00", windowEnd: "12:00" };
    render();
    expect(mockSetSlot).toHaveBeenCalledWith(null);
    expect(queriedKeys[0]).toEqual(["slots", "greater-noida", isoInDays(1)]);
  });

  it("discards a leftover monthly slot when the cart is a one-time booking", () => {
    mockCheckout.slot = { id: `monthly-${isoInDays(2)}`, date: isoInDays(2), windowStart: "x", windowEnd: "y", isMonthly: true };
    render();
    expect(mockSetSlot).toHaveBeenCalledWith(null);
  });

  it("keeps a restored slot that is still in this week's picker", () => {
    mockCheckout.slot = { id: "s1", date: isoInDays(1), windowStart: "09:00", windowEnd: "12:00" };
    const tree = render();
    expect(mockSetSlot).not.toHaveBeenCalledWith(null);
    expect(queriedKeys[0]).toEqual(["slots", "greater-noida", isoInDays(1)]);
    // Footer summarises the kept slot instead of asking the customer to pick one.
    const t = texts(tree);
    expect(t).not.toContain("Pick a time slot to continue");
    expect(t.some((x) => x.includes(" · ") && x.endsWith("9:00 AM – 12:00 PM"))).toBe(true);
  });

  it("shows readable 12-hour windows and flags nearly full slots", () => {
    const t = texts(render());
    expect(t).toContain("9:00 AM – 12:00 PM");
    expect(t).toContain("3:00 PM – 6:00 PM");
    expect(t).toContain("Only 1 spot left");
    expect(t.filter((x) => x.startsWith("Only "))).toHaveLength(1);
  });

  it("explains the disabled button and records the chosen slot", () => {
    const tree = render();
    expect(texts(tree)).toContain("Pick a time slot to continue");
    press(tree, "schedule-slot-s2");
    expect(mockSetSlot).toHaveBeenCalledWith({ id: "s2", date: isoInDays(1), windowStart: "15:00", windowEnd: "18:00" });
  });

  it("clears the chosen slot when the customer switches day", () => {
    const tree = render();
    press(tree, `schedule-day-${isoInDays(3)}`);
    expect(mockSetSlot).toHaveBeenCalledWith(null);
  });

  it("displays cached availability warning and changes button to 'Connect to verify availability' when offline", () => {
    const { offlineManager } = require("@/lib/offline-manager");
    act(() => {
      offlineManager.setNetworkStatus("OFFLINE");
    });

    const tree = render();
    const t = texts(tree);

    expect(t.some((x: string) => x.includes("Viewing cached availability"))).toBe(true);
    expect(t).toContain("Connect to verify availability");

    act(() => {
      offlineManager.setNetworkStatus("ONLINE");
    });
  });

  it("does not show cached availability warning and shows 'Review order' when online", () => {
    const { offlineManager } = require("@/lib/offline-manager");
    act(() => {
      offlineManager.setNetworkStatus("ONLINE");
    });

    const tree = render();
    const t = texts(tree);

    expect(t.some((x: string) => x.includes("Viewing cached availability"))).toBe(false);
    expect(t).toContain("Review order");
  });
});
