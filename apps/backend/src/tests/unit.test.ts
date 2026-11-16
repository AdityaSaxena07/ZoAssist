import { describe, it, expect } from "vitest";
import {
  multiplyPaise,
  sumPaise,
  applyDiscount,
  formatINR,
  SERVICE_FEE_PAISE,
  isInsideBoundingBox,
  computeServiceability,
  findServiceArea,
  canTransition,
  validNextStates,
  isTerminalState,
} from "@zoassist/shared";
import { signQuote, verifyQuoteToken, QUOTE_TTL_MS } from "../lib/quote-token.js";

// ─── Money utilities ───────────────────────────────────────────────────────────

describe("money utilities", () => {

  it("multiplies unit price by quantity exactly", () => {
    expect(multiplyPaise(12900, 1)).toBe(12900);
    expect(multiplyPaise(12900, 3)).toBe(38700);
    expect(multiplyPaise(9900, 5)).toBe(49500);
  });

  it("sums paise amounts without floating-point drift", () => {
    expect(sumPaise([12900, 14900, 7900])).toBe(35700);
    expect(sumPaise([])).toBe(0);
  });

  it("applies discount and floors at 0", () => {
    expect(applyDiscount(35700, 2900)).toBe(32800);
    expect(applyDiscount(100, 500)).toBe(0); // never negative
  });

  it("formats INR correctly", () => {
    expect(formatINR(12900)).toContain("129");
    expect(formatINR(0)).toContain("0");
  });

  it("service fee constant is 1900 paise (₹19)", () => {
    expect(SERVICE_FEE_PAISE).toBe(1900);
  });
});

// ─── Geo utilities ─────────────────────────────────────────────────────────────

describe("geo utilities", () => {

  const greaterNoidaBox = { swLat: 28.43, swLng: 77.48, neLat: 28.65, neLng: 77.62 };
  const greaterNoidaArea = {
    id: "1",
    cityId: "greater-noida",
    displayName: "Greater Noida",
    isActive: true,
    isPaused: false,
    boundingBox: greaterNoidaBox,
    serviceIds: ["floor-cleaning"],
    launchedAt: null,
  };

  describe("isInsideBoundingBox", () => {
    it("returns true for a coordinate inside the box", () => {
      // Pari Chowk, Greater Noida — clearly inside
      expect(isInsideBoundingBox({ latitude: 28.545, longitude: 77.565 }, greaterNoidaBox)).toBe(true);
    });

    it("returns false for a coordinate outside the box", () => {
      // Connaught Place, Delhi — well outside Greater Noida
      expect(isInsideBoundingBox({ latitude: 28.6315, longitude: 77.2167 }, greaterNoidaBox)).toBe(false);
    });

    it("returns true on the boundary (inclusive)", () => {
      expect(isInsideBoundingBox({ latitude: 28.43, longitude: 77.48 }, greaterNoidaBox)).toBe(true);
      expect(isInsideBoundingBox({ latitude: 28.65, longitude: 77.62 }, greaterNoidaBox)).toBe(true);
    });
  });

  describe("computeServiceability", () => {
    it("returns isServiceable:true for a Greater Noida point", () => {
      const result = computeServiceability({ latitude: 28.545, longitude: 77.565 }, [greaterNoidaArea]);
      expect(result.isServiceable).toBe(true);
      expect(result.comingSoon).toBe(false);
      expect(result.serviceArea?.cityId).toBe("greater-noida");
    });

    it("returns comingSoon:true for a point with no matching area", () => {
      const result = computeServiceability({ latitude: 19.076, longitude: 72.877 }, [greaterNoidaArea]);
      expect(result.isServiceable).toBe(false);
      expect(result.comingSoon).toBe(true);
      expect(result.serviceArea).toBeNull();
    });

    it("returns comingSoon:true for an inactive area", () => {
      const inactiveArea = { ...greaterNoidaArea, isActive: false };
      const result = computeServiceability({ latitude: 28.545, longitude: 77.565 }, [inactiveArea]);
      expect(result.isServiceable).toBe(false);
      expect(result.comingSoon).toBe(true);
    });

    it("returns comingSoon:true when stateActive is false", () => {
      const stateDisabledArea = { ...greaterNoidaArea, state: "Uttar Pradesh", stateActive: false };
      const result = computeServiceability({ latitude: 28.545, longitude: 77.565 }, [stateDisabledArea]);
      expect(result.isServiceable).toBe(false);
      expect(result.comingSoon).toBe(true);
      expect(result.stateActive).toBe(false);
      expect(result.message).toContain("Uttar Pradesh");
    });

    it("returns comingSoon:true when regionActive is false", () => {
      const regionDisabledArea = { ...greaterNoidaArea, region: "Delhi NCR", regionActive: false };
      const result = computeServiceability({ latitude: 28.545, longitude: 77.565 }, [regionDisabledArea]);
      expect(result.isServiceable).toBe(false);
      expect(result.comingSoon).toBe(true);
      expect(result.regionActive).toBe(false);
      expect(result.message).toContain("Delhi NCR");
    });

    it("returns isPaused:true for a paused area", () => {
      const pausedArea = { ...greaterNoidaArea, isPaused: true };
      const result = computeServiceability({ latitude: 28.545, longitude: 77.565 }, [pausedArea]);
      expect(result.isServiceable).toBe(false);
      expect(result.isPaused).toBe(true);
    });
  });

  describe("findServiceArea", () => {
    it("returns the matching area for a given point", () => {
      const found = findServiceArea({ latitude: 28.545, longitude: 77.565 }, [greaterNoidaArea]);
      expect(found?.cityId).toBe("greater-noida");
    });

    it("returns undefined when no area matches", () => {
      const found = findServiceArea({ latitude: 19.076, longitude: 72.877 }, [greaterNoidaArea]);
      expect(found).toBeUndefined();
    });
  });
});

// ─── Assignment state machine ──────────────────────────────────────────────────

describe("assignment state machine", () => {

  it("allows valid transitions", () => {
    expect(canTransition("ASSIGNED", "ACCEPTED")).toBe(true);
    expect(canTransition("ACCEPTED", "EN_ROUTE")).toBe(true);
    expect(canTransition("EN_ROUTE", "ARRIVED")).toBe(true);
    expect(canTransition("ARRIVED", "IN_PROGRESS")).toBe(true);
    expect(canTransition("IN_PROGRESS", "COMPLETION_REQUESTED")).toBe(true);
    expect(canTransition("COMPLETION_REQUESTED", "COMPLETED")).toBe(true);
  });

  it("allows cancellation from non-terminal states", () => {
    expect(canTransition("ASSIGNED", "CANCELLED")).toBe(true);
    expect(canTransition("ACCEPTED", "CANCELLED")).toBe(true);
    expect(canTransition("EN_ROUTE", "CANCELLED")).toBe(true);
    expect(canTransition("IN_PROGRESS", "CANCELLED")).toBe(true);
  });

  it("rejects invalid transitions", () => {
    expect(canTransition("ASSIGNED", "COMPLETED")).toBe(false);
    expect(canTransition("COMPLETED", "CANCELLED")).toBe(false);
    expect(canTransition("COMPLETED", "ACCEPTED")).toBe(false);
    expect(canTransition("CANCELLED", "ACCEPTED")).toBe(false);
  });

  it("identifies terminal states correctly", () => {
    expect(isTerminalState("COMPLETED")).toBe(true);
    expect(isTerminalState("CANCELLED")).toBe(true);
    expect(isTerminalState("REJECTED")).toBe(true);
    expect(isTerminalState("ASSIGNED")).toBe(false);
    expect(isTerminalState("IN_PROGRESS")).toBe(false);
  });

  it("returns valid next states", () => {
    expect(validNextStates("ASSIGNED")).toContain("ACCEPTED");
    expect(validNextStates("ASSIGNED")).toContain("CANCELLED");
    expect(validNextStates("COMPLETED")).toHaveLength(0);
  });
});

// ─── Quote token ────────────────────────────────────────────────────────────────

describe("quote token signing and verification", () => {

  const validPayload = {
    quoteId: "QT-TESTTESTTEST",
    serviceAreaId: "greater-noida",
    totalPaise: 30800,
    expiresAt: new Date(Date.now() + QUOTE_TTL_MS).toISOString(),
  };

  it("signs and verifies a valid payload", () => {
    const token = signQuote(validPayload);
    expect(() => verifyQuoteToken(validPayload, token)).not.toThrow();
  });

  it("rejects a tampered totalPaise", () => {
    const token = signQuote(validPayload);
    expect(() =>
      verifyQuoteToken({ ...validPayload, totalPaise: 1 }, token),
    ).toThrow("Quote token is invalid.");
  });

  it("rejects a tampered quoteId", () => {
    const token = signQuote(validPayload);
    expect(() =>
      verifyQuoteToken({ ...validPayload, quoteId: "QT-FAKE" }, token),
    ).toThrow("Quote token is invalid.");
  });

  it("rejects an expired quote", () => {
    const expiredPayload = {
      ...validPayload,
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    };
    const token = signQuote(expiredPayload);
    expect(() => verifyQuoteToken(expiredPayload, token)).toThrow("Quote has expired.");
  });
});
