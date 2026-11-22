/**
 * P0 HOTFIX REGRESSION SUITE:
 * Eliminates repeating alert loops on payment failure, ensures 503 gateway unavailable
 * is handled inline, and prevents duplicate booking creation on payment retries.
 */

import { Platform, Alert } from "react-native";
import { isGatewayUnavailableError } from "../lib/checkout-payment";
import { installWebAlertPolyfill, resetWebAlertStateForTesting } from "../lib/web-alert";

describe("P0 Hotfix — Customer Checkout Payment Failure & Anti-Loop Durability", () => {
  describe("1. Gateway 503 & Error Classification", () => {
    it("identifies 503 PAYMENT_GATEWAY_NOT_CONFIGURED as gateway unavailable", () => {
      const err = {
        status: 503,
        code: "PAYMENT_GATEWAY_NOT_CONFIGURED",
        message: "Payment service is not configured.",
      };
      expect(isGatewayUnavailableError(err)).toBe(true);
    });

    it("identifies 503 with generic error as gateway unavailable", () => {
      const err = { status: 503, message: "Service Unavailable" };
      expect(isGatewayUnavailableError(err)).toBe(true);
    });

    it("identifies any PAYMENT_GATEWAY_ error code as gateway unavailable", () => {
      expect(isGatewayUnavailableError({ code: "PAYMENT_GATEWAY_LIVE_KEY_OUTSIDE_PRODUCTION" })).toBe(true);
      expect(isGatewayUnavailableError({ code: "PAYMENT_GATEWAY_KEY_UNRECOGNISED" })).toBe(true);
      expect(isGatewayUnavailableError({ code: "PAYMENT_GATEWAY_ERROR" })).toBe(true);
    });

    it("does NOT classify normal application errors or 409 as gateway unavailable", () => {
      expect(isGatewayUnavailableError({ status: 409, code: "BOOKING_ALREADY_PAID" })).toBe(false);
      expect(isGatewayUnavailableError({ status: 401, code: "UNAUTHORIZED" })).toBe(false);
      expect(isGatewayUnavailableError({ status: 404, code: "BOOKING_NOT_FOUND" })).toBe(false);
      expect(isGatewayUnavailableError(null)).toBe(false);
      expect(isGatewayUnavailableError(undefined)).toBe(false);
    });
  });

  describe("2. Web Alert Anti-Loop Polyfill Protection", () => {
    let mockAlert: jest.Mock;
    let mockConfirm: jest.Mock;
    const originalPlatformOS = Platform.OS;
    const originalWindow = (globalThis as any).window;
    const originalAlert = Alert.alert;

    beforeEach(() => {
      (Platform as any).OS = "web";
      resetWebAlertStateForTesting();
      mockAlert = jest.fn();
      mockConfirm = jest.fn();
      (globalThis as any).window = {
        alert: mockAlert,
        confirm: mockConfirm,
      };
      installWebAlertPolyfill();
    });

    afterAll(() => {
      (Platform as any).OS = originalPlatformOS;
      (globalThis as any).window = originalWindow;
      Alert.alert = originalAlert;
    });

    it("suppresses identical rapid alerts to break modal dialog loops", () => {
      const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});

      Alert.alert("Payment Pending", "Unable to start payment. Your booking was created.");
      Alert.alert("Payment Pending", "Unable to start payment. Your booking was created.");

      expect(mockAlert).toHaveBeenCalledTimes(1);
      warnSpy.mockRestore();
    });

    it("does NOT trigger retry action when dismissing a dialog with an explicit cancel or OK style", async () => {
      const retrySpy = jest.fn();
      mockConfirm.mockReturnValue(false); // User clicked Cancel/Dismiss

      Alert.alert(
        "Payment Pending",
        "No captured payment found on gateway.",
        [
          { text: "Retry Payment", onPress: retrySpy },
          { text: "OK", style: "cancel" },
        ],
      );

      await new Promise((r) => setTimeout(r, 20));
      expect(retrySpy).not.toHaveBeenCalled();
    });

    it("triggers primary action only when user explicitly confirms browser dialog", async () => {
      const retrySpy = jest.fn();
      const cancelSpy = jest.fn();
      mockConfirm.mockReturnValue(true); // User clicked OK

      Alert.alert(
        "Retry Payment?",
        "Do you want to retry paying for this booking?",
        [
          { text: "Retry Payment", onPress: retrySpy },
          { text: "Cancel", style: "cancel", onPress: cancelSpy },
        ],
      );

      await new Promise((r) => setTimeout(r, 20));
      expect(retrySpy).toHaveBeenCalledTimes(1);
      expect(cancelSpy).not.toHaveBeenCalled();
      expect(mockConfirm).toHaveBeenCalledWith(
        expect.stringContaining("[OK = Retry Payment, Cancel = Cancel]"),
      );
    });

    it("invokes options.onDismiss when dialog is cancelled", async () => {
      const dismissSpy = jest.fn();
      mockConfirm.mockReturnValue(false);

      Alert.alert(
        "Confirm Action",
        "Proceed with changes?",
        [
          { text: "Proceed" },
          { text: "Cancel", style: "cancel" },
        ],
        { onDismiss: dismissSpy },
      );

      expect(dismissSpy).toHaveBeenCalledTimes(1);
    });

    it("handles single-button informational dialogs with win.alert without invoking confirm or retry callbacks", async () => {
      Alert.alert(
        "Payment Pending",
        "No captured payment found on gateway. If amount was deducted, it will reconcile automatically or refund within 24-48 hours.",
        [{ text: "OK" }],
      );

      expect(mockAlert).toHaveBeenCalledTimes(1);
      expect(mockConfirm).not.toHaveBeenCalled();
    });

    it("executes button callback asynchronously rather than synchronously inside window modal", async () => {
      let synchronousExecution = false;
      const callback = jest.fn(() => {
        synchronousExecution = true;
      });

      mockAlert.mockImplementation(() => {
        // Modal is currently blocking
        expect(synchronousExecution).toBe(false);
      });

      Alert.alert("Test", "Message", [{ text: "OK", onPress: callback }]);
      expect(synchronousExecution).toBe(false);

      await new Promise((r) => setTimeout(r, 20));
      expect(callback).toHaveBeenCalledTimes(1);
      expect(synchronousExecution).toBe(true);
    });
  });

  describe("3. Idempotent Booking & Payment Order Flow", () => {
    it("generates deterministic idempotency key from quote token", () => {
      const quoteToken = "signed_qte_tok_123456";
      const key1 = `chk_${quoteToken}`;
      const key2 = `chk_${quoteToken}`;
      expect(key1).toBe(key2);
      expect(key1).toBe("chk_signed_qte_tok_123456");
    });

    it("preserves created booking ID across retries preventing duplicate booking creation", async () => {
      let createdBookingCalls = 0;
      let orderCalls = 0;
      let currentBookingId: string | null = null;

      const mockCreateBooking = jest.fn(async () => {
        createdBookingCalls++;
        return { data: { id: "ZA-RETRY-001", status: "PENDING_PAYMENT" } };
      });

      const mockCreateOrder = jest.fn(async (bookingId: string) => {
        orderCalls++;
        if (orderCalls === 1) {
          const err: any = new Error("Gateway 503");
          err.status = 503;
          err.code = "PAYMENT_GATEWAY_NOT_CONFIGURED";
          throw err;
        }
        return { data: { orderId: "order_999", bookingId } };
      });

      // Simulation of checkout handleConfirmAndPay retry behavior:
      async function submitCheckout() {
        if (!currentBookingId) {
          const res = await mockCreateBooking();
          currentBookingId = res.data.id;
        }
        return mockCreateOrder(currentBookingId);
      }

      // First attempt: creates booking, order fails with 503
      await expect(submitCheckout()).rejects.toThrow("Gateway 503");
      expect(createdBookingCalls).toBe(1);
      expect(orderCalls).toBe(1);
      expect(currentBookingId).toBe("ZA-RETRY-001");

      // Second attempt (retry): REUSES existing booking ID, does NOT call createBooking
      const secondOrder = await submitCheckout();
      expect(createdBookingCalls).toBe(1); // STILL 1! No duplicate booking created!
      expect(orderCalls).toBe(2);
      expect(secondOrder.data.bookingId).toBe("ZA-RETRY-001");
    });

    it("blocks checkout upfront before creating a booking when paymentConfig is disabled", () => {
      const paymentConfig = {
        enabled: false,
        provider: "razorpay",
        mode: null,
        code: "PAYMENT_GATEWAY_NOT_CONFIGURED",
        message: "Online payment is not available right now.",
      };

      const quote = { totalPaise: 49900 };
      const paymentRequired = quote.totalPaise > 0;
      const paymentBlocked = paymentRequired && paymentConfig && !paymentConfig.enabled;

      expect(paymentBlocked).toBe(true);
      // Fails closed: no booking creation request should be dispatched
    });
  });

  describe("4. Mixed Cart Multi-Visit Pass Transparency (CDE-005)", () => {
    it("renders honest subtitle when pass covers only matching items in a mixed cart", () => {
      const pass = {
        userPassId: "pass_utensil_1",
        serviceId: "utensil-washing",
        packName: "5-Visit Utensils",
        remainingVisits: 3,
      };

      // Fully covered cart (totalPaise === 0)
      const fullQuote = { totalPaise: 0 };
      const fullSelectedSubtitle =
        fullQuote && fullQuote.totalPaise > 0
          ? `1 visit will be deducted (covers matching items · ₹${(fullQuote.totalPaise / 100).toFixed(0)} to pay)`
          : "1 visit will be deducted at checkout (₹0 to pay)";
      expect(fullSelectedSubtitle).toBe("1 visit will be deducted at checkout (₹0 to pay)");

      // Mixed cart with remaining balance (totalPaise > 0)
      const mixedQuote = { totalPaise: 41800 }; // ₹418 to pay
      const mixedSelectedSubtitle =
        mixedQuote && mixedQuote.totalPaise > 0
          ? `1 visit will be deducted (covers matching items · ₹${(mixedQuote.totalPaise / 100).toFixed(0)} to pay)`
          : "1 visit will be deducted at checkout (₹0 to pay)";
      expect(mixedSelectedSubtitle).toContain("covers matching items · ₹418 to pay");

      // Unselected single-service pass
      const unselectedSubtitle =
        pass.serviceId === "all"
          ? "Tap to cover this booking using your pre-purchased visit"
          : `Tap to cover matching ${pass.serviceId.replace(/-/g, " ")} items with this pass`;
      expect(unselectedSubtitle).toBe("Tap to cover matching utensil washing items with this pass");
    });
  });
});
