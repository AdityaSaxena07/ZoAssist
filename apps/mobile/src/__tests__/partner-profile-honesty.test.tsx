import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";
import { Text } from "react-native";
import { describeBankAccount, formatMetric, formatRating } from "../lib/partner-profile";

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
const mockGetProfile = jest.fn();
jest.mock("@/lib/api", () => ({ partnerApi: { getProfile: (...a: unknown[]) => mockGetProfile(...a) } }));
jest.mock("@/store", () => ({
  usePartnerStore: () => ({ partnerToken: "partner-session", clearPartnerSession: jest.fn() }),
}));

import PartnerProfileScreen from "../../app/partner/profile";

describe("describeBankAccount", () => {
  it("shows no account details and no payout promise when nothing was submitted", () => {
    const v = describeBankAccount({ maskedAccountNumber: null, bankName: null, ifscCode: null, verificationStatus: "NOT_SUBMITTED" });
    expect(v.hasAccount).toBe(false);
    expect(v.rows).toEqual([]);
    expect(v.statusLabel).toBe("Not submitted");
    expect(v.payoutNote).toMatch(/cannot be sent yet/);
    expect(v.payoutNote).not.toMatch(/credited/);
  });

  it("only calls an account verified when the bank verification says so", () => {
    expect(describeBankAccount({ maskedAccountNumber: "••••5678", verificationStatus: "VERIFIED" }).tone).toBe("verified");
    expect(describeBankAccount({ maskedAccountNumber: "••••5678", verificationStatus: "PENDING" }).tone).toBe("pending");
    expect(describeBankAccount({ maskedAccountNumber: "••••5678", verificationStatus: "REJECTED" }).statusLabel).toBe("Verification failed");
  });

  it("marks missing fields as not provided instead of filling in a sample bank", () => {
    const v = describeBankAccount({ maskedAccountNumber: "••••5678", verificationStatus: "PENDING" });
    expect(v.rows.find((r) => r.label === "Bank Name")?.value).toBe("Not provided");
    expect(v.rows.find((r) => r.label === "IFSC Code")?.value).toBe("Not provided");
  });
});

describe("rating and metric formatting", () => {
  it("never shows a default rating or rounds one up", () => {
    expect(formatRating(undefined)).toEqual({ value: "—", label: "No ratings yet" });
    expect(formatRating(4.8, 0)).toEqual({ value: "—", label: "No ratings yet" });
    expect(formatRating(4.95, 48).value).toBe("4.95");
    expect(formatRating(4.999, 3).value).toBe("4.99");
    expect(formatMetric(undefined)).toBe("—");
    expect(formatMetric(12)).toBe("12");
  });
});

describe("partner profile screen", () => {
  function allText(tree: renderer.ReactTestRenderer): string {
    return tree.root
      .findAllByType(Text)
      .map((t: any) => {
        const c = t.props.children;
        return Array.isArray(c) ? c.join("") : String(c);
      })
      .join(" | ");
  }

  it("shows the server's (empty) bank and metrics honestly", async () => {
    // Shape of the live /v1/partner/profile response for partner-priya-01 (18 Nov).
    mockGetProfile.mockResolvedValue({
      data: {
        profile: {
          uid: "partner-priya-01",
          fullName: "Priya Sharma",
          primaryService: "general-housekeeping",
          verificationStatus: "APPROVED",
        },
        kyc: {
          bankAccount: { maskedAccountNumber: null, ifscCode: null, accountHolderName: null, bankName: null, verificationStatus: "NOT_SUBMITTED" },
        },
      },
    });
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<PartnerProfileScreen />);
    });
    await act(async () => {
      await Promise.resolve();
    });
    const t = allText(tree);
    // Real partner fields from the nested { profile, kyc } response, not placeholders.
    expect(t).toContain("Priya Sharma");
    expect(t).toContain("General Housekeeping");
    expect(t).toContain("Verified & Approved for Duty");
    expect(t).not.toContain("Specialist Name");
    expect(t).not.toContain("Under Review");
    expect(t).toContain("Not submitted");
    expect(t).toContain("payouts cannot be sent yet");
    for (const invented of ["HDFC", "1234", "credited", "NOT_SUBMITTED", "150", "(48)", "4.9", "3+ yrs"]) {
      expect(t).not.toContain(invented);
    }
    act(() => tree.unmount());
  });
});
