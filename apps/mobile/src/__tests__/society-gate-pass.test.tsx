import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";
import { Text, TouchableOpacity, View } from "react-native";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);

const mockReplace = jest.fn();
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), replace: mockReplace, back: jest.fn() }),
}));

jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("react-native-safe-area-context", () => {
  const { View } = require("react-native");
  return { SafeAreaView: View };
});

jest.mock("@/ui/tokens", () => ({
  BRAND: "#0D5C58",
  BRAND_DARK: "#0A4643",
  BRAND_LIGHT: "#E6F4F1",
  CARD: "#FFFFFF",
  INK: "#0F172A",
  LINE: "#E2E8F0",
  MUTED: "#64748B",
  SURFACE: "#F8FAFC",
  triggerHaptic: jest.fn(),
}));

const mockGetJobDetails = jest.fn();
const mockClearGatePass = jest.fn();
const mockGetGatePass = jest.fn();

jest.mock("@/lib/api", () => ({
  ApiError: function ApiError(this: any, status: number, message: string) {
    this.status = status;
    this.message = message;
  },
  partnerApi: {
    getJobDetails: (...a: unknown[]) => mockGetJobDetails(...a),
    updateStatus: jest.fn(),
    verifyOtpHandshake: jest.fn(),
    requestExtension: jest.fn(),
    getGatePass: (...a: unknown[]) => mockGetGatePass(...a),
    clearGatePass: (...a: unknown[]) => mockClearGatePass(...a),
  },
  bookingApi: {
    getGatePass: jest.fn(),
    updateGatePass: jest.fn(),
  },
}));

const mockStore: any = {
  partnerToken: "partner-token-xyz",
  activeJob: null,
  updateActiveJobStatus: jest.fn((status: string) => {
    mockStore.activeJob = { ...mockStore.activeJob, status };
  }),
  setActiveJob: jest.fn(),
  clearPartnerSession: jest.fn(),
};

jest.mock("@/store", () => ({
  usePartnerStore: () => mockStore,
}));

import PartnerActiveJobScreen from "../../app/partner/active-job";

describe("Society Gate Pass Mobile Component (TSK-SOCIETY-GATEPASS-001)", () => {
  const societyPassData = {
    passId: "SPASS-TEST01",
    bookingId: "ZA-JOB-SOC-1",
    societyId: "SOC-ATS-DOLCE",
    societyName: "ATS Dolce",
    gateEntrySystem: "MY_GATE",
    gatePassCode: "729410",
    towerOrBlock: "Tower 3",
    flatNumber: "Flat 1204",
    residentName: "Pooja Verma",
    gateInstructions: "Show pass code to Gate 1 security guard",
    status: "PRE_APPROVED",
    gateClearedAt: null,
  };

  const activeJob = {
    assignmentId: "ASG-SOC-1",
    bookingId: "ZA-JOB-SOC-1",
    status: "EN_ROUTE",
    scheduledDate: "2026-11-28",
    scheduledWindow: "10:00 - 12:00",
    locality: "Zeta 1",
    city: "Greater Noida",
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockStore.activeJob = { ...activeJob };
  });

  it("1. Renders high-contrast gate clearance card with 6-digit visitor PIN for society jobs", async () => {
    mockGetJobDetails.mockResolvedValueOnce({
      data: {
        booking: {
          bookingId: "ZA-JOB-SOC-1",
          status: "PARTNER_EN_ROUTE",
          items: [{ serviceName: "Deep Cleaning" }],
          address: { locality: "Zeta 1", city: "Greater Noida", societyOrBuilding: "ATS Dolce" },
          societyPass: societyPassData,
        },
        assignment: { status: "EN_ROUTE" },
      },
    });

    let component: any;
    await act(async () => {
      component = renderer.create(<PartnerActiveJobScreen />);
    });

    const root = component.root;
    const card = root.findByProps({ testID: "partner-society-gate-pass" });
    expect(card).toBeTruthy();

    const code = root.findByProps({ testID: "partner-gate-pass-code" });
    expect(code.props.children).toBe("729410");

    const confirmBtn = root.findByProps({ testID: "confirm-gate-clearance-btn" });
    expect(confirmBtn).toBeTruthy();
  });

  it("2. Partner clicking 'Confirm Gate Entry' invokes partnerApi.clearGatePass and updates status to GATE_CLEARED", async () => {
    mockGetJobDetails.mockResolvedValueOnce({
      data: {
        booking: {
          bookingId: "ZA-JOB-SOC-1",
          status: "PARTNER_EN_ROUTE",
          items: [{ serviceName: "Deep Cleaning" }],
          address: { locality: "Zeta 1", city: "Greater Noida", societyOrBuilding: "ATS Dolce" },
          societyPass: societyPassData,
        },
        assignment: { status: "EN_ROUTE" },
      },
    });

    mockClearGatePass.mockResolvedValueOnce({
      data: {
        ...societyPassData,
        status: "GATE_CLEARED",
        gateClearedAt: new Date().toISOString(),
      },
    });

    let component: any;
    await act(async () => {
      component = renderer.create(<PartnerActiveJobScreen />);
    });

    const root = component.root;
    const confirmBtn = root.findByProps({ testID: "confirm-gate-clearance-btn" });

    await act(async () => {
      confirmBtn.props.onPress();
    });

    expect(mockClearGatePass).toHaveBeenCalledWith("ZA-JOB-SOC-1", "partner-token-xyz");

    // After clearing gate, confirm button is no longer rendered
    const confirmBtnAfter = root.findAllByProps({ testID: "confirm-gate-clearance-btn" });
    expect(confirmBtnAfter.length).toBe(0);
  });

  it("3. Non-society job does not render the gate clearance card", async () => {
    mockGetJobDetails.mockResolvedValueOnce({
      data: {
        booking: {
          bookingId: "ZA-JOB-STANDALONE",
          status: "PARTNER_EN_ROUTE",
          items: [{ serviceName: "Regular Cleaning" }],
          address: { locality: "Sector 15", city: "Greater Noida" },
          societyPass: null,
        },
        assignment: { status: "EN_ROUTE" },
      },
    });

    let component: any;
    await act(async () => {
      component = renderer.create(<PartnerActiveJobScreen />);
    });

    const root = component.root;
    const card = root.findAllByProps({ testID: "partner-society-gate-pass" });
    expect(card.length).toBe(0);
  });
});
