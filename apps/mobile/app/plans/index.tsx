import React, { useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { formatINR, type ServicePlan } from "@zoassist/shared";
import { subscriptionsApi } from "@/lib/api";
import { isGatewayUnavailableError, loadRazorpayWebCheckout, payForBooking } from "@/lib/checkout-payment";
import { BRAND, INK, LINE, MUTED, Card, errorMessage } from "@/ui";
import { useAuthStore, useLocationStore } from "@/store";
import { ActiveSubscriptionCard, manageableSubscriptions } from "@/ui/ActiveSubscriptionCard";

interface Specialist {
  partnerUid: string;
  name: string;
  phone: string;
  gender: "FEMALE" | "MALE" | "OTHER";
  rating: number | null;
  reviewCount: number;
  experienceYears: number;
  completedBookings: number;
  hourlyRatePaise: number;
  monthlyRatePaise: number;
  bio: string;
  skills: string[];
  distanceKm?: number;
  isReachable?: boolean;
}

export default function PlansScreen() {
  const router = useRouter();
  const { uid, firebaseToken } = useAuthStore();
  const { selectedAddress, activeServiceArea } = useLocationStore();

  const [selectedFrequency, setSelectedFrequency] = useState<"ALL" | "DAILY" | "MONTHLY" | "PACKS">("ALL");

  // Selection Modal state
  const [activePlan, setActivePlan] = useState<ServicePlan | null>(null);
  const [selectedPartnerUid, setSelectedPartnerUid] = useState<string | null>(null);
  const [selectedSlot, setSelectedSlot] = useState<string>("08:00 AM - 09:00 AM");
  const [candidateGender, setCandidateGender] = useState<"ALL" | "FEMALE" | "MALE">("ALL");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const packPayingRef = useRef(false);

  // Fetch plans
  const { data: plansData, isLoading: plansLoading, error: plansError, refetch: refetchPlans } = useQuery({
    queryKey: ["service-plans", selectedFrequency],
    queryFn: () =>
      subscriptionsApi.getPlans(
        undefined,
        selectedFrequency === "ALL" || selectedFrequency === "PACKS" ? undefined : selectedFrequency,
      ),
  });

  // Fetch pre-purchased visit packs catalogue
  const { data: packsData, isLoading: packsLoading, refetch: refetchPacks } = useQuery({
    queryKey: ["subscription-packs"],
    queryFn: () => subscriptionsApi.getPacks(),
  });

  // Fetch user's active pre-purchased passes
  const { data: passesData, refetch: refetchPasses } = useQuery({
    queryKey: ["customer-passes", uid],
    queryFn: () => (firebaseToken ? subscriptionsApi.getMyPasses(firebaseToken) : Promise.resolve({ data: [] })),
    enabled: Boolean(firebaseToken),
  });

  // Fetch the customer's recurring subscriptions (server is the source of truth for status).
  const { data: mySubsData, refetch: refetchMySubscriptions } = useQuery({
    queryKey: ["my-subscriptions", uid],
    queryFn: () => subscriptionsApi.getMySubscriptions(firebaseToken!),
    enabled: Boolean(firebaseToken),
  });
  const manageableSubs = manageableSubscriptions(mySubsData?.data);

  const packs = packsData?.data ?? [];
  const myPasses = (passesData?.data ?? []).filter((p: any) => p.status === "ACTIVE" && p.remainingVisits > 0);

  // Fetch verified specialists filtered by location and candidate gender preference
  const { data: partnersData, isLoading: partnersLoading } = useQuery({
    queryKey: [
      "subscription-specialists",
      activeServiceArea?.id,
      candidateGender,
      selectedAddress?.locality,
      selectedAddress?.latitude,
      selectedAddress?.longitude,
    ],
    queryFn: () =>
      subscriptionsApi.getPartners({
        serviceAreaId: activeServiceArea?.id,
        gender: candidateGender === "ALL" ? undefined : candidateGender,
        lat: selectedAddress?.latitude,
        lng: selectedAddress?.longitude,
        locality: selectedAddress?.locality || selectedAddress?.societyOrBuilding,
      }),
    staleTime: 60000,
  });

  const plans = plansData?.data ?? [];
  const rawSpecialists = (partnersData?.data ?? []) as Specialist[];

  // Client-side filter guarantee for responsive instant filtering
  const specialists = useMemo(() => {
    if (candidateGender === "ALL") return rawSpecialists;
    return rawSpecialists.filter((s) => s.gender === candidateGender);
  }, [rawSpecialists, candidateGender]);

  const [cookPersons, setCookPersons] = useState<number>(2);

  const isMonthlyPlan = activePlan?.billingFrequency === "MONTHLY";
  const isTrialPlan =
    activePlan?.billingFrequency === "DAILY" ||
    (activePlan?.name || "").toLowerCase().includes("trial");
  const isCookPlan =
    activePlan?.serviceId === "home-cook-service" ||
    (activePlan?.name || "").toLowerCase().includes("cook");

  const selectedSpecialist = useMemo(() => {
    return rawSpecialists.find((s) => s.partnerUid === selectedPartnerUid) ?? null;
  }, [rawSpecialists, selectedPartnerUid]);

  // Dynamic pricing: For monthly plans, total amount depends on chosen service partner's monthly rate,
  // and for cooking plans, dynamic per-person rates for 2-time daily meals (1100-1800 per person)
  const currentPricePaise = useMemo(() => {
    if (!activePlan) return 0;
    if (isCookPlan) {
      const baseForTwo = selectedSpecialist?.monthlyRatePaise || activePlan.pricePaise || 260000;
      const perPersonRate = Math.round(baseForTwo / 2);
      return perPersonRate * cookPersons;
    }
    if (isMonthlyPlan && selectedSpecialist?.monthlyRatePaise) {
      return selectedSpecialist.monthlyRatePaise;
    }
    return activePlan.pricePaise;
  }, [activePlan, isMonthlyPlan, isCookPlan, selectedSpecialist, cookPersons]);

  const handleOpenSubscribe = (plan: ServicePlan) => {
    if (!uid || !firebaseToken) {
      router.push("/(auth)/sign-in");
      return;
    }
    setActivePlan(plan);
    if (plan.preferredTimeSlots && plan.preferredTimeSlots.length > 0) {
      setSelectedSlot(plan.preferredTimeSlots[0]!);
    }
    // In 7-day trial, customer can auto-assign or choose any partner.
    // In monthly plan, customer MUST choose a dedicated partner first.
    setSelectedPartnerUid(null);
  };

  const handlePurchasePack = async (pack: any) => {
    if (!uid || !firebaseToken) {
      router.push("/(auth)/sign-in");
      return;
    }
    Alert.alert(
      "Activate Visit Pass",
      `Purchase ${pack.name} (${pack.totalVisits} visits) for ${formatINR(pack.pricePaise)}?`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Confirm & Activate",
          onPress: async () => {
            if (packPayingRef.current) return; // synchronous double-tap lock
            packPayingRef.current = true;
            setIsSubmitting(true);
            try {
              // Same verified flow as booking checkout: server-priced order → gateway → server verify.
              let order;
              try {
                order = (await subscriptionsApi.createPackOrder(pack.packId, firebaseToken)).data;
              } catch (err) {
                Alert.alert(
                  isGatewayUnavailableError(err) ? "Online payment isn't available" : "Payment didn't start",
                  isGatewayUnavailableError(err)
                    ? "We can't take payments on this server right now. You haven't been charged."
                    : errorMessage(err, "We couldn't start the payment. You haven't been charged."),
                );
                return;
              }
              let activated: any = null;
              const outcome = await payForBooking(
                { ...order, bookingId: order.packOrderId },
                {
                  platform: Platform.OS,
                  loadWebCheckout: loadRazorpayWebCheckout,
                  loadNativeCheckout: () => {
                    try {
                      return require("react-native-razorpay");
                    } catch {
                      return null;
                    }
                  },
                  verify: async (body) => {
                    activated = await subscriptionsApi.purchasePack(pack.packId, firebaseToken, {
                      razorpayOrderId: body.razorpayOrderId,
                      razorpayPaymentId: body.razorpayPaymentId,
                      razorpaySignature: body.razorpaySignature,
                    });
                    return activated;
                  },
                  isPaid: (r) => r?.data?.status === "ACTIVE",
                  brandColor: BRAND,
                },
              );
              await refetchPasses();
              if (outcome.kind === "paid") {
                Alert.alert(
                  "Pass activated",
                  activated?.message || `Your ${pack.name} is active with ${pack.totalVisits} visits.`,
                  [
                    { text: "Book a service", onPress: () => router.push("/(tabs)/services") },
                    { text: "Done" },
                  ],
                );
              } else if (outcome.kind === "cancelled") {
                Alert.alert("Payment not completed", `${outcome.lastFailure ? `${outcome.lastFailure} ` : ""}You haven't been charged.`);
              } else {
                Alert.alert(outcome.kind === "verification_pending" ? "Confirming your payment" : "Payment failed", outcome.message);
              }
            } finally {
              packPayingRef.current = false;
              setIsSubmitting(false);
            }
          },
        },
      ]
    );
  };

  const handleConfirmSubscription = async () => {
    if (!activePlan || !firebaseToken) return;

    if (isMonthlyPlan && !selectedPartnerUid) {
      Alert.alert(
        "Service Partner Required",
        "For monthly subscription care, please select your dedicated service partner from the available list below.",
      );
      return;
    }

    if (!selectedAddress) {
      Alert.alert(
        "Service Address Required",
        "Please select your service address before subscribing to a plan.",
        [
          { text: "Cancel", style: "cancel" },
          { text: "Select Address", onPress: () => router.push("/location") },
        ],
      );
      return;
    }

    if (selectedSpecialist && selectedSpecialist.isReachable === false) {
      Alert.alert(
        "Location Reachability Notice",
        `${selectedSpecialist.name} is not reachable at your location (${selectedAddress.locality}). Please choose a reachable specialist.`,
      );
      return;
    }

    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const startDateStr = tomorrow.toISOString().split("T")[0]!;

    const addressToUse = {
      flatOrHouse: selectedAddress.flatOrHouse,
      societyOrBuilding: selectedAddress.societyOrBuilding,
      streetAddress: selectedAddress.streetAddress || "",
      locality: selectedAddress.locality,
      city: selectedAddress.city,
      state: selectedAddress.state,
      pinCode: selectedAddress.pinCode,
      landmark: selectedAddress.landmark || "",
      gateInstructions: selectedAddress.gateInstructions || "",
    };

    setIsSubmitting(true);
    try {
      const created = await subscriptionsApi.create(
        {
          planId: (activePlan as any)._id || activePlan.id,
          startDate: startDateStr,
          preferredSlot: selectedSlot,
          serviceAreaId: activeServiceArea?.id || "greater-noida-central",
          ...(selectedPartnerUid ? { preferredPartnerUid: selectedPartnerUid } : {}),
          preferredGender: candidateGender === "ALL" ? "ANY" : candidateGender,
          ...(isCookPlan ? { cookPersons } : {}),
          address: addressToUse,
        },
        firebaseToken,
      );

      const chosenSpecialist = selectedSpecialist;
      setActivePlan(null);
      void refetchMySubscriptions();

      const isActive = (created as any)?.data?.subscription?.status === "ACTIVE";
      const specialistGenderLabel =
        chosenSpecialist?.gender === "FEMALE" ? "Female" : chosenSpecialist?.gender === "MALE" ? "Male" : "Specialist";
      const specialistRatingLabel =
        chosenSpecialist?.rating != null ? `, ${chosenSpecialist.rating.toFixed(1)} ★` : "";

      Alert.alert(
        isActive ? "Subscription confirmed" : "Subscription requested",
        isActive
          ? `Your subscription to "${activePlan.name}" is active.`
          : `We've saved your request for "${activePlan.name}". It starts once payment is confirmed; our team will contact you to complete it.\n\n${
          chosenSpecialist
            ? `Dedicated Specialist: ${chosenSpecialist.name} (${specialistGenderLabel}${specialistRatingLabel})\nDirect support will contact you for slot schedule.`
            : "A verified specialist closest to your area is being assigned for your trial visits."
        }`,
        [{ text: "View Bookings", onPress: () => router.push("/(tabs)/bookings") }],
      );
    } catch (err: any) {
      const serverMsg =
        err?.response?.data?.error ||
        err?.message ||
        "Your recurring plan enrollment request could not be completed. Please try again.";
      Alert.alert("Enrollment Notice", serverMsg);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <SafeAreaView style={styles.container} edges={["top"]}>
      {/* Navigation Header */}
      <View style={styles.header}>
        <TouchableOpacity style={styles.backBtn} onPress={() => router.back()}>
          <Ionicons name="arrow-back" size={22} color={INK} />
        </TouchableOpacity>
        <View style={{ flex: 1, marginLeft: 8 }}>
          <Text style={styles.headerTitle}>Plans & Subscriptions</Text>
          <Text style={styles.headerSub}>Choose your plan and dedicated household specialist</Text>
        </View>
      </View>

      {/* Filter Tabs (horizontally scrollable to avoid document-level overflow on 375-390px viewports) */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={{ flexGrow: 0, backgroundColor: "#FFFFFF", borderBottomWidth: 1, borderBottomColor: LINE }}
        contentContainerStyle={styles.filterRow}
      >
        {(["ALL", "DAILY", "MONTHLY", "PACKS"] as const).map((freq) => (
          <TouchableOpacity
            key={freq}
            style={[styles.filterChip, selectedFrequency === freq && styles.filterChipActive]}
            onPress={() => setSelectedFrequency(freq)}
          >
            <Text
              style={[
                styles.filterChipText,
                selectedFrequency === freq && styles.filterChipTextActive,
              ]}
            >
              {freq === "ALL" ? "All Plans" : freq === "DAILY" ? "Daily Passes" : freq === "MONTHLY" ? "Monthly Care" : "Visit Packs"}
            </Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        {/* Active / Paused Subscription management */}
        {firebaseToken &&
          manageableSubs.map((sub) => (
            <ActiveSubscriptionCard
              key={sub._id}
              subscription={sub}
              token={firebaseToken}
              onChanged={() => refetchMySubscriptions()}
            />
          ))}

        {/* Active Pre-Purchased Passes Banner */}
        {myPasses.length > 0 && selectedFrequency !== "PACKS" && (
          <TouchableOpacity
            style={[styles.planCard, { borderColor: "#0D5C58", backgroundColor: "#F0FDF4", marginBottom: 16 }]}
            onPress={() => setSelectedFrequency("PACKS")}
            activeOpacity={0.8}
          >
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flex: 1 }}>
                <Ionicons name="ticket" size={24} color="#0D5C58" />
                <View style={{ flex: 1 }}>
                  <Text style={{ fontFamily: "Inter_700Bold", color: "#0D5C58", fontSize: 14 }}>
                    {myPasses.reduce((acc: number, p: any) => acc + (p.remainingVisits || 0), 0)} Pre-Purchased Visits Available
                  </Text>
                  <Text style={{ fontFamily: "Inter_400Regular", color: "#065F46", fontSize: 12, marginTop: 2 }}>
                    Tap to view your active passes and bundle balance
                  </Text>
                </View>
              </View>
              <Ionicons name="chevron-forward" size={18} color="#0D5C58" />
            </View>
          </TouchableOpacity>
        )}

        {selectedFrequency === "PACKS" ? (
          <View style={{ gap: 16 }}>
            {myPasses.length > 0 && (
              <View>
                <Text style={[styles.sectionHeading, { marginBottom: 10 }]}>MY ACTIVE PASSES</Text>
                {myPasses.map((pass: any) => (
                  <Card key={pass.userPassId} style={[styles.planCard, { borderColor: "#0D5C58", backgroundColor: "#F0FDF4", marginBottom: 12 }]}>
                    <View style={styles.planHeader}>
                      <View style={{ flex: 1 }}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                          <Ionicons name="ticket" size={16} color="#0D5C58" />
                          <Text style={[styles.planName, { color: "#0D5C58" }]}>{pass.packName}</Text>
                        </View>
                        <Text style={styles.planDesc}>
                          Pass #{pass.userPassId} • Valid until {new Date(pass.validUntil).toLocaleDateString()}
                        </Text>
                      </View>
                      <View style={[styles.savingsPill, { backgroundColor: "#0D5C58" }]}>
                        <Text style={[styles.savingsText, { color: "#FFF" }]}>{pass.remainingVisits} VISITS LEFT</Text>
                      </View>
                    </View>
                    <TouchableOpacity
                      style={[styles.subscribeBtn, { backgroundColor: "#0D5C58", marginTop: 12 }]}
                      onPress={() => router.push("/(tabs)/services")}
                    >
                      <Text style={styles.subscribeBtnText}>Book Service with Pass</Text>
                    </TouchableOpacity>
                  </Card>
                ))}
              </View>
            )}

            <View>
              <Text style={[styles.sectionHeading, { marginBottom: 10 }]}>AVAILABLE VISIT BUNDLES</Text>
              {packsLoading ? (
                <View style={styles.loadingBox}>
                  <ActivityIndicator size="large" color={BRAND} />
                  <Text style={styles.loadingText}>Fetching visit bundles...</Text>
                </View>
              ) : packs.length === 0 ? (
                <View style={styles.emptyBox}>
                  <Ionicons name="ticket-outline" size={48} color={MUTED} />
                  <Text style={styles.emptyTitle}>No Visit Packs Available</Text>
                </View>
              ) : (
                packs.map((pack: any) => (
                  <Card key={pack.packId} style={[styles.planCard, { marginBottom: 14 }]}>
                    <View style={styles.planHeader}>
                      <View style={{ flex: 1, paddingRight: 8 }}>
                        <Text style={styles.planName}>{pack.name}</Text>
                        <Text style={styles.planDesc}>{pack.description}</Text>
                      </View>
                      {pack.discountPercent ? (
                        <View style={styles.savingsPill}>
                          <Text style={styles.savingsText}>SAVE {pack.discountPercent}%</Text>
                        </View>
                      ) : null}
                    </View>

                    <View style={styles.priceRow}>
                      <View>
                        <Text style={styles.priceVal}>{formatINR(pack.pricePaise)}</Text>
                        <Text style={styles.priceSub}>
                          {pack.totalVisits} visits • Valid {pack.validityDays} days
                        </Text>
                      </View>
                      <View style={styles.cadenceBadge}>
                        <Ionicons name="ticket-outline" size={14} color={BRAND} />
                        <Text style={styles.cadenceText}>{pack.totalVisits} VISITS</Text>
                      </View>
                    </View>

                    {pack.perks && pack.perks.length > 0 && (
                      <View style={styles.tasksSection}>
                        {pack.perks.map((perk: string, idx: number) => (
                          <View key={idx} style={styles.taskItem}>
                            <Ionicons name="checkmark-circle" size={14} color="#0D5C58" />
                            <Text style={styles.taskText}>{perk}</Text>
                          </View>
                        ))}
                      </View>
                    )}

                    <TouchableOpacity
                      style={[styles.subscribeBtn, { backgroundColor: BRAND, marginTop: 12 }]}
                      onPress={() => handlePurchasePack(pack)}
                      disabled={isSubmitting}
                    >
                      <Text style={styles.subscribeBtnText}>Activate Pass · {formatINR(pack.pricePaise)}</Text>
                    </TouchableOpacity>
                  </Card>
                ))
              )}
            </View>
          </View>
        ) : plansLoading ? (
          <View style={styles.loadingBox}>
            <ActivityIndicator size="large" color={BRAND} />
            <Text style={styles.loadingText}>Fetching available service plans...</Text>
          </View>
        ) : plansError ? (
          <View style={styles.errorBox}>
            <Ionicons name="alert-circle-outline" size={40} color="#EF4444" />
            <Text style={styles.errorTitle}>Failed to Load Plans</Text>
            <Text style={styles.errorSub}>Please check your connection and try again.</Text>
            <TouchableOpacity style={styles.retryBtn} onPress={() => void refetchPlans()}>
              <Text style={styles.retryBtnText}>Retry</Text>
            </TouchableOpacity>
          </View>
        ) : plans.length === 0 ? (
          <View style={styles.emptyBox}>
            <Ionicons name="calendar-outline" size={48} color={MUTED} />
            <Text style={styles.emptyTitle}>No Plans Available</Text>
            <Text style={styles.emptySub}>Check back soon for new recurring service packages.</Text>
          </View>
        ) : (
          plans.map((plan) => (
            <Card key={plan.id || (plan as any)._id || plan.name} style={styles.planCard}>
              <View style={styles.planHeader}>
                <View style={{ flex: 1, paddingRight: 8 }}>
                  <Text style={styles.planName}>{plan.name}</Text>
                  <Text style={styles.planDesc}>{plan.description}</Text>
                </View>
                {plan.savingsPercent ? (
                  <View style={styles.savingsPill}>
                    <Text style={styles.savingsText}>SAVE {plan.savingsPercent}%</Text>
                  </View>
                ) : null}
              </View>

              {/* Price & Cadence Bar */}
              <View style={styles.priceRow}>
                <View>
                  <Text style={styles.priceVal}>{formatINR(plan.pricePaise)}</Text>
                  <Text style={styles.priceSub}>
                    {plan.totalVisits} visits • {plan.visitDurationMinutes} min each
                  </Text>
                </View>
                <View style={styles.cadenceBadge}>
                  <Ionicons name="repeat" size={14} color={BRAND} />
                  <Text style={styles.cadenceText}>{plan.billingFrequency}</Text>
                </View>
              </View>

              {/* Inclusions */}
              {plan.includedTasks && plan.includedTasks.length > 0 && (
                <View style={styles.tasksSection}>
                  <Text style={styles.tasksTitle}>WHAT IS INCLUDED</Text>
                  {plan.includedTasks.map((t: string, idx: number) => (
                    <View key={idx} style={styles.taskItem}>
                      <Ionicons name="checkmark-circle" size={16} color={BRAND} />
                      <Text style={styles.taskText}>{t}</Text>
                    </View>
                  ))}
                </View>
              )}

              {/* Action Button */}
              <TouchableOpacity
                style={styles.subscribeBtn}
                onPress={() => handleOpenSubscribe(plan)}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <Ionicons name="person-circle-outline" size={18} color="#fff" />
                  <Text style={styles.subscribeBtnText}>
                    Choose Specialist & Subscribe · {formatINR(plan.pricePaise)}
                  </Text>
                </View>
              </TouchableOpacity>
            </Card>
          ))
        )}

        <View style={styles.guaranteeBox}>
          <Ionicons name="shield-checkmark" size={20} color={BRAND} />
          <Text style={styles.guaranteeText}>
            ZoAssist Assurance · Dedicated background-verified specialists, replacement guarantees, and easy pause or cancellation anytime.
          </Text>
        </View>
      </ScrollView>

      {/* Specialist & Schedule Selection Modal */}
      <Modal
        visible={Boolean(activePlan)}
        animationType="slide"
        transparent={true}
        onRequestClose={() => setActivePlan(null)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            {/* Modal Header */}
            <View style={styles.modalHeader}>
              <View style={{ flex: 1, paddingRight: 8 }}>
                <Text style={styles.modalTitle}>Choose Service Specialist</Text>
                <Text style={styles.modalSub}>
                  {activePlan?.name} •{" "}
                  {isMonthlyPlan
                    ? selectedSpecialist
                      ? `${formatINR(currentPricePaise)}/mo`
                      : `From ${formatINR(activePlan?.pricePaise ?? 0)}/mo`
                    : `${formatINR(activePlan ? activePlan.pricePaise : 0)} Fixed Trial`}
                </Text>
              </View>
              <TouchableOpacity
                onPress={() => setActivePlan(null)}
                style={styles.closeBtn}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <Ionicons name="close" size={22} color={INK} />
              </TouchableOpacity>
            </View>

            <ScrollView style={styles.modalBody} showsVerticalScrollIndicator={false}>
              {/* Option to Choose Number of Persons for Cook Plan */}
              {isCookPlan && (
                <View style={styles.cookPersonsSection}>
                  <View style={styles.genderHeaderRow}>
                    <Text style={styles.sectionHeader}>FAMILY SIZE / PERSONS (2 MEALS/DAY)</Text>
                    <Text style={styles.genderSubHint}>Lunch & Dinner</Text>
                  </View>
                  <Text style={styles.cookHintText}>
                    Rates scale dynamically based on selected specialist's verified rate (~₹1,100–₹1,800/person/mo)
                  </Text>
                  <View style={styles.genderChipsRow}>
                    {[1, 2, 3, 4, 5].map((count) => {
                      const isActive = cookPersons === count;
                      return (
                        <TouchableOpacity
                          key={count}
                          style={[styles.genderChip, isActive && styles.genderChipActive]}
                          onPress={() => setCookPersons(count)}
                          activeOpacity={0.8}
                        >
                          <Ionicons
                            name="person-outline"
                            size={13}
                            color={isActive ? "#FFFFFF" : INK}
                          />
                          <Text
                            style={[
                              styles.genderChipText,
                              isActive && styles.genderChipTextActive,
                            ]}
                          >
                            {count} {count === 1 ? "Person" : "Persons"}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </View>
              )}

              {/* Option to Choose Candidate Gender */}
              <View style={styles.genderFilterSection}>
                <View style={styles.genderHeaderRow}>
                  <Text style={styles.sectionHeader}>CANDIDATE GENDER PREFERENCE</Text>
                  <Text style={styles.genderSubHint}>Filter verified partners</Text>
                </View>
                <View style={styles.genderChipsRow}>
                  {(["ALL", "FEMALE", "MALE"] as const).map((genderOption) => {
                    const isActive = candidateGender === genderOption;
                    return (
                      <TouchableOpacity
                        key={genderOption}
                        style={[styles.genderChip, isActive && styles.genderChipActive]}
                        onPress={() => setCandidateGender(genderOption)}
                        activeOpacity={0.8}
                      >
                        <Ionicons
                          name={
                            genderOption === "FEMALE"
                              ? "woman-outline"
                              : genderOption === "MALE"
                              ? "man-outline"
                              : "people-outline"
                          }
                          size={13}
                          color={isActive ? "#FFFFFF" : INK}
                        />
                        <Text
                          style={[
                            styles.genderChipText,
                            isActive && styles.genderChipTextActive,
                          ]}
                        >
                          {genderOption === "ALL"
                            ? "All Specialists"
                            : genderOption === "FEMALE"
                            ? "Female Only"
                            : "Male Only"}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>

              {/* Monthly Subscription requirement vs 7-day trial flow */}
              {isMonthlyPlan ? (
                <View style={styles.monthlyInfoBox}>
                  <Ionicons name="shield-checkmark" size={18} color={BRAND} />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.monthlyInfoTitle}>
                      Dedicated Monthly Service Partner Required
                    </Text>
                    <Text style={styles.monthlyInfoText}>
                      For monthly care, you must choose your dedicated service partner. The total
                      amount paid is based on your chosen specialist's verified rate.
                    </Text>
                  </View>
                </View>
              ) : (
                <>
                  <Text style={styles.sectionHeader}>ALLOCATION PREFERENCE</Text>
                  <TouchableOpacity
                    style={[
                      styles.specialistCard,
                      selectedPartnerUid === null && styles.specialistCardActive,
                    ]}
                    onPress={() => setSelectedPartnerUid(null)}
                    activeOpacity={0.8}
                  >
                    <View style={styles.specialistHeader}>
                      <View style={[styles.avatarCircle, { backgroundColor: "#e8f5ef" }]}>
                        <Ionicons name="flash" size={18} color={BRAND} />
                      </View>
                      <View style={{ flex: 1 }}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                          <Text style={styles.specialistName}>Auto-Assign Top Specialist</Text>
                          <View style={styles.recBadge}>
                            <Text style={styles.recBadgeText}>RECOMMENDED FOR TRIAL</Text>
                          </View>
                        </View>
                        <Text style={styles.specialistDesc}>
                          Matches the highest-rated verified partner closest to your area for trial.
                        </Text>
                      </View>
                      <View style={styles.radio}>
                        {selectedPartnerUid === null && <View style={styles.radioSelected} />}
                      </View>
                    </View>
                  </TouchableOpacity>
                </>
              )}

              {/* Verified Specialists List */}
              <View style={{ marginTop: 14 }}>
                <Text style={styles.sectionHeader}>
                  {isMonthlyPlan
                    ? "SELECT YOUR SERVICE PARTNER"
                    : "OR CHOOSE ANY PARTNER FOR TRIAL"}
                </Text>
                {selectedAddress?.locality ? (
                  <Text style={styles.localityReachHint}>
                    Showing reachability for: {selectedAddress.locality}
                  </Text>
                ) : null}
              </View>

              {partnersLoading ? (
                <View style={{ padding: 24, alignItems: "center" }}>
                  <ActivityIndicator size="small" color={BRAND} />
                  <Text style={styles.loadingPartnersText}>Checking partner reachability...</Text>
                </View>
              ) : specialists.length === 0 ? (
                <View style={styles.noPartnersBox}>
                  <Ionicons name="alert-circle-outline" size={24} color={MUTED} />
                  <Text style={styles.emptySpecialistsText}>
                    No {candidateGender !== "ALL" ? candidateGender.toLowerCase() : ""} specialists
                    found. Try selecting "All Specialists".
                  </Text>
                </View>
              ) : (
                specialists.map((partner) => {
                  const isSelected = selectedPartnerUid === partner.partnerUid;
                  const isReachable = partner.isReachable !== false;

                  return (
                    <TouchableOpacity
                      key={partner.partnerUid}
                      style={[
                        styles.specialistCard,
                        !isReachable && styles.specialistCardUnreachable,
                        isSelected && styles.specialistCardActive,
                      ]}
                      onPress={() => {
                        if (!isReachable) {
                          Alert.alert(
                            "Specialist Reachability Notice",
                            `${partner.name} is not currently reachable at ${
                              selectedAddress?.locality || "your location"
                            }. Service partners can only be allotted within their operational radius.`,
                          );
                          return;
                        }
                        setSelectedPartnerUid(partner.partnerUid);
                      }}
                      activeOpacity={isReachable ? 0.8 : 0.6}
                    >
                      <View style={styles.specialistHeader}>
                        <View style={styles.avatarCircle}>
                          <Text style={styles.avatarInitial}>{(partner.name || "S").charAt(0)}</Text>
                        </View>
                        <View style={{ flex: 1 }}>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                            <Text style={styles.specialistName}>{partner.name || "Specialist"}</Text>
                            <Ionicons name="checkmark-circle" size={15} color={BRAND} />
                            <View style={styles.genderTag}>
                              <Text style={styles.genderTagText}>
                                {partner.gender === "FEMALE" ? "Female" : partner.gender === "MALE" ? "Male" : "Specialist"}
                              </Text>
                            </View>
                          </View>

                          <View style={styles.metaRow}>
                            {partner.rating != null && partner.reviewCount > 0 ? (
                              <View style={styles.ratingBadge}>
                                <Ionicons name="star" size={12} color="#f59e0b" />
                                <Text style={styles.ratingNum}>{partner.rating.toFixed(1)}</Text>
                                <Text style={styles.ratingCount}>({partner.reviewCount})</Text>
                              </View>
                            ) : (
                              <View style={[styles.ratingBadge, { backgroundColor: "#F1F5F9" }]}>
                                <Text style={[styles.ratingNum, { color: MUTED, fontSize: 11 }]}>New Specialist</Text>
                              </View>
                            )}
                            {partner.experienceYears > 0 ? (
                              <>
                                <Text style={styles.metaDot}>•</Text>
                                <Text style={styles.metaText}>{partner.experienceYears}y exp</Text>
                              </>
                            ) : null}
                            {partner.completedBookings > 0 ? (
                              <>
                                <Text style={styles.metaDot}>•</Text>
                                <Text style={styles.metaText}>{partner.completedBookings}+ tasks</Text>
                              </>
                            ) : null}
                          </View>
                        </View>
                        <View style={styles.radio}>
                          {isSelected && <View style={styles.radioSelected} />}
                        </View>
                      </View>

                      {/* Reachability Badge */}
                      <View style={styles.reachabilityRow}>
                        {isReachable ? (
                          <View style={styles.reachableBadge}>
                            <Ionicons name="checkmark-sharp" size={12} color="#15803D" />
                            <Text style={styles.reachableText}>
                              {partner.distanceKm !== undefined
                                ? `${partner.distanceKm} km away • `
                                : ""}
                              Reachable in your area
                            </Text>
                          </View>
                        ) : (
                          <View style={styles.unreachableBadge}>
                            <Ionicons name="close-circle-sharp" size={12} color="#B91C1C" />
                            <Text style={styles.unreachableText}>
                              Not reachable to your location
                            </Text>
                          </View>
                        )}
                      </View>

                      {partner.bio ? (
                        <Text style={styles.bioText} numberOfLines={2}>
                          {partner.bio}
                        </Text>
                      ) : null}

                      <View style={styles.ratesRow}>
                        <View style={styles.ratePill}>
                          <Text style={styles.rateLabel}>Hourly: </Text>
                          <Text style={styles.rateValue}>{formatINR(partner.hourlyRatePaise)}/hr</Text>
                        </View>
                        <View style={styles.ratePill}>
                          <Text style={styles.rateLabel}>
                            {isCookPlan ? "2 Meals/Day: " : "Monthly Rate: "}
                          </Text>
                          <Text
                            style={[
                              styles.rateValue,
                              isMonthlyPlan && styles.rateValueHighlighted,
                            ]}
                          >
                            {isCookPlan
                              ? `${formatINR(Math.round(partner.monthlyRatePaise / 2))}/person/mo`
                              : `${formatINR(partner.monthlyRatePaise)}/mo`}
                          </Text>
                        </View>
                      </View>
                    </TouchableOpacity>
                  );
                })
              )}

              {/* Preferred Slot Selector */}
              {activePlan?.preferredTimeSlots && activePlan.preferredTimeSlots.length > 0 ? (
                <>
                  <Text style={[styles.sectionHeader, { marginTop: 18 }]}>PREFERRED DAILY WINDOW</Text>
                  <View style={styles.slotsGrid}>
                    {activePlan.preferredTimeSlots.map((slot) => {
                      const isSlotActive = selectedSlot === slot;
                      return (
                        <TouchableOpacity
                          key={slot}
                          style={[styles.slotChip, isSlotActive && styles.slotChipActive]}
                          onPress={() => setSelectedSlot(slot)}
                          activeOpacity={0.8}
                        >
                          <Ionicons
                            name="time-outline"
                            size={14}
                            color={isSlotActive ? "#fff" : INK}
                          />
                          <Text style={[styles.slotText, isSlotActive && styles.slotTextActive]}>
                            {slot}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </>
              ) : null}
            </ScrollView>

            {/* Modal Bottom CTA */}
            <View style={styles.modalFooter}>
              {isMonthlyPlan && !selectedPartnerUid ? (
                <View style={styles.chooseWarningRow}>
                  <Ionicons name="information-circle-outline" size={14} color="#D97706" />
                  <Text style={styles.chooseWarningText}>
                    Please select your service partner above to calculate final monthly total.
                  </Text>
                </View>
              ) : null}

              <TouchableOpacity
                style={[
                  styles.confirmBtn,
                  (isSubmitting || (isMonthlyPlan && !selectedPartnerUid)) &&
                    styles.confirmBtnDisabled,
                ]}
                disabled={isSubmitting || (isMonthlyPlan && !selectedPartnerUid)}
                onPress={handleConfirmSubscription}
                activeOpacity={0.85}
              >
                {isSubmitting ? (
                  <ActivityIndicator size="small" color="#fff" />
                ) : (
                  <Text style={styles.confirmBtnText}>
                    {isMonthlyPlan && !selectedPartnerUid
                      ? "Choose Service Partner to Continue"
                      : `Confirm & Enroll · ${formatINR(currentPricePaise)}${
                          isMonthlyPlan ? "/mo" : ""
                        }${isCookPlan ? ` (${cookPersons} ${cookPersons === 1 ? "person" : "persons"})` : ""}`}
                  </Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#F8FAF9" },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: LINE,
    backgroundColor: "#FFFFFF",
  },
  backBtn: { padding: 4 },
  headerTitle: { fontSize: 17, fontFamily: "Inter_700Bold", color: INK },
  headerSub: { fontSize: 11, fontFamily: "Inter_400Regular", color: MUTED, marginTop: 1 },
  filterRow: {
    flexDirection: "row",
    paddingHorizontal: 16,
    paddingVertical: 10,
    gap: 8,
  },
  filterChip: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 100,
    backgroundColor: "#F1F5F9",
  },
  filterChipActive: { backgroundColor: BRAND },
  filterChipText: { fontSize: 12, fontFamily: "Inter_600SemiBold", color: MUTED },
  filterChipTextActive: { color: "#FFFFFF" },
  scroll: { padding: 16, paddingBottom: 40 },
  loadingBox: { padding: 40, alignItems: "center" },
  loadingText: { marginTop: 10, fontSize: 13, color: MUTED, fontFamily: "Inter_500Medium" },
  errorBox: { padding: 30, alignItems: "center" },
  errorTitle: { fontSize: 16, fontFamily: "Inter_700Bold", color: INK, marginTop: 10 },
  errorSub: { fontSize: 12, color: MUTED, textAlign: "center", marginTop: 4 },
  retryBtn: {
    marginTop: 14,
    paddingHorizontal: 20,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: BRAND,
  },
  retryBtnText: { color: "#fff", fontFamily: "Inter_600SemiBold", fontSize: 13 },
  emptyBox: { padding: 40, alignItems: "center" },
  emptyTitle: { fontSize: 16, fontFamily: "Inter_700Bold", color: INK, marginTop: 10 },
  emptySub: { fontSize: 12, color: MUTED, textAlign: "center", marginTop: 4 },
  planCard: { padding: 18, marginBottom: 16 },
  planHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start" },
  planName: { fontSize: 16, fontFamily: "Inter_700Bold", color: INK },
  planDesc: { fontSize: 12, fontFamily: "Inter_400Regular", color: MUTED, marginTop: 4, lineHeight: 18 },
  savingsPill: {
    backgroundColor: "#DCFCE7",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  savingsText: { fontSize: 11, fontFamily: "Inter_700Bold", color: "#15803D" },
  priceRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: 14,
    paddingVertical: 12,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: LINE,
  },
  priceVal: { fontSize: 20, fontFamily: "Inter_800ExtraBold", color: BRAND },
  priceSub: { fontSize: 11, fontFamily: "Inter_500Medium", color: MUTED, marginTop: 2 },
  cadenceBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "#E6F4F1",
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  cadenceText: { fontSize: 11, fontFamily: "Inter_700Bold", color: BRAND },
  tasksSection: { marginTop: 14 },
  tasksTitle: { fontSize: 10, fontFamily: "Inter_700Bold", color: MUTED, letterSpacing: 0.8, marginBottom: 8 },
  taskItem: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 6 },
  taskText: { fontSize: 13, fontFamily: "Inter_400Regular", color: INK },
  subscribeBtn: {
    backgroundColor: BRAND,
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 16,
  },
  subscribeBtnText: { color: "#FFFFFF", fontSize: 13.5, fontFamily: "Inter_700Bold" },
  guaranteeBox: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#E6F4F1",
    borderRadius: 12,
    padding: 14,
    gap: 12,
    marginTop: 8,
  },
  guaranteeText: { flex: 1, fontSize: 12, fontFamily: "Inter_500Medium", color: "#065F46", lineHeight: 18 },

  // Modal
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.45)",
    justifyContent: "flex-end",
  },
  modalContent: {
    backgroundColor: "#fff",
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    maxHeight: "88%",
    paddingBottom: 24,
  },
  modalHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 20,
    paddingTop: 18,
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderBottomColor: LINE,
  },
  modalTitle: { fontSize: 16, fontFamily: "Inter_700Bold", color: INK },
  modalSub: { fontSize: 12, fontFamily: "Inter_500Medium", color: BRAND, marginTop: 2 },
  closeBtn: { padding: 4 },
  modalBody: { paddingHorizontal: 20, paddingTop: 14 },
  sectionHeader: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: MUTED,
    letterSpacing: 0.8,
    marginBottom: 8,
  },

  // Cook Persons Selector
  cookPersonsSection: {
    backgroundColor: "#F0FDF4",
    borderRadius: 12,
    padding: 12,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: "#BBF7D0",
  },
  cookHintText: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    color: "#166534",
    marginBottom: 8,
  },

  // Gender Filter
  genderFilterSection: {
    backgroundColor: "#F8FAFC",
    borderRadius: 12,
    padding: 12,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: LINE,
  },
  genderHeaderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 6,
  },
  genderSubHint: {
    fontSize: 10.5,
    fontFamily: "Inter_400Regular",
    color: MUTED,
  },
  genderChipsRow: {
    flexDirection: "row",
    gap: 8,
  },
  genderChip: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 7,
    paddingHorizontal: 8,
    borderRadius: 8,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: LINE,
  },
  genderChipActive: {
    backgroundColor: BRAND,
    borderColor: BRAND,
  },
  genderChipText: {
    fontSize: 11.5,
    fontFamily: "Inter_600SemiBold",
    color: INK,
  },
  genderChipTextActive: {
    color: "#FFFFFF",
  },

  // Monthly Requirement Banner
  monthlyInfoBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    backgroundColor: "#E6F4F1",
    padding: 12,
    borderRadius: 10,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: "#A7F3D0",
  },
  monthlyInfoTitle: {
    fontSize: 12.5,
    fontFamily: "Inter_700Bold",
    color: "#065F46",
    marginBottom: 2,
  },
  monthlyInfoText: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    color: "#047857",
    lineHeight: 16,
  },
  localityReachHint: {
    fontSize: 11,
    fontFamily: "Inter_500Medium",
    color: MUTED,
    marginBottom: 8,
  },

  // Specialist Card
  specialistCard: {
    backgroundColor: "#FCFDFC",
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 14,
    padding: 14,
    marginBottom: 10,
  },
  specialistCardActive: {
    borderColor: BRAND,
    backgroundColor: "#F0FDF4",
  },
  specialistCardUnreachable: {
    opacity: 0.55,
    backgroundColor: "#F8FAFC",
    borderStyle: "dashed",
  },
  specialistHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  avatarCircle: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: "#E2E8F0",
    alignItems: "center",
    justifyContent: "center",
  },
  avatarInitial: {
    fontSize: 16,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  specialistName: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  genderTag: {
    backgroundColor: "#EEF2F6",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  genderTagText: {
    fontSize: 9.5,
    fontFamily: "Inter_600SemiBold",
    color: MUTED,
  },
  recBadge: {
    backgroundColor: "#DCFCE7",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  recBadgeText: {
    fontSize: 9,
    fontFamily: "Inter_700Bold",
    color: "#166534",
  },
  specialistDesc: {
    fontSize: 11.5,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    marginTop: 2,
  },
  radio: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: LINE,
    alignItems: "center",
    justifyContent: "center",
  },
  radioSelected: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: BRAND,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 3,
  },
  ratingBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
  },
  ratingNum: {
    fontSize: 11.5,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  ratingCount: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    color: MUTED,
  },
  metaDot: { fontSize: 10, color: MUTED },
  metaText: { fontSize: 11, fontFamily: "Inter_500Medium", color: MUTED },

  // Reachability Badges
  reachabilityRow: {
    marginTop: 6,
  },
  reachableBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "#DCFCE7",
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 6,
    alignSelf: "flex-start",
  },
  reachableText: {
    fontSize: 10.5,
    fontFamily: "Inter_600SemiBold",
    color: "#15803D",
  },
  unreachableBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "#FEE2E2",
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 6,
    alignSelf: "flex-start",
  },
  unreachableText: {
    fontSize: 10.5,
    fontFamily: "Inter_600SemiBold",
    color: "#B91C1C",
  },

  bioText: {
    fontSize: 11.5,
    fontFamily: "Inter_400Regular",
    color: INK,
    lineHeight: 16,
    marginTop: 8,
  },
  ratesRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginTop: 10,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: LINE,
  },
  ratePill: {
    flexDirection: "row",
    alignItems: "center",
  },
  rateLabel: {
    fontSize: 10.5,
    fontFamily: "Inter_400Regular",
    color: MUTED,
  },
  rateValue: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  rateValueHighlighted: {
    color: BRAND,
    fontSize: 12,
    fontFamily: "Inter_800ExtraBold",
  },
  loadingPartnersText: {
    fontSize: 11.5,
    fontFamily: "Inter_500Medium",
    color: MUTED,
    marginTop: 6,
  },
  noPartnersBox: {
    padding: 20,
    alignItems: "center",
    gap: 6,
  },
  emptySpecialistsText: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    textAlign: "center",
  },
  slotsGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginBottom: 16,
  },
  slotChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: "#F1F5F9",
    borderWidth: 1,
    borderColor: LINE,
  },
  slotChipActive: {
    backgroundColor: BRAND,
    borderColor: BRAND,
  },
  slotText: {
    fontSize: 11.5,
    fontFamily: "Inter_600SemiBold",
    color: INK,
  },
  slotTextActive: {
    color: "#fff",
  },
  modalFooter: {
    paddingHorizontal: 20,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: LINE,
  },
  chooseWarningRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginBottom: 8,
  },
  chooseWarningText: {
    fontSize: 11,
    fontFamily: "Inter_500Medium",
    color: "#D97706",
  },
  confirmBtn: {
    backgroundColor: BRAND,
    paddingVertical: 13,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  confirmBtnDisabled: {
    backgroundColor: "#94A3B8",
  },
  confirmBtnText: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    color: "#fff",
  },
  sectionHeading: {
    fontSize: 12,
    fontFamily: "Inter_700Bold",
    color: MUTED,
    letterSpacing: 1.1,
  },
});
