import React, { useState } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  ActivityIndicator,
  Alert,
  Modal,
  Platform,
} from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { authApi } from "@/lib/api";
import { useAuthStore } from "@/store";
import { BRAND, INK, MUTED, LINE, SURFACE, triggerHaptic } from "@/ui";

interface SessionItem {
  sessionId: string;
  deviceId: string;
  platform: string;
  deviceModel: string;
  appVersion: string;
  ipAddress: string;
  lastActiveAt: string;
  createdAt: string;
  isCurrentSession: boolean;
}

function formatRelativeTime(dateStr: string): string {
  try {
    const diffMs = Date.now() - new Date(dateStr).getTime();
    const diffMins = Math.floor(diffMs / (60 * 1000));
    const diffHours = Math.floor(diffMins / 60);
    const diffDays = Math.floor(diffHours / 24);

    if (diffMins < 2) return "Active now";
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    if (diffDays === 1) return "Yesterday";
    return `${diffDays} days ago`;
  } catch {
    return "Recently";
  }
}

function getPlatformIcon(platform: string): keyof typeof Ionicons.glyphMap {
  const p = (platform || "").toLowerCase();
  if (p.includes("ios") || p.includes("iphone") || p.includes("ipad") || p.includes("apple")) {
    return "logo-apple";
  }
  if (p.includes("android")) {
    return "logo-android";
  }
  if (p.includes("web") || p.includes("chrome") || p.includes("safari")) {
    return "globe-outline";
  }
  return "hardware-chip-outline";
}

export default function LoggedInDevicesScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { firebaseToken, clearUser, sessionId: currentSessionId } = useAuthStore();

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [isLogoutAllModalOpen, setIsLogoutAllModalOpen] = useState(false);
  const [isRevokingSingle, setIsRevokingSingle] = useState<string | null>(null);

  // Fetch active sessions
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["authSessions", firebaseToken],
    queryFn: () => authApi.getSessions(firebaseToken!),
    enabled: Boolean(firebaseToken),
  });

  const rawSessions = data?.data?.sessions ?? [];
  // Ensure current session is marked accurately
  const sessions: SessionItem[] = rawSessions.map((s) => ({
    ...s,
    isCurrentSession: s.isCurrentSession || (Boolean(currentSessionId) && s.sessionId === currentSessionId),
  }));

  // Toggle selection for bulk logout
  const toggleSelect = (sessionId: string) => {
    triggerHaptic("light");
    setSelectedIds((prev) =>
      prev.includes(sessionId) ? prev.filter((id) => id !== sessionId) : [...prev, sessionId],
    );
  };

  // Revoke selected sessions
  const revokeSelectedMutation = useMutation({
    mutationFn: (ids: string[]) => authApi.revokeMultipleSessions(ids, firebaseToken!),
    onSuccess: (res, variables) => {
      triggerHaptic("success");
      setSelectedIds([]);
      queryClient.invalidateQueries({ queryKey: ["authSessions"] });
      // If the current session was among the revoked, sign out locally
      if (variables.some((id) => sessions.find((s) => s.sessionId === id)?.isCurrentSession)) {
        clearUser();
        router.replace("/(auth)/sign-in");
        return;
      }
      Alert.alert("Sessions Revoked", res.data.message);
    },
    onError: (err: any) => {
      Alert.alert("Revocation Failed", err?.message || "Could not log out selected devices.");
    },
  });

  // Revoke all sessions
  const revokeAllMutation = useMutation({
    mutationFn: () => authApi.revokeAllSessions(firebaseToken!),
    onSuccess: () => {
      triggerHaptic("success");
      setIsLogoutAllModalOpen(false);
      clearUser();
      Alert.alert(
        "Logged Out Everywhere",
        "All active device sessions have been revoked. Please sign in again to continue.",
        [
          {
            text: "Sign In",
            onPress: () => router.replace("/(auth)/sign-in"),
          },
        ],
      );
    },
    onError: (err: any) => {
      Alert.alert("Failed", err?.message || "Could not revoke all sessions.");
    },
  });

  // Revoke single session
  const handleRevokeSingle = async (sess: SessionItem) => {
    triggerHaptic("light");
    setIsRevokingSingle(sess.sessionId);
    try {
      await authApi.revokeSession(sess.sessionId, firebaseToken!);
      queryClient.invalidateQueries({ queryKey: ["authSessions"] });
      if (sess.isCurrentSession) {
        clearUser();
        router.replace("/(auth)/sign-in");
      }
    } catch (err: any) {
      Alert.alert("Revocation Failed", err?.message || "Could not revoke session.");
    } finally {
      setIsRevokingSingle(null);
    }
  };

  const handleLogoutCurrentDevice = () => {
    Alert.alert(
      "Log Out This Device",
      "Are you sure you want to log out from this device?",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Log Out",
          style: "destructive",
          onPress: async () => {
            const current = sessions.find((s) => s.isCurrentSession);
            if (current) {
              await handleRevokeSingle(current);
            } else {
              await authApi.logout(firebaseToken ?? undefined).catch(() => {});
              clearUser();
              router.replace("/(auth)/sign-in");
            }
          },
        },
      ],
    );
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={["top", "bottom"]}>
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity
          style={styles.backButton}
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel="Back"
        >
          <Ionicons name="arrow-back" size={22} color={INK} />
        </TouchableOpacity>
        <View style={styles.headerTitleContainer}>
          <Text style={styles.headerTitle}>Logged-in Devices</Text>
          <Text style={styles.headerSubtitle}>Security & active session control</Text>
        </View>
        <TouchableOpacity
          style={styles.refreshButton}
          onPress={() => refetch()}
          disabled={isLoading}
        >
          <Ionicons name="refresh" size={20} color={BRAND} />
        </TouchableOpacity>
      </View>

      <ScrollView contentContainerStyle={styles.scrollContent}>
        {/* Info Banner */}
        <View style={styles.infoBanner}>
          <Ionicons name="shield-checkmark" size={20} color={BRAND} style={{ marginTop: 2 }} />
          <View style={{ flex: 1, marginLeft: 10 }}>
            <Text style={styles.infoBannerTitle}>User-Controlled Device Security</Text>
            <Text style={styles.infoBannerText}>
              Review hardware devices currently logged into your ZoAssist account. You can revoke specific sessions or sign out everywhere.
            </Text>
          </View>
        </View>

        {/* Sessions List */}
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>ACTIVE SESSIONS ({sessions.length})</Text>
          {sessions.length > 1 && (
            <TouchableOpacity
              onPress={() => {
                if (selectedIds.length === sessions.length) {
                  setSelectedIds([]);
                } else {
                  setSelectedIds(sessions.map((s) => s.sessionId));
                }
              }}
            >
              <Text style={styles.selectAllText}>
                {selectedIds.length === sessions.length ? "Deselect All" : "Select All"}
              </Text>
            </TouchableOpacity>
          )}
        </View>

        {isLoading ? (
          <View style={styles.loadingBox}>
            <ActivityIndicator size="small" color={BRAND} />
            <Text style={styles.loadingText}>Fetching active sessions...</Text>
          </View>
        ) : isError ? (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>Unable to load devices.</Text>
            <TouchableOpacity style={styles.retryBtn} onPress={() => refetch()}>
              <Text style={styles.retryBtnText}>Retry</Text>
            </TouchableOpacity>
          </View>
        ) : sessions.length === 0 ? (
          <View style={styles.emptyBox}>
            <Ionicons name="phone-portrait-outline" size={40} color={MUTED} />
            <Text style={styles.emptyText}>No active sessions found.</Text>
          </View>
        ) : (
          sessions.map((sess) => {
            const isSelected = selectedIds.includes(sess.sessionId);
            const isRevoking = isRevokingSingle === sess.sessionId;

            return (
              <View
                key={sess.sessionId}
                style={[
                  styles.deviceCard,
                  sess.isCurrentSession && styles.currentDeviceCard,
                  isSelected && styles.selectedDeviceCard,
                ]}
              >
                {/* Select Checkbox */}
                <TouchableOpacity
                  style={styles.checkboxContainer}
                  onPress={() => toggleSelect(sess.sessionId)}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: isSelected }}
                >
                  <View style={[styles.checkbox, isSelected && styles.checkboxActive]}>
                    {isSelected && <Ionicons name="checkmark" size={14} color="#FFF" />}
                  </View>
                </TouchableOpacity>

                {/* Device Icon */}
                <View
                  style={[
                    styles.deviceIconBox,
                    sess.isCurrentSession ? styles.currentDeviceIconBox : null,
                  ]}
                >
                  <Ionicons
                    name={getPlatformIcon(sess.platform)}
                    size={22}
                    color={sess.isCurrentSession ? "#FFF" : BRAND}
                  />
                </View>

                {/* Device Details */}
                <View style={styles.deviceInfo}>
                  <View style={styles.deviceTitleRow}>
                    <Text style={styles.deviceModel} numberOfLines={1}>
                      {sess.deviceModel || "Unknown Device"}
                    </Text>
                    {sess.isCurrentSession && (
                      <View style={styles.currentBadge}>
                        <Text style={styles.currentBadgeText}>THIS DEVICE</Text>
                      </View>
                    )}
                  </View>

                  <Text style={styles.deviceSubtext}>
                    {formatRelativeTime(sess.lastActiveAt)} •{" "}
                    {sess.platform.toUpperCase()}
                  </Text>
                  <Text style={styles.deviceMeta}>
                    Logged in: {new Date(sess.createdAt).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })}
                  </Text>
                </View>

                {/* Single Revoke Button */}
                <TouchableOpacity
                  style={styles.singleRevokeBtn}
                  onPress={() => handleRevokeSingle(sess)}
                  disabled={isRevoking}
                  accessibilityRole="button"
                  accessibilityLabel={`Log out ${sess.deviceModel}`}
                >
                  {isRevoking ? (
                    <ActivityIndicator size="small" color="#DC2626" />
                  ) : (
                    <Ionicons name="log-out-outline" size={18} color="#DC2626" />
                  )}
                </TouchableOpacity>
              </View>
            );
          })
        )}

        {/* Action Controls */}
        <View style={styles.actionsContainer}>
          {/* Action 1: Log out Selected Devices */}
          {selectedIds.length > 0 && (
            <TouchableOpacity
              style={[styles.btn, styles.btnSelectedLogout]}
              onPress={() => revokeSelectedMutation.mutate(selectedIds)}
              disabled={revokeSelectedMutation.isPending}
            >
              {revokeSelectedMutation.isPending ? (
                <ActivityIndicator size="small" color="#FFF" />
              ) : (
                <>
                  <Ionicons name="trash-outline" size={18} color="#FFF" style={{ marginRight: 6 }} />
                  <Text style={styles.btnSelectedLogoutText}>
                    Log Out Selected ({selectedIds.length}) Devices
                  </Text>
                </>
              )}
            </TouchableOpacity>
          )}

          {/* Action 2: Log out this device */}
          <TouchableOpacity
            style={[styles.btn, styles.btnCurrentLogout]}
            onPress={handleLogoutCurrentDevice}
          >
            <Ionicons name="exit-outline" size={18} color={BRAND} style={{ marginRight: 6 }} />
            <Text style={styles.btnCurrentLogoutText}>Log Out This Device</Text>
          </TouchableOpacity>

          {/* Action 3: Log out all devices */}
          <TouchableOpacity
            style={[styles.btn, styles.btnAllLogout]}
            onPress={() => setIsLogoutAllModalOpen(true)}
          >
            <Ionicons name="power-outline" size={18} color="#DC2626" style={{ marginRight: 6 }} />
            <Text style={styles.btnAllLogoutText}>Log Out All Devices</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>

      {/* Confirmation Modal for Log Out All */}
      <Modal visible={isLogoutAllModalOpen} animationType="fade" transparent>
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <View style={styles.modalAlertIcon}>
              <Ionicons name="warning" size={32} color="#DC2626" />
            </View>
            <Text style={styles.modalTitle}>Log Out All Devices?</Text>
            <Text style={styles.modalDescription}>
              This will revoke all active sessions across all phones, tablets, and web browsers, including this current device. You will need to sign in again with your phone number to access ZoAssist.
            </Text>

            <View style={styles.modalButtonRow}>
              <TouchableOpacity
                style={[styles.modalBtn, styles.modalBtnCancel]}
                onPress={() => setIsLogoutAllModalOpen(false)}
                disabled={revokeAllMutation.isPending}
              >
                <Text style={styles.modalBtnCancelText}>Cancel</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.modalBtn, styles.modalBtnConfirm]}
                onPress={() => revokeAllMutation.mutate()}
                disabled={revokeAllMutation.isPending}
              >
                {revokeAllMutation.isPending ? (
                  <ActivityIndicator size="small" color="#FFF" />
                ) : (
                  <Text style={styles.modalBtnConfirmText}>Revoke All</Text>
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
  safeArea: {
    flex: 1,
    backgroundColor: "#F8F9FA",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: "#FFF",
    borderBottomWidth: 1,
    borderBottomColor: LINE,
  },
  backButton: {
    padding: 6,
    borderRadius: 8,
  },
  headerTitleContainer: {
    flex: 1,
    marginLeft: 8,
  },
  headerTitle: {
    fontSize: 17,
    fontWeight: "700",
    color: INK,
  },
  headerSubtitle: {
    fontSize: 12,
    color: MUTED,
    marginTop: 1,
  },
  refreshButton: {
    padding: 6,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 40,
  },
  infoBanner: {
    flexDirection: "row",
    backgroundColor: "#E6F4F1",
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#BFE3DC",
    marginBottom: 20,
  },
  infoBannerTitle: {
    fontSize: 13,
    fontWeight: "700",
    color: BRAND,
    marginBottom: 2,
  },
  infoBannerText: {
    fontSize: 12,
    color: "#2C4A47",
    lineHeight: 17,
  },
  sectionHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 10,
    marginTop: 6,
    paddingHorizontal: 2,
  },
  sectionTitle: {
    fontSize: 11,
    fontWeight: "800",
    color: MUTED,
    letterSpacing: 0.6,
  },
  selectAllText: {
    fontSize: 12,
    fontWeight: "600",
    color: BRAND,
  },
  loadingBox: {
    padding: 30,
    alignItems: "center",
  },
  loadingText: {
    fontSize: 13,
    color: MUTED,
    marginTop: 8,
  },
  errorBox: {
    padding: 24,
    alignItems: "center",
    backgroundColor: "#FFF",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: LINE,
  },
  errorText: {
    fontSize: 13,
    color: "#DC2626",
    marginBottom: 10,
  },
  retryBtn: {
    backgroundColor: BRAND,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 8,
  },
  retryBtnText: {
    color: "#FFF",
    fontSize: 12,
    fontWeight: "600",
  },
  emptyBox: {
    padding: 40,
    alignItems: "center",
    backgroundColor: "#FFF",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: LINE,
  },
  emptyText: {
    fontSize: 14,
    color: MUTED,
    marginTop: 10,
  },
  deviceCard: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FFF",
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: LINE,
    marginBottom: 10,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.03,
    shadowRadius: 2,
    elevation: 1,
  },
  currentDeviceCard: {
    borderColor: BRAND,
    backgroundColor: "#FBFCFC",
  },
  selectedDeviceCard: {
    borderColor: BRAND,
    backgroundColor: "#F2FAF8",
  },
  checkboxContainer: {
    marginRight: 10,
    padding: 2,
  },
  checkbox: {
    width: 20,
    height: 20,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: "#CBD5E1",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#FFF",
  },
  checkboxActive: {
    backgroundColor: BRAND,
    borderColor: BRAND,
  },
  deviceIconBox: {
    width: 40,
    height: 40,
    borderRadius: 10,
    backgroundColor: "#F1F5F9",
    alignItems: "center",
    justifyContent: "center",
    marginRight: 12,
  },
  currentDeviceIconBox: {
    backgroundColor: BRAND,
  },
  deviceInfo: {
    flex: 1,
  },
  deviceTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
  },
  deviceModel: {
    fontSize: 14,
    fontWeight: "700",
    color: INK,
  },
  currentBadge: {
    backgroundColor: "#DCFCE7",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  currentBadgeText: {
    fontSize: 9,
    fontWeight: "800",
    color: "#15803D",
    letterSpacing: 0.4,
  },
  deviceSubtext: {
    fontSize: 12,
    color: MUTED,
    marginTop: 2,
    fontWeight: "500",
  },
  deviceMeta: {
    fontSize: 11,
    color: "#94A3B8",
    marginTop: 2,
  },
  singleRevokeBtn: {
    padding: 8,
    borderRadius: 8,
    backgroundColor: "#FEE2E2",
    marginLeft: 8,
  },
  actionsContainer: {
    marginTop: 20,
    gap: 10,
  },
  btn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 13,
    paddingHorizontal: 16,
    borderRadius: 12,
  },
  btnSelectedLogout: {
    backgroundColor: "#DC2626",
  },
  btnSelectedLogoutText: {
    color: "#FFF",
    fontSize: 14,
    fontWeight: "700",
  },
  btnCurrentLogout: {
    backgroundColor: "#FFF",
    borderWidth: 1,
    borderColor: BRAND,
  },
  btnCurrentLogoutText: {
    color: BRAND,
    fontSize: 14,
    fontWeight: "700",
  },
  btnAllLogout: {
    backgroundColor: "#FFF",
    borderWidth: 1,
    borderColor: "#FECACA",
  },
  btnAllLogoutText: {
    color: "#DC2626",
    fontSize: 14,
    fontWeight: "700",
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(15, 23, 42, 0.5)",
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  modalCard: {
    width: "100%",
    maxWidth: 400,
    backgroundColor: "#FFF",
    borderRadius: 20,
    padding: 24,
    alignItems: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.15,
    shadowRadius: 15,
    elevation: 8,
  },
  modalAlertIcon: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: "#FEE2E2",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 16,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: "800",
    color: INK,
    marginBottom: 8,
    textAlign: "center",
  },
  modalDescription: {
    fontSize: 13,
    color: MUTED,
    textAlign: "center",
    lineHeight: 19,
    marginBottom: 20,
  },
  modalButtonRow: {
    flexDirection: "row",
    gap: 12,
    width: "100%",
  },
  modalBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  modalBtnCancel: {
    backgroundColor: "#F1F5F9",
  },
  modalBtnCancelText: {
    color: INK,
    fontWeight: "600",
    fontSize: 14,
  },
  modalBtnConfirm: {
    backgroundColor: "#DC2626",
  },
  modalBtnConfirmText: {
    color: "#FFF",
    fontWeight: "700",
    fontSize: 14,
  },
});
