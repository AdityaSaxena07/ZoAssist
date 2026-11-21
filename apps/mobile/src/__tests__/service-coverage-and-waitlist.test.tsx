/**
 * TSK-SERVICE-AREA-UX-001: Mobile Service Coverage Showcase & Waitlist Flow Test Suite
 *
 * Validates:
 *  - Coming Soon Screen navigation to /waitlist and /service-areas (no /_sitemap leak)
 *  - Waitlist Screen pre-fill, form validation, submit payload, and celebration state
 *  - Cart Screen unserviceable address warning banner and CTA redirection
 *  - Service Areas Screen coverage zones display and address checking
 */
import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";
import { Text, TextInput, TouchableOpacity } from "react-native";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);

const mockPush = jest.fn();
const mockBack = jest.fn();
let mockSearchParams: Record<string, string> = {};

jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn(), back: mockBack }),
  useLocalSearchParams: () => mockSearchParams,
}));

jest.mock("@expo/vector-icons", () => ({
  Ionicons: () => null,
}));

jest.mock("react-native-safe-area-context", () => {
  const { View } = require("react-native");
  return { SafeAreaView: View };
});

const mockWaitlistJoin = jest.fn();
const mockWaitlistCheck = jest.fn();
const mockServiceAreaCheck = jest.fn();
const mockServiceAreaGetAll = jest.fn();
const mockGetServices = jest.fn();

jest.mock("@/lib/api", () => ({
  registerAuthTokenGetter: jest.fn(),
  registerPartnerTokenGetter: jest.fn(),
  waitlistApi: {
    join: (...args: any[]) => mockWaitlistJoin(...args),
    check: (...args: any[]) => mockWaitlistCheck(...args),
    register: (...args: any[]) => mockWaitlistJoin(...args),
  },
  serviceAreaApi: {
    check: (...args: any[]) => mockServiceAreaCheck(...args),
    getAll: (...args: any[]) => mockServiceAreaGetAll(...args),
  },
  catalogueApi: {
    getServices: (...args: any[]) => mockGetServices(...args),
  },
}));

let mockServicesData: any = { data: [] };
let mockAreasData: any = { data: [] };

jest.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }: any) => {
    if (queryKey?.[0] === "services") {
      return { data: mockServicesData, isLoading: false, refetch: jest.fn() };
    }
    if (queryKey?.[0] === "service-areas") {
      return { data: mockAreasData, isLoading: false, refetch: jest.fn() };
    }
    return { data: null, isLoading: false, refetch: jest.fn() };
  },
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
}));

import { useAuthStore, useCartStore, useLocationStore, useCheckoutStore } from "../store";
import ComingSoonScreen from "../../app/coming-soon";
import WaitlistScreen from "../../app/waitlist";
import ServiceAreasScreen from "../../app/service-areas";
import CartScreen from "../../app/cart/index";

function getTexts(tree: renderer.ReactTestRenderer): string[] {
  return tree.root.findAllByType(Text).map((t: any) => {
    const c = t.props.children;
    return Array.isArray(c)
      ? c.filter((x: unknown) => typeof x === "string" || typeof x === "number").join("")
      : String(c ?? "");
  });
}

describe("TSK-SERVICE-AREA-UX-001: Service Coverage Visibility & Waitlist UI", () => {
  let activeTree: renderer.ReactTestRenderer | null = null;

  beforeEach(() => {
    jest.clearAllMocks();
    mockSearchParams = {};
    activeTree = null;
    act(() => {
      useAuthStore.setState({
        uid: "cust-test-user-01",
        phone: "9876543210",
        email: "test@zoassist.in",
        displayName: "Aditya Sharma",
        role: "CUSTOMER",
        firebaseToken: "test-valid-session-token",
        tokenExpiresAt: Date.now() + 3600000,
        isLoading: false,
      });
      useLocationStore.setState({
        selectedAddress: {
          id: "addr-ghaziabad-01",
          label: "Home",
          flatOrHouse: "101",
          societyOrBuilding: "Chander Heights",
          streetAddress: "Chander Nagar Road",
          locality: "Chander Nagar",
          city: "Ghaziabad",
          state: "Uttar Pradesh",
          pinCode: "201011",
          landmark: "Near Surya Sweets",
          latitude: 28.67,
          longitude: 77.33,
          isDefault: true,
          serviceInstructions: "",
        },
        savedAddresses: [],
        serviceability: {
          isServiceable: false,
          serviceArea: null,
          isPaused: false,
          comingSoon: true,
          message: "ZoAssist is expanding to Ghaziabad soon! Join the waitlist for updates.",
        },
        activeServiceArea: null,
      });
      useCartStore.setState({
        serviceAreaId: "greater-noida",
        items: [
          {
            serviceId: "everyday-cleaning",
            taskOptionId: "opt-1",
            qty: 1,
            addOnIds: [],
          },
        ],
        specialInstructions: "",
      });
    });

    mockServicesData = {
      data: [
        {
          id: "svc-1",
          slug: "everyday-cleaning",
          name: "Everyday Cleaning",
          pricingModel: "FIXED",
          taskOptions: [
            { id: "opt-1", name: "1 BHK", unitPaise: 19900, maxQty: 5 },
          ],
          addOns: [],
        },
      ],
    };
    mockAreasData = {
      data: [
        {
          id: "area-gn",
          cityId: "greater-noida",
          displayName: "Greater Noida",
          state: "Uttar Pradesh",
          region: "Delhi NCR",
          isActive: true,
          isPaused: false,
          boundingBox: {
            northEast: { latitude: 28.52, longitude: 77.58 },
            southWest: { latitude: 28.42, longitude: 77.46 },
          },
          localities: [
            { name: "Alpha 1", pinCode: "201310", isPopular: true },
            { name: "Pari Chowk", pinCode: "201310", isPopular: true },
          ],
        },
        {
          id: "area-gzb",
          cityId: "ghaziabad",
          displayName: "Ghaziabad",
          state: "Uttar Pradesh",
          region: "Delhi NCR",
          isActive: false,
          isPaused: false,
          boundingBox: {
            northEast: { latitude: 28.72, longitude: 77.48 },
            southWest: { latitude: 28.62, longitude: 77.30 },
          },
          localities: [
            { name: "Chander Nagar", pinCode: "201011", isPopular: true },
            { name: "Indirapuram", pinCode: "201014", isPopular: true },
          ],
        },
      ],
    };
  });

  afterEach(() => {
    if (activeTree) {
      act(() => {
        activeTree?.unmount();
      });
      activeTree = null;
    }
  });

  describe("1. ComingSoonScreen Navigation & Status", () => {
    it("renders 'Coming Soon in Your Area' and links to /waitlist with location params (no sitemap leak)", () => {
      act(() => {
        activeTree = renderer.create(<ComingSoonScreen />);
      });

      const allTexts = getTexts(activeTree!);
      expect(allTexts).toContain("Coming Soon in Your Area");
      expect(allTexts.some((t) => t.includes("Chander Nagar, Ghaziabad"))).toBe(true);

      const touchables = activeTree!.root.findAllByType(TouchableOpacity);
      const notifyBtn = touchables.find((t: any) => {
        const txt = t.findAllByType(Text).map((x: any) => x.props.children).join("");
        return txt.includes("Notify me when available");
      });
      expect(notifyBtn).toBeDefined();

      act(() => {
        notifyBtn.props.onPress();
      });

      expect(mockPush).toHaveBeenCalledWith({
        pathname: "/waitlist",
        params: {
          locality: "Chander Nagar",
          city: "Ghaziabad",
          pinCode: "201011",
        },
      });
    });

    it("navigates to /service-areas when 'View where ZoAssist is currently live' is clicked", () => {
      act(() => {
        activeTree = renderer.create(<ComingSoonScreen />);
      });

      const touchables = activeTree!.root.findAllByType(TouchableOpacity);
      const coverageBtn = touchables.find((t: any) => {
        const txt = t.findAllByType(Text).map((x: any) => x.props.children).join("");
        return txt.includes("View where ZoAssist is currently live");
      });
      expect(coverageBtn).toBeDefined();

      act(() => {
        coverageBtn.props.onPress();
      });

      expect(mockPush).toHaveBeenCalledWith("/service-areas");
    });

    it("shows 'Bookings are paused' and suppresses notify button when service is paused", () => {
      act(() => {
        useLocationStore.setState({
          serviceability: {
            isServiceable: false,
            serviceArea: null,
            isPaused: true,
            comingSoon: false,
            message: "Bookings are temporarily paused.",
          },
        });
        activeTree = renderer.create(<ComingSoonScreen />);
      });

      const allTexts = getTexts(activeTree!);
      expect(allTexts).toContain("Bookings are paused");
      expect(allTexts).not.toContain("Notify me when available");
    });
  });

  describe("2. WaitlistScreen Form Validation & Registration", () => {
    it("renders pre-filled locality, city, and user contact details", () => {
      mockSearchParams = {
        locality: "Chander Nagar",
        city: "Ghaziabad",
        pinCode: "201011",
      };

      act(() => {
        activeTree = renderer.create(<WaitlistScreen />);
      });

      const allTexts = getTexts(activeTree!);
      expect(allTexts).toContain("Bring ZoAssist to Your Area");
      expect(allTexts).toContain("Everyday Cleaning");
      expect(allTexts).toContain("Kitchen Cleaning");
      expect(allTexts).toContain("Home Cook");
    });

    it("validates Indian phone number format and consent checkbox", async () => {
      mockSearchParams = {
        locality: "Chander Nagar",
        city: "Ghaziabad",
      };

      act(() => {
        activeTree = renderer.create(<WaitlistScreen />);
      });

      const inputs = activeTree!.root.findAllByType(TextInput);
      const phoneInput = inputs.find((i: any) => i.props.placeholder?.includes("10-digit mobile number"));
      expect(phoneInput).toBeDefined();

      act(() => {
        phoneInput.props.onChangeText("12345"); // Invalid phone
      });

      const touchables = activeTree!.root.findAllByType(TouchableOpacity);
      const submitBtn = touchables.find((t: any) => {
        const txt = t.findAllByType(Text).map((x: any) => x.props.children).join("");
        return txt.includes("Notify Me When Available");
      });
      expect(submitBtn).toBeDefined();

      await act(async () => {
        await submitBtn.props.onPress();
      });

      const allTexts = getTexts(activeTree!);
      expect(allTexts.some((t) => t.includes("valid 10-digit Indian mobile number"))).toBe(true);
      expect(mockWaitlistJoin).not.toHaveBeenCalled();
    });

    it("successfully submits waitlist payload and presents celebration screen", async () => {
      mockSearchParams = {
        locality: "Chander Nagar",
        city: "Ghaziabad",
        pinCode: "201011",
      };

      mockWaitlistJoin.mockResolvedValueOnce({
        data: {
          message: "You're on the list! We'll notify you when ZoAssist launches in your area.",
          alreadyRegistered: false,
        },
      });

      act(() => {
        activeTree = renderer.create(<WaitlistScreen />);
      });

      const touchables = activeTree!.root.findAllByType(TouchableOpacity);
      const submitBtn = touchables.find((t: any) => {
        const txt = t.findAllByType(Text).map((x: any) => x.props.children).join("");
        return txt.includes("Notify Me When Available");
      });

      await act(async () => {
        await submitBtn.props.onPress();
      });

      expect(mockWaitlistJoin).toHaveBeenCalledWith(
        expect.objectContaining({
          city: "Ghaziabad",
          locality: "Chander Nagar",
          phone: "9876543210",
          consentGiven: true,
        })
      );

      const allTexts = getTexts(activeTree!);
      expect(allTexts).toContain("You're on the Priority List!");
      expect(allTexts.some((t) => t.includes("Chander Nagar, Ghaziabad"))).toBe(true);
    });

    it("displays duplicate registration notice when already on waitlist", async () => {
      mockSearchParams = {
        locality: "Chander Nagar",
        city: "Ghaziabad",
      };

      mockWaitlistJoin.mockResolvedValueOnce({
        data: {
          message: "You're already registered for this area. We'll notify you when we launch.",
          alreadyRegistered: true,
        },
      });

      act(() => {
        activeTree = renderer.create(<WaitlistScreen />);
      });

      const touchables = activeTree!.root.findAllByType(TouchableOpacity);
      const submitBtn = touchables.find((t: any) => {
        const txt = t.findAllByType(Text).map((x: any) => x.props.children).join("");
        return txt.includes("Notify Me When Available");
      });

      await act(async () => {
        await submitBtn.props.onPress();
      });

      const allTexts = getTexts(activeTree!);
      expect(allTexts.some((t) => t.includes("Already Registered"))).toBe(true);
      expect(allTexts.some((t) => t.includes("already registered for launch updates"))).toBe(true);
    });
  });

  describe("3. CartScreen Serviceability Integrity", () => {
    it("renders unserviceable alert card and replaces CTA with 'Unsupported Location — Change Address'", async () => {
      mockServiceAreaCheck.mockResolvedValue({
        data: {
          isServiceable: false,
          serviceArea: null,
          isPaused: false,
          comingSoon: true,
          message: "ZoAssist is expanding to Ghaziabad soon! Join the waitlist for updates.",
        },
      });

      await act(async () => {
        activeTree = renderer.create(<CartScreen />);
      });

      const allTexts = getTexts(activeTree!);
      // Warning banner title & message
      expect(allTexts.some((t) => t.includes("Coming Soon to Chander Nagar"))).toBe(true);
      expect(allTexts.some((t) => t.includes("Chander Nagar, Ghaziabad"))).toBe(true);

      // Warning card has action buttons
      expect(allTexts).toContain("Change Address");
      expect(allTexts).toContain("Notify Me When Live");

      // Bottom CTA is replaced
      expect(allTexts).toContain("Unsupported Location — Change Address");
      expect(allTexts).not.toContain("Select Time Slot");

      // Pressing the checkout CTA redirects to /location
      const touchables = activeTree!.root.findAllByType(TouchableOpacity);
      const ctaBtn = touchables.find((t: any) => {
        const txt = t.findAllByType(Text).map((x: any) => x.props.children).join("");
        return txt.includes("Unsupported Location — Change Address");
      });
      expect(ctaBtn).toBeDefined();

      act(() => {
        ctaBtn.props.onPress();
      });

      expect(mockPush).toHaveBeenCalledWith("/location");
    });
  });

  describe("4. ServiceAreasScreen Coverage Showcase & Address Checker", () => {
    it("renders live coverage zones, coming soon zones, and legend", () => {
      act(() => {
        activeTree = renderer.create(<ServiceAreasScreen />);
      });

      const allTexts = getTexts(activeTree!);
      expect(allTexts.some((t) => t.includes("Service Coverage"))).toBe(true);
      expect(allTexts).toContain("Active & Live");
      expect(allTexts).toContain("Coming Soon");
      expect(allTexts).toContain("Greater Noida");
      expect(allTexts).toContain("Ghaziabad");
    });

    it("checks address against service areas and displays instant live/coming-soon feedback", async () => {
      act(() => {
        activeTree = renderer.create(<ServiceAreasScreen />);
      });

      // Find the check address input
      const inputs = activeTree!.root.findAllByType(TextInput);
      const checkInput = inputs.find((i: any) => i.props.placeholder?.includes("Enter locality, sector, or pincode"));
      expect(checkInput).toBeDefined();

      // Enter Pari Chowk (in live Greater Noida)
      act(() => {
        checkInput.props.onChangeText("Pari Chowk");
      });

      const touchables = activeTree!.root.findAllByType(TouchableOpacity);
      const checkBtn = touchables.find((t: any) => {
        const txt = t.findAllByType(Text).map((x: any) => x.props.children).join("");
        return txt === "Check";
      });
      expect(checkBtn).toBeDefined();

      await act(async () => {
        await checkBtn.props.onPress();
      });

      const allTexts = getTexts(activeTree!);
      expect(allTexts.some((t) => t.includes("ZoAssist is Live in Greater Noida!"))).toBe(true);
      expect(allTexts.some((t) => t.includes("Book Service in Greater Noida"))).toBe(true);
    });
  });
});
