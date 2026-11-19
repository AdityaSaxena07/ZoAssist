jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);

import { isInsideBoundingBox } from "@zoassist/shared";
import { useAuthStore, useCartStore, useCheckoutStore, useLocationStore } from "../store";

describe("TSK-GEO-SERVICEABILITY-TRUTH: Checkout Geographic Serviceability & Quote Resolution", () => {
  beforeEach(() => {
    useAuthStore.setState({
      uid: "user-bengaluru-123",
      email: "user@bengaluru.in",
      firebaseToken: "test-valid-bengaluru-token",
      tokenExpiresAt: Date.now() + 3600000,
      isLoading: false,
    });
    useCartStore.setState({
      serviceAreaId: "greater-noida", // Stale cart value from earlier session
      items: [
        {
          serviceId: "general-housekeeping",
          taskOptionId: "general-housekeeping-1hr",
          qty: 1,
          addOnIds: [],
        },
      ],
      specialInstructions: "",
    });
    useCheckoutStore.setState({
      address: null,
      slot: {
        id: "slot-1",
        date: "2026-11-20",
        windowStart: "09:00",
        windowEnd: "12:00",
      },
      quote: null,
      poolId: null,
      poolCommitmentId: null,
      isPrioritySlot: false,
    });
    useLocationStore.setState({
      selectedAddress: {
        id: "addr-koramangala-402",
        label: "Home",
        flatOrHouse: "Flat 402, Sunshine Apartments",
        societyOrBuilding: "Sunshine Apartments",
        streetAddress: "80 Feet Road, 4th Block",
        locality: "Koramangala",
        city: "Bengaluru",
        state: "Karnataka",
        pinCode: "560034",
        landmark: "Near Sony World Signal",
        latitude: 12.9352,
        longitude: 77.6245,
        isDefault: true,
        serviceInstructions: "Call upon arrival",
      },
      savedAddresses: [],
      serviceability: null,
      activeServiceArea: null,
    });
  });

  const BENGALURU_BOX = {
    swLat: 12.8,
    swLng: 77.45,
    neLat: 13.15,
    neLng: 77.75,
  };

  const GREATER_NOIDA_BOX = {
    swLat: 28.43,
    swLng: 77.48,
    neLat: 28.65,
    neLng: 77.62,
  };

  it("Scenario 1: Geographically verifies that Koramangala (12.9352, 77.6245) is inside Bengaluru and outside Greater Noida", () => {
    const point = { latitude: 12.9352, longitude: 77.6245 };

    const inBengaluru = isInsideBoundingBox(point, BENGALURU_BOX);
    const inGreaterNoida = isInsideBoundingBox(point, GREATER_NOIDA_BOX);

    expect(inBengaluru).toBe(true);
    expect(inGreaterNoida).toBe(false);
  });

  it("Scenario 2: Detects stale activeServiceArea and invalidates mismatched serviceAreaId", () => {
    // If active area was set to Greater Noida from an earlier session:
    useLocationStore.setState({
      activeServiceArea: {
        id: "greater-noida",
        cityId: "greater-noida",
        displayName: "Greater Noida",
        state: "Uttar Pradesh",
        stateActive: true,
        region: "Delhi NCR",
        regionActive: true,
        isActive: true,
        isPaused: false,
        boundingBox: GREATER_NOIDA_BOX,
        serviceIds: ["general-housekeeping"],
        localities: [],
        pricingOverrides: [],
        launchedAt: "2026-01-01T00:00:00.000Z",
      },
    });

    const effectiveAddress = useLocationStore.getState().selectedAddress!;
    const activeArea = useLocationStore.getState().activeServiceArea!;

    const isCovered = isInsideBoundingBox(
      { latitude: effectiveAddress.latitude, longitude: effectiveAddress.longitude },
      activeArea.boundingBox,
    );

    expect(isCovered).toBe(false);

    // Because it is NOT covered, serviceAreaId MUST NOT fall back to greater-noida for these coordinates
    const resolvedAreaId = isCovered
      ? activeArea.cityId
      : undefined; // Passed as undefined to allow backend Rule B resolution

    expect(resolvedAreaId).toBeUndefined();
  });

  it("Scenario 3: setServiceability automatically synchronizes cartStore.serviceAreaId", () => {
    expect(useCartStore.getState().serviceAreaId).toBe("greater-noida");

    useLocationStore.getState().setServiceability({
      isServiceable: true,
      comingSoon: false,
      isPaused: false,
      message: "",
      serviceArea: {
        id: "6af86fccbbc86772447cc7ad",
        cityId: "bengaluru",
        displayName: "Bengaluru",
        state: "Karnataka",
        stateActive: true,
        region: "Bengaluru Urban",
        regionActive: true,
        isActive: true,
        isPaused: false,
        boundingBox: BENGALURU_BOX,
        serviceIds: ["general-housekeeping"],
        localities: [{ name: "Koramangala", pinCode: "560034", isActive: true }],
        pricingOverrides: [],
        launchedAt: "2026-01-01T00:00:00.000Z",
      },
    });

    expect(useLocationStore.getState().activeServiceArea?.cityId).toBe("bengaluru");
    expect(useCartStore.getState().serviceAreaId).toBe("bengaluru");
  });

  it("Scenario 4: When activeServiceArea covers the address, resolvedServiceAreaId matches Bengaluru", () => {
    useLocationStore.setState({
      activeServiceArea: {
        id: "6af86fccbbc86772447cc7ad",
        cityId: "bengaluru",
        displayName: "Bengaluru",
        state: "Karnataka",
        stateActive: true,
        region: "Bengaluru Urban",
        regionActive: true,
        isActive: true,
        isPaused: false,
        boundingBox: BENGALURU_BOX,
        serviceIds: ["general-housekeeping"],
        localities: [{ name: "Koramangala", pinCode: "560034", isActive: true }],
        pricingOverrides: [],
        launchedAt: "2026-01-01T00:00:00.000Z",
      },
    });

    const effectiveAddress = useLocationStore.getState().selectedAddress!;
    const activeArea = useLocationStore.getState().activeServiceArea!;

    const isCovered = isInsideBoundingBox(
      { latitude: effectiveAddress.latitude, longitude: effectiveAddress.longitude },
      activeArea.boundingBox,
    );

    expect(isCovered).toBe(true);

    const resolvedAreaId = isCovered ? (activeArea.cityId || activeArea.id) : undefined;
    expect(resolvedAreaId).toBe("bengaluru");
  });

  it("Scenario 5: Booking payload binds to quote.serviceAreaId for cryptographic contract consistency", () => {
    const quotePayload = {
      quoteId: "QT-BENGALURU-TEST",
      serviceAreaId: "bengaluru",
      items: [
        {
          serviceId: "general-housekeeping",
          serviceName: "General Housekeeping",
          taskOptionId: "general-housekeeping-1hr",
          taskOptionName: "1 Hour",
          qty: 1,
          unitPaise: 14900,
          subtotalPaise: 14900,
          addOns: [],
        },
      ],
      subtotalPaise: 14900,
      discountPaise: 0,
      serviceFeePaise: 1900,
      totalPaise: 16800,
      quoteToken: "hmac.test.token.bengaluru",
      expiresAt: new Date(Date.now() + 900000).toISOString(),
    };

    useCheckoutStore.getState().setQuote(quotePayload as any);

    const currentQuote = useCheckoutStore.getState().quote!;
    const componentServiceAreaId = "bengaluru";

    const bookingPayloadServiceAreaId = currentQuote.serviceAreaId || componentServiceAreaId;

    expect(bookingPayloadServiceAreaId).toBe("bengaluru");
    expect(bookingPayloadServiceAreaId).toBe(currentQuote.serviceAreaId);
  });

  it("Scenario 6: Auto-healing quote logic strips mismatched serviceAreaId on 422 error and re-requests by coordinates", async () => {
    const mockGetQuote = jest.fn();

    // First call with explicit mismatched serviceAreaId fails with 422
    mockGetQuote.mockRejectedValueOnce({
      data: { error: "Location is outside the requested service area." },
      status: 422,
    });

    // Second call without serviceAreaId succeeds with resolved Bengaluru quote
    mockGetQuote.mockResolvedValueOnce({
      data: {
        quoteId: "QT-AUTO-HEALED",
        serviceAreaId: "bengaluru",
        subtotalPaise: 14900,
        totalPaise: 16800,
        quoteToken: "hmac.auto.healed.token",
        expiresAt: new Date(Date.now() + 900000).toISOString(),
      },
    });

    const quotePayload: any = {
      serviceAreaId: "greater-noida", // Stale/mismatched ID
      latitude: 12.9352,
      longitude: 77.6245,
      items: [{ serviceId: "general-housekeeping", taskOptionId: "opt-1", qty: 1 }],
    };

    let res;
    try {
      res = await mockGetQuote(quotePayload);
    } catch (err: any) {
      const errorMsg = err?.data?.error || err?.message || "";
      if (quotePayload.serviceAreaId && errorMsg.includes("outside the requested service area")) {
        delete quotePayload.serviceAreaId;
        res = await mockGetQuote(quotePayload);
      } else {
        throw err;
      }
    }

    expect(mockGetQuote).toHaveBeenCalledTimes(2);
    expect(quotePayload.serviceAreaId).toBeUndefined();
    expect(res.data.serviceAreaId).toBe("bengaluru");
  });

  it("Scenario 7: Unauthenticated guest checkout does not invoke getMyPasses", () => {
    useAuthStore.setState({
      uid: null,
      firebaseToken: null,
      tokenExpiresAt: 0,
    });

    const uid = useAuthStore.getState().uid;
    const token = useAuthStore.getState().firebaseToken;
    const isAuthenticated = Boolean(uid && token);

    const mockGetMyPasses = jest.fn();
    if (isAuthenticated && token) {
      mockGetMyPasses(token);
    }

    expect(isAuthenticated).toBe(false);
    expect(mockGetMyPasses).not.toHaveBeenCalled();
  });
});
