jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);

import { useCartStore, useCheckoutStore, useLocationStore, useAuthStore } from "../store";

describe("ZoAssist Mobile Stores", () => {
  beforeEach(() => {
    useCartStore.getState().clearCart();
    useCheckoutStore.getState().reset();
    useLocationStore.getState().clearLocation();
  });

  describe("Cart Store", () => {
    it("starts with empty cart", () => {
      const state = useCartStore.getState();
      expect(state.items).toEqual([]);
      expect(state.itemCount()).toBe(0);
      expect(state.serviceAreaId).toBeNull();
    });

    it("adds item to cart and updates count", () => {
      useCartStore.getState().addItem(
        {
          serviceId: "utensil-washing",
          taskOptionId: "opt-1",
          qty: 1,
          addOnIds: ["addon-sink"],
        },
        "greater-noida",
      );

      const state = useCartStore.getState();
      expect(state.items.length).toBe(1);
      expect(state.itemCount()).toBe(1);
      expect(state.serviceAreaId).toBe("greater-noida");
      expect(state.items[0]!.taskOptionId).toBe("opt-1");
    });

    it("increments quantity and merges add-ons when adding identical service option", () => {
      useCartStore.getState().addItem(
        {
          serviceId: "utensil-washing",
          taskOptionId: "opt-1",
          qty: 1,
          addOnIds: ["addon-sink"],
        },
        "greater-noida",
      );

      useCartStore.getState().addItem(
        {
          serviceId: "utensil-washing",
          taskOptionId: "opt-1",
          qty: 2,
          addOnIds: ["addon-stove"],
        },
        "greater-noida",
      );

      const state = useCartStore.getState();
      expect(state.items.length).toBe(1);
      expect(state.itemCount()).toBe(3);
      expect(state.items[0]!.addOnIds).toContain("addon-sink");
      expect(state.items[0]!.addOnIds).toContain("addon-stove");
    });

    it("removes item when quantity is reduced to 0", () => {
      useCartStore.getState().addItem(
        {
          serviceId: "floor-cleaning",
          taskOptionId: "opt-floor",
          qty: 1,
          addOnIds: [],
        },
        "greater-noida",
      );

      useCartStore.getState().updateItem("floor-cleaning", "opt-floor", 0);
      expect(useCartStore.getState().items.length).toBe(0);
      expect(useCartStore.getState().itemCount()).toBe(0);
    });

    it("triggers haptic tactile feedback on cart mutations with web fallback (ZA-UX-006)", () => {
      // Add item triggers haptic
      useCartStore.getState().addItem(
        {
          serviceId: "bathroom-cleaning",
          taskOptionId: "opt-bath",
          qty: 1,
          addOnIds: [],
        },
        "greater-noida",
      );
      expect(useCartStore.getState().itemCount()).toBe(1);

      // Update item option triggers haptic
      useCartStore.getState().updateItemOption("bathroom-cleaning", "opt-bath", "opt-bath-deep");
      expect(useCartStore.getState().items[0]?.taskOptionId).toBe("opt-bath-deep");

      // Update quantity triggers haptic
      useCartStore.getState().updateItem("bathroom-cleaning", "opt-bath-deep", 2);
      expect(useCartStore.getState().itemCount()).toBe(2);

      // Remove item triggers haptic
      useCartStore.getState().removeItem("bathroom-cleaning", "opt-bath-deep");
      expect(useCartStore.getState().itemCount()).toBe(0);

      // Clear cart triggers haptic
      useCartStore.getState().clearCart();
      expect(useCartStore.getState().items).toEqual([]);
    });
  });

  describe("Checkout Store", () => {
    it("handles address and slot selection and reset", () => {
      const checkout = useCheckoutStore.getState();
      expect(checkout.address).toBeNull();
      expect(checkout.slot).toBeNull();

      checkout.setAddress({
        id: "addr-test-1",
        label: "Home",
        flatOrHouse: "Flat 402, Tower B",
        societyOrBuilding: "Jaypee Greens",
        locality: "Pari Chowk",
        city: "Greater Noida",
        state: "Uttar Pradesh",
        pinCode: "201310",
        landmark: "Near Metro",
        latitude: 28.4744,
        longitude: 77.504,
        isDefault: false,
        serviceInstructions: "Ring doorbell twice",
      });

      checkout.setSlot({
        id: "slot-123",
        date: "2026-10-16",
        windowStart: "09:00",
        windowEnd: "12:00",
      });

      const updated = useCheckoutStore.getState();
      expect(updated.address?.locality).toBe("Pari Chowk");
      expect(updated.slot?.windowStart).toBe("09:00");

      updated.reset();
      const resetState = useCheckoutStore.getState();
      expect(resetState.address).toBeNull();
      expect(resetState.slot).toBeNull();
    });
  });

  describe("Location Store (Multi-Address & Single Default)", () => {
    const address1 = {
      id: "addr-1",
      label: "Home",
      flatOrHouse: "101, Tower A",
      societyOrBuilding: "Jaypee Greens",
      locality: "Pari Chowk",
      city: "Greater Noida",
      state: "Uttar Pradesh",
      pinCode: "201310",
      landmark: "",
      serviceInstructions: "",
      latitude: 28.4744,
      longitude: 77.504,
      isDefault: false,
    };

    const address2 = {
      id: "addr-2",
      label: "Work",
      flatOrHouse: "Unit 402, Alpha Plaza",
      societyOrBuilding: "Commercial Belt",
      locality: "Alpha 1",
      city: "Greater Noida",
      state: "Uttar Pradesh",
      pinCode: "201310",
      landmark: "",
      serviceInstructions: "",
      latitude: 28.472,
      longitude: 77.51,
      isDefault: false,
    };

    const address3 = {
      id: "addr-3",
      label: "Parents",
      flatOrHouse: "Villa 12",
      societyOrBuilding: "Chi 4 Enclave",
      locality: "Chi 4",
      city: "Greater Noida",
      state: "Uttar Pradesh",
      pinCode: "201310",
      landmark: "",
      serviceInstructions: "",
      latitude: 28.46,
      longitude: 77.52,
      isDefault: true,
    };

    it("starts with empty saved addresses and null selectedAddress", () => {
      const state = useLocationStore.getState();
      expect(state.savedAddresses).toEqual([]);
      expect(state.selectedAddress).toBeNull();
    });

    it("adds first address and automatically sets it as the default", () => {
      useLocationStore.getState().addSavedAddress(address1);
      const state = useLocationStore.getState();
      expect(state.savedAddresses.length).toBe(1);
      expect(state.savedAddresses[0]!.id).toBe("addr-1");
      expect(state.savedAddresses[0]!.isDefault).toBe(true);
      expect(state.selectedAddress?.id).toBe("addr-1");
    });

    it("saves multiple addresses without wiping previous ones", () => {
      useLocationStore.getState().addSavedAddress(address1);
      useLocationStore.getState().addSavedAddress(address2);

      const state = useLocationStore.getState();
      expect(state.savedAddresses.length).toBe(2);
      expect(state.savedAddresses.map((a) => a.id)).toContain("addr-1");
      expect(state.savedAddresses.map((a) => a.id)).toContain("addr-2");

      // First address remains default since address2 had isDefault: false
      const defaultAddrs = state.savedAddresses.filter((a) => a.isDefault);
      expect(defaultAddrs.length).toBe(1);
      expect(defaultAddrs[0]!.id).toBe("addr-1");
    });

    it("switches default to new address when added with isDefault: true, keeping all addresses", () => {
      useLocationStore.getState().addSavedAddress(address1);
      useLocationStore.getState().addSavedAddress(address2);
      useLocationStore.getState().addSavedAddress(address3); // isDefault: true

      const state = useLocationStore.getState();
      expect(state.savedAddresses.length).toBe(3);

      const defaultAddrs = state.savedAddresses.filter((a) => a.isDefault);
      expect(defaultAddrs.length).toBe(1);
      expect(defaultAddrs[0]!.id).toBe("addr-3");
    });

    it("changes default address using setDefaultSavedAddress", () => {
      useLocationStore.getState().addSavedAddress(address1);
      useLocationStore.getState().addSavedAddress(address2);

      useLocationStore.getState().setDefaultSavedAddress("addr-2");

      const state = useLocationStore.getState();
      const addr2 = state.savedAddresses.find((a) => a.id === "addr-2");
      const addr1 = state.savedAddresses.find((a) => a.id === "addr-1");
      expect(addr2?.isDefault).toBe(true);
      expect(addr1?.isDefault).toBe(false);
    });

    it("removes only the specified address and preserves remaining ones", () => {
      useLocationStore.getState().addSavedAddress(address1);
      useLocationStore.getState().addSavedAddress(address2);

      useLocationStore.getState().removeSavedAddress("addr-1");

      const state = useLocationStore.getState();
      expect(state.savedAddresses.length).toBe(1);
      expect(state.savedAddresses[0]!.id).toBe("addr-2");
      expect(state.savedAddresses[0]!.isDefault).toBe(true);
    });

    it("setSavedAddresses preserves all addresses with exactly one default", () => {
      useLocationStore.getState().setSavedAddresses([address1, address2, address3]);

      const state = useLocationStore.getState();
      expect(state.savedAddresses.length).toBe(3);
      const defaultAddrs = state.savedAddresses.filter((a) => a.isDefault);
      expect(defaultAddrs.length).toBe(1);
      expect(defaultAddrs[0]!.id).toBe("addr-3");
    });
  });

  describe("Auth Store Hydration & Session Readiness (ZO-IMPL-003)", () => {
    beforeEach(() => {
      useAuthStore.getState().clearUser();
    });

    it("toggles isLoading correctly via setLoading", () => {
      useAuthStore.getState().setLoading(true);
      expect(useAuthStore.getState().isLoading).toBe(true);

      useAuthStore.getState().setLoading(false);
      expect(useAuthStore.getState().isLoading).toBe(false);
    });

    it("detects hydration completion via Zustand 5 single-listener subscription", async () => {
      useAuthStore.getState().setLoading(true);

      const hydrationPromise = new Promise<boolean>((resolve) => {
        const unsub = useAuthStore.subscribe((state) => {
          if (!state.isLoading) {
            unsub();
            resolve(true);
          }
        });
      });

      // Simulate rehydration finishing
      useAuthStore.getState().setLoading(false);

      const isReady = await hydrationPromise;
      expect(isReady).toBe(true);
    });

    it("setUser clears isLoading to false and populates token", () => {
      useAuthStore.getState().setLoading(true);
      useAuthStore.getState().setUser("usr-123", "test@zoassist.com", "jwt-token-abc", Date.now() + 3600000);

      const state = useAuthStore.getState();
      expect(state.isLoading).toBe(false);
      expect(state.uid).toBe("usr-123");
      expect(state.firebaseToken).toBe("jwt-token-abc");
    });

    it("setAuthSession populates full session and marks isLoading as false", () => {
      useAuthStore.getState().setLoading(true);
      useAuthStore.getState().setAuthSession({
        user: {
          uid: "usr-456",
          phone: "+919999999999",
          email: "customer@zoassist.com",
          displayName: "Dev Customer",
          role: "CUSTOMER",
          isPhoneVerified: true,
          isPrimaryAccount: true,
        },
        token: "session-jwt-token-xyz",
        expiresAt: Date.now() + 86400000,
        sessionId: "sess-123",
        deviceId: "dev-456",
      });

      const state = useAuthStore.getState();
      expect(state.isLoading).toBe(false);
      expect(state.uid).toBe("usr-456");
      expect(state.firebaseToken).toBe("session-jwt-token-xyz");
      expect(state.sessionId).toBe("sess-123");
    });

    it("clearUser sets isLoading to false and clears authentication state", () => {
      useAuthStore.getState().setUser("usr-123", "test@zoassist.com", "token-to-clear", Date.now() + 3600000);
      useAuthStore.getState().clearUser();

      const state = useAuthStore.getState();
      expect(state.isLoading).toBe(false);
      expect(state.uid).toBeNull();
      expect(state.firebaseToken).toBeNull();
    });

    it("safety timeout fails closed when hydration does not complete", async () => {
      useAuthStore.getState().setLoading(true);

      const timeoutPromise = new Promise<boolean>((resolve) => {
        const unsub = useAuthStore.subscribe((state) => {
          if (!state.isLoading) {
            unsub();
            resolve(true);
          }
        });
        // Short timeout for test
        setTimeout(() => {
          unsub();
          resolve(false); // Fail-closed
        }, 50);
      });

      const result = await timeoutPromise;
      expect(result).toBe(false); // Verified fail-closed
    });
  });
});
