import { randomBytes } from "node:crypto";
import { WorkerSchedule, WorkerSlotReservation, type IWeeklyShift, type IDateOverride } from "../models/WorkerSlot.js";
import { PartnerProfile } from "../models/Other.js";
import { Booking } from "../models/Booking.js";
import { WorkerDayLedger, workerDayLedgerKey } from "../models/WorkerDayLedger.js";
import { getSetting } from "./platform-settings.js";
import { intervalsConflictWithBuffer } from "./buffer-rules.js";

/** Bookings that occupy their assigned worker's time. */
const ACTIVE_BOOKING_STATUSES = ["PARTNER_ASSIGNED", "PARTNER_EN_ROUTE", "PARTNER_ARRIVED", "IN_PROGRESS"];
const DEFAULT_WINDOW_MINUTES = 120;
const MIN_ADVANCE_NOTICE_MINUTES = 30;
const STANDARD_SLOT_STARTS = ["09:00", "11:00", "13:00", "15:00", "17:00"];
/** Upper bound on optimistic retries for one worker's day under contention (each round commits ≥1 claim). */
const MAX_CLAIM_ATTEMPTS = 12;
const IST_OFFSET_MS = 330 * 60 * 1000; // India: UTC+05:30, no DST
/** Extra hold beyond the payment window, covering the gap until the pending-payment sweep runs. */
const HOLD_GRACE_MINUTES = 5;

/**
 * Default checkout hold: the admin-configured payment window (Settings → Bookings → Payment hold) plus
 * grace, so a worker can never be re-sold while the customer may still legitimately pay (CDE-006).
 * Abandoned checkouts are released by the pending-payment sweep, not by this expiry.
 */
async function defaultHoldMinutes(): Promise<number> {
  const paymentHold = await getSetting<number>("checkout.paymentHoldMinutes");
  return (Number.isFinite(paymentHold) && paymentHold > 0 ? paymentHold : 10) + HOLD_GRACE_MINUTES;
}

/** Today's calendar date and minute-of-day in India, independent of the server's TZ. */
export function indiaClock(now: Date = new Date()): { dateKey: string; minutes: number } {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  return { dateKey: ist.toISOString().slice(0, 10), minutes: ist.getUTCHours() * 60 + ist.getUTCMinutes() };
}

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
  /** Reschedule: ignore this booking's own current reservation when testing for conflicts. */
  excludeReservationId?: string | undefined;
  /** Reschedule: ignore this booking's own active Booking record when testing for conflicts. */
  excludeBookingId?: string | undefined;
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

interface OccupiedReservation {
  reservationId: string;
  bookingId?: string | null | undefined;
  windowStart: string;
  windowEnd: string;
  startMinutes?: number | undefined;
  endMinutes?: number | undefined;
  bufferStartMinutes: number;
  bufferEndMinutes: number;
}
interface OccupiedBooking {
  bookingId: string;
  startMinutes: number;
  endMinutes: number;
}
interface DayOccupancy {
  reservations: OccupiedReservation[];
  bookings: OccupiedBooking[];
}
interface OccupancyExclusions {
  reservationId?: string | undefined;
  bookingId?: string | undefined;
}

/**
 * Loads, in two queries total, every live hold/confirmed reservation and every active assigned booking
 * for the given workers on one date.
 */
async function loadDayOccupancy(
  partnerUids: string[],
  date: string,
  now: Date,
  exclude: OccupancyExclusions = {},
): Promise<Map<string, DayOccupancy>> {
  const byPartner = new Map<string, DayOccupancy>();
  for (const uid of partnerUids) byPartner.set(uid, { reservations: [], bookings: [] });
  if (partnerUids.length === 0) return byPartner;

  const reservationFilter: Record<string, unknown> = {
    partnerUid: { $in: partnerUids },
    date,
    $or: [{ status: "CONFIRMED" }, { status: "HELD", heldUntil: { $gt: now } }],
  };
  if (exclude.reservationId) reservationFilter["reservationId"] = { $ne: exclude.reservationId };
  if (exclude.bookingId) reservationFilter["bookingId"] = { $ne: exclude.bookingId };

  const bookingFilter: Record<string, unknown> = {
    "assignedPartner.partnerUid": { $in: partnerUids },
    scheduledDate: date,
    status: { $in: ACTIVE_BOOKING_STATUSES },
  };
  if (exclude.bookingId) bookingFilter["bookingId"] = { $ne: exclude.bookingId };

  const [reservations, bookings] = await Promise.all([
    WorkerSlotReservation.find(reservationFilter)
      .select("reservationId partnerUid bookingId windowStart windowEnd startMinutes endMinutes bufferStartMinutes bufferEndMinutes")
      .lean(),
    Booking.find(bookingFilter)
      .select("bookingId assignedPartner.partnerUid scheduledWindowStart scheduledWindowEnd")
      .lean(),
  ]);

  for (const r of reservations as any[]) {
    byPartner.get(r.partnerUid)?.reservations.push({
      reservationId: r.reservationId,
      bookingId: r.bookingId || null,
      windowStart: r.windowStart,
      windowEnd: r.windowEnd,
      startMinutes: r.startMinutes ?? timeStringToMinutes(r.windowStart),
      endMinutes: r.endMinutes ?? timeStringToMinutes(r.windowEnd),
      bufferStartMinutes: r.bufferStartMinutes,
      bufferEndMinutes: r.bufferEndMinutes,
    });
  }
  for (const b of bookings as any[]) {
    const uid = b.assignedPartner?.partnerUid;
    const startMinutes = timeStringToMinutes(b.scheduledWindowStart || "09:00");
    const declaredEnd = b.scheduledWindowEnd ? timeStringToMinutes(b.scheduledWindowEnd) : NaN;
    // The booking's own window (it already includes any paid extension); 2 h if it has none.
    const endMinutes = Number.isFinite(declaredEnd) && declaredEnd > startMinutes ? declaredEnd : startMinutes + DEFAULT_WINDOW_MINUTES;
    byPartner.get(uid)?.bookings.push({ bookingId: b.bookingId, startMinutes, endMinutes });
  }
  return byPartner;
}

/**
 * Pure availability decision for one worker and window against a loaded day occupancy.
 * Buffer semantics (unchanged): the new window is widened by the worker's buffer on both sides, and is
 * compared with each existing reservation's stored buffered window and each active booking widened by
 * the same buffer.
 */
function evaluateWindow(
  schedule: any,
  date: string,
  startMinutes: number,
  endMinutes: number,
  bufferMinutes: number,
  occupancy: DayOccupancy | undefined,
): { available: boolean; reason?: string } {
  const shifts = getWorkingShiftsForDate(schedule, date);
  if (shifts.length === 0) {
    return { available: false, reason: "Specialist is not on duty on this date." };
  }

  const maxDaily =
    typeof schedule?.maxDailyBookings === "number" && schedule.maxDailyBookings > 0
      ? schedule.maxDailyBookings
      : 6;

  if (occupancy) {
    const distinctJobs = new Set<string>();
    for (const r of occupancy.reservations) {
      if (r.bookingId) {
        distinctJobs.add(`b:${r.bookingId}`);
      } else {
        distinctJobs.add(`r:${r.reservationId}`);
      }
    }
    for (const b of occupancy.bookings) {
      if (b.bookingId) {
        distinctJobs.add(`b:${b.bookingId}`);
      }
    }
    if (distinctJobs.size >= maxDaily) {
      return {
        available: false,
        reason: `Specialist has reached their maximum daily booking limit (${maxDaily}).`,
      };
    }
  }

  const fitsInShift = shifts.some((shift) => {
    return startMinutes >= timeStringToMinutes(shift.start) && endMinutes <= timeStringToMinutes(shift.end);
  });
  if (!fitsInShift) {
    return { available: false, reason: "Requested window falls outside specialist's shift hours." };
  }

  const bufferStartMinutes = startMinutes - bufferMinutes;
  const bufferEndMinutes = endMinutes + bufferMinutes;

  const reservation = occupancy?.reservations.find(
    (r) => r.bufferStartMinutes < bufferEndMinutes && r.bufferEndMinutes > bufferStartMinutes,
  );
  if (reservation) {
    return {
      available: false,
      reason: `Conflict with existing reservation (${reservation.reservationId}) from ${reservation.windowStart} to ${reservation.windowEnd}.`,
    };
  }

  const booking = occupancy?.bookings.find(
    (b) => bufferStartMinutes < b.endMinutes + bufferMinutes && bufferEndMinutes > b.startMinutes - bufferMinutes,
  );
  if (booking) {
    return { available: false, reason: `Conflict with active in-progress booking (${booking.bookingId}).` };
  }

  return { available: true };
}

/**
 * Checks whether a given window fits inside a partner's shift and does not conflict with any live
 * reservation or ANY of the partner's active bookings that day.
 */
export async function isPartnerAvailableForWindow(
  partnerUid: string,
  schedule: any,
  date: string,
  startMinutes: number,
  endMinutes: number,
  bufferMinutes = 15,
  excludeReservationId?: string,
  excludeBookingId?: string,
): Promise<{ available: boolean; reason?: string }> {
  if (getWorkingShiftsForDate(schedule, date).length === 0) {
    return evaluateWindow(schedule, date, startMinutes, endMinutes, bufferMinutes, undefined);
  }
  const occupancy = await loadDayOccupancy([partnerUid], date, new Date(), {
    reservationId: excludeReservationId,
    bookingId: excludeBookingId,
  });
  return evaluateWindow(schedule, date, startMinutes, endMinutes, bufferMinutes, occupancy.get(partnerUid));
}

function defaultScheduleFor(partnerUid: string, serviceAreaId: string) {
  return {
    partnerUid,
    serviceAreaId,
    isActive: true,
    bufferMinutes: 15,
    maxDailyBookings: 6,
    weeklySchedule: [0, 1, 2, 3, 4, 5, 6].map((day) => ({
      dayOfWeek: day,
      isWorking: day !== 0,
      shifts: day !== 0 ? [{ start: "09:00", end: "19:00" }] : [],
    })),
  };
}

/** Every approved worker serving the area (by schedule or profile), with a schedule for each. */
async function discoverAreaWorkers(
  serviceAreaId: string,
): Promise<{ partnerUids: string[]; scheduleMap: Map<string, any> }> {
  const [schedules, profiles] = await Promise.all([
    WorkerSchedule.find({ serviceAreaId, isActive: true }).lean(),
    PartnerProfile.find({
      verificationStatus: "APPROVED",
      $or: [{ serviceAreaId }, { "serviceArea.id": serviceAreaId }, { zones: serviceAreaId }],
    }).lean(),
  ]);
  const partnerUids: string[] = [];
  const scheduleMap = new Map<string, any>();
  for (const s of schedules) {
    const uid = s.partnerUid;
    if (uid && !scheduleMap.has(uid)) {
      partnerUids.push(uid);
      scheduleMap.set(uid, s);
    }
  }
  for (const p of profiles) {
    const uid = (p as any).uid || (p as any).partnerUid;
    if (uid && !scheduleMap.has(uid)) {
      partnerUids.push(uid);
      scheduleMap.set(uid, defaultScheduleFor(uid, serviceAreaId));
    }
  }
  return { partnerUids, scheduleMap };
}

/**
 * For arbitrary windows on one date (e.g. catalogue slots), how many area workers are free for each.
 * Same rules as slot search: shift fit, live holds, active bookings, buffers, and the IST same-day
 * cutoff (a window starting within the advance-notice period counts as 0). Constant query cost.
 */
export async function availableWorkersForWindows(
  serviceAreaId: string,
  date: string,
  windows: Array<{ windowStart: string; windowEnd: string }>,
): Promise<number[]> {
  if (windows.length === 0) return [];
  const { partnerUids, scheduleMap } = await discoverAreaWorkers(serviceAreaId);
  const now = new Date();
  const occupancy = await loadDayOccupancy(partnerUids, date, now);
  const india = indiaClock(now);
  return windows.map(({ windowStart, windowEnd }) => {
    const startMin = timeStringToMinutes(windowStart);
    const endMin = timeStringToMinutes(windowEnd);
    if (date < india.dateKey) return 0;
    if (date === india.dateKey && startMin <= india.minutes + MIN_ADVANCE_NOTICE_MINUTES) return 0;
    if (!(endMin > startMin)) return 0;
    let free = 0;
    for (const uid of partnerUids) {
      const sched = scheduleMap.get(uid);
      if (evaluateWindow(sched, date, startMin, endMin, sched?.bufferMinutes ?? 15, occupancy.get(uid)).available) free += 1;
    }
    return free;
  });
}

/** True when the window's start (IST) is already in the past. */
export function isWindowStartPast(date: string, windowStart: string, now: Date = new Date()): boolean {
  const india = indiaClock(now);
  return date < india.dateKey || (date === india.dateKey && timeStringToMinutes(windowStart) <= india.minutes);
}

/**
 * Finds all conflict-free availability slots for a service area and date.
 * Cost is constant in the number of workers: 2 discovery queries + 2 occupancy queries.
 */
export async function findAvailableSlots(query: {
  serviceAreaId: string;
  date: string;
  durationMinutes?: number | undefined;
  serviceId?: string | undefined;
}): Promise<SlotAvailabilityItem[]> {
  const { serviceAreaId, date } = query;
  const durationMinutes = query.durationMinutes || DEFAULT_WINDOW_MINUTES;

  const { partnerUids, scheduleMap } = await discoverAreaWorkers(serviceAreaId);
  const now = new Date();
  const occupancy = await loadDayOccupancy(partnerUids, date, now);

  // Same-day cutoff in India time (the service operates in IST whatever the server TZ is).
  const india = indiaClock(now);
  const isToday = date === india.dateKey;

  const results: SlotAvailabilityItem[] = [];
  for (const start of STANDARD_SLOT_STARTS) {
    const startMin = timeStringToMinutes(start);
    // On same-day requests, skip windows that have started or start within the advance-notice period
    if (isToday && startMin <= india.minutes + MIN_ADVANCE_NOTICE_MINUTES) continue;

    const endMin = startMin + durationMinutes;
    const availablePartners: string[] = [];
    for (const uid of partnerUids) {
      const sched = scheduleMap.get(uid);
      const buffer = sched?.bufferMinutes ?? 15;
      if (evaluateWindow(sched, date, startMin, endMin, buffer, occupancy.get(uid)).available) {
        availablePartners.push(uid);
      }
    }

    results.push({
      windowStart: start,
      windowEnd: minutesToTimeString(endMin),
      durationMinutes,
      capacity: partnerUids.length,
      availableCapacity: availablePartners.length,
      candidatePartnerUids: availablePartners,
    });
  }

  return results;
}

/** Current claim sequence of a worker's day, creating the ledger document on first use. */
async function readDayLedgerSeq(partnerUid: string, date: string): Promise<number> {
  const _id = workerDayLedgerKey(partnerUid, date);
  try {
    const doc = await WorkerDayLedger.findOneAndUpdate(
      { _id },
      { $setOnInsert: { partnerUid, date, seq: 0 } },
      { upsert: true, returnDocument: "after" },
    ).lean();
    return (doc as any)?.seq ?? 0;
  } catch (err: any) {
    if (err?.code !== 11000) throw err; // concurrent first upsert of the same day: the document now exists
    const doc = await WorkerDayLedger.findById(_id).lean();
    return (doc as any)?.seq ?? 0;
  }
}

/**
 * Claims one worker's window with optimistic concurrency on the worker's day ledger:
 *   read seq → verify availability (fresh) → insert HELD reservation → CAS seq → seq+1.
 * Every successful claim commits through that CAS after its insert, so a claim that read the same seq can
 * only commit if no other claim committed in between; a loser removes its hold and re-verifies, at which
 * point the winner's hold is visible. Correctness does not depend on any process clock.
 */
async function claimWorkerWindow(args: {
  partnerUid: string;
  schedule: any;
  bufferMinutes: number;
  bookingId?: string | undefined;
  serviceAreaId: string;
  date: string;
  windowStart: string;
  windowEnd: string;
  startMinutes: number;
  endMinutes: number;
  holdMinutes: number;
  exclude: OccupancyExclusions;
}): Promise<any | null> {
  const { partnerUid, schedule, bufferMinutes, date, startMinutes, endMinutes } = args;
  const ledgerId = workerDayLedgerKey(partnerUid, date);

  for (let attempt = 0; attempt < MAX_CLAIM_ATTEMPTS; attempt++) {
    const seq = await readDayLedgerSeq(partnerUid, date);
    const now = new Date();
    const occupancy = await loadDayOccupancy([partnerUid], date, now, args.exclude);
    if (!evaluateWindow(schedule, date, startMinutes, endMinutes, bufferMinutes, occupancy.get(partnerUid)).available) {
      return null;
    }

    const reservationId = `RES-${randomBytes(6).toString("hex").toUpperCase()}`;
    let reservation: any;
    try {
      reservation = await WorkerSlotReservation.create({
        reservationId,
        bookingId: args.bookingId || null,
        partnerUid,
        serviceAreaId: args.serviceAreaId,
        date,
        windowStart: args.windowStart,
        windowEnd: args.windowEnd,
        startMinutes,
        endMinutes,
        bufferStartMinutes: startMinutes - bufferMinutes,
        bufferEndMinutes: endMinutes + bufferMinutes,
        status: "HELD",
        heldUntil: new Date(now.getTime() + args.holdMinutes * 60 * 1000),
      });
    } catch (err) {
      console.warn(`[worker-slots] hold insert failed for ${partnerUid} on ${date}:`, (err as Error)?.message);
      return null;
    }

    const committed = await WorkerDayLedger.updateOne({ _id: ledgerId, seq }, { $inc: { seq: 1 } });
    if (committed.modifiedCount === 1) {
      return reservation.toObject();
    }

    // Another claim on this worker's day committed first: withdraw this hold and re-verify.
    try {
      await WorkerSlotReservation.deleteOne({ reservationId, status: "HELD" });
    } catch (err) {
      // The orphan hold blocks capacity only until heldUntil, and is never handed to a caller.
      console.warn(`[worker-slots] could not withdraw losing hold ${reservationId}:`, (err as Error)?.message);
      return null;
    }
    await new Promise((resolve) => setTimeout(resolve, Math.floor(Math.random() * 10)));
  }

  console.warn(`[worker-slots] claim for ${partnerUid} on ${date} gave up after ${MAX_CLAIM_ATTEMPTS} contended attempts`);
  return null;
}

/**
 * Claims a conflict-free slot reservation with a temporary hold (10-minute default hold TTL).
 * Concurrency-safe across instances: see claimWorkerWindow.
 */
export async function claimSlotReservation(
  params: ClaimSlotReservationParams,
): Promise<ClaimSlotReservationResult> {
  const { serviceAreaId, date, windowStart, preferredPartnerUid, bookingId } = params;
  const durationMinutes = params.durationMinutes || DEFAULT_WINDOW_MINUTES;
  const windowEnd = params.windowEnd || addMinutesToTime(windowStart, durationMinutes);
  const holdMinutes = params.holdMinutes || (await defaultHoldMinutes());
  const startMinutes = timeStringToMinutes(windowStart);
  const endMinutes = timeStringToMinutes(windowEnd);
  const exclude: OccupancyExclusions = {
    reservationId: params.excludeReservationId,
    bookingId: params.excludeBookingId,
  };

  const { partnerUids: candidateUids, scheduleMap } = await discoverAreaWorkers(serviceAreaId);

  if (candidateUids.length === 0) {
    return {
      success: false,
      reason: "NO_WORKERS_CONFIGURED",
      conflict: false,
    };
  }

  // Prioritize preferred partner if given
  if (preferredPartnerUid && candidateUids.includes(preferredPartnerUid)) {
    candidateUids.splice(candidateUids.indexOf(preferredPartnerUid), 1);
    candidateUids.unshift(preferredPartnerUid);
  }

  // Cheap batched pre-filter; each surviving candidate is re-verified inside its own claim.
  const snapshot = await loadDayOccupancy(candidateUids, date, new Date(), exclude);

  for (const uid of candidateUids) {
    const schedule = scheduleMap.get(uid);
    const bufferMinutes = schedule?.bufferMinutes ?? 15;
    if (!evaluateWindow(schedule, date, startMinutes, endMinutes, bufferMinutes, snapshot.get(uid)).available) {
      continue;
    }
    const reservation = await claimWorkerWindow({
      partnerUid: uid,
      schedule,
      bufferMinutes,
      bookingId,
      serviceAreaId,
      date,
      windowStart,
      windowEnd,
      startMinutes,
      endMinutes,
      holdMinutes,
      exclude,
    });
    if (reservation) {
      return { success: true, reservation };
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
 *
 * HELD → CONFIRMED commits through the worker-day ledger exactly like a claim (CDE-010, review #6): a
 * confirm computed on a clock that still saw the hold as live can land after a competing claim already
 * treated it as expired and re-sold the window. After writing CONFIRMED we read the ledger seq, look for
 * an overlapping live hold of ANOTHER booking, and commit with a CAS; if the window was re-sold, the late
 * confirm is reverted (EXPIRED) and reported as lost, so two overlapping live holds never survive.
 */
export async function confirmSlotReservation(
  reservationIdOrBookingId: string,
): Promise<{ success: boolean; reservation?: any; reason?: string }> {
  const now = new Date();
  const before: any = await WorkerSlotReservation.findOneAndUpdate(
    {
      $and: [
        { $or: [{ reservationId: reservationIdOrBookingId }, { bookingId: reservationIdOrBookingId }] },
        { $or: [{ status: "CONFIRMED" }, { status: "HELD", heldUntil: { $gt: now } }] },
      ],
    },
    { $set: { status: "CONFIRMED", confirmedAt: now, heldUntil: null } },
    { returnDocument: "before" },
  ).lean();

  if (!before) {
    return { success: false, reason: "HOLD_EXPIRED_OR_NOT_FOUND" };
  }
  const reservation = {
    ...before,
    status: "CONFIRMED",
    confirmedAt: before.status === "CONFIRMED" ? before.confirmedAt : now,
    heldUntil: null,
  };
  if (before.status === "CONFIRMED") return { success: true, reservation }; // idempotent re-confirm

  // 1. Our CONFIRMED write is done. 2. Bump the worker-day ledger unconditionally: any claim that read the
  // old seq can no longer commit without re-checking (and it will then see us). 3. Any claim that already
  // committed is visible now. If it overlaps us, the NEWER hold wins (a newer overlapping hold can only
  // exist because ours had expired when it was claimed), so the stale confirm yields; never both.
  await readDayLedgerSeq(before.partnerUid, before.date); // ensures the ledger document exists
  await WorkerDayLedger.updateOne({ _id: workerDayLedgerKey(before.partnerUid, before.date) }, { $inc: { seq: 1 } });
  const rivals: any[] = await WorkerSlotReservation.find({
    partnerUid: before.partnerUid,
    date: before.date,
    reservationId: { $ne: before.reservationId },
    ...(before.bookingId ? { bookingId: { $ne: before.bookingId } } : {}), // a booking's own reschedule may overlap itself
    $or: [{ status: "CONFIRMED" }, { status: "HELD", heldUntil: { $gt: new Date() } }],
    bufferStartMinutes: { $lt: before.bufferEndMinutes },
    bufferEndMinutes: { $gt: before.bufferStartMinutes },
  }).lean();
  const newer = rivals.find((r) => isNewerHold(r, before));
  if (newer) {
    await WorkerSlotReservation.updateOne(
      { reservationId: before.reservationId, status: "CONFIRMED" },
      { $set: { status: "EXPIRED", releasedAt: new Date(), releaseReason: `CONFIRM_LOST_TO_${newer.reservationId}` } },
    );
    return { success: false, reason: "HOLD_EXPIRED_OR_NOT_FOUND" };
  }
  return { success: true, reservation };
}

/**
 * Invariant repair (CDE-012, review #5): a crash between a confirm's write and its rival check can leave two
 * overlapping live holds of different bookings on one worker. Resolve each overlap the same way the
 * confirm would have: the newer hold wins, the older yields (EXPIRED). The paid booking that loses its hold
 * is then picked up by the lapse detector and offered recovery.
 */
export async function repairOverlappingHolds(fromDate: string, limit = 5000): Promise<number> {
  const now = new Date();
  const live: any[] = await WorkerSlotReservation.find({
    date: { $gte: fromDate },
    $or: [{ status: "CONFIRMED" }, { status: "HELD", heldUntil: { $gt: now } }],
  })
    .select("reservationId bookingId partnerUid date bufferStartMinutes bufferEndMinutes createdAt")
    .sort({ partnerUid: 1, date: 1, bufferStartMinutes: 1 })
    .limit(limit)
    .lean();
  let repaired = 0;
  const yielded = new Set<string>();
  for (let i = 0; i < live.length; i++) {
    const a = live[i]!;
    if (yielded.has(a.reservationId)) continue;
    for (let j = i + 1; j < live.length; j++) {
      const b = live[j]!;
      if (b.partnerUid !== a.partnerUid || b.date !== a.date || b.bufferStartMinutes >= a.bufferEndMinutes) break;
      if (yielded.has(b.reservationId) || (a.bookingId && a.bookingId === b.bookingId)) continue;
      const loser = isNewerHold(a, b) ? b : a;
      const winner = loser === a ? b : a;
      const r = await WorkerSlotReservation.updateOne(
        { reservationId: loser.reservationId, status: { $in: ["HELD", "CONFIRMED"] } },
        { $set: { status: "EXPIRED", releasedAt: now, releaseReason: `OVERLAP_REPAIRED_FOR_${winner.reservationId}` } },
      );
      if (r.modifiedCount === 1) {
        repaired += 1;
        yielded.add(loser.reservationId);
        console.warn(`[worker-slots] repaired overlapping holds: ${loser.reservationId} yielded to ${winner.reservationId}`);
      }
      if (loser === a) break;
    }
  }
  return repaired;
}

/** Ordering of two holds for the same worker window: the later-created one wins a conflict. */
function isNewerHold(a: any, b: any): boolean {
  const ta = new Date(a.createdAt ?? 0).getTime();
  const tb = new Date(b.createdAt ?? 0).getTime();
  return ta !== tb ? ta > tb : String(a.reservationId) > String(b.reservationId);
}

export type ConfirmOrReclaimOutcome = "CONFIRMED" | "RECLAIMED" | "NO_RESERVATION" | "SLOT_LOST";

/**
 * For a booking that has just been PAID: keep the worker capacity it was sold with (CDE-006).
 * - Live hold (or already confirmed) → confirm it.
 * - Hold expired before the capture → re-claim the same window through the ledger CAS, preferring the
 *   same worker, and confirm it.
 * - Never had a hold (instant / on-demand area) → nothing is invented.
 * - Window taken meanwhile → SLOT_LOST: nothing is double-booked; the caller must surface it.
 */
export async function confirmOrReclaimSlotReservation(
  bookingId: string,
  /** The booking's CURRENT schedule. Re-claims always target it, never a stale earlier hold's window. */
  target?: { serviceAreaId: string; date: string; windowStart: string; windowEnd: string },
): Promise<{ outcome: ConfirmOrReclaimOutcome; reservation?: any; previous?: any }> {
  if (target) {
    // Confirm the hold that sits at the booking's current time (a booking may briefly own several).
    const atTarget: any = await WorkerSlotReservation.findOne({
      bookingId,
      date: target.date,
      windowStart: target.windowStart,
      status: { $in: ["HELD", "CONFIRMED"] },
    }).lean();
    if (atTarget) {
      const c = await confirmSlotReservation(atTarget.reservationId);
      if (c.success) {
        await releaseStaleHolds(bookingId, target, atTarget.reservationId);
        return { outcome: "CONFIRMED", reservation: c.reservation };
      }
    }
    // Holds at a time the booking no longer has only block the worker: release them before re-claiming.
    await releaseStaleHolds(bookingId, target, null);
  } else {
    const confirmed = await confirmSlotReservation(bookingId);
    if (confirmed.success) return { outcome: "CONFIRMED", reservation: confirmed.reservation };
  }

  const previous: any = await WorkerSlotReservation.findOne({ bookingId }).sort({ createdAt: -1, _id: -1 }).lean();
  if (!previous) return { outcome: "NO_RESERVATION" };

  const want = target ?? previous;
  const claim = await claimSlotReservation({
    bookingId,
    serviceAreaId: want.serviceAreaId,
    date: want.date,
    windowStart: want.windowStart,
    windowEnd: want.windowEnd,
    preferredPartnerUid: previous.partnerUid,
    excludeBookingId: bookingId,
  });
  if (!claim.success) return { outcome: "SLOT_LOST", previous };

  const reconfirmed = await confirmSlotReservation(claim.reservation.reservationId);
  if (!reconfirmed.success) return { outcome: "SLOT_LOST", previous };

  // Tidy the stale hold (the expiry sweep would mark it EXPIRED anyway).
  await WorkerSlotReservation.updateOne(
    { reservationId: previous.reservationId, status: "HELD" },
    { $set: { status: "EXPIRED", releasedAt: new Date(), releaseReason: `RECLAIMED_AS_${claim.reservation.reservationId}` } },
  );
  return { outcome: "RECLAIMED", reservation: reconfirmed.reservation, previous };
}

/** Releases a booking's live holds that are not at its current time (except `keepReservationId`). */
async function releaseStaleHolds(
  bookingId: string,
  target: { date: string; windowStart: string },
  keepReservationId: string | null,
): Promise<void> {
  await WorkerSlotReservation.updateMany(
    {
      bookingId,
      status: { $in: ["HELD", "CONFIRMED"] },
      ...(keepReservationId ? { reservationId: { $ne: keepReservationId } } : {}),
      $nor: [{ date: target.date, windowStart: target.windowStart }],
    },
    { $set: { status: "RELEASED", releasedAt: new Date(), releaseReason: "SUPERSEDED_BY_CURRENT_SCHEDULE" } },
  );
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

  // The booking's own current hold/booking must not block its move; keep the same worker when possible.
  const newClaim = await claimSlotReservation({
    bookingId,
    serviceAreaId: targetAreaId,
    date: newDate,
    windowStart: newWindowStart,
    durationMinutes,
    preferredPartnerUid: existing?.partnerUid,
    excludeReservationId: existing?.reservationId,
    excludeBookingId: bookingId,
  });

  if (!newClaim.success) {
    return newClaim;
  }

  // Successfully claimed new slot; confirm it (it may lose to a newer overlapping hold) before releasing the old one
  const confirmedNew = await confirmSlotReservation(newClaim.reservation.reservationId);
  if (!confirmedNew.success) {
    return { success: false, reason: "SLOT_UNAVAILABLE", conflict: true };
  }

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
