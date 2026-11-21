import { randomBytes } from "node:crypto";
import { WorkerSchedule, WorkerSlotReservation, type IWeeklyShift, type IDateOverride } from "../models/WorkerSlot.js";
import { PartnerProfile } from "../models/Other.js";
import { Booking } from "../models/Booking.js";

export function timeStringToMinutes(timeStr: string): number {
  const parts = timeStr.trim().split(":");
  const hours = parseInt(parts[0] || "0", 10);
  const minutes = parseInt(parts[1] || "0", 10);
  return hours * 60 + minutes;
}

export function minutesToTimeString(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h.toString().padStart(2, "0")}:${m.toString().padStart(2, "0")}`;
}

export function addMinutesToTime(timeStr: string, addMinutes: number): string {
  const total = timeStringToMinutes(timeStr) + addMinutes;
  return minutesToTimeString(total);
}

export interface SlotAvailabilityItem {
  windowStart: string;
  windowEnd: string;
  durationMinutes: number;
  capacity: number;
  availableCapacity: number;
  candidatePartnerUids: string[];
}

export interface ClaimSlotReservationParams {
  bookingId?: string | undefined;
  serviceAreaId: string;
  date: string; // YYYY-MM-DD
  windowStart: string; // e.g. "09:00"
  windowEnd?: string | undefined; // e.g. "11:00"
  durationMinutes?: number | undefined;
  preferredPartnerUid?: string | undefined;
  customerUid?: string | undefined;
  holdMinutes?: number | undefined;
}

export interface ClaimSlotReservationResult {
  success: boolean;
  reservation?: any;
  reason?: string | undefined;
  conflict?: boolean | undefined;
}

/**
 * Gets or creates the schedule for a specialist.
 */
export async function getWorkerSchedule(partnerUid: string) {
  let schedule: any = await WorkerSchedule.findOne({ partnerUid }).lean();
  if (!schedule) {
    const partner = await PartnerProfile.findOne({ uid: partnerUid }).lean();
    const serviceAreaId = (partner as any)?.serviceAreaId || "greater-noida";
    
    // Default weekly schedule: Mon-Sat 09:00 to 19:00, Sun off
    const defaultWeekly: IWeeklyShift[] = [0, 1, 2, 3, 4, 5, 6].map((day) => ({
      dayOfWeek: day,
      isWorking: day !== 0,
      shifts: day !== 0 ? [{ start: "09:00", end: "19:00" }] : [],
    }));

    const created = await WorkerSchedule.create({
      partnerUid,
      serviceAreaId,
      weeklySchedule: defaultWeekly,
      dateOverrides: [],
      bufferMinutes: 15,
      maxDailyBookings: 6,
      isActive: true,
    });
    schedule = created.toObject() as any;
  }
  return schedule;
}

/**
 * Updates a specialist's weekly shifts or custom date overrides.
 */
export async function updateWorkerSchedule(
  partnerUid: string,
  update: {
    weeklySchedule?: IWeeklyShift[] | undefined;
    dateOverrides?: IDateOverride[] | undefined;
    bufferMinutes?: number | undefined;
    maxDailyBookings?: number | undefined;
    isActive?: boolean | undefined;
  },
) {
  return WorkerSchedule.findOneAndUpdate(
    { partnerUid },
    { $set: update },
    { returnDocument: "after", upsert: true },
  ).lean();
}

/**
 * Adds or replaces a custom date override (LEAVE, HOLIDAY, OFF, CUSTOM_HOURS) for a specialist.
 */
export async function addDateOverride(
  partnerUid: string,
  override: IDateOverride,
  options?: { force?: boolean },
): Promise<{ success: boolean; schedule?: any; conflictingReservations?: any[]; error?: string }> {
  await getWorkerSchedule(partnerUid); // ensure schedule exists

  // If setting OFF, HOLIDAY, or LEAVE, check for existing active reservations unless forced
  if (!options?.force && (override.type === "OFF" || override.type === "HOLIDAY" || override.type === "LEAVE")) {
    const conflicting = await WorkerSlotReservation.find({
      partnerUid,
      date: override.date,
      status: { $in: ["HELD", "CONFIRMED"] },
    }).lean();
    if (conflicting.length > 0) {
      return {
        success: false,
        error: "EXISTING_RESERVATIONS_CONFLICT",
        conflictingReservations: conflicting,
      };
    }
  }

  await WorkerSchedule.updateOne(
    { partnerUid },
    { $pull: { dateOverrides: { date: override.date } } },
  );
  const updated = await WorkerSchedule.findOneAndUpdate(
    { partnerUid },
    { $push: { dateOverrides: override } },
    { returnDocument: "after" },
  ).lean();

  return { success: true, schedule: updated };
}

/**
 * Removes a date override for a specialist.
 */
export async function removeDateOverride(partnerUid: string, date: string) {
  return WorkerSchedule.findOneAndUpdate(
    { partnerUid },
    { $pull: { dateOverrides: { date } } },
    { returnDocument: "after" },
  ).lean();
}

/**
 * Retrieves slot reservations held or confirmed for a specialist.
 */
export async function getPartnerReservations(partnerUid: string, date?: string) {
  const filter: any = { partnerUid, status: { $in: ["HELD", "CONFIRMED"] } };
  if (date) {
    filter.date = date;
  }
  return WorkerSlotReservation.find(filter).sort({ date: 1, startMinutes: 1 }).lean();
}

/**
 * Evaluates whether a specialist works on a specific date, returning their shifts.
 */
export function getWorkingShiftsForDate(
  schedule: any,
  dateStr: string,
): Array<{ start: string; end: string }> {
  if (!schedule || schedule.isActive === false) return [];

  // Check custom date overrides first
  if (Array.isArray(schedule.dateOverrides)) {
    const override = schedule.dateOverrides.find((o: IDateOverride) => o.date === dateStr);
    if (override) {
      if (override.type === "OFF" || override.type === "HOLIDAY" || override.type === "LEAVE") {
        return [];
      }
      if (override.type === "CUSTOM_HOURS" && Array.isArray(override.shifts)) {
        return override.shifts;
      }
    }
  }

  // Check weekly schedule
  const dayOfWeek = new Date(`${dateStr}T12:00:00Z`).getUTCDay();
  const weekly = schedule.weeklySchedule?.find((w: IWeeklyShift) => w.dayOfWeek === dayOfWeek);
  if (weekly) {
    if (!weekly.isWorking) return [];
    return weekly.shifts || [];
  }

  // Fallback: Monday to Saturday 09:00-19:00
  if (dayOfWeek !== 0) {
    return [{ start: "09:00", end: "19:00" }];
  }
  return [];
}

/**
 * Checks whether a given window fits inside a partner's shift and does not conflict with active reservations.
 */
export async function isPartnerAvailableForWindow(
  partnerUid: string,
  schedule: any,
  date: string,
  startMinutes: number,
  endMinutes: number,
  bufferMinutes = 15,
  excludeReservationId?: string,
): Promise<{ available: boolean; reason?: string }> {
  // 1. Shift check
  const shifts = getWorkingShiftsForDate(schedule, date);
  if (shifts.length === 0) {
    return { available: false, reason: "Specialist is not on duty on this date." };
  }

  const fitsInShift = shifts.some((shift) => {
    const shiftStart = timeStringToMinutes(shift.start);
    const shiftEnd = timeStringToMinutes(shift.end);
    return startMinutes >= shiftStart && endMinutes <= shiftEnd;
  });

  if (!fitsInShift) {
    return { available: false, reason: "Requested window falls outside specialist's shift hours." };
  }

  // 2. Reservation & buffer overlap check
  const bufferStartMinutes = startMinutes - bufferMinutes;
  const bufferEndMinutes = endMinutes + bufferMinutes;
  const now = new Date();

  const query: any = {
    partnerUid,
    date,
    status: { $in: ["HELD", "CONFIRMED"] },
    $or: [
      { status: "CONFIRMED" },
      { status: "HELD", heldUntil: { $gt: now } },
    ],
    bufferStartMinutes: { $lt: bufferEndMinutes },
    bufferEndMinutes: { $gt: bufferStartMinutes },
  };

  if (excludeReservationId) {
    query.reservationId = { $ne: excludeReservationId };
  }

  const conflicting = await WorkerSlotReservation.findOne(query).lean();
  if (conflicting) {
    return {
      available: false,
      reason: `Conflict with existing reservation (${conflicting.reservationId}) from ${conflicting.windowStart} to ${conflicting.windowEnd}.`,
    };
  }

  // 3. In-flight active booking check
  const activeBooking = await Booking.findOne({
    "assignedPartner.partnerUid": partnerUid,
    scheduledDate: date,
    status: { $in: ["PARTNER_ASSIGNED", "PARTNER_EN_ROUTE", "PARTNER_ARRIVED", "IN_PROGRESS"] },
  }).lean();

  if (activeBooking) {
    const bookingDuration = (activeBooking as any).durationMinutes || 120;
    const bStartMin = timeStringToMinutes(activeBooking.scheduledWindowStart || "09:00");
    const bEndMin = bStartMin + bookingDuration;
    if (bufferStartMinutes < bEndMin + bufferMinutes && bufferEndMinutes > bStartMin - bufferMinutes) {
      return {
        available: false,
        reason: `Conflict with active in-progress booking (${activeBooking.bookingId}).`,
      };
    }
  }

  return { available: true };
}

/**
 * Finds all conflict-free availability slots for a service area and date.
 */
export async function findAvailableSlots(query: {
  serviceAreaId: string;
  date: string;
  durationMinutes?: number | undefined;
  serviceId?: string | undefined;
}): Promise<SlotAvailabilityItem[]> {
  const { serviceAreaId, date } = query;
  const durationMinutes = query.durationMinutes || 120; // 2 hours default

  // Discover all candidate specialists in this service area
  const [schedules, profiles] = await Promise.all([
    WorkerSchedule.find({ serviceAreaId, isActive: true }).lean(),
    PartnerProfile.find({
      verificationStatus: "APPROVED",
      $or: [
        { serviceAreaId },
        { "serviceArea.id": serviceAreaId },
        { zones: serviceAreaId },
      ],
    }).lean(),
  ]);

  const partnerUids = new Set<string>();
  const scheduleMap = new Map<string, any>();

  for (const s of schedules) {
    partnerUids.add(s.partnerUid);
    scheduleMap.set(s.partnerUid, s);
  }
  for (const p of profiles) {
    partnerUids.add(p.uid);
    if (!scheduleMap.has(p.uid)) {
      scheduleMap.set(p.uid, {
        partnerUid: p.uid,
        serviceAreaId,
        isActive: true,
        bufferMinutes: 15,
        weeklySchedule: [0, 1, 2, 3, 4, 5, 6].map((day) => ({
          dayOfWeek: day,
          isWorking: day !== 0,
          shifts: day !== 0 ? [{ start: "09:00", end: "19:00" }] : [],
        })),
      });
    }
  }

  // Current time evaluation to filter expired windows on same-day queries
  const now = new Date();
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const isToday = date === todayStr;
  const currentMinutes = now.getHours() * 60 + now.getMinutes();
  const MIN_ADVANCE_NOTICE_MINUTES = 30; // 30-minute advance notice window

  // Standard slot start times
  const standardStarts = ["09:00", "11:00", "13:00", "15:00", "17:00"];
  const results: SlotAvailabilityItem[] = [];

  for (const start of standardStarts) {
    const startMin = timeStringToMinutes(start);
    // On same-day requests, skip slot windows that have already passed or start within 30 minutes
    if (isToday && startMin <= currentMinutes + MIN_ADVANCE_NOTICE_MINUTES) {
      continue;
    }

    const endMin = startMin + durationMinutes;
    const end = minutesToTimeString(endMin);

    const availablePartners: string[] = [];

    for (const uid of partnerUids) {
      const sched = scheduleMap.get(uid);
      const buffer = sched?.bufferMinutes ?? 15;
      const check = await isPartnerAvailableForWindow(uid, sched, date, startMin, endMin, buffer);
      if (check.available) {
        availablePartners.push(uid);
      }
    }

    results.push({
      windowStart: start,
      windowEnd: end,
      durationMinutes,
      capacity: partnerUids.size,
      availableCapacity: availablePartners.length,
      candidatePartnerUids: availablePartners,
    });
  }

  return results;
}

/**
 * Atomically claims a conflict-free slot reservation with a temporary hold (10-minute hold TTL).
 */
export async function claimSlotReservation(
  params: ClaimSlotReservationParams,
): Promise<ClaimSlotReservationResult> {
  const { serviceAreaId, date, windowStart, preferredPartnerUid, bookingId } = params;
  const durationMinutes = params.durationMinutes || 120;
  const windowEnd = params.windowEnd || addMinutesToTime(windowStart, durationMinutes);
  const holdMinutes = params.holdMinutes || 10;

  const startMinutes = timeStringToMinutes(windowStart);
  const endMinutes = timeStringToMinutes(windowEnd);

  // Discover candidate specialists
  const [schedules, profiles] = await Promise.all([
    WorkerSchedule.find({ serviceAreaId, isActive: true }).lean(),
    PartnerProfile.find({
      verificationStatus: "APPROVED",
      $or: [
        { serviceAreaId },
        { "serviceArea.id": serviceAreaId },
        { zones: serviceAreaId },
      ],
    }).lean(),
  ]);

  const candidateUids: string[] = [];
  const scheduleMap = new Map<string, any>();

  for (const s of schedules) {
    candidateUids.push(s.partnerUid);
    scheduleMap.set(s.partnerUid, s);
  }
  for (const p of profiles) {
    if (!candidateUids.includes(p.uid)) {
      candidateUids.push(p.uid);
    }
    if (!scheduleMap.has(p.uid)) {
      scheduleMap.set(p.uid, {
        partnerUid: p.uid,
        serviceAreaId,
        isActive: true,
        bufferMinutes: 15,
        weeklySchedule: [0, 1, 2, 3, 4, 5, 6].map((day) => ({
          dayOfWeek: day,
          isWorking: day !== 0,
          shifts: day !== 0 ? [{ start: "09:00", end: "19:00" }] : [],
        })),
      });
    }
  }

  // Prioritize preferred partner if given
  if (preferredPartnerUid && candidateUids.includes(preferredPartnerUid)) {
    const idx = candidateUids.indexOf(preferredPartnerUid);
    candidateUids.splice(idx, 1);
    candidateUids.unshift(preferredPartnerUid);
  }

  const now = new Date();
  const heldUntil = new Date(now.getTime() + holdMinutes * 60 * 1000);

  // Attempt to claim for the first available candidate
  for (const uid of candidateUids) {
    const sched = scheduleMap.get(uid);
    const bufferMinutes = sched?.bufferMinutes ?? 15;
    const check = await isPartnerAvailableForWindow(uid, sched, date, startMinutes, endMinutes, bufferMinutes);
    if (!check.available) {
      continue;
    }

    const reservationId = `RES-${randomBytes(6).toString("hex").toUpperCase()}`;
    const bufferStartMinutes = startMinutes - bufferMinutes;
    const bufferEndMinutes = endMinutes + bufferMinutes;

    try {
      const reservation = await WorkerSlotReservation.create({
        reservationId,
        bookingId: bookingId || null,
        partnerUid: uid,
        serviceAreaId,
        date,
        windowStart,
        windowEnd,
        startMinutes,
        endMinutes,
        bufferStartMinutes,
        bufferEndMinutes,
        status: "HELD",
        heldUntil,
      });

      // Double-check race collision: ensure no earlier overlapping reservation exists (deterministic millisecond + _id tie-breaker)
      const conflicting = await WorkerSlotReservation.findOne({
        partnerUid: uid,
        date,
        reservationId: { $ne: reservationId },
        status: { $in: ["HELD", "CONFIRMED"] },
        bufferStartMinutes: { $lt: bufferEndMinutes },
        bufferEndMinutes: { $gt: bufferStartMinutes },
        $and: [
          {
            $or: [
              { status: "CONFIRMED" },
              { status: "HELD", heldUntil: { $gt: now } },
            ],
          },
          {
            $or: [
              { createdAt: { $lt: reservation.createdAt } },
              { createdAt: reservation.createdAt, _id: { $lt: reservation._id } },
            ],
          },
        ],
      }).lean();

      if (conflicting) {
        // Concurrency collision! Release this attempt and try next candidate
        await WorkerSlotReservation.deleteOne({ reservationId });
        continue;
      }

      return {
        success: true,
        reservation: reservation.toObject(),
      };
    } catch {
      // Insertion error or unique violation, try next candidate
      continue;
    }
  }

  return {
    success: false,
    reason: "SLOT_UNAVAILABLE",
    conflict: true,
  };
}

/**
 * Confirms a held slot reservation upon booking confirmation or payment.
 */
export async function confirmSlotReservation(
  reservationIdOrBookingId: string,
): Promise<{ success: boolean; reservation?: any; reason?: string }> {
  const now = new Date();
  const reservation = await WorkerSlotReservation.findOneAndUpdate(
    {
      $and: [
        {
          $or: [
            { reservationId: reservationIdOrBookingId },
            { bookingId: reservationIdOrBookingId },
          ],
        },
        {
          $or: [
            { status: "CONFIRMED" },
            { status: "HELD", heldUntil: { $gt: now } },
          ],
        },
      ],
    },
    {
      $set: {
        status: "CONFIRMED",
        confirmedAt: now,
        heldUntil: null,
      },
    },
    { returnDocument: "after" },
  ).lean();

  if (!reservation) {
    return { success: false, reason: "HOLD_EXPIRED_OR_NOT_FOUND" };
  }

  return { success: true, reservation };
}

/**
 * Releases a held or confirmed slot reservation upon cancellation or timeout.
 */
export async function releaseSlotReservation(
  reservationIdOrBookingId: string,
  reason = "CANCELLED",
): Promise<{ success: boolean; releasedCount: number }> {
  const result = await WorkerSlotReservation.updateMany(
    {
      $or: [
        { reservationId: reservationIdOrBookingId },
        { bookingId: reservationIdOrBookingId },
      ],
      status: { $in: ["HELD", "CONFIRMED"] },
    },
    {
      $set: {
        status: "RELEASED",
        releasedAt: new Date(),
        releaseReason: reason,
      },
    },
  );

  return { success: result.modifiedCount > 0, releasedCount: result.modifiedCount };
}

/**
 * Reschedules a slot reservation by claiming the new slot and releasing the previous one.
 */
export async function rescheduleSlotReservation(
  bookingId: string,
  newDate: string,
  newWindowStart: string,
  durationMinutes = 120,
  serviceAreaId?: string,
): Promise<ClaimSlotReservationResult> {
  const existing = await WorkerSlotReservation.findOne({
    bookingId,
    status: { $in: ["HELD", "CONFIRMED"] },
  }).lean();

  const targetAreaId = serviceAreaId || existing?.serviceAreaId || "greater-noida";

  const newClaim = await claimSlotReservation({
    bookingId,
    serviceAreaId: targetAreaId,
    date: newDate,
    windowStart: newWindowStart,
    durationMinutes,
  });

  if (!newClaim.success) {
    return newClaim;
  }

  // Successfully claimed new slot; immediately confirm it and release old reservation
  await confirmSlotReservation(newClaim.reservation.reservationId);

  if (existing) {
    await WorkerSlotReservation.updateOne(
      { reservationId: existing.reservationId },
      {
        $set: {
          status: "RELEASED",
          releasedAt: new Date(),
          releaseReason: `RESCHEDULED_TO_${newClaim.reservation.reservationId}`,
        },
      },
    );
  }

  return newClaim;
}

/**
 * Sweeps expired checkout holds (older than 10 minutes) and marks them EXPIRED.
 */
export async function sweepExpiredHeldSlots(): Promise<number> {
  const now = new Date();
  const result = await WorkerSlotReservation.updateMany(
    {
      status: "HELD",
      heldUntil: { $lt: now },
    },
    {
      $set: {
        status: "EXPIRED",
        releasedAt: now,
        releaseReason: "HOLD_EXPIRED",
      },
    },
  );

  return result.modifiedCount;
}
