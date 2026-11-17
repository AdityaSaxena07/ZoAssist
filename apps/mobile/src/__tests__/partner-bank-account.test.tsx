import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";
import { Text, TextInput, TouchableOpacity } from "react-native";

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
  BRAND: "#0D5C58", INK: "#0F172A", LINE: "#E2E8F0", MUTED: "#64748B", SURFACE: "#F8FAFC",
  triggerHaptic: () => {},
}));

const mockPost = jest.fn();
const mockGetProfile = jest.fn();
jest.mock("@/lib/api", () => ({
  ApiError: function ApiError(this: any, message: string, status: number) {
    this.message = message;
    this.status = status;
  },
  api: { post: (...a: unknown[]) => mockPost(...a) },
  getEffectivePartnerToken: () => "partner-session",
  partnerApi: { getProfile: (...a: unknown[]) => mockGetProfile(...a) },
}));
jest.mock("@/store", () => ({ usePartnerStore: () => ({ partnerToken: "partner-session" }) }));

import { ApiError } from "@/lib/api";
import { submitBankAccount, validateBankForm, type BankForm } from "../lib/partner-kyc";
import PartnerBankAccountScreen from "../../app/partner/bank-account";

// Fictitious test values only (never real bank data).
const valid: BankForm = {
  accountHolderName: "Test Partner",
  accountNumber: "123456789012",
  confirmAccountNumber: "123456789012",
  ifscCode: "abcd0123456",
  bankName: "Test Bank",
  branchName: "",
};

describe("validateBankForm mirrors the server's rules", () => {
  it("accepts a valid form (IFSC case-insensitive)", () => {
    expect(validateBankForm(valid)).toEqual({});
  });

  it("flags each invalid field", () => {
    const e = validateBankForm({
      accountHolderName: " ",
      accountNumber: "12345",
      confirmAccountNumber: "",
      ifscCode: "ABCD1234567",
      bankName: "",
      branchName: "",
    });
    expect(Object.keys(e).sort()).toEqual(["accountHolderName", "accountNumber", "bankName", "ifscCode"]);
    expect(validateBankForm({ ...valid, confirmAccountNumber: "123456789013" }).confirmAccountNumber).toMatch(/do not match/);
    expect(validateBankForm({ ...valid, accountNumber: "1234567890123456789" }).accountNumber).toBeDefined();
  });
});

describe("submitBankAccount", () => {
  beforeEach(() => mockPost.mockReset());

  it("posts the server's fields to the existing endpoint with the worker session", async () => {
    mockPost.mockResolvedValue({ data: { maskedAccountNumber: "••••••••9012", verificationStatus: "PENDING" } });
    await submitBankAccount({ ...valid, branchName: "  " });
    expect(mockPost).toHaveBeenCalledWith(
      "/partner/kyc/bank-account",
      { accountHolderName: "Test Partner", accountNumber: "123456789012", ifscCode: "ABCD0123456", bankName: "Test Bank" },
      "partner-session",
    );
  });
});

describe("bank-account screen", () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockGetProfile.mockResolvedValue({
      data: { profile: { uid: "p1" }, kyc: { bankAccount: { maskedAccountNumber: null, verificationStatus: "NOT_SUBMITTED" } } },
    });
  });

  function allText(tree: renderer.ReactTestRenderer): string {
    return tree.root
      .findAllByType(Text)
      .map((t: any) => {
        const c = t.props.children;
        return Array.isArray(c) ? c.filter((x: unknown) => typeof x === "string").join("") : String(c);
      })
      .join(" | ");
  }

  async function mount() {
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<PartnerBankAccountScreen />);
    });
    await act(async () => {
      await Promise.resolve();
    });
    return tree;
  }

  async function fill(tree: renderer.ReactTestRenderer, form: BankForm) {
    for (const [key, value] of Object.entries(form)) {
      const input = tree.root.findAll((n: any) => n.type === TextInput && n.props.testID === `bank-${key}`)[0]!;
      await act(async () => input.props.onChangeText(value));
    }
  }

  const submitBtn = (tree: renderer.ReactTestRenderer) =>
    tree.root.findAll((n: any) => n.type === TouchableOpacity && n.props.testID === "bank-submit")[0]!;

  it("never sends an invalid form", async () => {
    const tree = await mount();
    await fill(tree, { ...valid, ifscCode: "BAD" });
    await act(async () => submitBtn(tree).props.onPress());
    expect(mockPost).not.toHaveBeenCalled();
    expect(allText(tree)).toContain("IFSC must be 11 characters");
    act(() => tree.unmount());
  });

  it("submits once on a double tap and shows only a pending, masked result", async () => {
    let resolve!: (v: unknown) => void;
    mockPost.mockReturnValue(new Promise((r) => (resolve = r)));
    const tree = await mount();
    await fill(tree, valid);
    await act(async () => {
      submitBtn(tree).props.onPress();
      submitBtn(tree).props.onPress();
    });
    expect(mockPost).toHaveBeenCalledTimes(1);
    await act(async () =>
      resolve({
        data: {
          maskedAccountNumber: "••••••••9012", ifscCode: "ABCD0123456", accountHolderName: "Test Partner",
          bankName: "Test Bank", branchName: null, verificationStatus: "PENDING",
        },
      }),
    );
    const t = allText(tree);
    expect(t).toContain("Submitted for verification");
    expect(t).toContain("••••••••9012");
    expect(t).toContain("Pending verification");
    expect(t).not.toMatch(/\bVerified\b/);
    expect(t).not.toContain("123456789012"); // full number not kept on screen
    act(() => tree.unmount());
  });

  it("shows the server's error when submission fails", async () => {
    mockPost.mockRejectedValue(new (ApiError as any)("Invalid bank account details.", 400));
    const tree = await mount();
    await fill(tree, valid);
    await act(async () => submitBtn(tree).props.onPress());
    expect(allText(tree)).toContain("Invalid bank account details.");
    act(() => tree.unmount());
  });

  it("warns that replacing a verified account pauses payouts", async () => {
    mockGetProfile.mockResolvedValue({
      data: { profile: { uid: "p1" }, kyc: { bankAccount: { maskedAccountNumber: "••••5678", bankName: "Test Bank", verificationStatus: "VERIFIED" } } },
    });
    const tree = await mount();
    expect(allText(tree)).toContain("payouts pause until the new account is verified");
    act(() => tree.unmount());
  });
});
