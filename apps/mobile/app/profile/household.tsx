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
  TextInput,
} from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { authApi } from "@/lib/api";
import { useAuthStore } from "@/store";
import { BRAND, INK, MUTED, LINE, SURFACE, triggerHaptic } from "@/ui";

export default function HouseholdProfilesScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { firebaseToken, uid: currentUid, setAuthSession, phone } = useAuthStore();

  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [newProfileName, setNewProfileName] = useState("");

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["householdProfiles", firebaseToken],
    queryFn: () => authApi.getHouseholdProfiles(firebaseToken!),
    enabled: Boolean(firebaseToken),
  });

  const profiles = data?.data?.profiles ?? [];

  // Switch Profile Mutation
  const switchProfileMutation = useMutation({
    mutationFn: (targetUid: string) => authApi.selectProfile(targetUid, firebaseToken!),
    onSuccess: (res) => {
      triggerHaptic("success");
      setAuthSession(res.data);
      queryClient.invalidateQueries();
      Alert.alert(
        "Profile Switched",
        `You are now signed in as ${res.data.user.displayName}.`,
        [{ text: "OK", onPress: () => router.replace("/(tabs)/account") }],
      );
    },
    onError: (err: any) => {
      Alert.alert("Failed", err?.message || "Could not switch profile.");
    },
  });

  // Create Family Member Mutation
  const createProfileMutation = useMutation({
    mutationFn: (name: string) => authApi.createHouseholdProfile(name, firebaseToken!),
    onSuccess: (res) => {
      triggerHaptic("success");
      setIsAddModalOpen(false);
      setNewProfileName("");
      setAuthSession(res.data);
      queryClient.invalidateQueries();
      Alert.alert(
        "Profile Created",
        `Created family profile "${res.data.user.displayName}". Switched to this profile.`,
        [{ text: "OK", onPress: () => router.replace("/(tabs)/account") }],
      );
    },
    onError: (err: any) => {
      Alert.alert("Failed", err?.message || "Could not create family profile.");
    },
  });

  const handleAddProfile = () => {
    if (!newProfileName.trim()) {
      Alert.alert("Name Required", "Please enter a name for the family member profile.");
      return;
    }
    createProfileMutation.mutate(newProfileName.trim());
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
          <Text style={styles.headerTitle}>Household Profiles</Text>
          <Text style={styles.headerSubtitle}>Shared phone ({phone || "Verified"})</Text>
        </View>
        <TouchableOpacity
          style={styles.addButton}
          onPress={() => setIsAddModalOpen(true)}
        >
          <Ionicons name="person-add" size={20} color={BRAND} />
        </TouchableOpacity>
      </View>

      <ScrollView contentContainerStyle={styles.scrollContent}>
        {/* Info Banner */}
        <View style={styles.infoBanner}>
          <Ionicons name="people" size={20} color={BRAND} style={{ marginTop: 2 }} />
          <View style={{ flex: 1, marginLeft: 10 }}>
            <Text style={styles.infoBannerTitle}>Shared Phone & Family Profiles</Text>
            <Text style={styles.infoBannerText}>
              Multiple family members can share this verified phone number while maintaining completely separate bookings, addresses, and carts.
            </Text>
          </View>
        </View>

        <Text style={styles.sectionTitle}>FAMILY PROFILES ({profiles.length})</Text>

        {isLoading ? (
          <View style={styles.loadingBox}>
            <ActivityIndicator size="small" color={BRAND} />
            <Text style={styles.loadingText}>Loading household profiles...</Text>
          </View>
        ) : isError ? (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>Could not load profiles.</Text>
            <TouchableOpacity style={styles.retryBtn} onPress={() => refetch()}>
              <Text style={styles.retryBtnText}>Retry</Text>
            </TouchableOpacity>
          </View>
        ) : (
          profiles.map((p) => {
            const isCurrent = p.uid === currentUid;
            return (
              <View
                key={p.uid}
                style={[styles.profileCard, isCurrent && styles.activeProfileCard]}
              >
                <View style={[styles.avatarBox, isCurrent && styles.activeAvatarBox]}>
                  <Text style={[styles.avatarInitial, isCurrent && styles.activeAvatarInitial]}>
                    {(p.displayName || "U")[0]?.toUpperCase()}
                  </Text>
                </View>

                <View style={styles.profileInfo}>
                  <View style={styles.nameRow}>
                    <Text style={styles.displayName}>{p.displayName}</Text>
                    {p.isPrimaryAccount && (
                      <View style={styles.primaryBadge}>
                        <Text style={styles.primaryBadgeText}>PRIMARY</Text>
                      </View>
                    )}
                    {isCurrent && (
                      <View style={styles.currentBadge}>
                        <Text style={styles.currentBadgeText}>ACTIVE</Text>
                      </View>
                    )}
                  </View>
                  <Text style={styles.profileSubtext}>
                    {p.profileType === "FAMILY_MEMBER" ? "Family Member" : "Individual Account"}
                  </Text>
                </View>

                {!isCurrent && (
                  <TouchableOpacity
                    style={styles.switchBtn}
                    onPress={() => switchProfileMutation.mutate(p.uid)}
                    disabled={switchProfileMutation.isPending}
                  >
                    {switchProfileMutation.isPending ? (
                      <ActivityIndicator size="small" color={BRAND} />
                    ) : (
                      <Text style={styles.switchBtnText}>Switch</Text>
                    )}
                  </TouchableOpacity>
                )}
              </View>
            );
          })
        )}

        <TouchableOpacity
          style={styles.addProfileBtn}
          onPress={() => setIsAddModalOpen(true)}
        >
          <Ionicons name="add-circle-outline" size={20} color={BRAND} style={{ marginRight: 6 }} />
          <Text style={styles.addProfileBtnText}>Add Family Member Profile</Text>
        </TouchableOpacity>
      </ScrollView>

      {/* Add Profile Modal */}
      <Modal visible={isAddModalOpen} animationType="slide" transparent>
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Add Family Member</Text>
              <TouchableOpacity onPress={() => setIsAddModalOpen(false)}>
                <Ionicons name="close" size={24} color={INK} />
              </TouchableOpacity>
            </View>

            <Text style={styles.modalDescription}>
              Create an independent profile for a family member under your verified phone number ({phone}).
            </Text>

            <View style={styles.inputGroup}>
              <Text style={styles.inputLabel}>Family Member Name</Text>
              <TextInput
                style={styles.textInput}
                value={newProfileName}
                onChangeText={setNewProfileName}
                placeholder="e.g. Priya Sharma (Mom)"
                placeholderTextColor={MUTED}
                autoFocus
              />
            </View>

            <TouchableOpacity
              style={styles.submitBtn}
              onPress={handleAddProfile}
              disabled={createProfileMutation.isPending}
            >
              {createProfileMutation.isPending ? (
                <ActivityIndicator size="small" color="#FFF" />
              ) : (
                <Text style={styles.submitBtnText}>Create Profile</Text>
              )}
            </TouchableOpacity>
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
  addButton: {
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
  sectionTitle: {
    fontSize: 11,
    fontWeight: "800",
    color: MUTED,
    letterSpacing: 0.6,
    marginBottom: 10,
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
  profileCard: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FFF",
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: LINE,
    marginBottom: 10,
  },
  activeProfileCard: {
    borderColor: BRAND,
    backgroundColor: "#F2FAF8",
  },
  avatarBox: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "#F1F5F9",
    alignItems: "center",
    justifyContent: "center",
    marginRight: 12,
  },
  activeAvatarBox: {
    backgroundColor: BRAND,
  },
  avatarInitial: {
    fontSize: 18,
    fontWeight: "800",
    color: BRAND,
  },
  activeAvatarInitial: {
    color: "#FFF",
  },
  profileInfo: {
    flex: 1,
  },
  nameRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexWrap: "wrap",
  },
  displayName: {
    fontSize: 15,
    fontWeight: "700",
    color: INK,
  },
  primaryBadge: {
    backgroundColor: "#E0E7FF",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  primaryBadgeText: {
    fontSize: 9,
    fontWeight: "800",
    color: "#4338CA",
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
  },
  profileSubtext: {
    fontSize: 12,
    color: MUTED,
    marginTop: 2,
  },
  switchBtn: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: BRAND,
    backgroundColor: "#FFF",
  },
  switchBtnText: {
    fontSize: 13,
    fontWeight: "700",
    color: BRAND,
  },
  addProfileBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 14,
    backgroundColor: "#FFF",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: LINE,
    marginTop: 10,
  },
  addProfileBtnText: {
    fontSize: 14,
    fontWeight: "700",
    color: BRAND,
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
    maxWidth: 440,
    backgroundColor: "#FFF",
    borderRadius: 20,
    padding: 22,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.15,
    shadowRadius: 15,
    elevation: 8,
  },
  modalHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 8,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: "800",
    color: INK,
  },
  modalDescription: {
    fontSize: 13,
    color: MUTED,
    lineHeight: 18,
    marginBottom: 16,
  },
  inputGroup: {
    marginBottom: 20,
  },
  inputLabel: {
    fontSize: 12,
    fontWeight: "700",
    color: INK,
    marginBottom: 6,
  },
  textInput: {
    height: 46,
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 10,
    paddingHorizontal: 14,
    fontSize: 14,
    color: INK,
    backgroundColor: "#FFF",
  },
  submitBtn: {
    backgroundColor: BRAND,
    paddingVertical: 13,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  submitBtnText: {
    color: "#FFF",
    fontSize: 14,
    fontWeight: "700",
  },
});
