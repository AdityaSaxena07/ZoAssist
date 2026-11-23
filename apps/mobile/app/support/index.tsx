import React, { useState, useRef, useEffect, useMemo } from "react";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useQuery } from "@tanstack/react-query";
import { SafeAreaView } from "react-native-safe-area-context";
import { formatINR } from "@zoassist/shared";
import { bookingApi, supportApi, type SupportChatResponse, BASE_URL } from "@/lib/api";
import { useAuthStore } from "@/store";
import { BRAND, INK, LINE, MUTED } from "@/ui";
import { triggerEmergencyDialer } from "@/lib/safety";
import { isBookingExpired } from "@/lib/booking-status";

interface ChatMessage {
  id: string;
  sender: "user" | "agent";
  text: string;
  timestamp: string;
  actionCard?: SupportChatResponse["actionCard"];
  actionTaken?: string | null;
}

const QUICK_PROMPTS = [
  { id: "cancel", label: "Cancel booking & refund", prompt: "I need to cancel my booking and request a full refund." },
  { id: "partner", label: "Where is my specialist?", prompt: "Where is my assigned specialist and what is their current status?" },
  { id: "late", label: "Specialist running late", prompt: "My scheduled window has started but the specialist has not arrived yet." },
  { id: "escalate", label: "Connect with Support Executive", prompt: "I want to connect with a human support executive from your team." },
  { id: "quality", label: "Service quality complaint", prompt: "I am dissatisfied with the quality of the service provided." },
  { id: "coverage", label: "Service availability", prompt: "Is ZoAssist available in my area and what regions do you service?" },
];

export default function SupportScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ bookingId?: string }>();
  const { firebaseToken, uid, phone, displayName } = useAuthStore();

  // Load customer bookings for Flipkart-style booking context
  const { data: bookingsData } = useQuery({
    queryKey: ["support-customer-bookings", uid],
    queryFn: () => bookingApi.getAll(firebaseToken!),
    enabled: Boolean(firebaseToken),
  });

  const userBookings = bookingsData?.data ?? [];
  const [selectedBookingId, setSelectedBookingId] = useState<string | null>(params.bookingId ?? null);
  const [isBookingPickerOpen, setIsBookingPickerOpen] = useState(false);

  // Default to the first active or latest booking if none selected in params
  useEffect(() => {
    if (!selectedBookingId && userBookings.length > 0) {
      const active =
        userBookings.find(
          (b) =>
            ["PENDING_PAYMENT", "CONFIRMED", "PARTNER_ASSIGNED", "PARTNER_EN_ROUTE", "PARTNER_ARRIVED", "IN_PROGRESS"].includes(b.status) &&
            !isBookingExpired(b),
        ) ?? userBookings[0];
      if (active) {
        setSelectedBookingId(active.bookingId);
      }
    }
  }, [userBookings, selectedBookingId]);

  const selectedBooking = useMemo(() => {
    return userBookings.find((b) => b.bookingId === selectedBookingId) ?? null;
  }, [userBookings, selectedBookingId]);

  const [inputMessage, setInputMessage] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: "welcome-1",
      sender: "agent",
      text: `Hello ${displayName || "there"}! Welcome to ZoAssist Customer Support.\n\nAutomation is checking your real booking and service status. You can resolve common requests directly or connect with a support executive at any time.`,
      timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    },
  ]);

  const scrollViewRef = useRef<ScrollView>(null);

  useEffect(() => {
    scrollViewRef.current?.scrollToEnd({ animated: true });
  }, [messages, isSending]);

  async function handleSendMessage(textToSend?: string) {
    const raw = textToSend ?? inputMessage;
    const content = raw.trim();
    if (!content || isSending) return;

    if (!firebaseToken) {
      router.push("/(auth)/sign-in");
      return;
    }

    const userMsg: ChatMessage = {
      id: `msg-${Date.now()}`,
      sender: "user",
      text: content,
      timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    };

    setMessages((prev) => [...prev, userMsg]);
    setInputMessage("");
    setIsSending(true);

    try {
      const history = messages.slice(-4).map((m) => ({
        sender: m.sender,
        text: m.text,
      }));

      const res = await supportApi.chat(
        {
          message: content,
          ...(selectedBookingId ? { bookingId: selectedBookingId } : {}),
          history,
        },
        firebaseToken,
      );

      const agentData = res.data;
      const agentMsg: ChatMessage = {
        id: `agent-${Date.now()}`,
        sender: "agent",
        text: agentData.reply,
        timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        actionCard: agentData.actionCard,
        actionTaken: agentData.actionTaken,
      };

      setMessages((prev) => [...prev, agentMsg]);
    } catch {
      const errorMsg: ChatMessage = {
        id: `agent-${Date.now()}`,
        sender: "agent",
        text: "We encountered a temporary connection issue checking your booking status. Please try again or tap 'Talk to Agent' above.",
        timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      };
      setMessages((prev) => [...prev, errorMsg]);
    } finally {
      setIsSending(false);
    }
  }

  // One-tap direct escalation to a person from the support team
  async function handleDirectEscalate() {
    if (!firebaseToken) {
      router.push("/(auth)/sign-in");
      return;
    }

    setIsSending(true);
    try {
      const res = await supportApi.escalate(selectedBookingId || undefined, firebaseToken);
      const data = res.data;

      const userMsg: ChatMessage = {
        id: `msg-${Date.now()}`,
        sender: "user",
        text: "Please connect me with a support team executive.",
        timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      };

      const agentMsg: ChatMessage = {
        id: `agent-${Date.now()}`,
        sender: "agent",
        text: data.message,
        timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        actionCard: {
          type: "ESCALATED_TO_AGENT",
          title: "Support Executive Assigned",
          bookingId: selectedBookingId || "General Inquiry",
          agentName: data.agentName,
          role: data.role,
          ticketId: data.ticketId,
          sla: data.sla,
          phone: data.phone || phone || "Registered Mobile",
          status: "EXECUTIVE_CONNECTED",
          resolution: `Executive ${data.agentName} has received your case and will call you within 15 minutes.`,
        },
        actionTaken: "DIRECT_ESCALATION",
      };

      setMessages((prev) => [...prev, userMsg, agentMsg]);
    } catch {
      Alert.alert(
        "Direct Helpline",
        "Call our toll-free 24x7 customer support helpline at 1800-200-4567 for immediate assistance.",
      );
    } finally {
      setIsSending(false);
    }
  }

  function renderActionCard(card: NonNullable<SupportChatResponse["actionCard"]>) {
    if (!card) return null;

    // 1. ESCALATED TO SUPPORT EXECUTIVE (Flipkart Executive Card)
    if (card.type === "ESCALATED_TO_AGENT") {
      return (
        <View style={[styles.cardContainer, styles.cardEscalated]}>
          <View style={styles.cardHeader}>
            <View style={[styles.iconCircle, { backgroundColor: "#EEF2FF" }]}>
              <Ionicons name="headset" size={18} color="#4F46E5" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.cardTitle}>{card.title || "Support Executive Assigned"}</Text>
              <Text style={styles.cardSub}>Ticket #{card.ticketId || "TKT-SUPPORT"}</Text>
            </View>
            <View style={styles.badgeEscalated}>
              <Text style={styles.badgeEscalatedText}>ESCALATED</Text>
            </View>
          </View>
          <View style={styles.cardDivider} />
          <View style={styles.cardRow}>
            <Text style={styles.cardLabel}>Assigned Executive:</Text>
            <Text style={styles.cardValueBold}>{card.agentName || "Rahul Sharma"}</Text>
          </View>
          <View style={styles.cardRow}>
            <Text style={styles.cardLabel}>Support Desk:</Text>
            <Text style={styles.cardValue}>{card.role || "ZoAssist Priority Team"}</Text>
          </View>
          <View style={styles.cardRow}>
            <Text style={styles.cardLabel}>Response Window:</Text>
            <View style={styles.slaBadge}>
              <Ionicons name="time" size={12} color="#059669" />
              <Text style={styles.slaText}>{card.sla || "Within 15 mins"}</Text>
            </View>
          </View>
          {card.resolution ? (
            <Text style={styles.cardDescription}>{card.resolution}</Text>
          ) : null}

          <View style={styles.cardActionsRow}>
            <TouchableOpacity
              style={styles.actionBtnPrimary}
              onPress={() =>
                Alert.alert(
                  "Callback Scheduled",
                  `Executive ${card.agentName || "Rahul Sharma"} will call your registered phone within 15 minutes.`,
                )
              }
              activeOpacity={0.8}
            >
              <Ionicons name="call" size={13} color="#fff" />
              <Text style={styles.actionBtnPrimaryText}>Request Callback</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.actionBtnSecondary}
              onPress={() =>
                Alert.alert("Support Helpline", "Dial our 24x7 customer helpline at 1800-200-4567.")
              }
              activeOpacity={0.8}
            >
              <Ionicons name="call-outline" size={13} color={INK} />
              <Text style={styles.actionBtnSecondaryText}>1800-200-4567</Text>
            </TouchableOpacity>
          </View>
        </View>
      );
    }

    // 2. REFUND PROCESSED / REFUND STATUS
    if (card.type === "REFUND_PROCESSED" || card.type === "REFUND_STATUS") {
      return (
        <View style={[styles.cardContainer, styles.cardSuccess]}>
          <View style={styles.cardHeader}>
            <View style={[styles.iconCircle, { backgroundColor: "#E8F5EF" }]}>
              <Ionicons name="checkmark-circle" size={20} color={BRAND} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.cardTitle}>{card.title}</Text>
              <Text style={styles.cardSub}>Ref: #{card.bookingId}</Text>
            </View>
            <View style={styles.badgeSuccess}>
              <Text style={styles.badgeSuccessText}>{card.status || "REFUNDED"}</Text>
            </View>
          </View>
          <View style={styles.cardDivider} />
          {card.amount ? (
            <View style={styles.cardRow}>
              <Text style={styles.cardLabel}>Amount Refunded:</Text>
              <Text style={styles.cardValueLarge}>{card.amount}</Text>
            </View>
          ) : null}
          {card.description ? (
            <Text style={styles.cardDescription}>{card.description}</Text>
          ) : null}
          <View style={styles.cardFooterNote}>
            <Ionicons name="shield-checkmark" size={14} color={BRAND} />
            <Text style={styles.cardFooterText}>Protected by ZoAssist Fair Cancellation Policy</Text>
          </View>
        </View>
      );
    }

    // 3. SPECIALIST ASSIGNED / PARTNER LIVE STATUS
    if (card.type === "SPECIALIST_ASSIGNED" || card.type === "PARTNER_LIVE_STATUS") {
      return (
        <View style={[styles.cardContainer, styles.cardInfo]}>
          <View style={styles.cardHeader}>
            <View style={[styles.iconCircle, { backgroundColor: "#E0F2FE" }]}>
              <Ionicons name="person" size={18} color="#0284C7" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.cardTitle}>{card.title}</Text>
              <Text style={styles.cardSub}>Booking #{card.bookingId}</Text>
            </View>
            <View style={styles.badgeInfo}>
              <Text style={styles.badgeInfoText}>{card.status || "DISPATCHED"}</Text>
            </View>
          </View>
          <View style={styles.cardDivider} />
          <View style={styles.cardRow}>
            <Text style={styles.cardLabel}>Specialist Name:</Text>
            <Text style={styles.cardValue}>{card.partnerName || "Verified Specialist"}</Text>
          </View>
          {card.rating ? (
            <View style={styles.cardRow}>
              <Text style={styles.cardLabel}>Rating:</Text>
              <View style={styles.ratingBadge}>
                <Ionicons name="star" size={13} color="#F59E0B" />
                <Text style={styles.ratingText}>{card.rating}</Text>
              </View>
            </View>
          ) : null}
          {card.slot ? (
            <View style={styles.cardRow}>
              <Text style={styles.cardLabel}>Service Window:</Text>
              <Text style={styles.cardValue}>{String(card.slot)}</Text>
            </View>
          ) : null}
          {card.distance ? (
            <View style={styles.cardRow}>
              <Text style={styles.cardLabel}>Proximity Zone:</Text>
              <Text style={styles.cardValue}>{card.distance}</Text>
            </View>
          ) : null}
          {card.phone ? (
            <View style={styles.cardRow}>
              <Text style={styles.cardLabel}>Specialist Phone:</Text>
              <Text style={styles.cardLink}>{card.phone}</Text>
            </View>
          ) : null}
        </View>
      );
    }

    // 4. SERVICE COVERAGE
    if (card.type === "SERVICE_COVERAGE") {
      return (
        <View style={[styles.cardContainer, styles.cardInfo]}>
          <View style={styles.cardHeader}>
            <View style={[styles.iconCircle, { backgroundColor: "#E0F2FE" }]}>
              <Ionicons name="location" size={18} color="#0284C7" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.cardTitle}>{card.title}</Text>
              <Text style={styles.cardSub}>Active Service Hubs</Text>
            </View>
          </View>
          <View style={styles.cardDivider} />
          <View style={styles.cardRow}>
            <Text style={styles.cardLabel}>Active Areas:</Text>
            <Text style={[styles.cardValue, { flex: 1, textAlign: "right" }]}>
              {card.activeZones || "All Active Service Zones"}
            </Text>
          </View>
          <View style={styles.cardRow}>
            <Text style={styles.cardLabel}>Dispatch Window:</Text>
            <Text style={[styles.cardValue, { flex: 1, textAlign: "right" }]}>
              {card.sla || "Instant 60-min window"}
            </Text>
          </View>
        </View>
      );
    }

    return null;
  }

  return (
    <SafeAreaView style={styles.screen} edges={["top"]}>
      {/* Flipkart-Style Clean Customer Support Header */}
      <View style={styles.header}>
        <TouchableOpacity
          style={styles.backBtn}
          onPress={() => router.back()}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
        >
          <Ionicons name="arrow-back" size={22} color={INK} />
        </TouchableOpacity>

        <View style={styles.headerTitleWrap}>
          <Text style={styles.headerTitle}>Help Centre</Text>
          <Text style={styles.headerSub}>ZoAssist 24x7 Customer Support</Text>
        </View>

        {/* Direct Connect to Human Support Executive */}
        <TouchableOpacity
          style={styles.connectAgentBtn}
          onPress={handleDirectEscalate}
          activeOpacity={0.8}
        >
          <Ionicons name="headset" size={14} color="#fff" />
          <Text style={styles.connectAgentBtnText}>Talk to Agent</Text>
        </TouchableOpacity>
      </View>

      {/* National Emergency SOS Banner */}
      <TouchableOpacity
        testID="customer-emergency-sos-banner"
        style={styles.emergencySosBanner}
        onPress={() => {
          void triggerEmergencyDialer({
            bookingId: selectedBookingId,
            role: "customer",
            customerUid: uid,
            apiBaseUrl: BASE_URL, // resolved per platform (web host / Android LAN), never a raw localhost on a phone
            authToken: firebaseToken,
          });
        }}
        accessibilityRole="button"
        accessibilityLabel="Emergency SOS: Call 112 National Emergency Helpline"
        activeOpacity={0.85}
      >
        <View style={styles.emergencySosIcon}>
          <Ionicons name="alert-circle" size={18} color="#FFFFFF" />
        </View>
        <View style={{ flex: 1, marginLeft: 8 }}>
          <Text style={styles.emergencySosTitle}>Emergency SOS: Call 112</Text>
          <Text style={styles.emergencySosSub}>Police, Ambulance, Fire. Tap to open emergency dialer.</Text>
        </View>
        <View style={styles.emergencySosPill}>
          <Text style={styles.emergencySosPillText}>CALL 112</Text>
        </View>
      </TouchableOpacity>

      {/* Booking Context Bar (Flipkart Order Selection Pattern) */}
      {selectedBooking ? (
        <View style={styles.bookingContextBar}>
          <View style={styles.bookingContextLeft}>
            <View style={styles.bookingContextIconCircle}>
              <Ionicons name="receipt-outline" size={14} color={BRAND} />
            </View>
            <View style={{ flex: 1 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Text style={styles.bookingContextTitle}>
                  Booking #{selectedBooking.bookingId}
                </Text>
                <View
                  style={[
                    styles.contextStatusBadge,
                    selectedBooking.status === "CANCELLED"
                      ? styles.statusCancelled
                      : selectedBooking.status === "COMPLETED"
                      ? styles.statusCompleted
                      : styles.statusActive,
                  ]}
                >
                  <Text
                    style={[
                      styles.contextStatusText,
                      selectedBooking.status === "CANCELLED"
                        ? styles.statusTextCancelled
                        : selectedBooking.status === "COMPLETED"
                        ? styles.statusTextCompleted
                        : styles.statusTextActive,
                    ]}
                  >
                    {selectedBooking.status}
                  </Text>
                </View>
              </View>
              <Text style={styles.bookingContextSub} numberOfLines={1}>
                {selectedBooking.items?.[0]?.serviceName || "Household Service"} •{" "}
                {formatINR(selectedBooking.totalPaise)}
              </Text>
            </View>
          </View>
          {userBookings.length > 1 && (
            <TouchableOpacity
              style={styles.changeBookingBtn}
              onPress={() => setIsBookingPickerOpen(true)}
              activeOpacity={0.7}
            >
              <Text style={styles.changeBookingBtnText}>Change</Text>
            </TouchableOpacity>
          )}
        </View>
      ) : null}

      {/* Messages Scroll Area */}
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        keyboardVerticalOffset={Platform.OS === "ios" ? 80 : 0}
      >
        <ScrollView
          ref={scrollViewRef}
          style={{ flex: 1 }}
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
        >
          {messages.map((item) => {
            const isUser = item.sender === "user";
            return (
              <View
                key={item.id}
                style={[
                  styles.msgWrapper,
                  isUser ? styles.msgWrapperUser : styles.msgWrapperAgent,
                ]}
              >
                {!isUser ? (
                  <View style={styles.agentAvatar}>
                    <Ionicons name="headset-outline" size={14} color="#fff" />
                  </View>
                ) : null}

                <View style={{ maxWidth: "84%" }}>
                  <View
                    style={[
                      styles.bubble,
                      isUser ? styles.bubbleUser : styles.bubbleAgent,
                    ]}
                  >
                    <Text
                      style={[
                        styles.bubbleText,
                        isUser ? styles.bubbleTextUser : styles.bubbleTextAgent,
                      ]}
                    >
                      {item.text}
                    </Text>
                  </View>

                  {/* Render Action Card if present on agent reply */}
                  {!isUser && item.actionCard ? renderActionCard(item.actionCard) : null}

                  <Text
                    style={[
                      styles.timestampText,
                      isUser ? { textAlign: "right" } : { textAlign: "left" },
                    ]}
                  >
                    {item.timestamp}
                  </Text>
                </View>
              </View>
            );
          })}

          {isSending ? (
            <View style={[styles.msgWrapper, styles.msgWrapperAgent]}>
              <View style={styles.agentAvatar}>
                <Ionicons name="headset-outline" size={14} color="#fff" />
              </View>
              <View style={[styles.bubble, styles.bubbleAgent, styles.typingBubble]}>
                <ActivityIndicator size="small" color={BRAND} />
                <Text style={styles.typingText}>Checking real-time booking status...</Text>
              </View>
            </View>
          ) : null}
        </ScrollView>

        {/* Flipkart-Style Guided Quick Chips */}
        <View style={styles.chipsContainer}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.chipsScroll}
          >
            {QUICK_PROMPTS.map((chip) => (
              <TouchableOpacity
                key={chip.id}
                style={[
                  styles.chip,
                  chip.id === "escalate" && styles.chipHighlight,
                ]}
                disabled={isSending}
                onPress={() => handleSendMessage(chip.prompt)}
              >
                {chip.id === "escalate" && (
                  <Ionicons name="headset" size={12} color="#4F46E5" style={{ marginRight: 4 }} />
                )}
                <Text
                  style={[
                    styles.chipText,
                    chip.id === "escalate" && styles.chipTextHighlight,
                  ]}
                >
                  {chip.label}
                </Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        </View>

        {/* Bottom Input Field */}
        <View style={styles.inputContainer}>
          <TextInput
            style={styles.textInput}
            placeholder={
              firebaseToken
                ? "Describe your issue or ask for an agent..."
                : "Sign in to access 24x7 Customer Support"
            }
            placeholderTextColor={MUTED}
            value={inputMessage}
            onChangeText={setInputMessage}
            onSubmitEditing={() => handleSendMessage()}
            returnKeyType="send"
            multiline={false}
            editable={!isSending}
          />
          <TouchableOpacity
            style={[
              styles.sendButton,
              (!inputMessage.trim() || isSending) && styles.sendButtonDisabled,
            ]}
            disabled={!inputMessage.trim() || isSending}
            onPress={() => handleSendMessage()}
          >
            {isSending ? (
              <ActivityIndicator size="small" color="#fff" />
            ) : (
              <Ionicons name="arrow-up" size={20} color="#fff" />
            )}
          </TouchableOpacity>
        </View>
      </KeyboardAvoidingView>

      {/* Modal for Switching Booking Context */}
      <Modal visible={isBookingPickerOpen} animationType="slide" transparent>
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Select Booking for Help</Text>
              <TouchableOpacity onPress={() => setIsBookingPickerOpen(false)}>
                <Ionicons name="close" size={22} color={INK} />
              </TouchableOpacity>
            </View>

            <ScrollView style={{ padding: 16 }}>
              {userBookings.map((b) => (
                <TouchableOpacity
                  key={b.bookingId}
                  style={[
                    styles.bookingPickerCard,
                    selectedBookingId === b.bookingId && styles.bookingPickerCardActive,
                  ]}
                  onPress={() => {
                    setSelectedBookingId(b.bookingId);
                    setIsBookingPickerOpen(false);
                  }}
                >
                  <View style={{ flex: 1 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <Text style={styles.bookingPickerTitle}>Booking #{b.bookingId}</Text>
                      <View style={styles.pickerStatusBadge}>
                        <Text style={styles.pickerStatusText}>{b.status}</Text>
                      </View>
                    </View>
                    <Text style={styles.bookingPickerSub}>
                      {b.items?.[0]?.serviceName || "Household Service"} • {formatINR(b.totalPaise)}
                    </Text>
                    <Text style={styles.bookingPickerDate}>
                      Slot: {b.scheduledDate} ({b.scheduledWindowStart} – {b.scheduledWindowEnd})
                    </Text>
                  </View>
                  <Ionicons
                    name={selectedBookingId === b.bookingId ? "checkmark-circle" : "ellipse-outline"}
                    size={20}
                    color={selectedBookingId === b.bookingId ? BRAND : MUTED}
                  />
                </TouchableOpacity>
              ))}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: "#F8FAF9",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: "#FFFFFF",
    borderBottomWidth: 1,
    borderBottomColor: LINE,
  },
  emergencySosBanner: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#DC2626",
    paddingHorizontal: 16,
    paddingVertical: 10,
    minHeight: 48,
  },
  emergencySosIcon: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: "rgba(255, 255, 255, 0.2)",
    alignItems: "center",
    justifyContent: "center",
  },
  emergencySosTitle: {
    fontSize: 13,
    fontFamily: "Inter_700Bold",
    color: "#FFFFFF",
    letterSpacing: 0.2,
  },
  emergencySosSub: {
    fontSize: 10.5,
    fontFamily: "Inter_500Medium",
    color: "#FEE2E2",
    marginTop: 1,
  },
  emergencySosPill: {
    backgroundColor: "#FFFFFF",
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 6,
  },
  emergencySosPillText: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: "#DC2626",
    letterSpacing: 0.5,
  },
  backBtn: {
    padding: 6,
    borderRadius: 8,
  },
  headerTitleWrap: {
    flex: 1,
    marginLeft: 10,
  },
  headerTitle: {
    fontSize: 16,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  headerSub: {
    fontSize: 11,
    fontFamily: "Inter_500Medium",
    color: MUTED,
    marginTop: 1,
  },
  connectAgentBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    backgroundColor: BRAND,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  connectAgentBtnText: {
    fontSize: 11.5,
    fontFamily: "Inter_700Bold",
    color: "#FFFFFF",
  },

  // Booking Context Bar
  bookingContextBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 8,
    backgroundColor: "#F1F5F9",
    borderBottomWidth: 1,
    borderBottomColor: LINE,
  },
  bookingContextLeft: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  bookingContextIconCircle: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
  },
  bookingContextTitle: {
    fontSize: 12,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  bookingContextSub: {
    fontSize: 11,
    fontFamily: "Inter_500Medium",
    color: MUTED,
  },
  contextStatusBadge: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
  },
  contextStatusText: {
    fontSize: 9,
    fontFamily: "Inter_700Bold",
  },
  statusActive: {
    backgroundColor: "#DCFCE7",
  },
  statusTextActive: {
    fontSize: 9,
    fontFamily: "Inter_700Bold",
    color: "#166534",
  },
  statusCancelled: {
    backgroundColor: "#FEE2E2",
  },
  statusTextCancelled: {
    fontSize: 9,
    fontFamily: "Inter_700Bold",
    color: "#B91C1C",
  },
  statusCompleted: {
    backgroundColor: "#E0F2FE",
  },
  statusTextCompleted: {
    fontSize: 9,
    fontFamily: "Inter_700Bold",
    color: "#0369A1",
  },
  changeBookingBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  changeBookingBtnText: {
    fontSize: 11.5,
    fontFamily: "Inter_700Bold",
    color: BRAND,
  },

  scrollContent: {
    padding: 16,
    paddingBottom: 20,
    gap: 16,
  },
  msgWrapper: {
    flexDirection: "row",
    gap: 8,
  },
  msgWrapperUser: {
    justifyContent: "flex-end",
  },
  msgWrapperAgent: {
    justifyContent: "flex-start",
  },
  agentAvatar: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: BRAND,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 4,
  },
  bubble: {
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  bubbleUser: {
    backgroundColor: BRAND,
    borderBottomRightRadius: 4,
  },
  bubbleAgent: {
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: LINE,
    borderBottomLeftRadius: 4,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 2,
    elevation: 1,
  },
  bubbleText: {
    fontSize: 13.5,
    lineHeight: 20,
  },
  bubbleTextUser: {
    fontFamily: "Inter_500Medium",
    color: "#FFFFFF",
  },
  bubbleTextAgent: {
    fontFamily: "Inter_400Regular",
    color: INK,
  },
  typingBubble: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 12,
  },
  typingText: {
    fontSize: 12,
    fontFamily: "Inter_500Medium",
    color: MUTED,
  },
  timestampText: {
    fontSize: 10,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    marginTop: 4,
    marginHorizontal: 4,
  },

  // Action Cards
  cardContainer: {
    backgroundColor: "#FFFFFF",
    borderRadius: 14,
    borderWidth: 1,
    padding: 14,
    marginTop: 8,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.06,
    shadowRadius: 3,
    elevation: 1,
  },
  cardEscalated: {
    borderColor: "#C7D2FE",
    backgroundColor: "#F8FAFF",
  },
  badgeEscalated: {
    backgroundColor: "#EEF2FF",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  badgeEscalatedText: {
    fontSize: 10,
    fontFamily: "Inter_700Bold",
    color: "#4F46E5",
  },
  cardValueBold: {
    fontSize: 12.5,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  slaBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "#DCFCE7",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  slaText: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: "#15803D",
  },
  cardActionsRow: {
    flexDirection: "row",
    gap: 10,
    marginTop: 12,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: LINE,
  },
  actionBtnPrimary: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    backgroundColor: BRAND,
    paddingVertical: 8,
    borderRadius: 8,
  },
  actionBtnPrimaryText: {
    fontSize: 11.5,
    fontFamily: "Inter_700Bold",
    color: "#FFFFFF",
  },
  actionBtnSecondary: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: LINE,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
  },
  actionBtnSecondaryText: {
    fontSize: 11.5,
    fontFamily: "Inter_700Bold",
    color: INK,
  },

  cardSuccess: {
    borderColor: "#BBF7D0",
    backgroundColor: "#FCFDFC",
  },
  cardInfo: {
    borderColor: "#BAE6FD",
    backgroundColor: "#FCFDFE",
  },
  cardHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  iconCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  cardTitle: {
    fontSize: 13.5,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  cardSub: {
    fontSize: 11,
    fontFamily: "Inter_500Medium",
    color: MUTED,
  },
  badgeSuccess: {
    backgroundColor: "#DCFCE7",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  badgeSuccessText: {
    fontSize: 10,
    fontFamily: "Inter_700Bold",
    color: "#166534",
  },
  badgeInfo: {
    backgroundColor: "#E0F2FE",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  badgeInfoText: {
    fontSize: 10,
    fontFamily: "Inter_700Bold",
    color: "#0369A1",
  },
  cardDivider: {
    height: 1,
    backgroundColor: LINE,
    marginVertical: 10,
  },
  cardRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginVertical: 3,
  },
  cardLabel: {
    fontSize: 12,
    fontFamily: "Inter_500Medium",
    color: MUTED,
  },
  cardValue: {
    fontSize: 12.5,
    fontFamily: "Inter_600SemiBold",
    color: INK,
  },
  cardValueLarge: {
    fontSize: 15,
    fontFamily: "Inter_700Bold",
    color: BRAND,
  },
  cardLink: {
    fontSize: 12.5,
    fontFamily: "Inter_700Bold",
    color: BRAND,
  },
  ratingBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  ratingText: {
    fontSize: 12,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  cardDescription: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: INK,
    lineHeight: 18,
    marginTop: 6,
  },
  cardFooterNote: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 10,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: LINE,
  },
  cardFooterText: {
    fontSize: 11,
    fontFamily: "Inter_500Medium",
    color: BRAND,
  },

  // Chips
  chipsContainer: {
    paddingVertical: 8,
    backgroundColor: "#FFFFFF",
    borderTopWidth: 1,
    borderTopColor: LINE,
  },
  chipsScroll: {
    paddingHorizontal: 16,
    gap: 8,
  },
  chip: {
    backgroundColor: "#F1F5F9",
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: "#E2E8F0",
  },
  chipHighlight: {
    backgroundColor: "#EEF2FF",
    borderColor: "#C7D2FE",
    flexDirection: "row",
    alignItems: "center",
  },
  chipText: {
    fontSize: 11.5,
    fontFamily: "Inter_600SemiBold",
    color: INK,
  },
  chipTextHighlight: {
    color: "#4F46E5",
  },

  // Input
  inputContainer: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: "#FFFFFF",
    borderTopWidth: 1,
    borderTopColor: LINE,
    gap: 10,
  },
  textInput: {
    flex: 1,
    backgroundColor: "#F8FAF9",
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 24,
    paddingHorizontal: 16,
    paddingVertical: 10,
    fontSize: 13.5,
    fontFamily: "Inter_500Medium",
    color: INK,
  },
  sendButton: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: BRAND,
    alignItems: "center",
    justifyContent: "center",
  },
  sendButtonDisabled: {
    backgroundColor: "#CBD5E1",
  },

  // Modal
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.45)",
    justifyContent: "flex-end",
  },
  modalContent: {
    backgroundColor: "#FFFFFF",
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    maxHeight: "70%",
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
  modalTitle: {
    fontSize: 16,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  bookingPickerCard: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: LINE,
    marginBottom: 10,
    backgroundColor: "#FCFDFC",
  },
  bookingPickerCardActive: {
    borderColor: BRAND,
    backgroundColor: "#F0FDF4",
  },
  bookingPickerTitle: {
    fontSize: 13,
    fontFamily: "Inter_700Bold",
    color: INK,
  },
  pickerStatusBadge: {
    backgroundColor: "#F1F5F9",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  pickerStatusText: {
    fontSize: 9.5,
    fontFamily: "Inter_700Bold",
    color: MUTED,
  },
  bookingPickerSub: {
    fontSize: 12,
    fontFamily: "Inter_500Medium",
    color: MUTED,
    marginTop: 2,
  },
  bookingPickerDate: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    marginTop: 2,
  },
});
