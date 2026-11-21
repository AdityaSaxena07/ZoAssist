import { Platform, Vibration } from "react-native";
import { BRAND, BRAND_DARK, INK, SURFACE, CARD, triggerHaptic } from "../ui/tokens";
import { getDeviceId } from "../lib/api";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);

// Helper to calculate relative luminance according to WCAG 2.1 specs
function getLuminance(hex: string): number {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.substring(0, 2), 16) / 255;
  const g = parseInt(clean.substring(2, 4), 16) / 255;
  const b = parseInt(clean.substring(4, 6), 16) / 255;

  const toLinear = (c: number) =>
    c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);

  const R = toLinear(r);
  const G = toLinear(g);
  const B = toLinear(b);

  return 0.2126 * R + 0.7152 * G + 0.0722 * B;
}

// Calculate contrast ratio between two hex colors: (L1 + 0.05) / (L2 + 0.05)
function getContrastRatio(hex1: string, hex2: string): number {
  const lum1 = getLuminance(hex1);
  const lum2 = getLuminance(hex2);
  const brightest = Math.max(lum1, lum2);
  const darkest = Math.min(lum1, lum2);
  return (brightest + 0.05) / (darkest + 0.05);
}

describe("ZA-ACC-003 & ZA-UX-004: WCAG 2.1 AA Contrast Ratio Standards", () => {
  it("INK (#0F172A) on CARD (#FFFFFF) exceeds WCAG AAA standard (>= 7:1)", () => {
    const ratio = getContrastRatio(INK, CARD);
    // Typical dark slate on white gives ~15:1
    expect(ratio).toBeGreaterThanOrEqual(7.0);
  });

  it("INK (#0F172A) on SURFACE (#F8FAFC) exceeds WCAG AAA standard (>= 7:1)", () => {
    const ratio = getContrastRatio(INK, SURFACE);
    expect(ratio).toBeGreaterThanOrEqual(7.0);
  });

  it("BRAND (#0D5C58) on CARD (#FFFFFF) meets WCAG AA standard for normal text (>= 4.5:1)", () => {
    const ratio = getContrastRatio(BRAND, CARD);
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  });

  it("White text on BRAND (#0D5C58) meets WCAG AA standard (>= 4.5:1)", () => {
    const ratio = getContrastRatio("#FFFFFF", BRAND);
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  });

  it("White text on BRAND_DARK (#0A4643) exceeds WCAG AAA standard (>= 7:1)", () => {
    const ratio = getContrastRatio("#FFFFFF", BRAND_DARK);
    expect(ratio).toBeGreaterThanOrEqual(7.0);
  });
});

describe("ZA-UX-006 & ZA-DEV-005: Tactile Haptic Feedback & Graceful Hardware Fallbacks", () => {
  let vibrateSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    vibrateSpy = jest.spyOn(Vibration, "vibrate").mockImplementation(() => {});
  });

  afterEach(() => {
    vibrateSpy.mockRestore();
  });

  it("invokes Vibration.vibrate with correct patterns on native platforms", () => {
    // Selection / Light
    triggerHaptic("selection");
    expect(vibrateSpy).toHaveBeenCalledWith(10);

    triggerHaptic("light");
    expect(vibrateSpy).toHaveBeenCalledWith(10);

    // Medium
    triggerHaptic("medium");
    expect(vibrateSpy).toHaveBeenCalledWith(20);

    // Success multi-pulse pattern
    triggerHaptic("success");
    expect(vibrateSpy).toHaveBeenCalledWith([0, 15, 40, 20]);
  });

  it("handles web navigator.vibrate when Platform.OS is web", () => {
    const originalPlatform = Platform.OS;
    try {
      (Platform as any).OS = "web";
      const mockWebVibrate = jest.fn();
      (globalThis as any).navigator = { vibrate: mockWebVibrate };

      triggerHaptic("medium");
      expect(mockWebVibrate).toHaveBeenCalledWith(15);

      triggerHaptic("success");
      expect(mockWebVibrate).toHaveBeenCalledWith([10, 30, 15]);
    } finally {
      (Platform as any).OS = originalPlatform;
      delete (globalThis as any).navigator;
    }
  });

  it("fails gracefully without crashing when vibration hardware throws", () => {
    vibrateSpy.mockImplementation(() => {
      throw new Error("Hardware vibration unavailable on this test device");
    });

    expect(() => triggerHaptic("medium")).not.toThrow();
  });
});

describe("ZA-DEV-003: Device Header Tracking", () => {
  it("getDeviceId generates and persists a valid device identifier format", async () => {
    const deviceId = await getDeviceId();
    expect(deviceId).toBeDefined();
    expect(typeof deviceId).toBe("string");
    expect(deviceId.startsWith("DEV-")).toBe(true);

    // Subsequent calls return cached/persisted ID
    const cached = await getDeviceId();
    expect(cached).toBe(deviceId);
  });
});
