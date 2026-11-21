/**
 * Tests for specialist live en-route location tracking (TSK-WORKER-APP-002B).
 */
import {
  calculateDistanceMetres,
  normalizeBearingDegrees,
  speedMpsToKmph,
  PartnerTrackingController,
} from "../lib/partner-tracking";

// Mock dependencies
const mockUpdateLocation = jest.fn();
jest.mock("@/lib/api", () => ({
  partnerApi: {
    updateLocation: (...args: unknown[]) => mockUpdateLocation(...args),
  },
}));

const mockRequestPermissions = jest.fn();
const mockGetCurrentPosition = jest.fn();
const mockWatchPosition = jest.fn();
jest.mock("expo-location", () => ({
  requestForegroundPermissionsAsync: () => mockRequestPermissions(),
  getCurrentPositionAsync: (...args: unknown[]) => mockGetCurrentPosition(...args),
  watchPositionAsync: (...args: unknown[]) => mockWatchPosition(...args),
  Accuracy: { Balanced: 3, High: 4 },
}));

describe("Partner Tracking Math Helpers", () => {
  it("calculates haversine distance in metres accurately", () => {
    // Distance between Sector 62 Noida (28.628, 77.3649) and nearby point (~1.1 km)
    const dist = calculateDistanceMetres(28.628, 77.3649, 28.638, 77.3649);
    expect(dist).toBeGreaterThan(1000);
    expect(dist).toBeLessThan(1200);

    // Same point is 0
    expect(calculateDistanceMetres(28.5, 77.3, 28.5, 77.3)).toBe(0);
  });

  it("converts speed from m/s to km/h and clamps to realistic bounds", () => {
    expect(speedMpsToKmph(10)).toBe(36); // 10 m/s = 36 km/h
    expect(speedMpsToKmph(0)).toBe(0);
    expect(speedMpsToKmph(-5)).toBeUndefined();
    expect(speedMpsToKmph(null)).toBeUndefined();
    expect(speedMpsToKmph(undefined)).toBeUndefined();
    expect(speedMpsToKmph(100)).toBe(150); // Clamped to 150 km/h
  });

  it("normalizes bearing heading to 0..360 integer degrees", () => {
    expect(normalizeBearingDegrees(180.4)).toBe(180);
    expect(normalizeBearingDegrees(365)).toBe(5);
    expect(normalizeBearingDegrees(-10)).toBeUndefined();
    expect(normalizeBearingDegrees(null)).toBeUndefined();
  });
});

describe("PartnerTrackingController Lifecycle & Safeguards", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("fails safely and does not start tracking when permission is denied", async () => {
    mockRequestPermissions.mockResolvedValueOnce({ status: "denied" });

    let latestState: any = null;
    const controller = new PartnerTrackingController(
      { minIntervalMs: 5000 },
      (state) => {
        latestState = state;
      },
    );

    const started = await controller.startTracking("ZA-JOB-1", "token-1");
    expect(started).toBe(false);
    expect(controller.getStatus()).toBe("PERMISSION_DENIED");
    expect(mockUpdateLocation).not.toHaveBeenCalled();
    expect(latestState.errorMessage).toContain("permission is required");
  });

  it("starts tracking and transmits initial fix with exact backend schema", async () => {
    mockRequestPermissions.mockResolvedValueOnce({ status: "granted" });
    mockGetCurrentPosition.mockResolvedValueOnce({
      coords: {
        latitude: 28.628,
        longitude: 77.365,
        accuracy: 12,
        heading: 89.6,
        speed: 8.5, // ~31 km/h
      },
    });
    mockWatchPosition.mockResolvedValueOnce({
      remove: jest.fn(),
    });
    mockUpdateLocation.mockResolvedValueOnce({ success: true });

    const controller = new PartnerTrackingController({ minIntervalMs: 10000 });
    const started = await controller.startTracking("ZA-JOB-1", "token-1");

    expect(started).toBe(true);
    expect(controller.getStatus()).toBe("TRACKING");
    expect(mockUpdateLocation).toHaveBeenCalledWith(
      {
        bookingId: "ZA-JOB-1",
        latitude: 28.628,
        longitude: 77.365,
        accuracyMetres: 12,
        bearingDegrees: 90,
        speedKmph: 31,
      },
      "token-1",
    );
  });

  it("filters out noisy GPS readings worse than accuracy threshold", async () => {
    const controller = new PartnerTrackingController({ maxAccuracyMetres: 50 });
    // Manually put into tracking state
    (controller as any).status = "TRACKING";
    (controller as any).activeBookingId = "ZA-JOB-1";

    // Inaccurate reading (accuracy 85m > threshold 50m)
    const result = await controller.handleIncomingCoordinates(
      28.628,
      77.365,
      85, // accuracy
      180,
      10,
    );

    expect(result).toBe(false);
    expect(mockUpdateLocation).not.toHaveBeenCalled();
  });

  it("throttles rapid location ticks within minIntervalMs unless moved by minDistanceMetres", async () => {
    mockUpdateLocation.mockResolvedValue({ success: true });
    const controller = new PartnerTrackingController({
      minIntervalMs: 10000, // 10s
      minDistanceMetres: 20, // 20m
      maxAccuracyMetres: 100,
    });
    (controller as any).status = "TRACKING";
    (controller as any).activeBookingId = "ZA-JOB-1";

    // First coordinate update succeeds
    const first = await controller.handleIncomingCoordinates(28.628, 77.365, 10, 0, 5);
    expect(first).toBe(true);
    expect(mockUpdateLocation).toHaveBeenCalledTimes(1);

    // Second tick 1 second later with only 2 metres moved: dropped
    const second = await controller.handleIncomingCoordinates(
      28.62801,
      77.36501,
      10,
      0,
      5,
    );
    expect(second).toBe(false);
    expect(mockUpdateLocation).toHaveBeenCalledTimes(1);
  });

  it("in-flight lock: drops incoming tick when previous upload is still pending (no unbounded queue)", async () => {
    let resolveNetwork!: (v: any) => void;
    mockUpdateLocation.mockReturnValueOnce(
      new Promise((res) => {
        resolveNetwork = res;
      }),
    );

    const controller = new PartnerTrackingController({ minIntervalMs: 0 });
    (controller as any).status = "TRACKING";
    (controller as any).activeBookingId = "ZA-JOB-1";

    // First update in flight
    const p1 = controller.handleIncomingCoordinates(28.628, 77.365, 10);

    // Second update arrives while p1 is in flight
    const second = await controller.handleIncomingCoordinates(28.63, 77.37, 10);
    expect(second).toBe(false); // Dropped by in-flight lock

    resolveNetwork({ success: true });
    await p1;
    expect(mockUpdateLocation).toHaveBeenCalledTimes(1);
  });

  it("stopTracking tears down native subscriptions and resets active session", () => {
    const mockRemove = jest.fn();
    const controller = new PartnerTrackingController();
    (controller as any).status = "TRACKING";
    (controller as any).activeBookingId = "ZA-JOB-1";
    (controller as any).nativeSubscription = { remove: mockRemove };

    controller.stopTracking("ARRIVED");

    expect(mockRemove).toHaveBeenCalledTimes(1);
    expect(controller.getStatus()).toBe("STOPPED");
    expect(controller.getActiveBookingId()).toBeNull();
  });
});
