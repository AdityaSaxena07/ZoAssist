import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";
import { Text, TextInput, TouchableOpacity, View } from "react-native";
import PartnerDocumentsScreen from "../../app/partner/documents";
import {
  validateDocumentForm,
  submitKycDocument,
  finalizeKycSubmission,
} from "../lib/partner-kyc";
import { partnerApi } from "../lib/api";
import { usePartnerStore } from "../store";

// Mock router
const mockReplace = jest.fn();
const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  useRouter: () => ({
    replace: mockReplace,
    push: mockPush,
  }),
}));

// Mock partnerApi
const mockGetProfile = jest.fn();
const mockPost = jest.fn();
jest.mock("@/lib/api", () => ({
  partnerApi: {
    getProfile: (...args: unknown[]) => mockGetProfile(...args),
  },
  api: {
    post: (...args: unknown[]) => mockPost(...args),
  },
  getEffectivePartnerToken: () => "test-partner-jwt-token",
  ApiError: function ApiError(this: any, message: string, status: number, data?: any) {
    this.name = "ApiError";
    this.message = message;
    this.status = status;
    this.data = data;
  },
}));

// Mock Ionicons and Safe Area
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("react-native-safe-area-context", () => {
  const { View } = require("react-native");
  return { SafeAreaView: View };
});

// Mock store
jest.mock("../store", () => ({
  usePartnerStore: () => ({
    partnerToken: "test-partner-jwt-token",
  }),
}));

describe("Partner KYC Documents — Validation & Helpers", () => {
  it("rejects empty document numbers", () => {
    const errors = validateDocumentForm({
      documentType: "PAN",
      documentNumber: "",
    });
    expect(errors.documentNumber).toContain("Enter document or reference number");
  });

  it("validates PAN format (ABCDE1234F)", () => {
    expect(
      validateDocumentForm({ documentType: "PAN", documentNumber: "ABCDE1234F" })
    ).toEqual({});

    const invalid = validateDocumentForm({
      documentType: "PAN",
      documentNumber: "INVALID123",
    });
    expect(invalid.documentNumber).toContain("Invalid PAN");
  });

  it("validates Aadhaar format (12 numeric digits)", () => {
    expect(
      validateDocumentForm({
        documentType: "AADHAAR",
        documentNumber: "123456789012",
      })
    ).toEqual({});

    // With spaces
    expect(
      validateDocumentForm({
        documentType: "AADHAAR",
        documentNumber: "1234 5678 9012",
      })
    ).toEqual({});

    const invalid = validateDocumentForm({
      documentType: "AADHAAR",
      documentNumber: "12345",
    });
    expect(invalid.documentNumber).toContain("12 numeric digits");
  });

  it("validates Driving License length", () => {
    expect(
      validateDocumentForm({
        documentType: "DRIVING_LICENSE",
        documentNumber: "DL0420110012345",
      })
    ).toEqual({});

    const invalid = validateDocumentForm({
      documentType: "DRIVING_LICENSE",
      documentNumber: "DL12",
    });
    expect(invalid.documentNumber).toContain("at least 8 characters");
  });

  it("submits document to /partner/kyc/documents endpoint", async () => {
    mockPost.mockResolvedValueOnce({
      data: [
        {
          documentType: "PAN",
          documentNumber: "ABCDE1234F",
          verificationStatus: "PENDING_VERIFICATION",
        },
      ],
    });

    const res = await submitKycDocument({
      documentType: "PAN",
      documentNumber: "abcde1234f",
    });

    expect(mockPost).toHaveBeenCalledWith(
      "/partner/kyc/documents",
      {
        documentType: "PAN",
        documentNumber: "ABCDE1234F",
        documentUrl: "https://zoassist.in/docs/placeholder.jpg",
      },
      "test-partner-jwt-token",
    );
    expect(res).toHaveLength(1);
    expect(res[0]?.verificationStatus).toBe("PENDING_VERIFICATION");
  });

  it("finalizes KYC application via /partner/kyc/submit", async () => {
    mockPost.mockResolvedValueOnce({
      data: {
        partnerUid: "ptr-1",
        verificationStatus: "SUBMITTED",
        onboardingStep: "VERIFICATION_IN_PROGRESS",
        message: "Application submitted successfully.",
      },
    });

    const res = await finalizeKycSubmission();
    expect(mockPost).toHaveBeenCalledWith(
      "/partner/kyc/submit",
      {},
      "test-partner-jwt-token",
    );
    expect(res.verificationStatus).toBe("SUBMITTED");
  });
});

describe("Partner Documents Screen UI", () => {
  beforeEach(() => {
    jest.clearAllMocks();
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
      tree = renderer.create(<PartnerDocumentsScreen />);
    });
    await act(async () => {
      await Promise.resolve();
    });
    return tree;
  }

  it("renders document management screen with status banner and empty notice", async () => {
    mockGetProfile.mockResolvedValueOnce({
      data: {
        verificationStatus: "DRAFT",
        kyc: {
          documents: [],
        },
      },
    });

    const tree = await mount();
    const text = allText(tree);

    expect(text).toContain("Verification Documents");
    expect(text).toContain("KYC Incomplete — Submission Required");
    expect(text).toContain("No documents submitted yet");
    expect(text).toContain("Aadhaar Card Number *");

    act(() => tree.unmount());
  });

  it("renders existing submitted documents and switches document tabs", async () => {
    mockGetProfile.mockResolvedValueOnce({
      data: {
        verificationStatus: "UNDER_REVIEW",
        kyc: {
          documents: [
            {
              documentType: "AADHAAR",
              documentNumber: "••••••••9012",
              verificationStatus: "PENDING_VERIFICATION",
            },
          ],
        },
      },
    });

    const tree = await mount();
    let text = allText(tree);

    expect(text).toContain("••••••••9012");
    expect(text).toContain("PENDING");

    // Switch to PAN tab
    const panTab = tree.root.findAll(
      (n: any) => n.type === TouchableOpacity && n.props.testID === "doc-tab-PAN"
    )[0];
    expect(panTab).toBeTruthy();

    await act(async () => {
      panTab.props.onPress();
    });

    text = allText(tree);
    expect(text).toContain("PAN Card Number *");

    act(() => tree.unmount());
  });

  it("validates document format and submits new document successfully", async () => {
    mockGetProfile.mockResolvedValue({
      data: {
        verificationStatus: "DRAFT",
        kyc: {
          documents: [],
        },
      },
    });

    mockPost.mockResolvedValueOnce({
      data: [
        {
          documentType: "AADHAAR",
          documentNumber: "123456789012",
          verificationStatus: "PENDING_VERIFICATION",
        },
      ],
    });

    const tree = await mount();

    const input = tree.root.findAll(
      (n: any) => n.type === TextInput && n.props.testID === "input-doc-number"
    )[0];
    const submitBtn = tree.root.findAll(
      (n: any) => n.type === TouchableOpacity && n.props.testID === "btn-submit-document"
    )[0];

    expect(input).toBeTruthy();
    expect(submitBtn).toBeTruthy();

    // Enter invalid aadhaar (< 12 digits)
    await act(async () => {
      input.props.onChangeText("12345");
    });
    await act(async () => {
      submitBtn.props.onPress();
    });

    let text = allText(tree);
    expect(text).toContain("Invalid Aadhaar. Expected exactly 12 numeric digits.");

    // Enter valid aadhaar
    await act(async () => {
      input.props.onChangeText("123456789012");
    });
    await act(async () => {
      submitBtn.props.onPress();
    });

    text = allText(tree);
    expect(text).toContain("Aadhaar Card submitted successfully for verification.");

    act(() => tree.unmount());
  });
});
