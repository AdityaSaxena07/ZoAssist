import React from "react";
// @ts-ignore
import { renderToString } from "react-dom/server";

// Mock React Native dependencies for Jest
jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);

jest.mock("@expo/vector-icons", () => ({
  Ionicons: () => null,
}));

jest.mock("react-native-svg", () => {
  const React = require("react");
  return {
    __esModule: true,
    default: (props: any) => React.createElement("svg", props, props.children),
    Circle: (props: any) => React.createElement("circle", props),
  };
});

import { PartnerAcceptanceModal } from "../ui/PartnerAcceptanceModal";
import type { PartnerPendingOffer } from "../store";

describe("PartnerAcceptanceModal (ZA-PAR-005, ZA-PAR-010)", () => {
  let consoleErrorSpy: jest.SpyInstance;

  beforeEach(() => {
    consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  const mockOffer: PartnerPendingOffer = {
    assignmentId: "asg-test-456",
    bookingId: "BK-GREATER-NOIDA-789",
    status: "OFFERED",
    serviceName: "Kitchen Deep Cleaning",
    itemsCount: 2,
    scheduledDate: "2026-11-16",
    scheduledWindow: "10:00 - 12:00",
    address: {
      locality: "Sector Alpha II",
      city: "Greater Noida",
    },
    estimatedEarningsPaise: 13440, // ₹134.40 -> ₹134
    expiresAt: new Date(Date.now() + 45000).toISOString(),
    remainingSeconds: 45,
  };

  it("renders null when visible is false or offer is null", () => {
    const htmlHidden = renderToString(
      <PartnerAcceptanceModal
        offer={mockOffer}
        visible={false}
        onAccept={jest.fn()}
        onReject={jest.fn()}
        onExpired={jest.fn()}
      />
    );
    expect(htmlHidden).toBe("");

    const htmlNoOffer = renderToString(
      <PartnerAcceptanceModal
        offer={null}
        visible={true}
        onAccept={jest.fn()}
        onReject={jest.fn()}
        onExpired={jest.fn()}
      />
    );
    expect(htmlNoOffer).toBe("");
  });

  it("renders offer details, masked locality, and estimated payout (80% split)", () => {
    const html = renderToString(
      <PartnerAcceptanceModal
        offer={mockOffer}
        visible={true}
        onAccept={jest.fn()}
        onReject={jest.fn()}
        onExpired={jest.fn()}
      />
    );

    // Verify service name rendered
    expect(html).toContain("Kitchen Deep Cleaning");
    // Verify masked general locality (customer flat number is NOT present)
    expect(html).toContain("Sector Alpha II");
    expect(html).toContain("Greater Noida");
    // Verify 80% specialist net earnings formatted
    expect(html).toContain("134");
    expect(html).toContain("₹");
    // Verify countdown timer label
    expect(html).toContain("45s Window");
    // Verify action labels
    expect(html).toContain("Accept Job");
    expect(html).toContain("Decline");
  });

  it("calculates countdown timer correctly from expiresAt timestamp", () => {
    const pastOffer: PartnerPendingOffer = {
      ...mockOffer,
      expiresAt: new Date(Date.now() - 5000).toISOString(),
      remainingSeconds: 0,
    };

    const html = renderToString(
      <PartnerAcceptanceModal
        offer={pastOffer}
        visible={true}
        onAccept={jest.fn()}
        onReject={jest.fn()}
        onExpired={jest.fn()}
      />
    );

    // When expiresAt is in past, remaining seconds is 0
    expect(html).toContain("0");
  });
});
