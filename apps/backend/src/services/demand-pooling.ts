import mongoose from "mongoose";
import { DemandPool, PoolCommitment } from "../models/DemandPool.js";
import { ServiceDefinition } from "../models/Catalogue.js";
import type { DemandPool as SharedDemandPool, PoolTier } from "@zoassist/shared";

export interface PoolMatchQuery {
  serviceAreaId?: string | undefined;
  locality?: string | undefined;
  society?: string | undefined;
  latitude?: number | undefined;
  longitude?: number | undefined;
}

export interface DynamicPoolDetails {
  pool: any;
  currentTier: PoolTier;
  currentTierIndex: number;
  currentPricePaise: number;
  nextTier: PoolTier | null;
  neededForNextTier: number;
  capacityRemaining: number;
  isAtCapacity: boolean;
  waitlistCount: number;
  isExpired: boolean;
  userCommitment?: any | null;
}

/**
 * Calculates current tier and next unlock threshold for a given participant count.
 */
export function calculateTierStatus(pool: any, count?: number): {
  currentTier: PoolTier;
  currentTierIndex: number;
  currentPricePaise: number;
  nextTier: PoolTier | null;
  neededForNextTier: number;
} {
  const participantCount = count !== undefined ? count : (pool.currentParticipants || 0);
  const tiers: PoolTier[] = pool.tiers;
  if (!tiers || tiers.length === 0) {
    const fallback: PoolTier = {
      minParticipants: 1,
      unitPaise: pool.baseUnitPaise,
      label: "Base Rate",
    };
    return {
      currentTier: fallback,
      currentTierIndex: 0,
      currentPricePaise: pool.baseUnitPaise,
      nextTier: null,
      neededForNextTier: 0,
    };
  }

  // Tiers must be ordered by minParticipants ascending
  let activeTierIndex = 0;
  for (let i = 0; i < tiers.length; i++) {
    if (participantCount >= tiers[i]!.minParticipants) {
      activeTierIndex = i;
    }
  }

  const currentTier = tiers[activeTierIndex]!;
  const nextTier = activeTierIndex + 1 < tiers.length ? tiers[activeTierIndex + 1]! : null;
  const neededForNextTier = nextTier ? Math.max(0, nextTier.minParticipants - participantCount) : 0;

  return {
    currentTier,
    currentTierIndex: activeTierIndex,
    currentPricePaise: currentTier.unitPaise,
    nextTier,
    neededForNextTier,
  };
}

/**
 * Finds demand pools matching customer's location, society, or locality.
 */
export async function findMatchingPools(query: PoolMatchQuery): Promise<any[]> {
  const now = new Date();
  const filter: any = {
    status: { $in: ["ACTIVE", "UPCOMING"] },
    commitmentDeadline: { $gt: now },
  };

  if (query.serviceAreaId) {
    filter.$or = [
      { serviceAreaId: query.serviceAreaId },
      { serviceAreaId: "all" },
    ];
  }

  const pools = await DemandPool.find(filter).sort({ commitmentDeadline: 1 }).lean();

  // Score and filter by society, locality, or spatial distance
  const matched = pools.filter((p) => {
    // If no specific society or coordinates were provided in the query, return all active pools
    const querySociety = (query.society || "").toLowerCase().trim();
    const queryLocality = (query.locality || "").toLowerCase().trim();
    if (!querySociety && !queryLocality && query.latitude === undefined && !query.serviceAreaId) {
      return true;
    }

    // If pool targets entire city or service area, it matches
    if (p.targetType === "CITY" || p.targetType === "ZONE") {
      return true;
    }

    const target = (p.targetValue || "").toLowerCase().trim();
    const targetLocality = (p.targetLocality || "").toLowerCase().trim();

    // Exact or substring match on society or locality
    if (querySociety && (target.includes(querySociety) || querySociety.includes(target))) {
      return true;
    }
    if (
      queryLocality &&
      (target.includes(queryLocality) ||
        queryLocality.includes(target) ||
        targetLocality.includes(queryLocality) ||
        queryLocality.includes(targetLocality))
    ) {
      return true;
    }

    // Proximity check if lat/lng available
    if (
      typeof query.latitude === "number" &&
      typeof query.longitude === "number" &&
      p.location?.coordinates &&
      p.location.coordinates.length >= 2
    ) {
      const [pLng, pLat] = p.location.coordinates;
      const dLat = (query.latitude - pLat!) * 111;
      const dLng = (query.longitude - pLng!) * 111 * Math.cos((pLat! * Math.PI) / 180);
      const distKm = Math.hypot(dLat, dLng);
      if (distKm <= (p.radiusKm || 5.0)) {
        return true;
      }
    }

    return false;
  });

  return matched.map((p) => {
    const tierInfo = calculateTierStatus(p, p.currentParticipants);
    return {
      ...p,
      id: p._id.toString(),
      currentTier: tierInfo.currentTier,
      currentTierIndex: tierInfo.currentTierIndex,
      currentPricePaise: tierInfo.currentPricePaise,
      nextTier: tierInfo.nextTier,
      neededForNextTier: tierInfo.neededForNextTier,
      capacityRemaining: Math.max(0, p.maxCapacity - p.currentParticipants),
      isAtCapacity: p.currentParticipants >= p.maxCapacity,
    };
  });
}

/**
 * Gets a demand pool by ID with enriched dynamics and user commitment if authenticated.
 */
export async function getPoolWithDynamics(
  poolId: string,
  customerUid?: string,
): Promise<DynamicPoolDetails | null> {
  const pool = await DemandPool.findOne({
    $or: [{ poolId: poolId.toUpperCase() }, { _id: poolId.length === 24 ? poolId : null }].filter(Boolean),
  }).lean();

  if (!pool) return null;

  const waitlistCount = await PoolCommitment.countDocuments({
    poolId: pool.poolId,
    status: "WAITLISTED",
  });

  const tierInfo = calculateTierStatus(pool, pool.currentParticipants);

  let userCommitment = null;
  if (customerUid) {
    userCommitment = await PoolCommitment.findOne({
      poolId: pool.poolId,
      customerUid,
      status: { $ne: "CANCELLED" },
    }).lean();
  }

  const isExpired = new Date() > new Date(pool.commitmentDeadline) || pool.status !== "ACTIVE";

  return {
    pool: {
      ...pool,
      id: pool._id.toString(),
    },
    currentTier: tierInfo.currentTier,
    currentTierIndex: tierInfo.currentTierIndex,
    currentPricePaise: tierInfo.currentPricePaise,
    nextTier: tierInfo.nextTier,
    neededForNextTier: tierInfo.neededForNextTier,
    capacityRemaining: Math.max(0, pool.maxCapacity - pool.currentParticipants),
    isAtCapacity: pool.currentParticipants >= pool.maxCapacity,
    waitlistCount,
    isExpired,
    userCommitment,
  };
}

/**
 * Commits a customer to a pool or registers them on waitlist if at capacity.
 */
export async function commitToPool(params: {
  poolId: string;
  customerUid: string;
  customerName: string;
  customerPhone: string;
  address: any;
  isPrioritySlot: boolean;
  preferredTimeSlot?: string | undefined;
  bookingId?: string | undefined;
}): Promise<{
  commitment: any;
  isWaitlisted: boolean;
  tierUnlocked: boolean;
  newPricePaise: number;
}> {
  const isObjId = mongoose.isValidObjectId(params.poolId);
  const pool = await DemandPool.findOne({
    $or: [{ poolId: params.poolId.toUpperCase() }, ...(isObjId ? [{ _id: params.poolId }] : [])],
  });
  if (!pool) {
    throw new Error("Demand pool not found.");
  }

  const now = new Date();
  if (now > pool.commitmentDeadline || pool.status !== "ACTIVE") {
    throw new Error("This demand pool is no longer accepting new commitments.");
  }

  // Check if customer already committed
  const existing = await PoolCommitment.findOne({
    poolId: pool.poolId,
    customerUid: params.customerUid,
    status: { $ne: "CANCELLED" },
  });

  if (existing) {
    return {
      commitment: existing,
      isWaitlisted: existing.status === "WAITLISTED",
      tierUnlocked: false,
      newPricePaise: existing.currentPricePaise,
    };
  }

  // Capacity check
  const isAtCapacity = pool.currentParticipants >= pool.maxCapacity;

  if (isAtCapacity) {
    // Register on waitlist with zero charge
    const waitlistCommitment = await PoolCommitment.create({
      poolId: pool.poolId,
      customerUid: params.customerUid,
      customerName: params.customerName,
      customerPhone: params.customerPhone,
      address: params.address,
      isPrioritySlot: params.isPrioritySlot,
      preferredTimeSlot: params.preferredTimeSlot || null,
      committedTierIndex: 0,
      committedPricePaise: pool.baseUnitPaise,
      currentPricePaise: pool.baseUnitPaise,
      status: "WAITLISTED",
      bookingId: params.bookingId || null,
    });

    return {
      commitment: waitlistCommitment,
      isWaitlisted: true,
      tierUnlocked: false,
      newPricePaise: pool.baseUnitPaise,
    };
  }

  // Space available: increment participants
  const prevCount = pool.currentParticipants;
  const newCount = prevCount + 1;
  pool.currentParticipants = newCount;
  await pool.save();

  // Calculate new tier
  const { currentTier, currentTierIndex, currentPricePaise } = calculateTierStatus(pool, newCount);
  const prevTierInfo = calculateTierStatus(pool, prevCount);
  const tierUnlocked = currentTierIndex > prevTierInfo.currentTierIndex;

  // Create confirmed commitment
  const commitment = await PoolCommitment.create({
    poolId: pool.poolId,
    customerUid: params.customerUid,
    customerName: params.customerName,
    customerPhone: params.customerPhone,
    address: params.address,
    isPrioritySlot: params.isPrioritySlot,
    preferredTimeSlot: params.preferredTimeSlot || null,
    committedTierIndex: currentTierIndex,
    committedPricePaise: currentPricePaise,
    currentPricePaise,
    status: "COMMITTED",
    bookingId: params.bookingId || null,
  });

  // Retroactive Price Guarantee: If a cheaper tier was unlocked, update all active commitments
  if (tierUnlocked) {
    const activeCommitments = await PoolCommitment.find({
      poolId: pool.poolId,
      status: { $in: ["COMMITTED", "CONFIRMED"] },
    });

    for (const c of activeCommitments) {
      c.currentPricePaise = currentPricePaise;
      c.rebatePaise = Math.max(0, c.committedPricePaise - currentPricePaise);
      await c.save();
    }
  }

  return {
    commitment,
    isWaitlisted: false,
    tierUnlocked,
    newPricePaise: currentPricePaise,
  };
}

/**
 * Cancels a commitment and automatically promotes the oldest waitlisted customer.
 */
export async function cancelPoolCommitment(poolId: string, customerUid: string): Promise<any> {
  const isObjId = mongoose.isValidObjectId(poolId);
  const pool = await DemandPool.findOne({
    $or: [{ poolId: poolId.toUpperCase() }, ...(isObjId ? [{ _id: poolId }] : [])],
  });
  if (!pool) {
    throw new Error("Demand pool not found.");
  }

  const commitment = await PoolCommitment.findOne({
    poolId: pool.poolId,
    customerUid,
    status: { $in: ["COMMITTED", "CONFIRMED", "WAITLISTED"] },
  });

  if (!commitment) {
    throw new Error("No active commitment found for this pool.");
  }

  const wasCommitted = commitment.status !== "WAITLISTED";
  commitment.status = "CANCELLED";
  await commitment.save();

  if (wasCommitted) {
    const pool = await DemandPool.findOne({ poolId: poolId.toUpperCase() });
    if (pool) {
      // Find oldest waitlisted customer to promote
      const nextInLine = await PoolCommitment.findOne({
        poolId: pool.poolId,
        status: "WAITLISTED",
      }).sort({ createdAt: 1 });

      if (nextInLine) {
        // Promote waitlisted customer!
        const tierInfo = calculateTierStatus(pool, pool.currentParticipants);
        nextInLine.status = "COMMITTED";
        nextInLine.committedTierIndex = tierInfo.currentTierIndex;
        nextInLine.committedPricePaise = tierInfo.currentPricePaise;
        nextInLine.currentPricePaise = tierInfo.currentPricePaise;
        await nextInLine.save();
      } else {
        // Decrement participant count
        pool.currentParticipants = Math.max(0, pool.currentParticipants - 1);
        await pool.save();
      }
    }
  }

  return commitment;
}
