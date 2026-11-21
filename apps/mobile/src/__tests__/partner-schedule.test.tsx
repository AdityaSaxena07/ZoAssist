import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";
import { Text, Switch, TouchableOpacity, TextInput } from "react-native";
import PartnerScheduleScreen from "../../app/partner/schedule";
import { partnerApi } from "@/lib/api";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const mockPush = jest.fn();
const mockBack = jest.fn();
const mockReplace = jest.fn();

jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace, back: mockBack }),
}));

jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("react-native-safe-area-context", () => {
  const { View } = require("react-native");
  return { SafeAreaView: View };
});

jest.mock("@/ui", () => ({
  BRAND: "#0D5C58",
  INK: "#0F172A",
  LINE: "#E2E8F0",
  MUTED: "#64748B",
  Card: ({ children, style }: any) => {
    const { View } = require("react-native");
    return <View style={style}>{children}</View>;
  },
}));

jest.mock("@/lib/api", () => ({
  partnerApi: {
    getSchedule: jest.fn(),
    updateSchedule: jest.fn(),
    addScheduleOverride: jest.fn(),
    deleteScheduleOverride: jest.fn(),
    getScheduleReservations: jest.fn(),
  },
}));

jest.mock("@/store", () => ({
  usePartnerStore: () => ({
    partnerToken: "test-partner-token-123",
  }),
}));

const mockScheduleData = {
  partnerUid: "ptr-sched-123",
  serviceAreaId: "greater-noida",
  weeklySchedule: [
    { dayOfWeek: 0, isWorking: false, shifts: [] },
    { dayOfWeek: 1, isWorking: true, shifts: [{ start: "09:00", end: "19:00" }] },
    { dayOfWeek: 2, isWorking: true, shifts: [{ start: "09:00", end: "19:00" }] },
    { dayOfWeek: 3, isWorking: true, shifts: [{ start: "09:00", end: "19:00" }] },
    { dayOfWeek: 4, isWorking: true, shifts: [{ start: "09:00", end: "19:00" }] },
    { dayOfWeek: 5, isWorking: true, shifts: [{ start: "09:00", end: "19:00" }] },
    { dayOfWeek: 6, isWorking: true, shifts: [{ start: "10:00", end: "16:00" }] },
  ],
  dateOverrides: [
    { date: "2026-12-25", type: "HOLIDAY" as const, reason: "Christmas Festival" },
  ],
  bufferMinutes: 15,
  maxDailyBookings: 6,
  isActive: true,
};

const mockReservationsData = [
  {
    reservationId: "res-001",
    bookingId: "B-TEST-001",
    partnerUid: "ptr-sched-123",
    serviceAreaId: "greater-noida",
    date: new Date().toISOString().split("T")[0]!,
    windowStart: "10:00",
    windowEnd: "12:00",
    startMinutes: 600,
    endMinutes: 720,
    bufferStartMinutes: 585,
    bufferEndMinutes: 735,
    status: "CONFIRMED" as const,
  },
];

function getTexts(tree: renderer.ReactTestRenderer): string[] {
  return tree.root.findAllByType(Text).map((t: any) => {
    const c = t.props.children;
    return Array.isArray(c)
      ? c.filter((x) => typeof x === "string" || typeof x === "number").join("")
      : String(c);
  });
}

describe("PartnerScheduleScreen Component Tests", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    (partnerApi.getSchedule as jest.Mock).mockResolvedValue({
      data: mockScheduleData,
    });
    (partnerApi.getScheduleReservations as jest.Mock).mockResolvedValue({
      data: mockReservationsData,
    });
  });

  afterEach(() => {
    act(() => {
      jest.runOnlyPendingTimers();
    });
    jest.useRealTimers();
  });

  it("renders header and weekly shifts correctly after loading", async () => {
    let tree: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<PartnerScheduleScreen />);
    });

    const texts = getTexts(tree!);
    expect(texts).toContain("Shift & Availability");
    expect(texts).toContain("Weekly Shifts");
    expect(texts).toContain("Monday");
    expect(texts).toContain("Sunday");
    expect(texts).toContain("ACTIVE ON DUTY");
    expect(texts).toContain("OFF DUTY");
    expect(texts).toContain("15 min");
    expect(texts).toContain("6 visits");
  });

  it("toggles day working status and saves updated schedule", async () => {
    (partnerApi.updateSchedule as jest.Mock).mockResolvedValue({
      data: {
        ...mockScheduleData,
        weeklySchedule: mockScheduleData.weeklySchedule.map((d) =>
          d.dayOfWeek === 1 ? { ...d, isWorking: false } : d,
        ),
      },
    });

    let tree: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<PartnerScheduleScreen />);
    });

    // Find Sunday switch (day 0) and toggle to active
    const sundaySwitch = tree!.root.findByProps({ testID: "day-switch-0" });
    await act(async () => {
      sundaySwitch.props.onValueChange(true);
    });

    // Save shifts
    const saveBtn = tree!.root.findByProps({ testID: "save-shifts-button" });
    await act(async () => {
      saveBtn.props.onPress();
    });

    expect(partnerApi.updateSchedule).toHaveBeenCalledTimes(1);
    expect((partnerApi.updateSchedule as jest.Mock).mock.calls[0][0].weeklySchedule).toBeDefined();
    expect((partnerApi.updateSchedule as jest.Mock).mock.calls[0][1]).toBe("test-partner-token-123");
  });

  it("switches to Leaves & Holidays tab and displays current overrides", async () => {
    let tree: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<PartnerScheduleScreen />);
    });

    const overridesTab = tree!.root.findByProps({ testID: "tab-overrides" });
    await act(async () => {
      overridesTab.props.onPress();
    });

    const texts = getTexts(tree!);
    expect(texts).toContain("UPCOMING LEAVES & HOLIDAYS");
    expect(texts).toContain("2026-12-25");
    expect(texts).toContain("HOLIDAY");
    expect(texts).toContain("Reason: Christmas Festival");
  });

  it("deletes a date override when delete button is pressed", async () => {
    (partnerApi.deleteScheduleOverride as jest.Mock).mockResolvedValue({
      data: {
        ...mockScheduleData,
        dateOverrides: [],
      },
    });

    let tree: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<PartnerScheduleScreen />);
    });

    const overridesTab = tree!.root.findByProps({ testID: "tab-overrides" });
    await act(async () => {
      overridesTab.props.onPress();
    });

    const deleteBtn = tree!.root.findByProps({ testID: "delete-override-2026-12-25" });
    await act(async () => {
      deleteBtn.props.onPress();
    });

    expect(partnerApi.deleteScheduleOverride).toHaveBeenCalledWith("2026-12-25", "test-partner-token-123");
  });

  it("switches to Booked Slots tab and displays reservations with travel buffers", async () => {
    let tree: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<PartnerScheduleScreen />);
    });

    const reservationsTab = tree!.root.findByProps({ testID: "tab-reservations" });
    await act(async () => {
      reservationsTab.props.onPress();
    });

    const texts = getTexts(tree!);
    expect(texts).toContain("10:00 - 12:00");
    expect(texts).toContain("CONFIRMED");
    expect(texts).toContain("Booking: B-TEST-001");
    expect(partnerApi.getScheduleReservations).toHaveBeenCalled();
  });

  it("displays error banner when loading schedule fails", async () => {
    (partnerApi.getSchedule as jest.Mock).mockRejectedValueOnce(
      new Error("Network connection lost"),
    );

    let tree: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<PartnerScheduleScreen />);
    });

    const texts = getTexts(tree!);
    expect(texts).toContain("Network connection lost");
  });
});
