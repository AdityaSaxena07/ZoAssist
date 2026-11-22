import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { formatINR, isInsideBoundingBox, type PriceQuote } from "@zoassist/shared";
import { authApi, bookingApi, getEffectiveAuthToken, paymentApi, quoteApi, serviceAreaApi, subscriptionsApi, type PaymentGatewayConfig } from "@/lib/api";
import {
  isGatewayConfigurationError,
  isGatewayUnavailableError,
  loadRazorpayWebCheckout,
  payForBooking,
  type GatewayOrder,
} from "@/lib/checkout-payment";
import { StatusCard as PaymentStatusCard } from "@/ui/StatusCard";
import type { Tone } from "@/ui/scale";

interface PaymentNotice {
  tone: Tone;
  title: string;
  message: string;
  bookingId: string | null;
  canRetry: boolean;
}
import { useAuthStore, useCartStore, useCheckoutStore, useLocationStore } from "@/store";
import {
  BRAND,
  Card,
  ErrorNotice,
  INK,
  LINE,
  MUTED,
  PrimaryButton,
  Screen,
  errorMessage,
} from "@/ui";

export default function CheckoutReviewScreen() {
  const router = useRouter();
  const isNavigatingAwayRef = useRef(false);
  const { firebaseToken, uid } = useAuthStore();
  const { items, serviceAreaId: rawServiceAreaId, specialInstructions, clearCart } = useCartStore();
  const activeServiceArea = useLocationStore((s) => s.activeServiceArea);
  const selectedAddress = useLocationStore((s) => s.selectedAddress);
  const { address, slot, quote, setQuote, reset: resetCheckout, poolId, poolCommitmentId, isPrioritySlot } = useCheckoutStore();

  const effectiveAddress = address || selectedAddress;

  const isAddressCoveredByActiveArea = useMemo(() => {
    if (
      !effectiveAddress ||
      typeof effectiveAddress.latitude !== "number" ||
      typeof effectiveAddress.longitude !== "number" ||
      !activeServiceArea?.boundingBox
    ) {
      return false;
    }
    return isInsideBoundingBox(
      { latitude: Number(effectiveAddress.latitude), longitude: Number(effectiveAddress.longitude) },
      activeServiceArea.boundingBox,
    );
  }, [effectiveAddress, activeServiceArea]);

  const serviceAreaId = isAddressCoveredByActiveArea
    ? (activeServiceArea!.cityId || activeServiceArea!.id)
    : (effectiveAddress?.latitude != null && effectiveAddress?.longitude != null)
      ? undefined
      : (rawServiceAreaId || activeServiceArea?.cityId || activeServiceArea?.id || "greater-noida");

  const [loadingQuote, setLoadingQuote] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  const [couponInput, setCouponInput] = useState("");
  const [appliedCoupon, setAppliedCoupon] = useState<string | null>(null);
  const [couponError, setCouponError] = useState<string | null>(null);

  const [availablePasses, setAvailablePasses] = useState<any[]>([]);
  const [selectedPassId, setSelectedPassId] = useState<string | null>(null);
  const storeBookingId = useCheckoutStore((s) => s.createdBookingId);
  const setStoreBookingId = useCheckoutStore((s) => s.setCreatedBookingId);
  const [createdBookingId, setCreatedBookingId] = useState<string | null>(() => storeBookingId);
  const [sessionError, setSessionError] = useState<string | null>(null);
  // Payment availability (GET /payments/config) and the inline outcome of the last attempt.
  const [paymentConfig, setPaymentConfig] = useState<PaymentGatewayConfig | null>(null);
  const [paymentNotice, setPaymentNotice] = useState<PaymentNotice | null>(null);
  // Synchronous re-entrancy lock: state updates are async, a ref is not (double tap protection).
  const submittingRef = useRef(false);
  // Alert/notice callbacks are created in older renders; read the booking id through a ref so a
  // retry pays the SAME booking instead of creating a second one.
  const createdBookingIdRef = useRef<string | null>(null);
  useEffect(() => {
    createdBookingIdRef.current = createdBookingId;
  }, [createdBookingId]);
  useEffect(() => {
    let alive = true;
    paymentApi
      .config()
      .then((res) => alive && setPaymentConfig(res.data))
      .catch(() => alive && setPaymentConfig(null)); // unknown: the server still decides per order
    return () => {
      alive = false;
    };
  }, []);

  const effectiveAuthToken = firebaseToken || getEffectiveAuthToken();

  // Recover booking state across browser refresh / remount (CHK-03)
  useEffect(() => {
    if (!storeBookingId || !effectiveAuthToken) return;
    let alive = true;
    bookingApi
      .getById(storeBookingId, effectiveAuthToken)
      .then((res) => {
        if (!alive) return;
        const b = res?.data;
        if (b && b.status === "CONFIRMED") {
          navigateToConfirmation(b.bookingId);
        } else if (b && b.status === "PENDING_PAYMENT") {
          createdBookingIdRef.current = b.bookingId;
          setCreatedBookingId(b.bookingId);
        } else {
          // Booking was cancelled, expired, or failed
          useCheckoutStore.getState().clearCheckoutAttempt();
          createdBookingIdRef.current = null;
          setCreatedBookingId(null);
        }
      })
      .catch(() => {
        if (alive) {
          useCheckoutStore.getState().clearCheckoutAttempt();
          createdBookingIdRef.current = null;
          setCreatedBookingId(null);
        }
      });
    return () => {
      alive = false;
    };
  }, [storeBookingId, effectiveAuthToken]);
  // Payment is required whenever there is something to pay; only the server can waive it (a pass).
  const paymentRequired = Boolean(quote && quote.totalPaise > 0);
  const paymentBlocked = Boolean(paymentRequired && paymentConfig && !paymentConfig.enabled);
  const isAuthenticated = Boolean(uid && effectiveAuthToken);
  const lastQuoteRequestKeyRef = useRef<string>("");

  // Successful re-authentication clears stale sessionError
  useEffect(() => {
    if (isAuthenticated && sessionError) {
      setSessionError(null);
    }
  }, [isAuthenticated, sessionError]);

  // Fetch customer's active multi-visit passes (authenticated customers only)
  useEffect(() => {
    if (!isAuthenticated || !effectiveAuthToken) {
      setAvailablePasses([]);
      setSelectedPassId(null);
      return;
    }
    let mounted = true;
    subscriptionsApi
      .getMyPasses(effectiveAuthToken)
      .then((res) => {
        if (!mounted || !res.data) return;
        const active = (res.data || []).filter((p: any) => p.status === "ACTIVE" && p.remainingVisits > 0);
        const eligible = active.filter((p: any) => {
          if (p.serviceId === "all") return true;
          return items.some((it) => it.serviceId === p.serviceId);
        });
        setAvailablePasses(eligible);
      })
      .catch(() => {
        if (mounted) setAvailablePasses([]);
      });
    return () => {
      mounted = false;
    };
  }, [isAuthenticated, effectiveAuthToken, items]);

  // Verify serviceability and resolve active service area when address coordinates change
  useEffect(() => {
    if (
      !effectiveAddress ||
      typeof effectiveAddress.latitude !== "number" ||
      typeof effectiveAddress.longitude !== "number"
    ) {
      return;
    }
    if (isAddressCoveredByActiveArea) {
      if (activeServiceArea?.cityId && rawServiceAreaId !== activeServiceArea.cityId) {
        useCartStore.getState().setServiceAreaId(activeServiceArea.cityId);
      }
      return;
    }
    let mounted = true;
    serviceAreaApi
      .check(Number(effectiveAddress.latitude), Number(effectiveAddress.longitude))
      .then((res) => {
        if (!mounted || !res.data) return;
        if (res.data.isServiceable && res.data.serviceArea) {
          useLocationStore.getState().setServiceability(res.data);
          useCartStore.getState().setServiceAreaId(res.data.serviceArea.cityId);
        } else if (res.data.comingSoon || !res.data.isServiceable) {
          setQuote(null);
          setQuoteError(res.data.message || "Location is outside all active service areas.");
        }
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [
    effectiveAddress?.latitude,
    effectiveAddress?.longitude,
    isAddressCoveredByActiveArea,
    activeServiceArea,
    rawServiceAreaId,
    setQuote,
  ]);

  // Fetch or refresh the signed quote token on mount, when coupon / pass changes, or when customer authenticates
  useEffect(() => {
    if (!effectiveAddress || !slot || items.length === 0) return;

    const currentKey = [
      serviceAreaId || "auto",
      effectiveAddress.latitude,
      effectiveAddress.longitude,
      items.map((it) => `${it.serviceId}:${it.taskOptionId}:${it.qty}:${(it.addOnIds || []).join(",")}`).join("|"),
      appliedCoupon || "",
      poolId || "",
      Boolean(isPrioritySlot),
      selectedPassId || "",
      effectiveAuthToken || "anon",
      retryCount,
    ].join("::");

    if (lastQuoteRequestKeyRef.current === currentKey) {
      return;
    }
    lastQuoteRequestKeyRef.current = currentKey;

    let mounted = true;
    async function loadQuote() {
      setLoadingQuote(true);
      setQuoteError(null);
      try {
        const quotePayload: any = {
          ...(serviceAreaId ? { serviceAreaId } : {}),
          latitude: Number(effectiveAddress!.latitude),
          longitude: Number(effectiveAddress!.longitude),
          items: items.map((it) => ({
            serviceId: it.serviceId,
            taskOptionId: it.taskOptionId,
            qty: Number(it.qty),
            addOnIds: it.addOnIds || [],
          })),
          ...(appliedCoupon ? { couponCode: appliedCoupon } : {}),
          ...(poolId ? { poolId, isPrioritySlot } : {}),
          ...(selectedPassId ? { appliedUserPassId: selectedPassId } : {}),
        };

        let res;
        try {
          res = await quoteApi.getQuote(quotePayload, effectiveAuthToken || undefined);
        } catch (initialErr: any) {
          // If server rejects with 422 because the client-supplied serviceAreaId mismatches address coordinates,
          // automatically retry without serviceAreaId to allow backend Rule B coordinate-based resolution.
          const errorMsg =
            initialErr?.data?.error ||
            initialErr?.response?.data?.error ||
            initialErr?.message ||
            "";
          if (quotePayload.serviceAreaId && errorMsg.includes("outside the requested service area")) {
            delete quotePayload.serviceAreaId;
            res = await quoteApi.getQuote(quotePayload, effectiveAuthToken || undefined);
          } else {
            throw initialErr;
          }
        }

        if (mounted && res?.data) {
          setQuote(res.data);
          if (res.data?.serviceAreaId) {
            useCartStore.getState().setServiceAreaId(res.data.serviceAreaId);
          }
          if (appliedCoupon && (!res.data.discountPaise || res.data.discountPaise === 0)) {
            setCouponError((res.data as any).couponError || "Coupon condition not met or code not applicable.");
            setAppliedCoupon(null);
          }
        }
      } catch (err: any) {
        if (mounted) {
          // A failed quote refresh clears stale quote so payment cannot proceed with stale data
          setQuote(null);
          const serverMsg = err?.data?.error || err?.response?.data?.error || err?.message;
          setQuoteError(serverMsg || errorMessage(err, "Failed to calculate quote. Please try again."));
        }
      } finally {
        if (mounted) {
          setLoadingQuote(false);
        }
      }
    }

    void loadQuote();
    return () => {
      mounted = false;
    };
  }, [
    serviceAreaId,
    effectiveAddress,
    slot,
    items,
    appliedCoupon,
    selectedPassId,
    setQuote,
    retryCount,
    effectiveAuthToken,
    poolId,
    isPrioritySlot,
  ]);

  function handleApplyCoupon(code: string) {
    const trimmed = code.trim().toUpperCase();
    if (!trimmed) return;
    lastQuoteRequestKeyRef.current = "";
    setCouponError(null);
    useCheckoutStore.getState().clearCheckoutAttempt();
    createdBookingIdRef.current = null;
    setCreatedBookingId(null);
    setAppliedCoupon(trimmed);
  }

  function handleRemoveCoupon() {
    lastQuoteRequestKeyRef.current = "";
    setAppliedCoupon(null);
    setCouponError(null);
    useCheckoutStore.getState().clearCheckoutAttempt();
    createdBookingIdRef.current = null;
    setCreatedBookingId(null);
    setCouponInput("");
  }

  function goToMyBookings() {
    isNavigatingAwayRef.current = true;
    clearCart();
    resetCheckout();
    router.replace("/(tabs)/bookings");
  }

  function navigateToConfirmation(confirmedBookingId: string) {
    isNavigatingAwayRef.current = true;
    clearCart();
    resetCheckout();
    router.replace({
      pathname: "/checkout/confirmation",
      params: { bookingId: confirmedBookingId },
    });
  }

  const navigateToSignIn = useCallback(() => {
    const win = typeof globalThis !== "undefined" ? (globalThis as any).window : undefined;
    try {
      router.push({
        pathname: "/sign-in" as any,
        params: { returnTo: "/checkout/review" },
      });
    } catch {
      try {
        router.push({
          pathname: "/(auth)/sign-in" as any,
          params: { returnTo: "/checkout/review" },
        });
      } catch {
        if (Platform.OS === "web" && win) {
          win.location.href = "/sign-in?returnTo=/checkout/review";
        }
      }
    }
  }, [router]);

  if (isNavigatingAwayRef.current) {
    return (
      <Screen title="Review Order">
        <View style={{ flex: 1, justifyContent: "center", alignItems: "center", padding: 32 }}>
          <ActivityIndicator size="large" color={BRAND} />
          <Text style={{ marginTop: 16, color: MUTED, fontFamily: "Inter_500Medium" }}>
            Finalizing your order...
          </Text>
        </View>
      </Screen>
    );
  }

  if (items.length === 0 || !slot || !effectiveAddress) {
    const isCartEmpty = items.length === 0;
    const isAddressMissing = !effectiveAddress;
    const isSlotMissing = !slot;

    let noticeText = "Please select services and a time slot to review your order.";
    if (isCartEmpty) {
      noticeText = "Your cart is empty. Please select services first.";
    } else if (isAddressMissing) {
      noticeText = "Please select a service address before reviewing your order.";
    } else if (isSlotMissing) {
      noticeText = "Please choose your preferred date and time slot to review your order.";
    }

    return (
      <Screen title="Review Order">
        <ErrorNotice message={noticeText} />
        {isSlotMissing && !isCartEmpty && (
          <PrimaryButton
            label="Select Time Slot"
            onPress={() => router.replace("/checkout/schedule")}
            style={{ marginHorizontal: 16, marginTop: 16 }}
          />
        )}
        <PrimaryButton
          label={isCartEmpty ? "Browse Services" : "Return to Cart"}
          onPress={() => {
            if (isCartEmpty) {
              router.replace("/(tabs)/services");
            } else if (router.canGoBack()) {
              router.back();
            } else {
              router.replace("/(tabs)/cart");
            }
          }}
          style={{ margin: 16 }}
        />
      </Screen>
    );
  }

  async function handleConfirmAndPay() {
    // 0. Double-tap guard (synchronous; covers the gap before isSubmitting re-renders)
    if (submittingRef.current) return;
    submittingRef.current = true;
    setPaymentNotice(null);
    try {
      await runConfirmAndPay();
    } finally {
      submittingRef.current = false;
    }
  }

  async function runConfirmAndPay() {

    // 1. Auth-Hydration Readiness Gate: Check if store is still rehydrating
    const initialLoading = useAuthStore.getState().isLoading;
    if (initialLoading) {
      const isHydrated = await new Promise<boolean>((resolve) => {
        // Valid Zustand 5 signature: single listener callback taking (state, prevState)
        const unsub = useAuthStore.subscribe((state) => {
          if (!state.isLoading) {
            unsub();
            resolve(true);
          }
        });
        // Fail-closed safety ceiling (2000ms):
        setTimeout(() => {
          unsub();
          resolve(false); // Fails closed — does NOT proceed with unresolved session
        }, 2000);
      });

      if (!isHydrated) {
        setIsSubmitting(false);
        navigateToSignIn();
        return; // FAIL CLOSED: Never dispatch unauthenticated booking requests
      }
    }

    // 2. Validate token availability and expiry (fail-closed, no silent auto-auth)
    const currentAuth = useAuthStore.getState();
    const token = currentAuth.firebaseToken || getEffectiveAuthToken();
    const isTokenExpired = Boolean(currentAuth.tokenExpiresAt && currentAuth.tokenExpiresAt <= Date.now());

    if (!currentAuth.uid || !token || isTokenExpired) {
      useAuthStore.getState().clearUser();
      setSessionError("Your session has expired. Please sign in to confirm and pay for your booking.");
      setIsSubmitting(false);
      navigateToSignIn();
      return; // FAIL CLOSED
    }

    if (!quote) {
      setIsSubmitting(false);
      return;
    }

    if (new Date(quote.expiresAt) <= new Date()) {
      setIsSubmitting(false);
      setQuoteError("Pricing quote expired. Refreshing prices now...");
      setRetryCount((c) => c + 1);
      return;
    }

    setIsSubmitting(true);
    try {
      let bookingId = createdBookingIdRef.current ?? createdBookingId;

      if (!bookingId) {
        // Upfront gateway check: If payment is required and gateway is known to be unavailable,
        // do not create an unpaid pending booking.
        let currentConfig = paymentConfig;
        if (paymentRequired && currentConfig === null) {
          try {
            const cfg = await paymentApi.config();
            currentConfig = cfg.data;
            setPaymentConfig(cfg.data);
          } catch {
            // ignore network blip; continue
          }
        }
        if (paymentRequired && currentConfig && !currentConfig.enabled) {
          setPaymentNotice({
            tone: "error",
            title: "Online payment isn't available",
            message: "We can't take payments on this server right now, so this booking can't be placed. You won't be charged.",
            bookingId: null,
            canRetry: false,
          });
          return;
        }

        // 1. Create booking on backend (deduplicated on retries with idempotency key)
        const bookingPayload = {
          serviceAreaId: quote.serviceAreaId || serviceAreaId || "greater-noida",
          items: quote.items.map((i) => ({
            serviceId: i.serviceId,
            serviceName: i.serviceName,
            taskOptionId: i.taskOptionId,
            taskOptionName: i.taskOptionName,
            qty: i.qty,
            unitPaise: i.unitPaise,
            totalPaise: i.subtotalPaise,
            addOns: i.addOns ?? [],
          })),
          address: effectiveAddress!,
          scheduledDate: slot!.date,
          availabilitySlotId: slot!.id,
          isInstant: Boolean(slot!.isInstant),
          bookingType: slot!.isInstant ? ("INSTANT" as const) : ("SCHEDULED" as const),
          subtotalPaise: quote.subtotalPaise,
          discountPaise: quote.discountPaise,
          serviceFeePaise: quote.serviceFeePaise,
          totalPaise: quote.totalPaise,
          quoteId: quote.quoteId,
          quoteToken: quote.quoteToken,
          quoteExpiresAt: quote.expiresAt,
          idempotencyKey: useCheckoutStore.getState().getOrCreateAttemptKey(),
          ...(appliedCoupon || (quote as any).appliedCoupon?.code ? { couponCode: appliedCoupon || (quote as any).appliedCoupon?.code } : {}),
          ...(selectedPassId ? { appliedUserPassId: selectedPassId } : {}),
          specialInstructions: specialInstructions ?? "",
          ...(poolCommitmentId ? { poolCommitmentId } : {}),
          ...(quote.appliedPool ? { appliedPool: quote.appliedPool } : {}),
        };

        const bookingRes = await bookingApi.create(bookingPayload, token);
        bookingId = bookingRes.data.id;
        createdBookingIdRef.current = bookingId;
        setCreatedBookingId(bookingId);
        setStoreBookingId(bookingId);

        // Only the server decides a booking is confirmed without payment (a fully covering pass).
        if (bookingRes.data.status === "CONFIRMED") {
          navigateToConfirmation(bookingId);
          return;
        }
      }

      // 2. Pay through the gateway. isSubmitting stays true until a server-verified outcome,
      //    so the button cannot be tapped again while the payment window is open.
      let order: GatewayOrder;
      try {
        const orderRes = await paymentApi.createOrder(bookingId, token);
        order = orderRes.data;
      } catch (payErr: any) {
        const isAuthError =
          payErr?.status === 401 ||
          payErr?.code === "SESSION_REVOKED" ||
          payErr?.code === "SESSION_REQUIRED" ||
          payErr?.code === "AUTH_TOKEN_INVALID";
        if (isAuthError) {
          useAuthStore.getState().clearUser();
          setSessionError("Your session has expired. Please sign in to complete payment for your booking.");
          navigateToSignIn();
          return;
        }
        if (isGatewayConfigurationError(payErr)) {
          setPaymentNotice({
            tone: "error",
            title: "Online payment isn't available",
            message: "We couldn't start a secure payment on this server. You haven't been charged. Your booking has been saved as Payment Pending in My Bookings.",
            bookingId,
            canRetry: false,
          });
          return;
        }
        setPaymentNotice({
          tone: "error",
          title: "Payment didn't start",
          message: `${errorMessage(payErr, "We couldn't start the payment.")} You haven't been charged. Your booking has been saved as Payment Pending in My Bookings.`,
          bookingId,
          canRetry: true,
        });
        return;
      }

      const outcome = await payForBooking(order, {
        platform: Platform.OS,
        loadWebCheckout: loadRazorpayWebCheckout,
        loadNativeCheckout: () => {
          try {
            return require("react-native-razorpay");
          } catch {
            return null;
          }
        },
        verify: (body) => paymentApi.verify(body, token),
        reconcile: (id) => paymentApi.reconcile(id, token),
        brandColor: BRAND,
      });

      switch (outcome.kind) {
        case "paid":
          navigateToConfirmation(outcome.bookingId);
          return;
        case "cancelled":
          setPaymentNotice({
            tone: "warning",
            title: outcome.lastFailure ? "Payment didn't go through" : "Payment not completed",
            message: `${outcome.lastFailure ? `${outcome.lastFailure} ` : ""}You haven't been charged. Your slot is held for a few minutes, so you can try again now.`,
            bookingId,
            canRetry: true,
          });
          return;
        case "failed":
        case "unavailable":
          setPaymentNotice({
            tone: "error",
            title: outcome.kind === "failed" ? "Payment failed" : "Couldn't open payment",
            message: outcome.message,
            bookingId,
            canRetry: true,
          });
          return;
        case "verification_pending":
          // Money may have moved: never offer "pay again" here.
          setPaymentNotice({
            tone: "info",
            title: "Confirming your payment",
            message: outcome.message,
            bookingId,
            canRetry: false,
          });
          return;
      }
    } catch (err: any) {
      const isAuthError =
        err?.status === 401 ||
        err?.code === "SESSION_REVOKED" ||
        err?.code === "SESSION_REQUIRED" ||
        err?.code === "AUTH_TOKEN_INVALID" ||
        err?.message?.includes("SESSION_REVOKED") ||
        err?.message?.includes("SESSION_REQUIRED") ||
        err?.message?.includes("AUTH_TOKEN_INVALID") ||
        err?.message?.toLowerCase?.().includes("unauthorized") ||
        err?.message?.toLowerCase?.().includes("jwt");

      if (isAuthError) {
        useAuthStore.getState().clearUser();
        setSessionError("Your session has expired. Please sign in to confirm your booking.");
        setIsSubmitting(false);
        navigateToSignIn();
        return;
      } else {
        setPaymentNotice({
          tone: "error",
          title: "Booking could not be placed",
          message: errorMessage(err, "We couldn't confirm your booking. Please try again."),
          bookingId: null,
          canRetry: true,
        });
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Screen
      title="Review Order"
      footer={
        <View>
          {/* Payment status lives next to the one action it affects. */}
          {paymentBlocked && isAuthenticated && !sessionError ? (
            <PaymentStatusCard
              tone="error"
              title="Online payment isn't available"
              message="We can't take payments on this server right now, so this booking can't be placed. You won't be charged."
            />
          ) : paymentNotice ? (
            <PaymentStatusCard
              tone={paymentNotice.tone}
              title={paymentNotice.title}
              message={paymentNotice.message}
              secondaryLabel={paymentNotice.bookingId && paymentNotice.canRetry ? "Pay later from My Bookings" : undefined}
              onSecondary={paymentNotice.bookingId && paymentNotice.canRetry ? goToMyBookings : undefined}
            />
          ) : null}
          {paymentNotice && !paymentNotice.canRetry && !paymentBlocked ? (
            <PrimaryButton label="View My Bookings" onPress={goToMyBookings} />
          ) : (
          <PrimaryButton
            label={
              paymentBlocked && isAuthenticated && !sessionError
                ? "Online payment unavailable"
                : paymentNotice?.canRetry && quote && !sessionError
                ? `Try payment again · ${formatINR(quote.totalPaise)}`
                : sessionError
                ? "Sign In to Confirm Booking"
                : !isAuthenticated
                  ? quote
                    ? `Sign In to Pay · ${formatINR(quote.totalPaise)}`
                    : "Sign In to Place Order"
                  : quote
                    ? quote.totalPaise === 0 && selectedPassId
                      ? "Confirm Booking (Free with Pass)"
                      : `Confirm & Pay · ${formatINR(quote.totalPaise)}`
                    : quoteError
                      ? "Retry Quote Calculation"
                      : "Calculating total..."
            }
            onPress={() => {
              if (sessionError || !isAuthenticated) {
                navigateToSignIn();
              } else if (quote) {
                void handleConfirmAndPay();
              } else if (quoteError) {
                setRetryCount((c) => c + 1);
              }
            }}
            disabled={
              loadingQuote ||
              isSubmitting ||
              (paymentBlocked && isAuthenticated && !sessionError) ||
              (!quote && !quoteError && !sessionError && isAuthenticated)
            }
            {...(paymentRequired ? { accessibilityHint: "Opens the secure Razorpay payment window" } : {})}
            loading={isSubmitting || loadingQuote}
          />
          )}
          {!paymentBlocked && paymentRequired && paymentConfig?.mode === "test" && isAuthenticated && !sessionError ? (
            <Text style={styles.sandboxCaption} accessibilityRole="text">
              <Ionicons name="flask-outline" size={12} color="#92400E" /> Test payment (Razorpay sandbox). No real money is charged.
            </Text>
          ) : null}
        </View>
      }
    >
      <ScrollView contentContainerStyle={styles.scroll}>
        {/* Schedule */}
        <Text style={styles.sectionTitle}>
          {slot.isMonthly
            ? "MONTHLY SERVICE SCHEDULE"
            : slot.isInstant
            ? "⚡ INSTANT DISPATCH"
            : "SCHEDULED TIME"}
        </Text>
        <Card style={styles.card}>
          <View style={styles.row}>
            <Ionicons
              name={
                slot.isMonthly
                  ? "restaurant-outline"
                  : slot.isInstant
                  ? "flash"
                  : "calendar-outline"
              }
              size={20}
              color={slot.isInstant ? "#B45309" : BRAND}
            />
            <View style={{ flex: 1, marginLeft: 10 }}>
              <Text style={styles.cardMainText}>
                {slot.isMonthly
                  ? `Starts ${slot.date} (30-Day Plan)`
                  : slot.isInstant
                  ? "Instant Arrival (Within 30–45 mins)"
                  : slot.date}
              </Text>
              <Text style={styles.cardSubText}>
                {slot.isMonthly
                  ? `Daily shifts: Lunch (${slot.windowStart}) & Dinner (${slot.windowEnd}) · ${
                      slot.frequency === "MON_TO_SAT" ? "Mon to Sat" : "All 7 Days"
                    }`
                  : slot.isInstant
                  ? slot.windowStart && slot.windowEnd
                    ? `Arrives around ${slot.windowStart}–${slot.windowEnd}. The nearest specialist is sent once you pay.`
                    : "The nearest available specialist is sent as soon as your payment is confirmed."
                  : `Arrival window: ${slot.windowStart} – ${slot.windowEnd}`}
              </Text>
            </View>
          </View>
          {!slot.isInstant && !slot.isMonthly && (
            <View style={styles.holdBadgeRow}>
              <Ionicons name="time-outline" size={14} color="#0D5C58" />
              <Text style={styles.holdBadgeText}>Slot reserved for 10 minutes</Text>
            </View>
          )}
        </Card>

        {/* Address */}
        <Text style={styles.sectionTitle}>SERVICE LOCATION</Text>
        <Card style={styles.card}>
          <View style={styles.row}>
            <Ionicons name="location-outline" size={20} color={BRAND} />
            <View style={{ flex: 1, marginLeft: 10 }}>
              <Text style={styles.cardMainText}>
                {effectiveAddress.flatOrHouse || ""}
                {effectiveAddress.societyOrBuilding ? `, ${effectiveAddress.societyOrBuilding}` : ""}
              </Text>
              <Text style={styles.cardSubText}>
                {effectiveAddress.locality || ""}, {effectiveAddress.city || ""}{effectiveAddress.pinCode ? ` - ${effectiveAddress.pinCode}` : ""}
              </Text>
              {effectiveAddress.serviceInstructions ? (
                <Text style={styles.instructionsText}>
                  Note: {effectiveAddress.serviceInstructions}
                </Text>
              ) : null}
            </View>
          </View>
        </Card>

        {/* Items */}
        <Text style={styles.sectionTitle}>SERVICES SELECTED</Text>
        <Card style={styles.card}>
          {quote ? (
            quote.items.map((it, idx) => (
              <View
                key={`${it.serviceId}-${it.taskOptionId}-${idx}`}
                style={[styles.itemRow, idx > 0 && styles.itemBorder]}
              >
                <View style={{ flex: 1 }}>
                  <Text style={styles.itemName}>{it.serviceName}</Text>
                  <Text style={styles.itemOption}>
                    {it.taskOptionName} × {it.qty}
                  </Text>
                  {it.addOns && it.addOns.length > 0 ? (
                    <Text style={styles.itemAddon}>
                      + {it.addOns.map((a) => a.name).join(", ")}
                    </Text>
                  ) : null}
                </View>
                <Text style={styles.itemPrice}>{formatINR(it.subtotalPaise)}</Text>
              </View>
            ))
          ) : loadingQuote ? (
            <ActivityIndicator color={BRAND} style={{ padding: 12 }} />
          ) : (
            items.map((it, idx) => (
              <View
                key={`${it.serviceId}-${it.taskOptionId}-${idx}`}
                style={[styles.itemRow, idx > 0 && styles.itemBorder]}
              >
                <View style={{ flex: 1 }}>
                  <Text style={styles.itemName}>
                    {it.serviceId.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())}
                  </Text>
                  <Text style={styles.itemOption}>Quantity: {it.qty}</Text>
                </View>
              </View>
            ))
          )}
        </Card>

        {/* Multi-Visit Passes */}
        {availablePasses.length > 0 && (
          <>
            <Text style={styles.sectionTitle}>MULTI-VISIT PASSES</Text>
            <Card style={styles.card}>
              <View style={{ gap: 10 }}>
                {availablePasses.map((pass) => {
                  const isSelected = selectedPassId === pass.userPassId;
                  return (
                    <Pressable
                      key={pass.userPassId}
                      style={[styles.passCard, isSelected && styles.passCardSelected]}
                      onPress={() => setSelectedPassId(isSelected ? null : pass.userPassId)}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flex: 1 }}>
                        <View style={[styles.passIconBox, isSelected && styles.passIconBoxSelected]}>
                          <Ionicons
                            name={isSelected ? "checkmark-circle" : "ticket-outline"}
                            size={18}
                            color={isSelected ? "#0D5C58" : BRAND}
                          />
                        </View>
                        <View style={{ flex: 1 }}>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                            <Text style={styles.passTitle}>{pass.packName}</Text>
                            <View style={styles.passBadge}>
                              <Text style={styles.passBadgeText}>{pass.remainingVisits} visits left</Text>
                            </View>
                          </View>
                          <Text style={styles.passSubtitle}>
                            {isSelected
                              ? quote && quote.totalPaise > 0
                                ? `1 visit will be deducted (covers matching items · ${formatINR(quote.totalPaise)} to pay)`
                                : "1 visit will be deducted at checkout (₹0 to pay)"
                              : pass.serviceId === "all"
                                ? "Tap to cover this booking using your pre-purchased visit"
                                : `Tap to cover matching ${pass.serviceId.replace(/-/g, " ")} items with this pass`}
                          </Text>
                        </View>
                      </View>
                      <View style={[styles.passRadio, isSelected && styles.passRadioSelected]}>
                        {isSelected && <View style={styles.passRadioInner} />}
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            </Card>
          </>
        )}

        {/* Offers & Coupons */}
        <Text style={styles.sectionTitle}>OFFERS & PROMOTIONS</Text>
        <Card style={styles.card}>
          {appliedCoupon && quote && quote.discountPaise > 0 ? (
            <View style={styles.couponAppliedRow}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flex: 1 }}>
                <View style={styles.couponIconBox}>
                  <Ionicons name="pricetag" size={16} color={BRAND} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.couponCodeText}>{appliedCoupon} APPLIED</Text>
                  <Text style={styles.couponSavingsSub}>
                    You save {formatINR(quote.discountPaise)} with this code
                  </Text>
                </View>
              </View>
              <Pressable onPress={handleRemoveCoupon} style={styles.removeCouponBtn}>
                <Ionicons name="close-circle" size={22} color={MUTED} />
              </Pressable>
            </View>
          ) : (
            <View>
              <View style={styles.couponInputRow}>
                <TextInput
                  style={styles.couponInput}
                  placeholder="Enter coupon (e.g. WELCOME50)"
                  placeholderTextColor="#94A3B8"
                  value={couponInput}
                  onChangeText={(t) => {
                    setCouponInput(t);
                    setCouponError(null);
                  }}
                  autoCapitalize="characters"
                />
                <Pressable
                  style={[styles.applyBtn, !couponInput.trim() && styles.applyBtnDisabled]}
                  disabled={!couponInput.trim() || loadingQuote}
                  onPress={() => handleApplyCoupon(couponInput)}
                >
                  <Text style={styles.applyBtnText}>Apply</Text>
                </Pressable>
              </View>
              {couponError ? <Text style={styles.couponErrorText}>{couponError}</Text> : null}
              <View style={styles.suggestedCouponsRow}>
                <Pressable
                  style={styles.couponChip}
                  onPress={() => {
                    setCouponInput("FESTIVE150");
                    handleApplyCoupon("FESTIVE150");
                  }}
                >
                  <Ionicons name="pricetag" size={12} color={BRAND} />
                  <Text style={styles.couponChipText}>FESTIVE150 · ₹150 off</Text>
                </Pressable>
                <Pressable
                  style={styles.couponChip}
                  onPress={() => {
                    setCouponInput("WELCOME50");
                    handleApplyCoupon("WELCOME50");
                  }}
                >
                  <Ionicons name="sparkles" size={12} color={BRAND} />
                  <Text style={styles.couponChipText}>WELCOME50 · 50% off</Text>
                </Pressable>
              </View>
            </View>
          )}
        </Card>

        {/* Session / Sign-In Required Banner */}
        {(!isAuthenticated || sessionError) ? (
          <View style={styles.sessionErrorBanner} accessibilityRole="alert">
            <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
              <Ionicons name="lock-closed" size={20} color="#DC2626" style={{ marginTop: 2 }} />
              <View style={{ flex: 1 }}>
                <Text style={styles.sessionErrorTitle}>
                  {sessionError ? "Session Expired" : "Sign In Required"}
                </Text>
                <Text style={styles.sessionErrorText}>
                  {sessionError || "Please sign in with your phone number to complete and confirm your booking."}
                </Text>
                <View style={styles.sessionErrorActions}>
                  <Pressable
                    style={styles.sessionSignInBtn}
                    onPress={navigateToSignIn}
                    accessibilityRole="button"
                    accessibilityLabel="Sign in to complete order"
                  >
                    <Text style={styles.sessionSignInBtnText}>Sign In with Mobile OTP</Text>
                  </Pressable>
                </View>
              </View>
            </View>
          </View>
        ) : null}

        {/* Price Summary */}
        <Text style={styles.sectionTitle}>PAYMENT SUMMARY</Text>
        <Card style={styles.card}>
          {loadingQuote ? (
            <ActivityIndicator color={BRAND} style={{ padding: 16 }} />
          ) : quoteError ? (
            <View style={{ alignItems: "center", paddingVertical: 12, gap: 10 }}>
              <Text style={styles.errorText}>{quoteError}</Text>
              <Pressable
                onPress={() => setRetryCount((c) => c + 1)}
                style={{
                  backgroundColor: "#FEE2E2",
                  paddingHorizontal: 16,
                  paddingVertical: 8,
                  borderRadius: 8,
                }}
              >
                <Text style={{ color: "#EF4444", fontFamily: "Inter_600SemiBold", fontSize: 13 }}>
                  Retry Calculation
                </Text>
              </Pressable>
            </View>
          ) : quote ? (
            <View style={styles.billBox}>
              <View style={styles.billRow}>
                <Text style={styles.billLabel}>Item Subtotal</Text>
                <Text style={styles.billValue}>{formatINR(quote.subtotalPaise)}</Text>
              </View>

              {quote.appliedPool ? (
                <View style={styles.appliedPoolBox}>
                  <View style={styles.appliedPoolHeader}>
                    <View style={{ flexDirection: "row", alignItems: "center", flex: 1 }}>
                      <Ionicons name="people" size={15} color={BRAND} style={{ marginRight: 6 }} />
                      <Text style={styles.appliedPoolTitle} numberOfLines={1}>
                        {quote.appliedPool.poolTitle}
                      </Text>
                    </View>
                    <View style={styles.appliedPoolBadge}>
                      <Text style={styles.appliedPoolBadgeText}>{quote.appliedPool.tierLabel}</Text>
                    </View>
                  </View>
                  <View style={[styles.billRow, { marginTop: 4 }]}>
                    <Text style={[styles.billLabel, { color: "#065F46", fontWeight: "600" }]}>
                      Society Group Savings
                    </Text>
                    <Text style={[styles.billValue, { color: "#065F46", fontWeight: "700" }]}>
                      - {formatINR(quote.appliedPool.savingsPaise)}
                    </Text>
                  </View>
                  {quote.appliedPool.isPrioritySlot && (
                    <View style={[styles.billRow, { marginTop: 2 }]}>
                      <Text style={[styles.billLabel, { color: "#D97706" }]}>Priority Window Fee</Text>
                      <Text style={[styles.billValue, { color: "#D97706", fontWeight: "700" }]}>
                        + {formatINR(quote.appliedPool.prioritySlotFeePaise)}
                      </Text>
                    </View>
                  )}
                </View>
              ) : quote.discountPaise > 0 ? (
                <View style={styles.billRow}>
                  <Text style={[styles.billLabel, { color: "#065f46", fontWeight: "600" }]}>
                    Promo Savings {appliedCoupon ? `(${appliedCoupon})` : ""}
                  </Text>
                  <Text style={[styles.billValue, { color: "#065f46", fontWeight: "700" }]}>
                    - {formatINR(quote.discountPaise)}
                  </Text>
                </View>
              ) : null}

              {(quote as any).appliedUserPass && (
                <View style={styles.billRow}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <Ionicons name="ticket" size={14} color="#065f46" />
                    <Text style={[styles.billLabel, { color: "#065f46", fontWeight: "600" }]}>
                      Pre-Purchased Pass ({(quote as any).appliedUserPass.packName || "Visit Pass"})
                    </Text>
                  </View>
                  <Text style={[styles.billValue, { color: "#065f46", fontWeight: "700" }]}>
                    - {formatINR((quote as any).appliedUserPass.savingsPaise ?? (quote as any).passDiscountPaise ?? 0)}
                  </Text>
                </View>
              )}

              <View style={styles.billRow}>
                <Text style={styles.billLabel}>Service & Safety Fee</Text>
                <Text style={styles.billValue}>{formatINR(quote.serviceFeePaise)}</Text>
              </View>

              <View style={[styles.billRow, styles.totalRow]}>
                <Text style={styles.totalLabel}>Total Payable</Text>
                <Text style={styles.totalValue}>{formatINR(quote.totalPaise)}</Text>
              </View>
            </View>
          ) : null}
        </Card>

        <View style={styles.guaranteeBox}>
          <Ionicons name="shield-checkmark" size={18} color={BRAND} />
          <Text style={styles.guaranteeText}>
            ZoAssist Quality Guarantee · Task-based fixed pricing with verified background-checked specialists.
          </Text>
        </View>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  scroll: { padding: 16, paddingBottom: 32 },
  sectionTitle: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: MUTED,
    letterSpacing: 1.2,
    marginBottom: 8,
    marginTop: 14,
  },
  card: { padding: 14, marginBottom: 4 },
  row: { flexDirection: "row", alignItems: "flex-start" },
  cardMainText: { fontSize: 14, fontFamily: "Inter_600SemiBold", color: INK },
  cardSubText: { marginTop: 3, fontSize: 12, fontFamily: "Inter_400Regular", color: MUTED },
  instructionsText: { marginTop: 5, fontSize: 12, fontFamily: "Inter_400Regular", color: "#8a9e97" },
  itemRow: { flexDirection: "row", justifyContent: "space-between", paddingVertical: 10 },
  itemBorder: { borderTopWidth: 1, borderTopColor: LINE },
  itemName: { fontSize: 14, fontFamily: "Inter_600SemiBold", color: INK },
  itemOption: { marginTop: 2, fontSize: 12, fontFamily: "Inter_400Regular", color: MUTED },
  itemAddon: { marginTop: 2, fontSize: 11, fontFamily: "Inter_400Regular", color: BRAND },
  itemPrice: { fontSize: 14, fontFamily: "Inter_700Bold", color: INK },
  billBox: { gap: 10 },
  billRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  billLabel: { fontSize: 13, fontFamily: "Inter_400Regular", color: MUTED },
  billValue: { fontSize: 13, fontFamily: "Inter_600SemiBold", color: INK },
  totalRow: { borderTopWidth: 1, borderTopColor: LINE, paddingTop: 12, marginTop: 4 },
  totalLabel: { fontSize: 15, fontFamily: "Inter_700Bold", color: INK },
  totalValue: { fontSize: 18, fontFamily: "Inter_700Bold", color: BRAND },
  errorText: { fontSize: 13, fontFamily: "Inter_500Medium", color: "#b91c1c", textAlign: "center" },
  guaranteeBox: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#e8f5ef",
    borderRadius: 12,
    padding: 14,
    gap: 10,
    marginTop: 18,
  },
  guaranteeText: { flex: 1, fontSize: 12, fontFamily: "Inter_500Medium", color: "#065f46", lineHeight: 18 },
  couponAppliedRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 4,
  },
  couponIconBox: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: "#E6F4F1",
    alignItems: "center",
    justifyContent: "center",
  },
  couponCodeText: {
    fontSize: 13,
    fontFamily: "Inter_700Bold",
    color: BRAND,
    letterSpacing: 0.5,
  },
  couponSavingsSub: {
    fontSize: 11,
    fontFamily: "Inter_500Medium",
    color: "#065f46",
    marginTop: 2,
  },
  removeCouponBtn: {
    padding: 6,
  },
  couponInputRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  couponInput: {
    flex: 1,
    height: 40,
    backgroundColor: "#F8FAFC",
    borderRadius: 8,
    borderWidth: 1,
    borderColor: LINE,
    paddingHorizontal: 12,
    fontSize: 13,
    fontFamily: "Inter_600SemiBold",
    color: INK,
  },
  applyBtn: {
    backgroundColor: BRAND,
    paddingHorizontal: 16,
    height: 40,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  applyBtnDisabled: {
    opacity: 0.5,
  },
  applyBtnText: {
    color: "#FFFFFF",
    fontSize: 13,
    fontFamily: "Inter_700Bold",
  },
  couponErrorText: {
    fontSize: 11,
    fontFamily: "Inter_500Medium",
    color: "#b91c1c",
    marginTop: 6,
    marginLeft: 4,
  },
  suggestedCouponsRow: {
    flexDirection: "row",
    gap: 8,
    marginTop: 10,
  },
  couponChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    backgroundColor: "#E6F4F1",
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 100,
    borderWidth: 1,
    borderColor: "#A7D7CD",
  },
  couponChipText: {
    fontSize: 11,
    fontFamily: "Inter_600SemiBold",
    color: BRAND,
  },
  appliedPoolBox: {
    backgroundColor: "#F0FDF4",
    borderRadius: 10,
    padding: 10,
    borderWidth: 1,
    borderColor: "#86EFAC",
    marginBottom: 8,
  },
  appliedPoolHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 4,
  },
  appliedPoolTitle: {
    fontSize: 12,
    fontWeight: "700",
    color: "#065F46",
    fontFamily: "Inter_700Bold",
  },
  appliedPoolBadge: {
    backgroundColor: "#DCFCE7",
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  appliedPoolBadgeText: {
    fontSize: 10,
    fontWeight: "800",
    color: "#166534",
  },
  passCard: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#E2E8F0",
    backgroundColor: "#F8FAFC",
  },
  passCardSelected: {
    borderColor: "#0D5C58",
    backgroundColor: "rgba(13, 92, 88, 0.06)",
  },
  passIconBox: {
    width: 34,
    height: 34,
    borderRadius: 8,
    backgroundColor: "#E0F2FE",
    alignItems: "center",
    justifyContent: "center",
  },
  passIconBoxSelected: {
    backgroundColor: "#CCFBF1",
  },
  passTitle: {
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
    color: INK,
  },
  passBadge: {
    backgroundColor: "#0D5C58",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  passBadgeText: {
    color: "#FFFFFF",
    fontSize: 10,
    fontFamily: "Inter_700Bold",
  },
  passSubtitle: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    marginTop: 2,
  },
  passRadio: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: "#CBD5E1",
    alignItems: "center",
    justifyContent: "center",
  },
  passRadioSelected: {
    borderColor: "#0D5C58",
  },
  passRadioInner: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: "#0D5C58",
  },
  sandboxCaption: {
    marginTop: 8,
    textAlign: "center",
    fontSize: 12,
    lineHeight: 16,
    color: "#92400E",
    fontFamily: "Inter_500Medium",
  },
  testModeBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#FEF3C7",
    borderRadius: 8,
    padding: 12,
    marginHorizontal: 16,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: "#F59E0B",
  },
  testModeBannerText: {
    fontSize: 12,
    fontFamily: "Inter_500Medium",
    color: "#92400E",
    flex: 1,
  },
  sessionErrorBanner: {
    backgroundColor: "#FEF2F2",
    borderColor: "#FCA5A5",
    borderWidth: 1,
    borderRadius: 12,
    padding: 14,
    marginVertical: 10,
  },
  sessionErrorTitle: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    color: "#991B1B",
  },
  sessionErrorText: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    color: "#B91C1C",
    marginTop: 4,
    lineHeight: 18,
  },
  sessionErrorActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 12,
    flexWrap: "wrap",
  },
  sessionSignInBtn: {
    backgroundColor: "#DC2626",
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
  },
  sessionSignInBtnText: {
    color: "#FFFFFF",
    fontFamily: "Inter_600SemiBold",
    fontSize: 12,
  },
  holdBadgeRow: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#E6F4F1",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    gap: 4,
    marginTop: 10,
    alignSelf: "flex-start",
  },
  holdBadgeText: {
    fontSize: 11,
    fontFamily: "Inter_600SemiBold",
    color: "#0D5C58",
  },
});
