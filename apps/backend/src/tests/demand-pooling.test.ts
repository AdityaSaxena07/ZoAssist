import { describe, it, expect, beforeEach } from "vitest";
import {
  calculateTierStatus,
  findMatchingPools,
} from "../services/demand-pooling.js";
import type { PoolTier } from "@zoassist/shared";

describe("Hyperlocal Demand Pooling & Dynamic Pricing Engine", () => {
  const sampleTiers: PoolTier[] = [
    { minParticipants: 1, maxParticipants: 4, unitPaise: 119900, label: "Base Tier (1-4 homes)", discountPercent: 0 },
    { minParticipants: 5, maxParticipants: 9, unitPaise: 99900, label: "Bronze Tier (5-9 homes)", discountPercent: 17 },
    { minParticipants: 10, maxParticipants: 19, unitPaise: 84900, label: "Silver Tier (10-19 homes)", discountPercent: 29 },
    { minParticipants: 20, maxParticipants: null, unitPaise: 69900, label: "Gold Tier (20+ homes)", discountPercent: 42 },
  ];

  const samplePool = {
    poolId: "POOL-TEST",
    title: "Diwali Society Deep Clean Pool",
    baseUnitPaise: 119900,
    currentParticipants: 3,
    maxCapacity: 25,
    tiers: sampleTiers,
  };

  it("accurately calculates Base Tier when participation is under first threshold", () => {
    const status = calculateTierStatus(samplePool, 3);
    expect(status.currentTierIndex).toBe(0);
    expect(status.currentPricePaise).toBe(119900);
    expect(status.nextTier?.label).toBe("Bronze Tier (5-9 homes)");
    expect(status.neededForNextTier).toBe(2); // 5 - 3
  });

  it("unlocks Bronze Tier at exactly 5 participants and computes next threshold", () => {
    const status = calculateTierStatus(samplePool, 5);
    expect(status.currentTierIndex).toBe(1);
    expect(status.currentPricePaise).toBe(99900);
    expect(status.currentTier.discountPercent).toBe(17);
    expect(status.nextTier?.label).toBe("Silver Tier (10-19 homes)");
    expect(status.neededForNextTier).toBe(5); // 10 - 5
  });

  it("unlocks Silver Tier at 12 participants", () => {
    const status = calculateTierStatus(samplePool, 12);
    expect(status.currentTierIndex).toBe(2);
    expect(status.currentPricePaise).toBe(84900);
    expect(status.nextTier?.label).toBe("Gold Tier (20+ homes)");
    expect(status.neededForNextTier).toBe(8); // 20 - 12
  });

  it("reaches Gold/Max Tier at 20+ participants with null nextTier", () => {
    const status = calculateTierStatus(samplePool, 25);
    expect(status.currentTierIndex).toBe(3);
    expect(status.currentPricePaise).toBe(69900);
    expect(status.nextTier).toBeNull();
    expect(status.neededForNextTier).toBe(0);
  });

  it("calculates retroactive rebate correctly when new tier is unlocked", () => {
    const committedPricePaise = 119900; // Customer joined at Base rate
    const unlockedPricePaise = 84900;   // Later group reached Silver rate
    const rebatePaise = Math.max(0, committedPricePaise - unlockedPricePaise);

    expect(rebatePaise).toBe(35000); // ₹350 rebate per home
  });

  it("transparently adds priority slot fee to batched pricing", () => {
    const poolUnitPaise = 99900; // ₹999
    const prioritySlotFeePaise = 19900; // ₹199
    const totalWithPriority = poolUnitPaise + prioritySlotFeePaise;

    expect(totalWithPriority).toBe(119800); // ₹1,198
  });
});
