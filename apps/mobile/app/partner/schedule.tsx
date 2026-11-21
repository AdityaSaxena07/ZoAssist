import React, { useState, useEffect, useCallback } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Switch,
  ActivityIndicator,
  Alert,
  Modal,
  TextInput,
  Platform,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import {
  partnerApi,
  type WorkerWeeklyShift,
  type WorkerDateOverride,
  type WorkerScheduleData,
  type WorkerSlotReservationItem,
} from "@/lib/api";
import { usePartnerStore } from "@/store";
import { BRAND, INK, LINE, MUTED } from "@/ui";

const DAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

export default function PartnerScheduleScreen() {
  const router = useRouter();
  const { partnerToken } = usePartnerStore();

  const [activeTab, setActiveTab] = useState<"SHIFTS" | "OVERRIDES" | "RESERVATIONS">("SHIFTS");
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Schedule state
  const [schedule, setSchedule] = useState<WorkerScheduleData | null>(null);
  const [weeklyShifts, setWeeklyShifts] = useState<WorkerWeeklyShift[]>([]);
  const [bufferMinutes, setBufferMinutes] = useState(15);
  const [maxDailyBookings, setMaxDailyBookings] = useState(6);

  // Date Overrides state
  const [isAddOverrideOpen, setIsAddOverrideOpen] = useState(false);
  const [overrideDate, setOverrideDate] = useState("");
  const [overrideType, setOverrideType] = useState<"LEAVE" | "HOLIDAY" | "OFF" | "CUSTOM_HOURS">("LEAVE");
  const [overrideReason, setOverrideReason] = useState("");

  // Reservations state
  const [selectedDate, setSelectedDate] = useState(() => {
    const today = new Date();
    return today.toISOString().split("T")[0]!;
  });
  const [reservations, setReservations] = useState<WorkerSlotReservationItem[]>([]);
  const [isLoadingReservations, setIsLoadingReservations] = useState(false);

  // Fetch schedule
  const fetchSchedule = useCallback(async () => {
    try {
      setIsLoading(true);
      setErrorMessage(null);
      const res = await partnerApi.getSchedule(partnerToken || undefined);
      if (res.data) {
        setSchedule(res.data);
        setWeeklyShifts(res.data.weeklySchedule || []);
        setBufferMinutes(res.data.bufferMinutes || 15);
        setMaxDailyBookings(res.data.maxDailyBookings || 6);
      }
    } catch (err: any) {
      setErrorMessage(err?.message || "Failed to load worker schedule.");
    } finally {
      setIsLoading(false);
    }
  }, [partnerToken]);

  // Fetch reservations
  const fetchReservations = useCallback(
    async (date: string) => {
      try {
        setIsLoadingReservations(true);
        const res = await partnerApi.getScheduleReservations(date, partnerToken || undefined);
        setReservations(res.data || []);
      } catch (err: any) {
        setErrorMessage(err?.message || "Failed to load reservations.");
      } finally {
        setIsLoadingReservations(false);
      }
    },
    [partnerToken],
  );

  useEffect(() => {
    fetchSchedule();
  }, [fetchSchedule]);

  useEffect(() => {
    if (activeTab === "RESERVATIONS") {
      fetchReservations(selectedDate);
    }
  }, [activeTab, selectedDate, fetchReservations]);

  // Toggle day working state
  const handleToggleDayWorking = (dayIndex: number, isWorking: boolean) => {
    setWeeklyShifts((prev) =>
      prev.map((day) => {
        if (day.dayOfWeek === dayIndex) {
          return {
            ...day,
            isWorking,
            shifts: isWorking && day.shifts.length === 0
              ? [{ start: "09:00", end: "19:00" }]
              : day.shifts,
          };
        }
        return day;
      }),
    );
  };

  // Save weekly shifts
  const handleSaveShifts = async () => {
    try {
      setIsSaving(true);
      setErrorMessage(null);
      setSuccessMessage(null);

      const res = await partnerApi.updateSchedule(
        {
          weeklySchedule: weeklyShifts,
          bufferMinutes,
          maxDailyBookings,
        },
        partnerToken || undefined,
      );

      if (res.data) {
        setSchedule(res.data);
        setSuccessMessage("Weekly shift schedule saved successfully.");
      }
    } catch (err: any) {
      setErrorMessage(err?.message || "Failed to save schedule.");
    } finally {
      setIsSaving(false);
    }
  };

  // Add date override
  const handleAddOverride = async () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(overrideDate.trim())) {
      Alert.alert("Invalid Date", "Please enter a valid date in YYYY-MM-DD format (e.g. 2026-12-25).");
      return;
    }

    try {
      setIsSaving(true);
      const res = await partnerApi.addScheduleOverride(
        {
          date: overrideDate.trim(),
          type: overrideType,
          reason: overrideReason.trim(),
        },
        partnerToken || undefined,
      );

      if (res.data) {
        setSchedule(res.data);
        setIsAddOverrideOpen(false);
        setOverrideDate("");
        setOverrideReason("");
        setSuccessMessage(`Date override for ${overrideDate} added.`);
      }
    } catch (err: any) {
      Alert.alert("Error", err?.message || "Failed to add date override.");
    } finally {
      setIsSaving(false);
    }
  };

  // Delete date override
  const handleDeleteOverride = async (date: string) => {
    try {
      setIsSaving(true);
      const res = await partnerApi.deleteScheduleOverride(date, partnerToken || undefined);
      if (res.data) {
        setSchedule(res.data);
        setSuccessMessage(`Override for ${date} removed.`);
      }
    } catch (err: any) {
      Alert.alert("Error", err?.message || "Failed to remove date override.");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <SafeAreaView style={styles.container} edges={["top"]}>
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => router.back()}
          style={styles.backButton}
          accessibilityLabel="Back to Dashboard"
          testID="schedule-back-button"
        >
          <Ionicons name="arrow-back" size={24} color={INK} />
        </TouchableOpacity>
        <View style={styles.headerTitleWrap}>
          <Text style={styles.headerTitle}>Shift & Availability</Text>
          <Text style={styles.headerSubtitle}>Manage working hours, buffers and leaves</Text>
        </View>
      </View>

      {/* Tabs */}
      <View style={styles.tabBar}>
        <TouchableOpacity
          style={[styles.tabItem, activeTab === "SHIFTS" && styles.tabItemActive]}
          onPress={() => setActiveTab("SHIFTS")}
          testID="tab-shifts"
        >
          <Text style={[styles.tabText, activeTab === "SHIFTS" && styles.tabTextActive]}>
            Weekly Shifts
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.tabItem, activeTab === "OVERRIDES" && styles.tabItemActive]}
          onPress={() => setActiveTab("OVERRIDES")}
          testID="tab-overrides"
        >
          <Text style={[styles.tabText, activeTab === "OVERRIDES" && styles.tabTextActive]}>
            Leaves & Holidays
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.tabItem, activeTab === "RESERVATIONS" && styles.tabItemActive]}
          onPress={() => setActiveTab("RESERVATIONS")}
          testID="tab-reservations"
        >
          <Text style={[styles.tabText, activeTab === "RESERVATIONS" && styles.tabTextActive]}>
            Booked Slots
          </Text>
        </TouchableOpacity>
      </View>

      {/* Messages */}
      {errorMessage && (
        <View style={styles.errorBanner} testID="schedule-error-banner">
          <Ionicons name="alert-circle" size={18} color="#B91C1C" />
          <Text style={styles.errorText}>{errorMessage}</Text>
        </View>
      )}

      {successMessage && (
        <View style={styles.successBanner} testID="schedule-success-banner">
          <Ionicons name="checkmark-circle" size={18} color="#065F46" />
          <Text style={styles.successText}>{successMessage}</Text>
        </View>
      )}

      {isLoading ? (
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color={BRAND} />
          <Text style={styles.loadingText}>Loading schedule configuration...</Text>
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.scrollContent}>
          {/* TAB 1: WEEKLY SHIFTS */}
          {activeTab === "SHIFTS" && (
            <View>
              <View style={styles.infoCard}>
                <Ionicons name="information-circle-outline" size={20} color={BRAND} />
                <Text style={styles.infoText}>
                  Your working shifts control when instant dispatch and scheduled bookings can be
                  offered to you. Turn off days you rest.
                </Text>
              </View>

              <Text style={styles.sectionTitle}>DAYS OF THE WEEK</Text>
              {weeklyShifts.map((day) => {
                const shift = day.shifts[0];
                return (
                  <View key={day.dayOfWeek} style={styles.dayCard} testID={`day-card-${day.dayOfWeek}`}>
                    <View style={styles.dayHeader}>
                      <View>
                        <Text style={styles.dayName}>{DAY_NAMES[day.dayOfWeek]}</Text>
                        <Text
                          style={[
                            styles.dayStatusLabel,
                            { color: day.isWorking ? "#059669" : MUTED },
                          ]}
                        >
                          {day.isWorking ? "ACTIVE ON DUTY" : "OFF DUTY"}
                        </Text>
                      </View>
                      <Switch
                        value={day.isWorking}
                        onValueChange={(val) => handleToggleDayWorking(day.dayOfWeek, val)}
                        trackColor={{ false: "#CBD5E1", true: "#6EE7B7" }}
                        thumbColor={day.isWorking ? BRAND : "#FFFFFF"}
                        testID={`day-switch-${day.dayOfWeek}`}
                      />
                    </View>

                    {day.isWorking && shift && (
                      <View style={styles.shiftTimeRow}>
                        <Ionicons name="time-outline" size={16} color={BRAND} />
                        <Text style={styles.shiftTimeText}>
                          Working Window: {shift.start} - {shift.end}
                        </Text>
                      </View>
                    )}
                  </View>
                );
              })}

              {/* Buffer & Capacity Settings */}
              <Text style={styles.sectionTitle}>SAFETY BUFFER & CAPACITY</Text>
              <View style={styles.settingCard}>
                <View style={styles.settingRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.settingLabel}>Travel Buffer (Minutes)</Text>
                    <Text style={styles.settingDesc}>
                      Minimum travel time between consecutive customer bookings.
                    </Text>
                  </View>
                  <View style={styles.numberBadge}>
                    <Text style={styles.numberBadgeText}>{bufferMinutes} min</Text>
                  </View>
                </View>

                <View style={styles.divider} />

                <View style={styles.settingRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.settingLabel}>Max Daily Bookings</Text>
                    <Text style={styles.settingDesc}>
                      Daily limit to ensure specialist safety and quality service.
                    </Text>
                  </View>
                  <View style={styles.numberBadge}>
                    <Text style={styles.numberBadgeText}>{maxDailyBookings} visits</Text>
                  </View>
                </View>
              </View>

              <TouchableOpacity
                style={styles.saveButton}
                onPress={handleSaveShifts}
                disabled={isSaving}
                testID="save-shifts-button"
              >
                {isSaving ? (
                  <ActivityIndicator color="#FFFFFF" size="small" />
                ) : (
                  <>
                    <Ionicons name="save-outline" size={18} color="#FFFFFF" />
                    <Text style={styles.saveButtonText}>Save Shift Schedule</Text>
                  </>
                )}
              </TouchableOpacity>
            </View>
          )}

          {/* TAB 2: LEAVES & OVERRIDES */}
          {activeTab === "OVERRIDES" && (
            <View>
              <View style={styles.overrideHeaderRow}>
                <Text style={styles.sectionTitle}>UPCOMING LEAVES & HOLIDAYS</Text>
                <TouchableOpacity
                  style={styles.addOverrideBtn}
                  onPress={() => setIsAddOverrideOpen(true)}
                  testID="add-override-button"
                >
                  <Ionicons name="add" size={18} color="#FFFFFF" />
                  <Text style={styles.addOverrideBtnText}>Add Leave</Text>
                </TouchableOpacity>
              </View>

              {(!schedule?.dateOverrides || schedule.dateOverrides.length === 0) ? (
                <View style={styles.emptyCard}>
                  <Ionicons name="calendar-outline" size={36} color={MUTED} />
                  <Text style={styles.emptyTitle}>No Leaves Scheduled</Text>
                  <Text style={styles.emptyDesc}>
                    You haven't blocked any dates for holidays or personal leaves.
                  </Text>
                </View>
              ) : (
                schedule.dateOverrides.map((override) => (
                  <View key={override.date} style={styles.overrideCard} testID={`override-card-${override.date}`}>
                    <View style={{ flex: 1 }}>
                      <View style={styles.overrideBadgeRow}>
                        <View style={styles.overrideBadge}>
                          <Text style={styles.overrideBadgeText}>{override.type}</Text>
                        </View>
                        <Text style={styles.overrideDate}>{override.date}</Text>
                      </View>
                      {override.reason ? (
                        <Text style={styles.overrideReason}>Reason: {override.reason}</Text>
                      ) : null}
                    </View>
                    <TouchableOpacity
                      style={styles.deleteOverrideBtn}
                      onPress={() => handleDeleteOverride(override.date)}
                      testID={`delete-override-${override.date}`}
                    >
                      <Ionicons name="trash-outline" size={18} color="#DC2626" />
                    </TouchableOpacity>
                  </View>
                ))
              )}
            </View>
          )}

          {/* TAB 3: BOOKED RESERVATIONS */}
          {activeTab === "RESERVATIONS" && (
            <View>
              <Text style={styles.sectionTitle}>SELECT CALENDAR DATE</Text>
              <View style={styles.dateSelectorRow}>
                {[-1, 0, 1, 2, 3].map((offset) => {
                  const d = new Date();
                  d.setDate(d.getDate() + offset);
                  const dateStr = d.toISOString().split("T")[0]!;
                  const isSelected = selectedDate === dateStr;
                  const label = offset === 0 ? "Today" : offset === 1 ? "Tmrw" : d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric" });
                  return (
                    <TouchableOpacity
                      key={dateStr}
                      style={[styles.dateChip, isSelected && styles.dateChipSelected]}
                      onPress={() => setSelectedDate(dateStr)}
                      testID={`date-chip-${dateStr}`}
                    >
                      <Text style={[styles.dateChipText, isSelected && styles.dateChipTextSelected]}>
                        {label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              <Text style={styles.sectionTitle}>RESERVATIONS & BUFFERS ({selectedDate})</Text>
              {isLoadingReservations ? (
                <ActivityIndicator size="small" color={BRAND} style={{ marginTop: 20 }} />
              ) : reservations.length === 0 ? (
                <View style={styles.emptyCard}>
                  <Ionicons name="calendar-clear-outline" size={36} color={MUTED} />
                  <Text style={styles.emptyTitle}>No Bookings On This Date</Text>
                  <Text style={styles.emptyDesc}>
                    You have no active slot reservations or travel buffers assigned for {selectedDate}.
                  </Text>
                </View>
              ) : (
                reservations.map((res) => (
                  <View key={res.reservationId} style={styles.reservationCard} testID={`res-card-${res.reservationId}`}>
                    <View style={styles.resHeader}>
                      <View style={styles.resTimeWrap}>
                        <Ionicons name="time" size={16} color={BRAND} />
                        <Text style={styles.resTimeText}>
                          {res.windowStart} - {res.windowEnd}
                        </Text>
                      </View>
                      <View
                        style={[
                          styles.resStatusBadge,
                          { backgroundColor: res.status === "CONFIRMED" ? "#D1FAE5" : "#FEF3C7" },
                        ]}
                      >
                        <Text
                          style={[
                            styles.resStatusText,
                            { color: res.status === "CONFIRMED" ? "#065F46" : "#92400E" },
                          ]}
                        >
                          {res.status}
                        </Text>
                      </View>
                    </View>

                    <View style={styles.bufferInfoRow}>
                      <Ionicons name="car-outline" size={14} color="#64748B" />
                      <Text style={styles.bufferText}>
                        15-min travel buffers: {Math.floor(res.bufferStartMinutes / 60).toString().padStart(2, "0")}:{Math.floor(res.bufferStartMinutes % 60).toString().padStart(2, "0")} to {Math.floor(res.bufferEndMinutes / 60).toString().padStart(2, "0")}:{Math.floor(res.bufferEndMinutes % 60).toString().padStart(2, "0")}
                      </Text>
                    </View>

                    {res.bookingId && (
                      <Text style={styles.resBookingId}>Booking: {res.bookingId}</Text>
                    )}
                  </View>
                ))
              )}
            </View>
          )}
        </ScrollView>
      )}

      {/* Modal: Add Date Override */}
      <Modal visible={isAddOverrideOpen} transparent animationType="fade">
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Add Leave or Holiday</Text>
            <Text style={styles.modalSub}>
              Block dispatch offers and slot booking on this date.
            </Text>

            <Text style={styles.inputLabel}>Date (YYYY-MM-DD)</Text>
            <TextInput
              style={styles.textInput}
              placeholder="e.g. 2026-12-25"
              placeholderTextColor={MUTED}
              value={overrideDate}
              onChangeText={setOverrideDate}
              testID="input-override-date"
            />

            <Text style={styles.inputLabel}>Type</Text>
            <View style={styles.typeSelectorRow}>
              {(["LEAVE", "HOLIDAY", "OFF"] as const).map((t) => (
                <TouchableOpacity
                  key={t}
                  style={[styles.typeChip, overrideType === t && styles.typeChipSelected]}
                  onPress={() => setOverrideType(t)}
                  testID={`override-type-${t}`}
                >
                  <Text style={[styles.typeChipText, overrideType === t && styles.typeChipTextSelected]}>
                    {t}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            <Text style={styles.inputLabel}>Reason (Optional)</Text>
            <TextInput
              style={styles.textInput}
              placeholder="e.g. Festival, Doctor Appointment"
              placeholderTextColor={MUTED}
              value={overrideReason}
              onChangeText={setOverrideReason}
              testID="input-override-reason"
            />

            <View style={styles.modalActionsRow}>
              <TouchableOpacity
                style={styles.modalCancelBtn}
                onPress={() => setIsAddOverrideOpen(false)}
              >
                <Text style={styles.modalCancelText}>Cancel</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.modalConfirmBtn}
                onPress={handleAddOverride}
                testID="confirm-add-override"
              >
                <Text style={styles.modalConfirmText}>Save Override</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#F8FAFC",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: LINE,
    backgroundColor: "#FFFFFF",
  },
  backButton: {
    padding: 6,
    marginRight: 8,
  },
  headerTitleWrap: {
    flex: 1,
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: "700",
    color: INK,
  },
  headerSubtitle: {
    fontSize: 12,
    color: MUTED,
    marginTop: 2,
  },
  tabBar: {
    flexDirection: "row",
    borderBottomWidth: 1,
    borderBottomColor: LINE,
    backgroundColor: "#FFFFFF",
  },
  tabItem: {
    flex: 1,
    paddingVertical: 12,
    alignItems: "center",
    borderBottomWidth: 2,
    borderBottomColor: "transparent",
  },
  tabItemActive: {
    borderBottomColor: BRAND,
  },
  tabText: {
    fontSize: 13,
    fontWeight: "600",
    color: MUTED,
  },
  tabTextActive: {
    color: BRAND,
  },
  errorBanner: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FEE2E2",
    padding: 12,
    marginHorizontal: 16,
    marginTop: 12,
    borderRadius: 8,
    gap: 8,
  },
  errorText: {
    fontSize: 13,
    color: "#B91C1C",
    flex: 1,
  },
  successBanner: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#D1FAE5",
    padding: 12,
    marginHorizontal: 16,
    marginTop: 12,
    borderRadius: 8,
    gap: 8,
  },
  successText: {
    fontSize: 13,
    color: "#065F46",
    flex: 1,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 32,
  },
  loadingText: {
    marginTop: 12,
    fontSize: 14,
    color: MUTED,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 40,
  },
  infoCard: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#E6F4F1",
    padding: 12,
    borderRadius: 8,
    marginBottom: 16,
    gap: 10,
  },
  infoText: {
    flex: 1,
    fontSize: 13,
    color: INK,
    lineHeight: 18,
  },
  sectionTitle: {
    fontSize: 12,
    fontWeight: "700",
    color: MUTED,
    letterSpacing: 0.5,
    marginBottom: 8,
    marginTop: 8,
  },
  dayCard: {
    backgroundColor: "#FFFFFF",
    borderRadius: 10,
    padding: 14,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: LINE,
  },
  dayHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  dayName: {
    fontSize: 15,
    fontWeight: "700",
    color: INK,
  },
  dayStatusLabel: {
    fontSize: 11,
    fontWeight: "600",
    marginTop: 2,
  },
  shiftTimeRow: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: LINE,
    gap: 6,
  },
  shiftTimeText: {
    fontSize: 13,
    fontWeight: "600",
    color: INK,
  },
  settingCard: {
    backgroundColor: "#FFFFFF",
    borderRadius: 10,
    padding: 16,
    borderWidth: 1,
    borderColor: LINE,
    marginVertical: 10,
  },
  settingRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  settingLabel: {
    fontSize: 14,
    fontWeight: "700",
    color: INK,
  },
  settingDesc: {
    fontSize: 12,
    color: MUTED,
    marginTop: 2,
  },
  numberBadge: {
    backgroundColor: "#F1F5F9",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
  },
  numberBadgeText: {
    fontSize: 13,
    fontWeight: "700",
    color: INK,
  },
  divider: {
    height: 1,
    backgroundColor: LINE,
    marginVertical: 14,
  },
  saveButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: BRAND,
    paddingVertical: 14,
    borderRadius: 10,
    marginTop: 16,
    gap: 8,
  },
  saveButtonText: {
    fontSize: 15,
    fontWeight: "700",
    color: "#FFFFFF",
  },
  overrideHeaderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 8,
  },
  addOverrideBtn: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: BRAND,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
    gap: 4,
  },
  addOverrideBtnText: {
    fontSize: 12,
    fontWeight: "700",
    color: "#FFFFFF",
  },
  overrideCard: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FFFFFF",
    borderRadius: 10,
    padding: 14,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: LINE,
  },
  overrideBadgeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  overrideBadge: {
    backgroundColor: "#FEF3C7",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 4,
  },
  overrideBadgeText: {
    fontSize: 11,
    fontWeight: "700",
    color: "#B45309",
  },
  overrideDate: {
    fontSize: 14,
    fontWeight: "700",
    color: INK,
  },
  overrideReason: {
    fontSize: 12,
    color: MUTED,
    marginTop: 4,
  },
  deleteOverrideBtn: {
    padding: 8,
  },
  dateSelectorRow: {
    flexDirection: "row",
    gap: 8,
    marginBottom: 16,
  },
  dateChip: {
    flex: 1,
    paddingVertical: 10,
    alignItems: "center",
    backgroundColor: "#FFFFFF",
    borderRadius: 8,
    borderWidth: 1,
    borderColor: LINE,
  },
  dateChipSelected: {
    backgroundColor: BRAND,
    borderColor: BRAND,
  },
  dateChipText: {
    fontSize: 12,
    fontWeight: "600",
    color: INK,
  },
  dateChipTextSelected: {
    color: "#FFFFFF",
  },
  reservationCard: {
    backgroundColor: "#FFFFFF",
    borderRadius: 10,
    padding: 14,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: LINE,
  },
  resHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  resTimeWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  resTimeText: {
    fontSize: 15,
    fontWeight: "700",
    color: INK,
  },
  resStatusBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 4,
  },
  resStatusText: {
    fontSize: 11,
    fontWeight: "700",
  },
  bufferInfoRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 8,
  },
  bufferText: {
    fontSize: 12,
    color: "#64748B",
  },
  resBookingId: {
    fontSize: 12,
    color: MUTED,
    marginTop: 6,
  },
  emptyCard: {
    backgroundColor: "#FFFFFF",
    borderRadius: 10,
    padding: 32,
    alignItems: "center",
    borderWidth: 1,
    borderColor: LINE,
    marginVertical: 10,
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: "700",
    color: INK,
    marginTop: 10,
  },
  emptyDesc: {
    fontSize: 13,
    color: MUTED,
    textAlign: "center",
    marginTop: 4,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.5)",
    justifyContent: "center",
    padding: 20,
  },
  modalCard: {
    backgroundColor: "#FFFFFF",
    borderRadius: 14,
    padding: 20,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: "700",
    color: INK,
  },
  modalSub: {
    fontSize: 13,
    color: MUTED,
    marginTop: 4,
    marginBottom: 16,
  },
  inputLabel: {
    fontSize: 12,
    fontWeight: "700",
    color: INK,
    marginBottom: 6,
    marginTop: 10,
  },
  textInput: {
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: INK,
  },
  typeSelectorRow: {
    flexDirection: "row",
    gap: 8,
  },
  typeChip: {
    flex: 1,
    paddingVertical: 8,
    alignItems: "center",
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 6,
  },
  typeChipSelected: {
    backgroundColor: "#FEF3C7",
    borderColor: "#F59E0B",
  },
  typeChipText: {
    fontSize: 12,
    fontWeight: "700",
    color: MUTED,
  },
  typeChipTextSelected: {
    color: "#B45309",
  },
  modalActionsRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: 12,
    marginTop: 20,
  },
  modalCancelBtn: {
    paddingVertical: 10,
    paddingHorizontal: 16,
  },
  modalCancelText: {
    fontSize: 14,
    fontWeight: "600",
    color: MUTED,
  },
  modalConfirmBtn: {
    backgroundColor: BRAND,
    paddingVertical: 10,
    paddingHorizontal: 18,
    borderRadius: 8,
  },
  modalConfirmText: {
    fontSize: 14,
    fontWeight: "700",
    color: "#FFFFFF",
  },
});
