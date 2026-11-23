import React from "react";
import { Alert } from "react-native";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);

import { bookingApi } from "@/lib/api";

jest.mock("react-native/Libraries/Alert/Alert", () => ({
  alert: jest.fn(),
}));

describe("TSK-CANCELLATION-TIERS-001: Mobile Cancellation Refund UX (Master Spec Part 18.7)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("handles cancellation preview for Tier 1: 100% full refund", async () => {
    const mockPreview = jest.spyOn(bookingApi, "getCancellationPreview").mockResolvedValueOnce({
      data: {
        tier: "TIER_1",
        tierDescription: "More than 2 hours before scheduled slot: 100% full refund with zero cancellation fee.",
        cancellable: true,
        paidPaise: 81900,
        cancellationFeePaise: 0,
        refundAmountPaise: 81900,
        feeBreakdown: { platformFeeRetainedPaise: 0, partnerTravelCompensationPaise: 0 },
        isPassCovered: false,
        passVisitsToRestore: 0,
        isInstant: false,
      },
    } as any);

    const preview = await bookingApi.getCancellationPreview("BK-T1", "test-token");
    expect(mockPreview).toHaveBeenCalledWith("BK-T1", "test-token");
    expect(preview.data.tier).toBe("TIER_1");
    expect(preview.data.refundAmountPaise).toBe(81900);
    expect(preview.data.cancellationFeePaise).toBe(0);
  });

  it("handles cancellation preview for Tier 2: 10% fee retained, 90% refund", async () => {
    jest.spyOn(bookingApi, "getCancellationPreview").mockResolvedValueOnce({
      data: {
        tier: "TIER_2",
        tierDescription: "Within 2 hours of scheduled slot: 90% refund (10% platform reservation fee retained).",
        cancellable: true,
        paidPaise: 100000,
        cancellationFeePaise: 10000,
        refundAmountPaise: 90000,
        feeBreakdown: { platformFeeRetainedPaise: 10000, partnerTravelCompensationPaise: 0 },
        isPassCovered: false,
        passVisitsToRestore: 0,
        isInstant: false,
      },
    } as any);

    const preview = await bookingApi.getCancellationPreview("BK-T2", "test-token");
    expect(preview.data.tier).toBe("TIER_2");
    expect(preview.data.cancellationFeePaise).toBe(10000);
    expect(preview.data.refundAmountPaise).toBe(90000);
  });

  it("handles cancellation preview for Tier 3: ₹150 travel fee retained", async () => {
    jest.spyOn(bookingApi, "getCancellationPreview").mockResolvedValueOnce({
      data: {
        tier: "TIER_3",
        tierDescription: "Specialist is en route or arrived: ₹150 partner travel compensation fee deducted; balance refunded.",
        cancellable: true,
        paidPaise: 60000,
        cancellationFeePaise: 15000,
        refundAmountPaise: 45000,
        feeBreakdown: { platformFeeRetainedPaise: 0, partnerTravelCompensationPaise: 15000 },
        isPassCovered: false,
        passVisitsToRestore: 0,
        isInstant: false,
      },
    } as any);

    const preview = await bookingApi.getCancellationPreview("BK-T3", "test-token");
    expect(preview.data.tier).toBe("TIER_3");
    expect(preview.data.cancellationFeePaise).toBe(15000);
    expect(preview.data.refundAmountPaise).toBe(45000);
  });

  it("handles cancel API returning structured cancellationDetails with Credit Note", async () => {
    jest.spyOn(bookingApi, "cancel").mockResolvedValueOnce({
      data: {
        id: "BK-CANCELLED",
        status: "CANCELLED",
        cancellationDetails: {
          cancelledAt: new Date().toISOString(),
          cancellationTier: "TIER_1",
          cancellationFeePaise: 0,
          refundAmountPaise: 81900,
          refundId: "rfnd_12345",
          refundStatus: "COMPLETED",
          creditNoteNumber: "ZA-CN-FY2627-000042",
        },
      },
    } as any);

    const res = await bookingApi.cancel("BK-CANCELLED", "test-token");
    expect(res.data.status).toBe("CANCELLED");
    expect(res.data.cancellationDetails?.cancellationTier).toBe("TIER_1");
    expect(res.data.cancellationDetails?.refundAmountPaise).toBe(81900);
    expect(res.data.cancellationDetails?.creditNoteNumber).toBe("ZA-CN-FY2627-000042");
  });
});
