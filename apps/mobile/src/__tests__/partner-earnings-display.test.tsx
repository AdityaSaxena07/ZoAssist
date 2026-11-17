import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";
import { Text } from "react-native";
import {
  breakdownReconciles,
  earningsBreakdown,
  formatLocality,
  formatRupees,
  formatTimeWindow,
  humanizeSlug,
} from "../lib/partner-earnings";
import { buildNavigationUrl } from "../lib/partner-navigation";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
}));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("react-native-safe-area-context", () => {
  const { View } = require("react-native");
  return { SafeAreaView: View };
});
jest.mock("@/ui/tokens", () => ({
  BRAND: "#0D5C58", BRAND_DARK: "#0A4643", BRAND_LIGHT: "#E6F4F1", CARD: "#FFFFFF",
  INK: "#0F172A", LINE: "#E2E8F0", MUTED: "#64748B", SURFACE: "#F8FAFC",
  triggerHaptic: () => {},
}));
const mockGetJobs = jest.fn();
jest.mock("@/lib/api", () => ({ partnerApi: { getJobs: (...a: unknown[]) => mockGetJobs(...a) } }));
jest.mock("@/store", () => ({
  usePartnerStore: () => ({ partnerToken: "t", setActiveJob: jest.fn() }),
}));

import PartnerHistoryScreen from "../../app/partner/history";

/** Shapes taken from a real /v1/partner/jobs?status=COMPLETED response (dev data, 18 Nov). */
const paidJob = {
  assignmentId: "ASG-1",
  bookingId: "ZA-MWHKHVNI",
  status: "COMPLETED",
  serviceName: "General Housekeeping & Cleaning",
  scheduledDate: "2026-11-16",
  scheduledWindow: "12:00 - 15:15",
  locality: "4th Block, Koramangala",
  city: "Bengaluru",
  partnerEarnings: {
    baseFarePaise: 19840,
    extensionsFarePaise: 7920,
    incentivesPaise: 0,
    deductionsPaise: 278,
    netEarningsPaise: 27482,
    status: "PENDING_PAYOUT",
  },
};
const orphanJob = { assignmentId: "ASG-2", bookingId: "ZA-MWGSICTR", status: "COMPLETED", serviceName: "Household Service" };

describe("partner earnings presentation", () => {
  it("shows paise so breakdown lines add up to the net", () => {
    expect(formatRupees(27482)).toBe("₹274.82");
    expect(formatRupees(27500)).toBe("₹275");
    expect(formatRupees(12345600)).toBe("₹1,23,456");
    expect(formatRupees(-278)).toBe("−₹2.78");
  });

  it("includes extension fares, which the old card omitted, and reconciles with the server net", () => {
    const lines = earningsBreakdown(paidJob.partnerEarnings);
    expect(lines.map((l) => l.label)).toEqual(["Base fare", "Extensions", "TDS"]);
    expect(breakdownReconciles(paidJob.partnerEarnings)).toBe(true);
  });

  it("formats windows, slugs and localities without inventing values", () => {
    expect(formatTimeWindow("12:00 - 15:15")).toBe("12:00 PM – 3:15 PM");
    expect(formatTimeWindow("Now")).toBe("Now");
    expect(formatTimeWindow(undefined)).toBeNull();
    expect(humanizeSlug("general-housekeeping")).toBe("General Housekeeping");
    expect(formatLocality("4th Block, Koramangala", "Bengaluru")).toBe("4th Block, Koramangala, Bengaluru");
    expect(formatLocality(undefined, null)).toBeNull();
  });
});

describe("partner navigation link", () => {
  it("uses real coordinates when present", () => {
    expect(buildNavigationUrl("web", { latitude: 12.9352, longitude: 77.6245, locality: "Koramangala" })).toBe(
      "https://www.google.com/maps/dir/?api=1&destination=12.9352,77.6245",
    );
    expect(buildNavigationUrl("android", {}, [77.6245, 12.9352])).toBe("geo:0,0?q=12.9352,77.6245(Customer)");
  });

  it("falls back to an address search instead of a hard-coded city", () => {
    const url = buildNavigationUrl("ios", { latitude: null, longitude: null, locality: "4th Block, Koramangala", city: "Bengaluru" });
    expect(url).toBe("https://www.google.com/maps/search/?api=1&query=4th%20Block%2C%20Koramangala%2C%20Bengaluru");
    expect(url).not.toContain("28.4744");
  });

  it("returns null when nothing is known, and rejects 0,0", () => {
    expect(buildNavigationUrl("web", {})).toBeNull();
    expect(buildNavigationUrl("web", { latitude: 0, longitude: 0 })).toBeNull();
  });
});

describe("partner history card", () => {
  function texts(tree: renderer.ReactTestRenderer): string {
    return tree.root
      .findAllByType(Text)
      .map((t: any) => {
        const c = t.props.children;
        return Array.isArray(c) ? c.join("") : String(c);
      })
      .join(" | ");
  }

  it("shows a payout breakdown that matches the credited amount, and never invents a schedule or address", async () => {
    mockGetJobs.mockResolvedValue({ data: [paidJob, orphanJob], pagination: { page: 1, totalPages: 1 } });
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<PartnerHistoryScreen />);
    });
    await act(async () => {
      await Promise.resolve();
    });
    const t = texts(tree);
    expect(t).toContain("Base fare +₹198.40 • Extensions +₹79.20 • TDS −₹2.78");
    expect(t).toContain("₹274.82");
    expect(t).toContain("Mon, 16 Nov · 12:00 PM – 3:15 PM");
    expect(t).toContain("Schedule not available");
    expect(t).toContain("Address not available");
    expect(t).toContain("No earnings record for this visit");
    expect(t).not.toContain("Noida");
    expect(t).not.toContain("Scheduled Window");
    act(() => tree.unmount());
  });
});
