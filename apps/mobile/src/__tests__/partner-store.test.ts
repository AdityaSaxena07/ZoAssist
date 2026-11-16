jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);

import { usePartnerStore } from "../store";

describe("usePartnerStore", () => {
  beforeEach(() => {
    usePartnerStore.getState().clearPartnerSession();
  });

  it("initializes with empty default values", () => {
    const state = usePartnerStore.getState();
    expect(state.partnerToken).toBeNull();
    expect(state.partner).toBeNull();
    expect(state.isOnline).toBe(false);
    expect(state.pendingOffer).toBeNull();
    expect(state.activeJob).toBeNull();
    expect(state.todayEarningsPaise).toBe(0);
    expect(state.todayCompletedCount).toBe(0);
    expect(state.isLoading).toBe(false);
  });

  it("setPartnerSession populates token, profile, and sets isOnline", () => {
    const mockPartner = {
      uid: "prt-001",
      fullName: "Ramesh Specialist",
      phone: "+919876543210",
      primaryService: "Deep Cleaning",
      verificationStatus: "VERIFIED",
      isOnline: true,
      rating: 4.95,
      completedBookings: 142,
    };

    usePartnerStore.getState().setPartnerSession("jwt-partner-token-xyz", mockPartner);

    const state = usePartnerStore.getState();
    expect(state.partnerToken).toBe("jwt-partner-token-xyz");
    expect(state.partner?.fullName).toBe("Ramesh Specialist");
    expect(state.isOnline).toBe(true);
    expect(state.isLoading).toBe(false);
  });

  it("setOnlineStatus toggles duty shift status", () => {
    usePartnerStore.getState().setOnlineStatus(true);
    expect(usePartnerStore.getState().isOnline).toBe(true);

    usePartnerStore.getState().setOnlineStatus(false);
    expect(usePartnerStore.getState().isOnline).toBe(false);
  });

  it("setPendingOffer updates and clears 45s dispatch offer", () => {
    const mockOffer = {
      assignmentId: "asg-101",
      bookingId: "bk-202",
      status: "OFFERED",
      serviceName: "Kitchen Deep Cleaning",
      itemsCount: 1,
      scheduledDate: "2026-11-16",
      scheduledWindow: "10:00 - 12:00",
      address: { locality: "Sector Alpha II", city: "Greater Noida" },
      estimatedEarningsPaise: 13440,
      expiresAt: new Date(Date.now() + 45000).toISOString(),
      remainingSeconds: 45,
    };

    usePartnerStore.getState().setPendingOffer(mockOffer);
    expect(usePartnerStore.getState().pendingOffer?.bookingId).toBe("bk-202");
    expect(usePartnerStore.getState().pendingOffer?.estimatedEarningsPaise).toBe(13440);

    usePartnerStore.getState().setPendingOffer(null);
    expect(usePartnerStore.getState().pendingOffer).toBeNull();
  });

  it("setActiveJob and updateActiveJobStatus manage lifecycle transitions", () => {
    const mockJob = {
      assignmentId: "asg-101",
      bookingId: "bk-202",
      status: "ACCEPTED" as const,
      scheduledDate: "2026-11-16",
      scheduledWindow: "10:00 - 12:00",
      locality: "Sector Alpha II",
      city: "Greater Noida",
    };

    usePartnerStore.getState().setActiveJob(mockJob);
    expect(usePartnerStore.getState().activeJob?.status).toBe("ACCEPTED");

    usePartnerStore.getState().updateActiveJobStatus("EN_ROUTE");
    expect(usePartnerStore.getState().activeJob?.status).toBe("EN_ROUTE");

    usePartnerStore.getState().updateActiveJobStatus("ARRIVED");
    expect(usePartnerStore.getState().activeJob?.status).toBe("ARRIVED");

    usePartnerStore.getState().updateActiveJobStatus("IN_PROGRESS");
    expect(usePartnerStore.getState().activeJob?.status).toBe("IN_PROGRESS");

    usePartnerStore.getState().updateActiveJobStatus("COMPLETED");
    expect(usePartnerStore.getState().activeJob?.status).toBe("COMPLETED");
  });

  it("setTodayStats updates earned earnings and job counts", () => {
    usePartnerStore.getState().setTodayStats({
      earnedTodayPaise: 250000,
      completedJobsCount: 4,
    });

    const state = usePartnerStore.getState();
    expect(state.todayEarningsPaise).toBe(250000);
    expect(state.todayCompletedCount).toBe(4);
  });

  it("clearPartnerSession completely resets state", () => {
    usePartnerStore.getState().setPartnerSession("token-abc", {
      uid: "prt-002",
      fullName: "Test Partner",
      phone: "+919999999999",
      primaryService: "Plumbing",
      verificationStatus: "VERIFIED",
      isOnline: true,
      rating: 4.8,
      completedBookings: 10,
    });
    usePartnerStore.getState().setTodayStats({ earnedTodayPaise: 50000, completedJobsCount: 1 });

    usePartnerStore.getState().clearPartnerSession();

    const state = usePartnerStore.getState();
    expect(state.partnerToken).toBeNull();
    expect(state.partner).toBeNull();
    expect(state.isOnline).toBe(false);
    expect(state.todayEarningsPaise).toBe(0);
    expect(state.todayCompletedCount).toBe(0);
  });
});
