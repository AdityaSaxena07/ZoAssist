import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";
import { Text } from "react-native";
import PartnerProfileScreen from "../../app/partner/profile";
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
    getProfile: jest.fn(),
  },
}));

const mockClearSession = jest.fn();
jest.mock("@/store", () => ({
  usePartnerStore: () => ({
    partnerToken: "test-partner-token",
    clearPartnerSession: mockClearSession,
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

describe("PartnerProfileScreen", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("fetches partner profile and displays specialist KYC & bank verification", async () => {
    (partnerApi.getProfile as jest.Mock).mockResolvedValueOnce({
      data: {
        uid: "part-01",
        fullName: "Priya Sharma",
        phone: "+919876543210",
        primaryService: "Cleaning Specialist",
        verificationStatus: "APPROVED",
        rating: 4.95,
        reviewCount: 52,
        experienceYears: 4,
        completedBookings: 180,
        zones: ["Sector 62", "Indirapuram"],
        skills: ["Deep Cleaning", "Floor Mopping"],
        kyc: {
          bankAccount: {
            maskedAccountNumber: "••••••••5678",
            bankName: "State Bank of India",
            ifscCode: "SBIN0001234",
            verificationStatus: "VERIFIED",
          },
        },
      },
    });

    let component: any;
    await act(async () => {
      component = renderer.create(<PartnerProfileScreen />);
    });

    expect(partnerApi.getProfile).toHaveBeenCalled();
    const allTexts = getTexts(component).join(" ");
    expect(allTexts).toContain("Priya Sharma");
    expect(allTexts).toContain("+919876543210");
    expect(allTexts).toContain("Verified & Approved for Duty");
    expect(allTexts).toContain("••••••••5678");
    expect(allTexts).toContain("State Bank of India");
    expect(allTexts).toContain("SBIN0001234");
    expect(allTexts).toContain("Sector 62");
    expect(allTexts).toContain("Deep Cleaning");
  });

  it("displays verification under review status when status is SUBMITTED", async () => {
    (partnerApi.getProfile as jest.Mock).mockResolvedValueOnce({
      data: {
        uid: "part-02",
        fullName: "Rahul Verma",
        phone: "+919123456789",
        primaryService: "Cook Specialist",
        verificationStatus: "SUBMITTED",
        kyc: {
          bankAccount: {
            maskedAccountNumber: "••••••••9999",
            bankName: "HDFC Bank",
            ifscCode: "HDFC0004321",
            verificationStatus: "PENDING",
          },
        },
      },
    });

    let component: any;
    await act(async () => {
      component = renderer.create(<PartnerProfileScreen />);
    });

    const allTexts = getTexts(component).join(" ");
    expect(allTexts).toContain("Verification Under Review");
    expect(allTexts).toContain("Rahul Verma");
  });
});
