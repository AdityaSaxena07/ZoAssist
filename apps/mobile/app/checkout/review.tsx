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
import { authApi, bookingApi, getEffectiveAuthToken, paymentApi, quoteApi, serviceAreaApi, subscriptionsApi } from "@/lib/api";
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

function loadRazorpayWebScript(): Promise<boolean> {
  return new Promise((resolve) => {
    const g = globalThis as any;
    if (typeof g.window === "undefined" || typeof g.document === "undefined") return resolve(false);
    if (g.window.Razorpay) return resolve(true);
    const doc = g.document;
    const existing = doc.querySelector('script[src="https://checkout.razorpay.com/v1/checkout.js"]');
    if (existing) {
      existing.addEventListener("load", () => resolve(true));
      existing.addEventListener("error", () => resolve(false));
      return;
    }
    const script = doc.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    doc.body.appendChild(script);
  });
}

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
  const [createdBookingId, setCreatedBookingId] = useState<string | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);

  const effectiveAuthToken = firebaseToken || getEffectiveAuthToken();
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
    setCreatedBookingId(null);
    setAppliedCoupon(trimmed);
  }

  function handleRemoveCoupon() {
    lastQuoteRequestKeyRef.current = "";
    setAppliedCoupon(null);
    setCouponError(null);
    setCreatedBookingId(null);
    setCouponInput("");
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
    // 0. Double-tap guard
    if (isSubmitting) return;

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
      setRetryCount((c) => c + 1);
      Alert.alert("Quote Refreshing", "Pricing quote expired. Refreshing prices now...");
      return;
    }

    setIsSubmitting(true);
    try {
      let bookingId = createdBookingId;

      if (!bookingId) {
        // 1. Create booking on backend (deduplicated on retries)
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
          ...(appliedCoupon || (quote as any).appliedCoupon?.code ? { couponCode: appliedCoupon || (quote as any).appliedCoupon?.code } : {}),
          ...(selectedPassId ? { appliedUserPassId: selectedPassId } : {}),
          specialInstructions: specialInstructions ?? "",
          ...(poolCommitmentId ? { poolCommitmentId } : {}),
          ...(quote.appliedPool ? { appliedPool: quote.appliedPool } : {}),
        };

        const bookingRes = await bookingApi.create(bookingPayload, token);
        bookingId = bookingRes.data.id;
        setCreatedBookingId(bookingId);

        // If fully covered by pre-purchased pass or confirmed, navigate straight to confirmation
        if (bookingRes.data.status === "CONFIRMED" || quote.totalPaise === 0) {
          navigateToConfirmation(bookingId);
          return;
        }
      }

      // 2. Initialize payment
      try {
        const orderRes = await paymentApi.createOrder(bookingId, token);
        if (orderRes.data.testMode) {
          navigateToConfirmation(bookingId);
          return;
        }

        // Web Razorpay checkout
        if (Platform.OS === "web") {
          const loaded = await loadRazorpayWebScript();
          const Razorpay = (globalThis as any).window?.Razorpay;
          if (loaded && Razorpay) {
            const rzp = new Razorpay({
              key: orderRes.data.keyId,
              amount: orderRes.data.amountPaise,
              currency: orderRes.data.currency || "INR",
              name: "ZoAssist",
              description: `ZoAssist Booking #${bookingId}`,
              order_id: orderRes.data.orderId,
              theme: { color: BRAND },
              handler: async function (response: any) {
                try {
                  await paymentApi.verify(
                    {
                      bookingId,
                      razorpayOrderId: response.razorpay_order_id,
                      razorpayPaymentId: response.razorpay_payment_id,
                      razorpaySignature: response.razorpay_signature,
                    },
                    token,
                  );
                  navigateToConfirmation(bookingId);
                } catch (verifyErr) {
                  console.log("Payment verification error:", verifyErr);
                  setIsSubmitting(false);
                  Alert.alert(
                    "Payment Verification Issue",
                    "Payment was processed by Razorpay but server verification is pending. Please check My Bookings to track confirmation.",
                  );
                }
              },
              modal: {
                ondismiss: function () {
                  setIsSubmitting(false);
                  Alert.alert(
                    "Payment Incomplete",
                    "Payment was not finished. You can complete payment at any time in My Bookings.",
                    [
                      {
                        text: "View My Bookings",
                        onPress: () => {
                          isNavigatingAwayRef.current = true;
                          clearCart();
                          resetCheckout();
                          router.replace("/(tabs)/bookings");
                        },
                      },
                      { text: "Stay Here", style: "cancel" },
                    ],
                  );
                },
              },
            });
            rzp.open();
            return;
          }
        }

        // Native Razorpay handling
        let paymentVerified = false;
        try {
          const RazorpayCheckout = require("react-native-razorpay").default;
          if (RazorpayCheckout && typeof RazorpayCheckout.open === "function") {
            const options = {
              description: `ZoAssist Booking #${bookingId}`,
              currency: orderRes.data.currency || "INR",
              key: orderRes.data.keyId,
              amount: orderRes.data.amountPaise,
              name: "ZoAssist",
              order_id: orderRes.data.orderId,
              theme: { color: BRAND },
            };
            const rzpData = await RazorpayCheckout.open(options);
            if (rzpData?.razorpay_payment_id) {
              try {
                await paymentApi.verify(
                  {
                    bookingId,
                    razorpayOrderId: rzpData.razorpay_order_id || orderRes.data.orderId,
                    razorpayPaymentId: rzpData.razorpay_payment_id,
                    razorpaySignature: rzpData.razorpay_signature,
                  },
                  token,
                );
                paymentVerified = true;
              } catch (verifyErr) {
                console.log("Payment verification error:", verifyErr);
              }
            }
          }
        } catch (rzpErr: any) {
          console.log("Native Razorpay checkout cancelled or failed:", rzpErr);
          setIsSubmitting(false);
          const isCancelled = rzpErr?.code === 0 || rzpErr?.description?.toLowerCase?.().includes("cancel");
          Alert.alert(
            isCancelled ? "Payment Cancelled" : "Payment Incomplete",
            isCancelled
              ? "Payment was cancelled. Your booking was not confirmed. You can complete payment at any time in My Bookings."
              : "Payment could not be completed. Your booking is saved in My Bookings.",
            [
              {
                text: "View My Bookings",
                onPress: () => {
                  isNavigatingAwayRef.current = true;
                  clearCart();
                  resetCheckout();
                  router.replace("/(tabs)/bookings");
                },
              },
              {
                text: "Retry Payment",
                onPress: () => {
                  void handleConfirmAndPay();
                },
              },
              { text: "Stay Here", style: "cancel" },
            ],
          );
          return;
        }

        if (paymentVerified) {
          navigateToConfirmation(bookingId);
        } else {
          setIsSubmitting(false);
          Alert.alert(
            "Payment Incomplete",
            "Payment was not completed. Your booking has been saved as Payment Pending in My Bookings.",
            [
              {
                text: "View My Bookings",
                onPress: () => {
                  isNavigatingAwayRef.current = true;
                  clearCart();
                  resetCheckout();
                  router.replace("/(tabs)/bookings");
                },
              },
              { text: "Stay Here", style: "cancel" },
            ],
          );
        }
      } catch (payErr: any) {
        setIsSubmitting(false);
        const isAuthError =
          payErr?.status === 401 ||
          payErr?.code === "SESSION_REVOKED" ||
          payErr?.code === "SESSION_REQUIRED" ||
          payErr?.code === "AUTH_TOKEN_INVALID";

        if (isAuthError) {
          useAuthStore.getState().clearUser();
          setSessionError("Your session has expired. Please sign in to complete payment for your booking.");
          setIsSubmitting(false);
          navigateToSignIn();
          return;
        }

        const payErrMsg = errorMessage(payErr, "Could not initialize payment.");
        setQuoteError(payErrMsg);
        Alert.alert(
          "Payment Pending",
          `${payErrMsg}\n\nYour booking #${bookingId} was created. You can retry payment now or complete it in My Bookings.`,
          [
            {
              text: "Retry Payment",
              onPress: () => {
                void handleConfirmAndPay();
              },
            },
            {
              text: "View Booking",
              onPress: () => {
                isNavigatingAwayRef.current = true;
                clearCart();
                resetCheckout();
                router.replace(`/booking/${bookingId}`);
              },
            },
            {
              text: "My Bookings",
              onPress: () => {
                isNavigatingAwayRef.current = true;
                clearCart();
                resetCheckout();
                router.replace("/(tabs)/bookings");
              },
            },
          ],
        );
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
        Alert.alert(
          "Booking Failed",
          errorMessage(err, "We couldn't confirm your booking. Please try again."),
        );
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Screen
      title="Review Order"
      footer={
        <PrimaryButton
          label={
            sessionError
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
          disabled={loadingQuote || isSubmitting || (!quote && !quoteError && !sessionError && isAuthenticated)}
          loading={isSubmitting || loadingQuote}
        />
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
                  ? `Estimated arrival: ${slot.windowStart} – ${slot.windowEnd}. Nearest specialist dispatched immediately.`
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
                              ? "1 visit will be deducted at checkout (₹0 to pay)"
                              : "Tap to cover this booking using your pre-purchased visit"}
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

        {/* Test Mode Disclosure Banner */}
        {quote && (quote as any).testMode && (
          <View style={styles.testModeBanner} accessibilityRole="alert">
            <Ionicons name="flask-outline" size={16} color="#92400E" />
            <Text style={styles.testModeBannerText}>
              TEST MODE — Development preview. Total: {formatINR(quote.totalPaise)}. No live card charges will occur.
            </Text>
          </View>
        )}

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
                    - {formatINR((quote as any).appliedUserPass.savingsPaise)}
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
