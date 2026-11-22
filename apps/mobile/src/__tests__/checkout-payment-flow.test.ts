/**
 * TSK-PAYMENT-WORKER-UX-001 · P0: client payment orchestration.
 * Success must come only from a server-verified, PAID booking; cancel/failure/missing SDK never succeed.
 */
import {
  isConfirmedAndPaid,
  isGatewayUnavailableError,
  isPaidNeedsRecovery,
  payForBooking,
  type CheckoutDeps,
  type GatewayOrder,
} from "../lib/checkout-payment";

const order: GatewayOrder = {
  bookingId: "ZA-TEST-1",
  orderId: "order_test_1",
  amountPaise: 52800,
  currency: "INR",
  keyId: "rzp_test_key",
  mode: "test",
};

/** Fake browser Razorpay: captures options so the test can drive the handler / modal callbacks. */
function fakeWebRazorpay() {
  const ctl: { options?: any; failedCb?: (r: any) => void; opened: number } = { opened: 0 };
  function Razorpay(this: any, options: any) {
    ctl.options = options;
    this.on = (evt: string, cb: (r: any) => void) => {
      if (evt === "payment.failed") ctl.failedCb = cb;
    };
    this.open = () => {
      ctl.opened += 1;
    };
  }
  return { Razorpay, ctl };
}

function deps(overrides: Partial<CheckoutDeps> = {}): CheckoutDeps {
  return {
    platform: "web",
    loadWebCheckout: async () => null,
    loadNativeCheckout: () => null,
    verify: jest.fn(async () => ({ data: { bookingId: order.bookingId, status: "CONFIRMED", paymentStatus: "PAID" } })),
    ...overrides,
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("payForBooking — web", () => {
  it("reports unavailable (not success) when the checkout script cannot load", async () => {
    const d = deps();
    const out = await payForBooking(order, d);
    expect(out.kind).toBe("unavailable");
    expect(d.verify).not.toHaveBeenCalled();
  });

  it("stays pending while the payment window is open, then succeeds only after server verification", async () => {
    const { Razorpay, ctl } = fakeWebRazorpay();
    const d = deps({ loadWebCheckout: async () => Razorpay });
    let settled = false;
    const p = payForBooking(order, d).then((o) => {
      settled = true;
      return o;
    });
    await flush();
    expect(ctl.opened).toBe(1);
    expect(ctl.options).toMatchObject({ key: "rzp_test_key", amount: 52800, currency: "INR", order_id: "order_test_1" });
    expect(settled).toBe(false); // the caller's submit lock is still held

    ctl.options.handler({ razorpay_order_id: "order_test_1", razorpay_payment_id: "pay_1", razorpay_signature: "sig" });
    const out = await p;
    expect(d.verify).toHaveBeenCalledWith({
      bookingId: "ZA-TEST-1",
      razorpayOrderId: "order_test_1",
      razorpayPaymentId: "pay_1",
      razorpaySignature: "sig",
    });
    expect(out).toEqual({ kind: "paid", bookingId: "ZA-TEST-1", bookingStatus: "CONFIRMED" });
  });

  it("a gateway success the server does not confirm is NOT shown as paid", async () => {
    const { Razorpay, ctl } = fakeWebRazorpay();
    const d = deps({
      loadWebCheckout: async () => Razorpay,
      verify: jest.fn(async () => ({ data: { bookingId: "ZA-TEST-1", status: "PENDING_PAYMENT", paymentStatus: "PENDING" } })),
    });
    const p = payForBooking(order, d);
    await flush();
    ctl.options.handler({ razorpay_payment_id: "pay_1", razorpay_signature: "sig" });
    expect((await p).kind).toBe("verification_pending");
  });

  it("dismissing the window is a cancellation and never calls verify", async () => {
    const { Razorpay, ctl } = fakeWebRazorpay();
    const d = deps({ loadWebCheckout: async () => Razorpay });
    const p = payForBooking(order, d);
    await flush();
    ctl.options.modal.ondismiss();
    expect(await p).toEqual({ kind: "cancelled", lastFailure: null });
    expect(d.verify).not.toHaveBeenCalled();
  });

  it("a declined attempt followed by closing reports the decline reason, not success", async () => {
    const { Razorpay, ctl } = fakeWebRazorpay();
    const d = deps({ loadWebCheckout: async () => Razorpay });
    const p = payForBooking(order, d);
    await flush();
    ctl.failedCb!({ error: { description: "Your bank declined this payment." } });
    ctl.options.modal.ondismiss();
    expect(await p).toEqual({ kind: "cancelled", lastFailure: "Your bank declined this payment." });
    expect(d.verify).not.toHaveBeenCalled();
  });

  it("a server rejection after gateway success is pending (never 'pay again')", async () => {
    const { Razorpay, ctl } = fakeWebRazorpay();
    const d = deps({
      loadWebCheckout: async () => Razorpay,
      verify: jest.fn(async () => {
        throw Object.assign(new Error("Invalid payment signature."), { status: 400 });
      }),
      reconcile: jest.fn(),
    });
    const p = payForBooking(order, d);
    await flush();
    ctl.options.handler({ razorpay_payment_id: "pay_1", razorpay_signature: "sig" });
    const out = await p;
    expect(out.kind).toBe("verification_pending");
    expect((out as any).message).toMatch(/Invalid payment signature\. Don't pay again/);
    expect(d.reconcile).not.toHaveBeenCalled();
  });

  it("a lost verify response falls back to one gateway reconcile", async () => {
    const { Razorpay, ctl } = fakeWebRazorpay();
    const d = deps({
      loadWebCheckout: async () => Razorpay,
      verify: jest.fn(async () => {
        throw new Error("Network request failed");
      }),
      reconcile: jest.fn(async () => ({ reconciled: true, status: "CONFIRMED" })),
    });
    const p = payForBooking(order, d);
    await flush();
    ctl.options.handler({ razorpay_payment_id: "pay_1", razorpay_signature: "sig" });
    expect((await p).kind).toBe("paid");
    expect(d.reconcile).toHaveBeenCalledTimes(1);
  });

  it("if neither verify nor reconcile confirms, the outcome is pending (never offer to pay again)", async () => {
    const { Razorpay, ctl } = fakeWebRazorpay();
    const d = deps({
      loadWebCheckout: async () => Razorpay,
      verify: jest.fn(async () => {
        throw new Error("timeout");
      }),
      reconcile: jest.fn(async () => ({ reconciled: false, status: "PENDING_PAYMENT" })),
    });
    const p = payForBooking(order, d);
    await flush();
    ctl.options.handler({ razorpay_payment_id: "pay_1", razorpay_signature: "sig" });
    const out = await p;
    expect(out.kind).toBe("verification_pending");
  });
});

describe("payForBooking — paid, but the slot was lost (CDE-007)", () => {
  it("lands on the booking (recovery) instead of 'verifying with the bank'", async () => {
    const open = jest.fn(async () => ({ razorpay_order_id: "order_test_1", razorpay_payment_id: "pay_7", razorpay_signature: "s" }));
    const d = deps({
      platform: "android",
      loadNativeCheckout: () => ({ default: { open } }),
      verify: jest.fn(async () => ({ data: { bookingId: order.bookingId, status: "ASSIGNMENT_FAILED", paymentStatus: "PAID" } })),
    });
    expect(await payForBooking(order, d)).toEqual({ kind: "paid", bookingId: "ZA-TEST-1", bookingStatus: "ASSIGNMENT_FAILED" });
  });
});

describe("payForBooking — native", () => {
  it("is unavailable (not success) when react-native-razorpay is not linked", async () => {
    const d = deps({ platform: "android" });
    expect((await payForBooking(order, d)).kind).toBe("unavailable");
    expect(d.verify).not.toHaveBeenCalled();
  });

  it("an explicit user cancellation is a cancellation", async () => {
    const d = deps({
      platform: "ios",
      loadNativeCheckout: () => ({ default: { open: jest.fn(async () => Promise.reject({ code: 0, description: "Payment cancelled by user" })) } }),
    });
    expect((await payForBooking(order, d)).kind).toBe("cancelled");
    expect(d.verify).not.toHaveBeenCalled();
  });

  it("an ambiguous SDK rejection is pending, preserving its description", async () => {
    const d = deps({
      platform: "android",
      loadNativeCheckout: () => ({ default: { open: jest.fn(async () => Promise.reject({ code: 1, description: "Card declined" })) } }),
    });
    const out = await payForBooking(order, d);
    expect(out.kind).toBe("verification_pending");
    expect((out as any).message).toMatch(/^Card declined\./);
    expect((out as any).message).toMatch(/Don.t pay again/);
  });

  it("a success callback without a signature is uncertain and is never sent to verify", async () => {
    const d = deps({
      platform: "android",
      loadNativeCheckout: () => ({ default: { open: jest.fn(async () => ({ razorpay_payment_id: "pay_1" })) } }),
    });
    const out = await payForBooking(order, d);
    expect(out.kind).toBe("verification_pending");
    expect((out as any).message).toMatch(/Don.t pay again/);
    expect(d.verify).not.toHaveBeenCalled();
  });

  it.each([
    { bookingId: order.bookingId, status: "CONFIRMED" },
    { bookingId: "ZA-OTHER", status: "CONFIRMED", paymentStatus: "PAID" },
  ])("does not report success for an unproven or mismatched verify result: %j", async (data) => {
    const d = deps({
      platform: "android",
      loadNativeCheckout: () => ({ open: async () => ({ razorpay_payment_id: "pay_1", razorpay_signature: "sig" }) }),
      verify: async () => ({ data }),
    });
    expect((await payForBooking(order, d)).kind).toBe("verification_pending");
  });

  it("succeeds only through server verification", async () => {
    const open = jest.fn(async () => ({ razorpay_order_id: "order_test_1", razorpay_payment_id: "pay_9", razorpay_signature: "s" }));
    const d = deps({ platform: "android", loadNativeCheckout: () => ({ default: { open } }) });
    expect((await payForBooking(order, d)).kind).toBe("paid");
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ order_id: "order_test_1", amount: 52800, key: "rzp_test_key" }));
  });

  it("a numeric error code alone is NOT treated as a cancellation (platform codes differ)", async () => {
    const d = deps({
      platform: "android",
      loadNativeCheckout: () => ({ default: { open: jest.fn(async () => Promise.reject({ code: 2, description: "Network error" })) } }),
    });
    const out = await payForBooking(order, d);
    expect(out.kind).toBe("verification_pending");
    expect((out as any).message).not.toMatch(/haven't been charged/);
  });
});

describe("helpers", () => {
  it("isConfirmedAndPaid requires a live status and PAID", () => {
    expect(isConfirmedAndPaid({ bookingId: "x", status: "CONFIRMED", paymentStatus: "PAID" })).toBe(true);
    expect(isConfirmedAndPaid({ bookingId: "x", status: "CONFIRMED", paymentStatus: "WAIVED" })).toBe(false);
    expect(isConfirmedAndPaid({ bookingId: "x", status: "PENDING_PAYMENT", paymentStatus: "PENDING" })).toBe(false);
    expect(isConfirmedAndPaid(null)).toBe(false);
  });

  it("CDE-007: paid but the time could not be kept is a successful payment that needs a new time", () => {
    expect(isPaidNeedsRecovery({ bookingId: "x", status: "ASSIGNMENT_FAILED", paymentStatus: "PAID" })).toBe(true);
    expect(isPaidNeedsRecovery({ bookingId: "x", status: "ASSIGNMENT_FAILED", paymentStatus: "PENDING" })).toBe(false);
    expect(isPaidNeedsRecovery({ bookingId: "x", status: "CANCELLED", paymentStatus: "PAID" })).toBe(false);
    expect(isPaidNeedsRecovery(null)).toBe(false);
  });

  it("isGatewayUnavailableError recognises the server's explicit 503 codes", () => {
    expect(isGatewayUnavailableError({ status: 503, code: "PAYMENT_GATEWAY_NOT_CONFIGURED" })).toBe(true);
    expect(isGatewayUnavailableError({ status: 400, code: "PAYMENT_GATEWAY_LIVE_KEY_OUTSIDE_PRODUCTION" })).toBe(true);
    expect(isGatewayUnavailableError({ status: 409, code: "BOOKING_ALREADY_PAID" })).toBe(false);
    expect(isGatewayUnavailableError(null)).toBe(false);
  });
});
