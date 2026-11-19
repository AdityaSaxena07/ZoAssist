import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";
import { Text } from "react-native";
import PartnerHistoryScreen from "../../app/partner/history";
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

const mockHaptic = jest.fn();
jest.mock("@/ui/tokens", () => ({
  BRAND: "#0D5C58",
  BRAND_DARK: "#0A4643",
  BRAND_LIGHT: "#E6F4F1",
  CARD: "#FFFFFF",
  INK: "#0F172A",
  LINE: "#E2E8F0",
  MUTED: "#64748B",
  SURFACE: "#F8FAFC",
  triggerHaptic: (...args: unknown[]) => mockHaptic(...args),
}));

jest.mock("@/lib/api", () => ({
  partnerApi: {
    getJobs: jest.fn(),
  },
}));

const mockSetActiveJob = jest.fn();
jest.mock("@/store", () => ({
  usePartnerStore: () => ({
    partnerToken: "test-partner-token",
    setActiveJob: mockSetActiveJob,
  }),
}));

function getTexts(tree: renderer.ReactTestRenderer): string[] {
  return tree.root.findAllByType(Text).map((t: any) => {
    const c = t.props.children;
    return Array.isArray(c)
      ? c.filter((x) => typeof x === "string" || typeof x === "number").join("")
      : String(c);
  });
}

describe("PartnerHistoryScreen", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("fetches completed jobs on mount and renders booking list with earnings", async () => {
    (partnerApi.getJobs as jest.Mock).mockResolvedValueOnce({
      data: [
        {
          assignmentId: "asg-01",
          bookingId: "BK-1001",
          status: "COMPLETED",
          serviceName: "Deep Bathroom Cleaning",
          scheduledDate: "2026-11-18",
          scheduledWindow: "10:00 - 11:00",
          locality: "Sector 62",
          city: "Noida",
          partnerEarnings: {
            baseFarePaise: 24000,
            deductionsPaise: 240,
            netEarningsPaise: 23760,
          },
        },
      ],
    });

    let component: any;
    await act(async () => {
      component = renderer.create(<PartnerHistoryScreen />);
    });

    expect(partnerApi.getJobs).toHaveBeenCalledWith({ status: "COMPLETED", limit: 50 }, "test-partner-token");
    const allTexts = getTexts(component).join(" ");
    expect(allTexts).toContain("BK-1001");
    expect(allTexts).toContain("Deep Bathroom Cleaning");
    expect(allTexts).toContain("₹237.60");
  });

  it("switches to upcoming tab and requests upcoming jobs", async () => {
    (partnerApi.getJobs as jest.Mock)
      .mockResolvedValueOnce({ data: [] })
      .mockResolvedValueOnce({
        data: [
          {
            assignmentId: "asg-02",
            bookingId: "BK-1002",
            status: "ACCEPTED",
            serviceName: "Kitchen Dusting",
            scheduledDate: "2026-11-19",
            scheduledWindow: "14:00 - 15:00",
            locality: "Indirapuram",
            city: "Ghaziabad",
          },
        ],
      });

    let component: any;
    await act(async () => {
      component = renderer.create(<PartnerHistoryScreen />);
    });

    const upcomingTab = component.root.find(
      (n: any) => n.props.testID === "tab-upcoming",
    );
    expect(upcomingTab).toBeDefined();

    await act(async () => {
      upcomingTab.props.onPress();
    });

    expect(partnerApi.getJobs).toHaveBeenCalledWith({ status: "UPCOMING", limit: 50 }, "test-partner-token");
    const allTexts = getTexts(component).join(" ");
    expect(allTexts).toContain("BK-1002");
    expect(allTexts).toContain("Kitchen Dusting");
    expect(allTexts).toContain("Open Job Workspace");
  });

  it("renders empty state when no records exist for selected tab", async () => {
    (partnerApi.getJobs as jest.Mock).mockResolvedValueOnce({ data: [] });

    let component: any;
    await act(async () => {
      component = renderer.create(<PartnerHistoryScreen />);
    });

    const allTexts = getTexts(component).join(" ");
    expect(allTexts).toContain("No completed jobs yet");
  });
});
