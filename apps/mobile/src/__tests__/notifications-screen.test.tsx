import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);

const mockPush = jest.fn();
const mockBack = jest.fn();
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush, back: mockBack }),
}));

jest.mock("@expo/vector-icons", () => ({
  Ionicons: () => null,
}));

jest.mock("react-native-safe-area-context", () => {
  const { View } = require("react-native");
  return {
    SafeAreaView: ({ children, style }: any) => <View style={style}>{children}</View>,
  };
});

const mockUseQuery = jest.fn();
const mockMutateRead = jest.fn();
const mockMutateReadAll = jest.fn();

jest.mock("@tanstack/react-query", () => ({
  useQuery: (args: any) => mockUseQuery(args),
  useMutation: (args: any) => {
    if (args.mutationFn.toString().includes("markAllNotificationsRead")) {
      return { mutate: mockMutateReadAll, isPending: false };
    }
    return { mutate: mockMutateRead, isPending: false };
  },
  useQueryClient: () => ({
    invalidateQueries: jest.fn(),
  }),
}));

jest.mock("@/store", () => ({
  useAuthStore: () => ({
    firebaseToken: "test-firebase-token",
    uid: "test-user-001",
  }),
}));

import NotificationsScreen from "../../app/notifications";

describe("TSK-NOTIF-001: Customer Mobile Notifications Feed (Domain 5.6)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("renders notification items with titles, bodies, and unread indicator", () => {
    mockUseQuery.mockReturnValue({
      data: {
        data: [
          {
            id: "NOTIF-001",
            recipientUid: "test-user-001",
            type: "BOOKING_CONFIRMED",
            title: "Booking Confirmed",
            body: "Your utensil washing service is confirmed for 10:00 AM.",
            data: { bookingId: "ZA-TEST-001" },
            read: false,
            createdAt: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
          },
          {
            id: "NOTIF-002",
            recipientUid: "test-user-001",
            type: "REFUND_PROCESSED",
            title: "Refund Processed",
            body: "A refund of ₹350 has been returned to your original payment method.",
            data: { amount: 350 },
            read: true,
            createdAt: new Date(Date.now() - 2 * 3600 * 1000).toISOString(),
          },
        ],
        meta: {
          unreadCount: 1,
          total: 2,
        },
      },
      isLoading: false,
      refetch: jest.fn(),
    });

    let tree: any;
    act(() => {
      tree = renderer.create(<NotificationsScreen />);
    });

    const texts = tree.root.findAllByType("Text" as any).map((t: any) => t.props.children);
    const joined = JSON.stringify(texts);

    expect(joined).toContain("Notifications");
    expect(joined).toContain("1 new");
    expect(joined).toContain("Booking Confirmed");
    expect(joined).toContain("Refund Processed");
    expect(joined).toContain("Booking #ZA-TEST-001");
  });

  it("renders empty state illustration when user has zero notifications", () => {
    mockUseQuery.mockReturnValue({
      data: {
        data: [],
        meta: { unreadCount: 0, total: 0 },
      },
      isLoading: false,
      refetch: jest.fn(),
    });

    let tree: any;
    act(() => {
      tree = renderer.create(<NotificationsScreen />);
    });

    const texts = tree.root.findAllByType("Text" as any).map((t: any) => t.props.children);
    const joined = JSON.stringify(texts);

    expect(joined).toContain("You're all caught up!");
    expect(joined).not.toContain("1 new");
  });

  it("triggers markRead and navigates to booking detail on notification press", () => {
    mockUseQuery.mockReturnValue({
      data: {
        data: [
          {
            id: "NOTIF-001",
            recipientUid: "test-user-001",
            type: "PARTNER_EN_ROUTE",
            title: "Specialist En Route",
            body: "Specialist is on the way.",
            data: { bookingId: "ZA-TEST-001" },
            read: false,
            createdAt: new Date().toISOString(),
          },
        ],
        meta: { unreadCount: 1, total: 1 },
      },
      isLoading: false,
      refetch: jest.fn(),
    });

    let tree: any;
    act(() => {
      tree = renderer.create(<NotificationsScreen />);
    });

    const notifCard = tree.root.findAllByProps({ activeOpacity: 0.7 })[0];
    act(() => {
      notifCard.props.onPress();
    });

    expect(mockMutateRead).toHaveBeenCalledWith("NOTIF-001");
    expect(mockPush).toHaveBeenCalledWith("/booking/ZA-TEST-001");
  });

  it("triggers markAllRead when tapping 'Mark read' in header", () => {
    mockUseQuery.mockReturnValue({
      data: {
        data: [
          {
            id: "NOTIF-001",
            recipientUid: "test-user-001",
            type: "BOOKING_CONFIRMED",
            title: "Booking Confirmed",
            body: "Confirmed.",
            read: false,
            createdAt: new Date().toISOString(),
          },
        ],
        meta: { unreadCount: 1, total: 1 },
      },
      isLoading: false,
      refetch: jest.fn(),
    });

    let tree: any;
    act(() => {
      tree = renderer.create(<NotificationsScreen />);
    });

    const markAllBtn = tree.root.findByProps({
      accessibilityLabel: "Mark all notifications as read",
    });

    act(() => {
      markAllBtn.props.onPress();
    });

    expect(mockMutateReadAll).toHaveBeenCalledTimes(1);
  });

  it("renders error state with retry button when query fails", () => {
    const mockRefetch = jest.fn();
    mockUseQuery.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error("Network request timed out"),
      refetch: mockRefetch,
    });

    let tree: any;
    act(() => {
      tree = renderer.create(<NotificationsScreen />);
    });

    const texts = tree.root.findAllByType("Text" as any).map((t: any) => t.props.children);
    const joined = JSON.stringify(texts);

    expect(joined).toContain("Could not load notifications");
    expect(joined).toContain("Network request timed out");

    const retryBtn = tree.root.findByProps({
      accessibilityLabel: "Retry loading notifications",
    });
    act(() => {
      retryBtn.props.onPress();
    });

    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });
});
