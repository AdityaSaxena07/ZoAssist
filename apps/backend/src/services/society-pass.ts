import { randomBytes, randomInt } from "crypto";
import { SocietyPass } from "../models/SocietyPass.js";
import { Society } from "../models/Society.js";
import { Booking } from "../models/Booking.js";
import { Notification } from "../models/Notification.js";
import { AuditLog } from "../models/AuditLog.js";
import { DEFAULT_SOCIETIES, isPointInPolygon } from "../routes/service-areas.js";

/** Generates a 6-digit CSPRNG verification code (e.g. "839201") */
export function generateGatePassCode(): string {
  return randomInt(100000, 1000000).toString();
}

/** Detects if given coordinates or address string match a registered society */
export async function detectSocietyForAddress(address: {
  latitude?: number | null;
  longitude?: number | null;
  societyOrBuilding?: string | null;
  locality?: string | null;
}): Promise<{ insideSociety: boolean; society: any | null }> {
  const lat = address?.latitude;
  const lng = address?.longitude;

  // 1. Geofence polygon detection if coords exist
  if (typeof lat === "number" && typeof lng === "number" && Number.isFinite(lat) && Number.isFinite(lng)) {
    try {
      const dbSocieties = await Society.find({ isActive: true }).lean();
      for (const s of dbSocieties) {
        const polyCoords = s.boundary?.coordinates?.[0];
        if (Array.isArray(polyCoords) && isPointInPolygon([lng, lat], polyCoords as any)) {
          return { insideSociety: true, society: s };
        }
      }
    } catch {
      // Fallback to in-memory defaults
    }

    for (const soc of DEFAULT_SOCIETIES) {
      const polyCoords = soc.boundary.coordinates[0];
      if (polyCoords && isPointInPolygon([lng, lat], polyCoords)) {
        return { insideSociety: true, society: soc };
      }
    }
  }

  // 2. Name-based match if societyOrBuilding specified
  if (address?.societyOrBuilding && address.societyOrBuilding.trim().length > 0) {
    const query = address.societyOrBuilding.trim().toLowerCase();
    for (const soc of DEFAULT_SOCIETIES) {
      if (soc.name.toLowerCase().includes(query) || query.includes(soc.name.toLowerCase())) {
        return { insideSociety: true, society: soc };
      }
    }
    try {
      const dbSoc = await Society.findOne({
        name: { $regex: new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") },
        isActive: true,
      }).lean();
      if (dbSoc) return { insideSociety: true, society: dbSoc };
    } catch {
      // Ignore
    }
  }

  return { insideSociety: false, society: null };
}

/** Creates or updates a SocietyPass for a booking */
export async function createOrUpdateSocietyPass(
  booking: any,
  partnerData?: { partnerUid?: string | null; name?: string | null; phone?: string | null },
): Promise<any | null> {
  if (!booking) return null;

  let existing = await SocietyPass.findOne({ bookingId: booking.bookingId });
  if (existing) {
    let changed = false;
    if (partnerData) {
      if (partnerData.partnerUid && existing.partnerUid !== partnerData.partnerUid) {
        existing.partnerUid = partnerData.partnerUid;
        changed = true;
      }
      if (partnerData.name && existing.partnerName !== partnerData.name) {
        existing.partnerName = partnerData.name;
        changed = true;
      }
      if (partnerData.phone && existing.partnerPhone !== partnerData.phone) {
        existing.partnerPhone = partnerData.phone;
        changed = true;
      }
    }
    if (changed) {
      await existing.save();
    }
    return existing;
  }

  // Detect society
  const { insideSociety, society } = await detectSocietyForAddress(booking.address || {});
  const societyName = society?.name || booking.address?.societyOrBuilding?.trim();

  // If not inside society and no societyOrBuilding provided, not a society booking
  if (!insideSociety && !societyName) {
    return null;
  }

  const passId = `SPASS-${randomBytes(4).toString("hex").toUpperCase()}`;
  const gatePassCode = generateGatePassCode();
  const gateEntrySystem = society?.gateEntrySystem || "MY_GATE";
  const gateInstructions =
    booking.address?.serviceInstructions ||
    society?.defaultGateInstructions ||
    "Please show visitor pass code to security guard at the gate.";

  // Calculate validity: booking date & window start to window end + 2hr buffer
  let validFrom = new Date();
  let validUntil = new Date(Date.now() + 24 * 3600 * 1000);
  if (booking.scheduledDate && booking.scheduledWindowStart) {
    const fromStr = `${booking.scheduledDate}T${booking.scheduledWindowStart}:00.000Z`;
    const parsedFrom = new Date(fromStr);
    if (!isNaN(parsedFrom.getTime())) {
      validFrom = parsedFrom;
    }
  }
  if (booking.scheduledDate && (booking.scheduledWindowEnd || booking.scheduledWindowStart)) {
    const endStr = `${booking.scheduledDate}T${booking.scheduledWindowEnd || booking.scheduledWindowStart}:00.000Z`;
    const parsedEnd = new Date(endStr);
    if (!isNaN(parsedEnd.getTime())) {
      validUntil = new Date(parsedEnd.getTime() + 2 * 3600 * 1000);
    }
  }

  // Tower detection
  let towerOrBlock = null;
  if (society?.towers && Array.isArray(society.towers)) {
    const flatText = (booking.address?.flatOrHouse || "").toLowerCase();
    for (const t of society.towers) {
      if (flatText.includes(t.name.toLowerCase())) {
        towerOrBlock = t.name;
        break;
      }
    }
  }

  const newPass = await SocietyPass.create({
    passId,
    bookingId: booking.bookingId,
    customerUid: booking.customerUid,
    partnerUid: partnerData?.partnerUid || booking.assignedPartner?.partnerUid || null,
    partnerName: partnerData?.name || booking.assignedPartner?.name || null,
    partnerPhone: partnerData?.phone || booking.assignedPartner?.phone || null,
    societyId: society?.societyId || `SOC-CUSTOM-${randomBytes(3).toString("hex").toUpperCase()}`,
    societyName: societyName || "Residential Enclave",
    gateEntrySystem,
    gatePassCode,
    towerOrBlock,
    flatNumber: booking.address?.flatOrHouse || "Unit",
    residentName: booking.address?.contactName || "Resident",
    residentPhone: booking.address?.contactPhone || null,
    gateInstructions,
    status: "PRE_APPROVED",
    validFrom,
    validUntil,
  });

  // Link back to booking
  await Booking.updateOne(
    { bookingId: booking.bookingId },
    { $set: { societyPassId: passId, isGatedSociety: true } },
  ).catch(() => {});

  return newPass;
}

/** Confirms security gate entry for specialist */
export async function clearGatePass(bookingId: string, partnerUid?: string): Promise<any> {
  const pass = await SocietyPass.findOne({ bookingId });
  if (!pass) {
    throw new Error("Society pass not found for booking");
  }
  if (pass.status === "EXPIRED") {
    throw new Error("Society pass is expired");
  }
  if (pass.status === "GATE_CLEARED") {
    return pass; // Idempotent duplicate return: do not overwrite timestamp or re-send notification
  }

  const now = new Date();
  const updateFields: any = {
    status: "GATE_CLEARED",
    gateClearedAt: now,
  };
  if (partnerUid && !pass.partnerUid) {
    updateFields.partnerUid = partnerUid;
  }

  const updatedPass = await SocietyPass.findOneAndUpdate(
    { _id: pass._id, status: "PRE_APPROVED" },
    { $set: updateFields },
    { returnDocument: "after" },
  );

  if (!updatedPass) {
    const reloaded = await SocietyPass.findById(pass._id);
    if (reloaded?.status === "GATE_CLEARED") {
      return reloaded;
    }
    throw new Error("Failed to clear gate pass due to concurrent modification");
  }

  // Create In-App Notification for customer strictly once
  const notifId = `NOTIF-${randomBytes(6).toString("hex").toUpperCase()}`;
  await Notification.create({
    id: notifId,
    recipientUid: updatedPass.customerUid,
    type: "PARTNER_ARRIVED",
    title: "Specialist Entered Society",
    body: `${updatedPass.partnerName || "Your specialist"} has cleared security gate at ${updatedPass.societyName} and is on their way to your door.`,
    data: {
      bookingId,
      passId: updatedPass.passId,
      gateCleared: true,
      clearedAt: now.toISOString(),
      source: "PARTNER_APP",
    },
    read: false,
  }).catch(() => {});

  return updatedPass;
}

/** Marks society pass as expired when booking is cancelled or refunded */
export async function expireSocietyPass(bookingId: string): Promise<void> {
  await SocietyPass.updateOne(
    { bookingId, status: { $ne: "EXPIRED" } },
    { $set: { status: "EXPIRED" } },
  ).catch(() => {});
}

/** Synchronizes validity windows and partner details for society pass on booking reschedule */
export async function syncSocietyPassOnReschedule(booking: any): Promise<any | null> {
  if (!booking) return null;
  const pass = await SocietyPass.findOne({ bookingId: booking.bookingId });
  if (!pass) return null;

  // Calculate new validity window based on rescheduled dates
  let validFrom = new Date();
  let validUntil = new Date(Date.now() + 24 * 3600 * 1000);
  if (booking.scheduledDate && booking.scheduledWindowStart) {
    const fromStr = `${booking.scheduledDate}T${booking.scheduledWindowStart}:00.000Z`;
    const parsedFrom = new Date(fromStr);
    if (!isNaN(parsedFrom.getTime())) {
      validFrom = parsedFrom;
    }
  }
  if (booking.scheduledDate && (booking.scheduledWindowEnd || booking.scheduledWindowStart)) {
    const endStr = `${booking.scheduledDate}T${booking.scheduledWindowEnd || booking.scheduledWindowStart}:00.000Z`;
    const parsedEnd = new Date(endStr);
    if (!isNaN(parsedEnd.getTime())) {
      validUntil = new Date(parsedEnd.getTime() + 2 * 3600 * 1000);
    }
  }

  pass.validFrom = validFrom;
  pass.validUntil = validUntil;

  // If assignedPartner was reset on booking, reset on pass
  if (!booking.assignedPartner?.partnerUid) {
    pass.partnerUid = null;
    pass.partnerName = null;
    pass.partnerPhone = null;
  } else {
    pass.partnerUid = booking.assignedPartner.partnerUid;
    pass.partnerName = booking.assignedPartner.name || pass.partnerName;
    pass.partnerPhone = booking.assignedPartner.phone || pass.partnerPhone;
  }

  if (pass.status === "EXPIRED" || pass.status === "GATE_CLEARED") {
    pass.status = "PRE_APPROVED";
    pass.gateClearedAt = null as any;
  }

  await pass.save();
  return pass;
}

/** Formats pass payload for worker app (doorstep-safe) */
export function formatPassForWorker(pass: any, isRevealed: boolean = false): any {
  if (!pass) return null;
  return {
    passId: pass.passId,
    bookingId: pass.bookingId,
    societyId: pass.societyId,
    societyName: pass.societyName,
    gateEntrySystem: pass.gateEntrySystem,
    gatePassCode: pass.gatePassCode,
    towerOrBlock: isRevealed ? pass.towerOrBlock : null,
    flatNumber: isRevealed ? pass.flatNumber : null,
    residentName: pass.residentName,
    gateInstructions: isRevealed ? pass.gateInstructions : null,
    status: pass.status,
    gateClearedAt: pass.gateClearedAt ? (pass.gateClearedAt.toISOString ? pass.gateClearedAt.toISOString() : pass.gateClearedAt) : null,
    validFrom: pass.validFrom ? (pass.validFrom.toISOString ? pass.validFrom.toISOString() : pass.validFrom) : null,
    validUntil: pass.validUntil ? (pass.validUntil.toISOString ? pass.validUntil.toISOString() : pass.validUntil) : null,
  };
}

export interface ClearGatePassWebhookParams {
  gatePassCode?: string | undefined;
  passId?: string | undefined;
  bookingId?: string | undefined;
  provider?: string | undefined;
  guardId?: string | undefined;
  gateNumber?: string | undefined;
  entryTimestamp?: string | Date | undefined;
}

/** Confirms security gate entry via inbound society management webhook (MyGate / NoBrokerHood / Guard Tablet) */
export async function clearGatePassViaWebhook(
  params: ClearGatePassWebhookParams,
): Promise<{
  success: boolean;
  status: "GATE_CLEARED" | "ALREADY_CLEARED";
  pass: any;
  bookingId: string;
  passId: string;
  societyName: string;
  clearedAt: Date;
  alreadyCleared?: boolean;
}> {
  let query: any = {};
  if (params.passId) {
    query.passId = params.passId.trim();
  } else if (params.bookingId) {
    query.bookingId = params.bookingId.trim();
  } else if (params.gatePassCode) {
    query.gatePassCode = params.gatePassCode.trim();
  } else {
    throw new Error("Must provide gatePassCode, passId, or bookingId");
  }

  const pass = await SocietyPass.findOne(query).sort({ createdAt: -1 });
  if (!pass) {
    throw new Error("Society gate pass not found");
  }

  // Idempotent duplicate delivery
  if (pass.status === "GATE_CLEARED") {
    return {
      success: true,
      status: "ALREADY_CLEARED",
      alreadyCleared: true,
      pass,
      bookingId: pass.bookingId,
      passId: pass.passId,
      societyName: pass.societyName,
      clearedAt: pass.gateClearedAt || new Date(),
    };
  }

  if (pass.status === "EXPIRED") {
    throw new Error("Society gate pass is expired");
  }

  const now = new Date();
  if (pass.validUntil && pass.validUntil < now) {
    pass.status = "EXPIRED";
    await pass.save();
    throw new Error("Society gate pass is expired");
  }

  const clearedAt = params.entryTimestamp ? new Date(params.entryTimestamp) : new Date();
  const validClearedAt = isNaN(clearedAt.getTime()) ? new Date() : clearedAt;

  const updatedPass = await SocietyPass.findOneAndUpdate(
    { _id: pass._id, status: "PRE_APPROVED" },
    {
      $set: {
        status: "GATE_CLEARED",
        gateClearedAt: validClearedAt,
      },
    },
    { returnDocument: "after" },
  );

  if (!updatedPass) {
    const reloaded = await SocietyPass.findById(pass._id);
    if (reloaded?.status === "GATE_CLEARED") {
      return {
        success: true,
        status: "ALREADY_CLEARED",
        alreadyCleared: true,
        pass: reloaded,
        bookingId: reloaded.bookingId,
        passId: reloaded.passId,
        societyName: reloaded.societyName,
        clearedAt: reloaded.gateClearedAt || new Date(),
      };
    }
    throw new Error("Failed to clear gate pass due to concurrent modification");
  }

  // Create In-App Notification for customer
  const notifId = `NOTIF-${randomBytes(6).toString("hex").toUpperCase()}`;
  await Notification.create({
    id: notifId,
    recipientUid: updatedPass.customerUid,
    type: "PARTNER_ARRIVED",
    title: "Specialist Entered Society",
    body: `${updatedPass.partnerName || "Your specialist"} has cleared security gate at ${updatedPass.societyName} and is on their way to your door.`,
    data: {
      bookingId: updatedPass.bookingId,
      passId: updatedPass.passId,
      gateCleared: true,
      clearedAt: validClearedAt.toISOString(),
      source: "SOCIETY_WEBHOOK",
      provider: params.provider || "MYGATE",
      gateNumber: params.gateNumber || null,
      guardId: params.guardId || null,
    },
    read: false,
  }).catch(() => {});

  // Record audit log entry for security and governance
  await AuditLog.create({
    adminUid: params.guardId ? `guard:${params.guardId}` : "system:society-webhook",
    adminEmail: null,
    action: "SOCIETY_GATE_ENTRY_CLEARED",
    entityType: "SOCIETY_PASS",
    entityId: updatedPass.passId,
    details: {
      bookingId: updatedPass.bookingId,
      societyId: updatedPass.societyId,
      societyName: updatedPass.societyName,
      provider: params.provider || "MYGATE",
      gateNumber: params.gateNumber || null,
      guardId: params.guardId || null,
      clearedAt: validClearedAt.toISOString(),
    },
    before: { status: "PRE_APPROVED" },
    after: { status: "GATE_CLEARED", gateClearedAt: validClearedAt.toISOString() },
  }).catch(() => {});

  return {
    success: true,
    status: "GATE_CLEARED",
    pass: updatedPass,
    bookingId: updatedPass.bookingId,
    passId: updatedPass.passId,
    societyName: updatedPass.societyName,
    clearedAt: validClearedAt,
  };
}
