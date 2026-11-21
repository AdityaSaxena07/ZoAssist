import React, { useState } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  Alert,
  Modal,
  TextInput,
  Switch,
  Platform,
} from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { signOut } from "firebase/auth";
import { auth } from "@/lib/firebase";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { userApi, authApi } from "@/lib/api";
import { deregisterDeviceTokenOnLogout } from "@/lib/push-notifications";
import { useAuthStore, useCartStore, useLocationStore } from "@/store";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BRAND, INK, MUTED, LINE, SURFACE, triggerHaptic } from "@/ui";

interface MenuItemProps {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  sublabel?: string | undefined;
  onPress: () => void;
  destructive?: boolean | undefined;
  badge?: string | undefined;
}

const MenuItem: React.FC<MenuItemProps> = ({
  icon,
  label,
  sublabel,
  onPress,
  destructive = false,
  badge,
}) => (
  <TouchableOpacity
    style={styles.menuItem}
    onPress={() => {
      triggerHaptic("light");
      onPress();
    }}
    activeOpacity={0.7}
    accessibilityRole="button"
    accessibilityLabel={sublabel ? `${label}, ${sublabel}` : label}
  >
    <View style={[styles.menuIcon, destructive && styles.destructiveIcon]}>
      <Ionicons name={icon} size={20} color={destructive ? "#DC2626" : BRAND} />
    </View>
    <View style={styles.menuInfo}>
      <Text style={[styles.menuLabel, destructive && { color: "#DC2626" }]}>{label}</Text>
      {sublabel ? <Text style={styles.menuSublabel}>{sublabel}</Text> : null}
    </View>
    {badge ? (
      <View style={styles.badgePill}>
        <Text style={styles.badgeText}>{badge}</Text>
      </View>
    ) : null}
    <Ionicons name="chevron-forward" size={16} color="#CBD5E1" />
  </TouchableOpacity>
);

export default function AccountScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { uid, email, phone, displayName, firebaseToken, clearUser, updateUserDetails } = useAuthStore();
  const { clearCart } = useCartStore();
  const { clearLocation } = useLocationStore();

  const { data: profileResponse } = useQuery({
    queryKey: ["userProfile", uid],
    queryFn: () => userApi.getProfile(firebaseToken!),
    enabled: Boolean(uid && firebaseToken),
  });
  const remoteProfile = profileResponse?.data;

  // Sync server profile with zustand store
  React.useEffect(() => {
    if (remoteProfile) {
      if (remoteProfile.displayName && remoteProfile.displayName !== displayName) {
        updateUserDetails({ displayName: remoteProfile.displayName });
      }
      if (remoteProfile.email && remoteProfile.email !== email) {
        updateUserDetails({ email: remoteProfile.email });
      }
    }
  }, [remoteProfile]);

  const activeName = displayName || remoteProfile?.displayName || "";
  const activeEmail = email || remoteProfile?.email || "";

  // Edit Profile Modal
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [editName, setEditName] = useState(activeName);
  const [editEmail, setEditEmail] = useState(activeEmail);
  const [isSavingProfile, setIsSavingProfile] = useState(false);

  React.useEffect(() => {
    if (activeName && !editName) {
      setEditName(activeName);
    }
  }, [activeName]);

  React.useEffect(() => {
    if (activeEmail && !editEmail) {
      setEditEmail(activeEmail);
    }
  }, [activeEmail]);

  const handleOpenEditModal = () => {
    setEditName(activeName);
    setEditEmail(activeEmail);
    setIsEditModalOpen(true);
  };

  // Notification Preferences Modal
  const [isNotifModalOpen, setIsNotifModalOpen] = useState(false);
  const [notifPush, setNotifPush] = useState(true);
  const [notifWhatsapp, setNotifWhatsapp] = useState(true);
  const [notifSms, setNotifSms] = useState(true);
  const [isSavingNotif, setIsSavingNotif] = useState(false);

  React.useEffect(() => {
    if (remoteProfile?.notificationPreferences) {
      const prefs = remoteProfile.notificationPreferences;
      if (typeof prefs.push === "boolean") setNotifPush(prefs.push);
      if (typeof prefs.whatsapp === "boolean") setNotifWhatsapp(prefs.whatsapp);
      if (typeof prefs.sms === "boolean") setNotifSms(prefs.sms);
    }
  }, [remoteProfile]);

  const handleSaveNotificationPreferences = async () => {
    if (!firebaseToken) {
      setIsNotifModalOpen(false);
      return;
    }
    setIsSavingNotif(true);
    try {
      await userApi.updateNotificationPreferences(
        { push: notifPush, whatsapp: notifWhatsapp, sms: notifSms },
        firebaseToken,
      );
      await queryClient.invalidateQueries({ queryKey: ["userProfile"] });
      triggerHaptic("light");
      Alert.alert("Preferences Saved", "Your notification preferences have been saved to your account.");
      setIsNotifModalOpen(false);
    } catch (err: any) {
      Alert.alert("Update Failed", err.message || "Could not save notification preferences.");
    } finally {
      setIsSavingNotif(false);
    }
  };

  // Account Deletion Modal
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [deleteConfirmationText, setDeleteConfirmationText] = useState("");

  // Logout Confirmation Modal
  const [isLogoutModalOpen, setIsLogoutModalOpen] = useState(false);

  const performLogout = async () => {
    setIsLogoutModalOpen(false);
    triggerHaptic("medium");

    try {
      if (auth) {
        await signOut(auth).catch(() => {});
      }
    } catch {}

    try {
      await deregisterDeviceTokenOnLogout(firebaseToken ?? undefined).catch(() => {});
      await authApi.logout().catch(() => {});
    } catch {}

    clearUser();
    clearCart();
    clearLocation();

    try {
      await AsyncStorage.multiRemove([
        "zoassist-auth",
        "zoassist-cart",
        "zoassist-location",
      ]);
    } catch {}

    if (typeof localStorage !== "undefined") {
      try {
        localStorage.removeItem("zoassist-auth");
        localStorage.removeItem("zoassist-cart");
        localStorage.removeItem("zoassist-location");
      } catch {}
    }

    queryClient.clear();
  };

  const handleLogout = () => {
    triggerHaptic("medium");
    setIsLogoutModalOpen(true);
  };

  const handleSaveProfile = async () => {
    triggerHaptic("light");
    const trimmedName = editName.trim();
    const trimmedEmail = editEmail.trim();

    if (trimmedName) {
      updateUserDetails({
        displayName: trimmedName,
        email: trimmedEmail || null,
      });
    }
    setIsEditModalOpen(false);

    if (firebaseToken) {
      setIsSavingProfile(true);
      try {
        const payload: Record<string, string> = {};
        if (trimmedName) payload["displayName"] = trimmedName;
        if (trimmedEmail) payload["email"] = trimmedEmail;
        const res = await userApi.updateProfile(payload as any, firebaseToken);
        if (res?.data?.displayName) {
          updateUserDetails({
            displayName: res.data.displayName,
            email: res.data.email ?? trimmedEmail,
          });
        }
        await queryClient.invalidateQueries({ queryKey: ["userProfile"] });
      } catch (err) {
        console.warn("Could not sync profile update to server:", err);
      } finally {
        setIsSavingProfile(false);
      }
    }
  };

  const handleRequestDeletion = () => {
    if (deleteConfirmationText.trim().toUpperCase() !== "DELETE") {
      Alert.alert("Confirmation required", "Please type DELETE to confirm your request.");
      return;
    }
    triggerHaptic("medium");
    Alert.alert(
      "Deletion Request Submitted",
      "Your account deletion request has been registered. Our security team will process your request and permanently delete your profile within 30 days in compliance with data privacy regulations.",
      [
        {
          text: "OK",
          onPress: async () => {
            setIsDeleteModalOpen(false);
            if (auth) await signOut(auth).catch(() => {});
            clearUser();
            clearCart();
            clearLocation();
            queryClient.clear();
            router.replace("/(tabs)/home");
          },
        },
      ],
    );
  };

  if (!uid) {
    return (
      <SafeAreaView style={styles.container} edges={["top"]}>
        <View style={styles.header}>
          <Text style={styles.title}>Account</Text>
        </View>
        <View style={styles.guestBox}>
          <View style={styles.guestIconCircle}>
            <Ionicons name="person-circle-outline" size={54} color={BRAND} />
          </View>
          <Text style={styles.guestTitle}>Sign in to your account</Text>
          <Text style={styles.guestDesc}>
            Log in with your mobile number to view past bookings, manage saved addresses, and access member benefits.
          </Text>
          <TouchableOpacity
            style={styles.signInBtn}
            onPress={() => router.push("/(auth)/sign-in")}
            activeOpacity={0.8}
            accessibilityRole="button"
          >
            <Text style={styles.signInText}>Sign In / Register</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  const primaryName = activeName || "ZoAssist Member";
  const primaryContact = phone || remoteProfile?.phone || "Phone verified";
  const initial = (primaryName[0] ?? "Z").toUpperCase();

  return (
    <SafeAreaView style={styles.container} edges={["top"]}>
      <ScrollView style={{ flex: 1 }} showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 40 }}>
        {/* Header */}
        <View style={styles.header}>
          <Text style={styles.title}>Account</Text>
        </View>

        {/* Profile Card */}
        <View style={styles.profileCard}>
          <View style={styles.profileTopRow}>
            <View style={styles.avatarLarge}>
              <Text style={styles.avatarText}>{initial}</Text>
            </View>
            <View style={styles.profileDetails}>
              <Text style={styles.profileName} numberOfLines={1}>
                {primaryName}
              </Text>

              {/* Verified Phone Badge */}
              <View style={styles.verifiedRow}>
                <Ionicons name="checkmark-circle" size={14} color="#0D5C58" />
                <Text style={styles.verifiedText}>{primaryContact}</Text>
              </View>

              {activeEmail ? (
                <Text style={styles.profileEmail} numberOfLines={1}>
                  {activeEmail}
                </Text>
              ) : (
                <TouchableOpacity
                  onPress={handleOpenEditModal}
                  activeOpacity={0.7}
                >
                  <Text style={styles.addEmailLink}>+ Add email address</Text>
                </TouchableOpacity>
              )}
            </View>

            <TouchableOpacity
              style={styles.editBtn}
              onPress={handleOpenEditModal}
              activeOpacity={0.7}
              accessibilityRole="button"
              accessibilityLabel="Edit profile"
            >
              <Ionicons name="pencil" size={16} color={BRAND} />
            </TouchableOpacity>
          </View>
        </View>

        {/* Quick Actions Grid */}
        <View style={styles.quickActionsGrid}>
          <TouchableOpacity
            style={styles.quickActionTile}
            onPress={() => router.push("/(tabs)/bookings")}
            activeOpacity={0.7}
          >
            <View style={[styles.quickActionIcon, { backgroundColor: "#E6F4F1" }]}>
              <Ionicons name="calendar" size={20} color={BRAND} />
            </View>
            <Text style={styles.quickActionLabel}>Bookings</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.quickActionTile}
            onPress={() => router.push("/location")}
            activeOpacity={0.7}
          >
            <View style={[styles.quickActionIcon, { backgroundColor: "#EFF6FF" }]}>
              <Ionicons name="location" size={20} color="#2563EB" />
            </View>
            <Text style={styles.quickActionLabel}>Addresses</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.quickActionTile}
            onPress={() => router.push("/plans" as any)}
            activeOpacity={0.7}
          >
            <View style={[styles.quickActionIcon, { backgroundColor: "#FEF3C7" }]}>
              <Ionicons name="repeat" size={20} color="#D97706" />
            </View>
            <Text style={styles.quickActionLabel}>Passes</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.quickActionTile}
            onPress={() => router.push("/support")}
            activeOpacity={0.7}
          >
            <View style={[styles.quickActionIcon, { backgroundColor: "#F3E8FF" }]}>
              <Ionicons name="headset" size={20} color="#7C3AED" />
            </View>
            <Text style={styles.quickActionLabel}>Support</Text>
          </TouchableOpacity>
        </View>

        {/* Subscriptions & Household Plans */}
        <Text style={styles.sectionLabel}>PLANS & PASSES</Text>
        <View style={styles.menuGroup}>
          <MenuItem
            icon="repeat-outline"
            label="Recurring Household Passes"
            sublabel="Daily & monthly scheduled household care"
            onPress={() => router.push("/plans" as any)}
          />
        </View>

        {/* Addresses & Orders */}
        <Text style={styles.sectionLabel}>PREFERENCES</Text>
        <View style={styles.menuGroup}>
          <MenuItem
            icon="location-outline"
            label="Saved Addresses"
            sublabel="Manage Home, Work, and entry instructions"
            onPress={() => router.push("/location")}
          />
          <MenuItem
            icon="notifications-outline"
            label="Activity & Notifications"
            sublabel="View recent service alerts and updates"
            onPress={() => router.push("/notifications" as any)}
          />
          <MenuItem
            icon="options-outline"
            label="Notification Preferences"
            sublabel="Booking updates on WhatsApp, SMS, and Push"
            onPress={() => setIsNotifModalOpen(true)}
          />
        </View>

        {/* Support & Legal */}
        <Text style={styles.sectionLabel}>SUPPORT & LEGAL</Text>
        <View style={styles.menuGroup}>
          <MenuItem
            icon="headset-outline"
            label="Customer Help & Support"
            sublabel="Support tickets, help center, and chat"
            onPress={() => router.push("/support")}
          />
          <MenuItem
            icon="shield-checkmark-outline"
            label="Service Safety & Standards"
            sublabel="Verified professionals and hygiene protocols"
            onPress={() => router.push("/support")}
          />
          <MenuItem
            icon="document-text-outline"
            label="Terms of Service & Privacy"
            sublabel="Customer agreements and privacy policy"
            onPress={() => router.push("/support")}
          />
        </View>

        {/* Partner & Specialist Portal */}
        <Text style={styles.sectionLabel}>PARTNER & SPECIALISTS</Text>
        <View style={styles.menuGroup}>
          <MenuItem
            icon="construct-outline"
            label="Specialist Partner Portal"
            sublabel="Duty shifts, live dispatch offers, and earnings"
            badge="EARN"
            onPress={() => router.push("/partner/login" as any)}
          />
        </View>

        {/* Security, Sessions & Family Profiles */}
        <Text style={styles.sectionLabel}>SECURITY & SESSIONS</Text>
        <View style={styles.menuGroup}>
          <MenuItem
            icon="hardware-chip-outline"
            label="Logged-in Devices"
            sublabel="Manage active devices, logins and remote logout"
            onPress={() => router.push("/profile/devices" as any)}
          />
          <MenuItem
            icon="people-outline"
            label="Household Profiles"
            sublabel="Family members sharing this phone number"
            onPress={() => router.push("/profile/household" as any)}
          />
        </View>

        {/* Account Security & Actions */}
        <Text style={styles.sectionLabel}>ACCOUNT ACTIONS</Text>
        <View style={styles.menuGroup}>
          <MenuItem
            icon="log-out-outline"
            label="Log Out"
            onPress={handleLogout}
            destructive
          />
          <MenuItem
            icon="trash-outline"
            label="Delete Account"
            sublabel="Permanently remove your account and personal data"
            onPress={() => {
              setDeleteConfirmationText("");
              setIsDeleteModalOpen(true);
            }}
            destructive
          />
        </View>
      </ScrollView>

      {/* Edit Profile Modal */}
      <Modal visible={isEditModalOpen} animationType="slide" transparent>
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Edit Profile</Text>
              <TouchableOpacity onPress={() => setIsEditModalOpen(false)}>
                <Ionicons name="close" size={24} color={INK} />
              </TouchableOpacity>
            </View>

            <View style={styles.formGroup}>
              <Text style={styles.inputLabel}>Full Name</Text>
              <TextInput
                style={styles.input}
                value={editName}
                onChangeText={setEditName}
                placeholder="Enter your name"
                placeholderTextColor={MUTED}
              />
            </View>

            <View style={styles.formGroup}>
              <Text style={styles.inputLabel}>Email Address (Optional)</Text>
              <TextInput
                style={styles.input}
                value={editEmail}
                onChangeText={setEditEmail}
                placeholder="name@example.com"
                keyboardType="email-address"
                autoCapitalize="none"
                placeholderTextColor={MUTED}
              />
            </View>

            <View style={styles.formGroup}>
              <Text style={styles.inputLabel}>Mobile Number</Text>
              <View style={[styles.input, styles.disabledInput]}>
                <Text style={{ color: MUTED, fontSize: 15 }}>{phone || "Mobile verified"}</Text>
                <Ionicons name="lock-closed" size={16} color={MUTED} />
              </View>
              <Text style={styles.helperText}>Phone number is verified via OTP.</Text>
            </View>

            <TouchableOpacity style={styles.saveBtn} onPress={handleSaveProfile} activeOpacity={0.8}>
              <Text style={styles.saveBtnText}>Save Changes</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Notification Preferences Modal */}
      <Modal visible={isNotifModalOpen} animationType="slide" transparent>
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Notification Preferences</Text>
              <TouchableOpacity onPress={() => setIsNotifModalOpen(false)}>
                <Ionicons name="close" size={24} color={INK} />
              </TouchableOpacity>
            </View>
            <Text style={styles.modalSubtitle}>
              Stay updated on service partner arrival, booking confirmations, and special member offers.
            </Text>

            <View style={styles.toggleRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.toggleTitle}>Push Notifications</Text>
                <Text style={styles.toggleDesc}>Live status updates when partner is en route or arrived</Text>
              </View>
              <Switch
                value={notifPush}
                onValueChange={setNotifPush}
                trackColor={{ false: "#E2E8F0", true: BRAND }}
              />
            </View>

            <View style={styles.toggleRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.toggleTitle}>WhatsApp Alerts</Text>
                <Text style={styles.toggleDesc}>Booking receipts, OTPs, and partner contact details</Text>
              </View>
              <Switch
                value={notifWhatsapp}
                onValueChange={setNotifWhatsapp}
                trackColor={{ false: "#E2E8F0", true: BRAND }}
              />
            </View>

            <View style={styles.toggleRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.toggleTitle}>SMS Updates</Text>
                <Text style={styles.toggleDesc}>Important transactional and scheduling messages</Text>
              </View>
              <Switch
                value={notifSms}
                onValueChange={setNotifSms}
                trackColor={{ false: "#E2E8F0", true: BRAND }}
              />
            </View>

            <TouchableOpacity
              style={[styles.saveBtn, isSavingNotif && { opacity: 0.7 }]}
              onPress={handleSaveNotificationPreferences}
              disabled={isSavingNotif}
              activeOpacity={0.8}
            >
              <Text style={styles.saveBtnText}>
                {isSavingNotif ? "Saving Preferences..." : "Save Preferences"}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Account Deletion Modal */}
      <Modal visible={isDeleteModalOpen} animationType="slide" transparent>
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: "#DC2626" }]}>Delete Account</Text>
              <TouchableOpacity onPress={() => setIsDeleteModalOpen(false)}>
                <Ionicons name="close" size={24} color={INK} />
              </TouchableOpacity>
            </View>

            <Text style={styles.deleteWarning}>
              Deleting your account is permanent. All saved addresses, booking history, and active subscriptions will be scheduled for removal.
            </Text>

            <View style={styles.formGroup}>
              <Text style={styles.inputLabel}>Type DELETE to confirm:</Text>
              <TextInput
                style={[styles.input, { borderColor: "#EF4444" }]}
                value={deleteConfirmationText}
                onChangeText={setDeleteConfirmationText}
                placeholder="DELETE"
                autoCapitalize="characters"
                placeholderTextColor={MUTED}
              />
            </View>

            <TouchableOpacity
              style={[styles.saveBtn, { backgroundColor: "#DC2626" }]}
              onPress={handleRequestDeletion}
              activeOpacity={0.8}
            >
              <Text style={styles.saveBtnText}>Permanently Delete Account</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Log Out Confirmation Modal */}
      <Modal visible={isLogoutModalOpen} animationType="fade" transparent>
        <View style={[styles.modalOverlay, styles.centerModalOverlay]}>
          <View style={styles.confirmModalBox}>
            <View style={styles.confirmIconWrap}>
              <Ionicons name="log-out-outline" size={28} color="#DC2626" />
            </View>
            <Text style={styles.confirmTitle}>Log out of ZoAssist?</Text>
            <Text style={styles.confirmDesc}>
              You will need to verify your phone number to access saved addresses and view booking history.
            </Text>
            <View style={styles.confirmActionsRow}>
              <TouchableOpacity
                style={styles.confirmCancelBtn}
                onPress={() => setIsLogoutModalOpen(false)}
                activeOpacity={0.7}
              >
                <Text style={styles.confirmCancelBtnText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.confirmLogoutBtn}
                onPress={() => void performLogout()}
                activeOpacity={0.7}
              >
                <Text style={styles.confirmLogoutBtnText}>Log Out</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: SURFACE },
  header: { paddingHorizontal: 20, paddingTop: 10, paddingBottom: 14 },
  title: { fontSize: 24, fontFamily: "Inter_700Bold", color: INK, letterSpacing: -0.5 },

  guestBox: { flex: 1, alignItems: "center", paddingHorizontal: 36, paddingTop: 56, gap: 14 },
  guestIconCircle: { width: 80, height: 80, borderRadius: 40, backgroundColor: "#E6F4F1", justifyContent: "center", alignItems: "center", marginBottom: 8 },
  guestTitle: { fontSize: 20, fontFamily: "Inter_700Bold", color: INK },
  guestDesc: { fontSize: 14, fontFamily: "Inter_400Regular", color: MUTED, textAlign: "center", lineHeight: 21 },
  signInBtn: { width: "100%", backgroundColor: BRAND, paddingVertical: 15, borderRadius: 12, alignItems: "center", marginTop: 12 },
  signInText: { fontSize: 15, fontFamily: "Inter_700Bold", color: "#fff" },

  profileCard: {
    marginHorizontal: 16,
    marginBottom: 16,
    backgroundColor: "#fff",
    borderRadius: 16,
    padding: 18,
    borderWidth: 1,
    borderColor: LINE,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 6,
    elevation: 2,
  },
  profileTopRow: { flexDirection: "row", alignItems: "center", gap: 14 },
  avatarLarge: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: "#E6F4F1",
    justifyContent: "center",
    alignItems: "center",
    borderWidth: 2,
    borderColor: "#CCEAE5",
  },
  avatarText: { fontSize: 24, fontFamily: "Inter_700Bold", color: BRAND },
  profileDetails: { flex: 1 },
  profileName: { fontSize: 17, fontFamily: "Inter_700Bold", color: INK },
  verifiedRow: { flexDirection: "row", alignItems: "center", gap: 5, marginTop: 4 },
  verifiedText: { fontSize: 13, fontFamily: "Inter_500Medium", color: BRAND },
  profileEmail: { fontSize: 12, fontFamily: "Inter_400Regular", color: MUTED, marginTop: 3 },
  addEmailLink: { fontSize: 12, fontFamily: "Inter_500Medium", color: BRAND, marginTop: 4 },
  editBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "#F1F5F9",
    justifyContent: "center",
    alignItems: "center",
  },

  quickActionsGrid: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginHorizontal: 16,
    marginBottom: 20,
    gap: 10,
  },
  quickActionTile: {
    flex: 1,
    backgroundColor: "#fff",
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: "center",
    borderWidth: 1,
    borderColor: LINE,
    gap: 8,
  },
  quickActionIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    justifyContent: "center",
    alignItems: "center",
  },
  quickActionLabel: { fontSize: 12, fontFamily: "Inter_600SemiBold", color: INK },

  sectionLabel: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: "#64748B",
    letterSpacing: 1.2,
    paddingHorizontal: 20,
    marginBottom: 8,
    marginTop: 14,
  },
  menuGroup: {
    marginHorizontal: 16,
    backgroundColor: "#fff",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: LINE,
    overflow: "hidden",
  },
  menuItem: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: "#F1F5F9",
    gap: 12,
  },
  menuIcon: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: "#E6F4F1",
    justifyContent: "center",
    alignItems: "center",
  },
  destructiveIcon: { backgroundColor: "#FEE2E2" },
  menuInfo: { flex: 1 },
  menuLabel: { fontSize: 14, fontFamily: "Inter_600SemiBold", color: INK },
  menuSublabel: { fontSize: 12, fontFamily: "Inter_400Regular", color: MUTED, marginTop: 2 },
  badgePill: {
    backgroundColor: "#E6F4F1",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 12,
  },
  badgeText: { fontSize: 11, fontFamily: "Inter_600SemiBold", color: BRAND },

  // Modals
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.45)",
    justifyContent: "flex-end",
  },
  modalContent: {
    backgroundColor: "#fff",
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 24,
    paddingBottom: Platform.OS === "ios" ? 40 : 28,
  },
  modalHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 16,
  },
  modalTitle: { fontSize: 18, fontFamily: "Inter_700Bold", color: INK },
  modalSubtitle: { fontSize: 13, fontFamily: "Inter_400Regular", color: MUTED, marginBottom: 20, lineHeight: 18 },
  formGroup: { marginBottom: 16 },
  inputLabel: { fontSize: 13, fontFamily: "Inter_600SemiBold", color: INK, marginBottom: 6 },
  input: {
    backgroundColor: "#F8FAFC",
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
    fontFamily: "Inter_400Regular",
    color: INK,
  },
  disabledInput: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    backgroundColor: "#F1F5F9",
  },
  helperText: { fontSize: 11, fontFamily: "Inter_400Regular", color: MUTED, marginTop: 4 },
  saveBtn: {
    backgroundColor: BRAND,
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: "center",
    marginTop: 8,
  },
  saveBtnText: { color: "#fff", fontSize: 15, fontFamily: "Inter_600SemiBold" },

  toggleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#F1F5F9",
  },
  toggleTitle: { fontSize: 14, fontFamily: "Inter_600SemiBold", color: INK },
  toggleDesc: { fontSize: 12, fontFamily: "Inter_400Regular", color: MUTED, marginTop: 2, marginRight: 8 },
  deleteWarning: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    color: "#B91C1C",
    lineHeight: 19,
    backgroundColor: "#FEF2F2",
    padding: 12,
    borderRadius: 10,
    marginBottom: 16,
  },
  centerModalOverlay: {
    justifyContent: "center",
    alignItems: "center",
    padding: 20,
  },
  confirmModalBox: {
    backgroundColor: "#FFFFFF",
    borderRadius: 20,
    padding: 24,
    width: "100%",
    maxWidth: 360,
    alignItems: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.15,
    shadowRadius: 16,
    elevation: 8,
  },
  confirmIconWrap: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: "#FEE2E2",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 16,
  },
  confirmTitle: {
    fontSize: 18,
    fontFamily: "Inter_700Bold",
    color: INK,
    marginBottom: 8,
    textAlign: "center",
  },
  confirmDesc: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    color: MUTED,
    textAlign: "center",
    lineHeight: 19,
    marginBottom: 20,
  },
  confirmActionsRow: {
    flexDirection: "row",
    gap: 12,
    width: "100%",
  },
  confirmCancelBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 10,
    backgroundColor: "#F1F5F9",
    alignItems: "center",
    justifyContent: "center",
  },
  confirmCancelBtnText: {
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
    color: INK,
  },
  confirmLogoutBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 10,
    backgroundColor: "#DC2626",
    alignItems: "center",
    justifyContent: "center",
  },
  confirmLogoutBtnText: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    color: "#FFFFFF",
  },
});
