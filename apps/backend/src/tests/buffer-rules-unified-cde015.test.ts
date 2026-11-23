/**
 * CDE-015 · Unified Between-Job Buffer & Dynamic Travel Buffer Verification Suite
 *
 * Verifies:
 * 1. Pure interval conflict algebra under variable buffers (symmetrical, single-counted)
 * 2. Great-circle distance & urban road travel ETA (20 km/h + 5 min base)
 * 3. Dynamic travel buffer expansion based on geographic coordinates (Math.max(15, roadEta))
 * 4. Concentric dispatch candidate busy-filtering using dynamic road travel buffer
 * 5. On-site duration extension availability evaluation using dynamic road travel buffer
 */

import "dotenv/config";
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import mongoose from "mongoose";
import { connectMongo } from "../lib/mongodb.js";
import { Booking } from "../models/Booking.js";
import { PartnerProfile } from "../models/Other.js";
import { ServiceArea } from "../models/ServiceArea.js";
import { WorkerSchedule, WorkerSlotReservation } from "../models/WorkerSlot.js";
import {
  intervalsConflictWithBuffer,
  calculateDistanceKm,
  calculateRoadEtaMinutes,
  extractCoordinates,
  calculateEffectiveTravelBuffer,
  DEFAULT_BASELINE_BUFFER_MINUTES,
} from "../services/buffer-rules.js";
import { autoAssignPartner } from "../services/partner-assignment.js";
import { checkPartnerAvailability } from "../routes/bookings.js";

const AREA = "cde015-area";
const DATE = "2030-12-05";
const WORKER_P = "ptr-cde015-p";
const WORKER_Q = "ptr-cde015-q";

describe("CDE-015 · 1. Pure Interval Conflict Algebra & Dynamic Travel Buffer", () => {
  it("determines interval conflict with exact single buffer boundary", () => {
    // Job A: 09:00 - 11:00 (540 - 660). Buffer: 15 min.
    // Job B starting at 11:15 (gap = 15 min) -> NO CONFLICT
    expect(intervalsConflictWithBuffer(540, 660, 675, 735, 15)).toBe(false);
    expect(intervalsConflictWithBuffer(675, 735, 540, 660, 15)).toBe(false); // Symmetrical

    // Job B starting at 11:14 (gap = 14 min < 15 min) -> CONFLICT
    expect(intervalsConflictWithBuffer(540, 660, 674, 734, 15)).toBe(true);
    expect(intervalsConflictWithBuffer(674, 734, 540, 660, 15)).toBe(true); // Symmetrical

    // Overlapping intervals -> CONFLICT
    expect(intervalsConflictWithBuffer(540, 660, 600, 720, 15)).toBe(true);

    // Zero buffer allows adjacent back-to-back jobs
    expect(intervalsConflictWithBuffer(540, 660, 660, 720, 0)).toBe(false);
    expect(intervalsConflictWithBuffer(540, 660, 659, 720, 0)).toBe(true);
  });

  it("calculates realistic urban road ETA (20 km/h + 5 min traffic)", () => {
    expect(calculateRoadEtaMinutes(0)).toBe(5);
    expect(calculateRoadEtaMinutes(1.0)).toBe(8); // ceil(3) + 5 = 8
    expect(calculateRoadEtaMinutes(5.0)).toBe(20); // ceil(15) + 5 = 20
    expect(calculateRoadEtaMinutes(10.0)).toBe(35); // ceil(30) + 5 = 35
    expect(calculateRoadEtaMinutes(15.0)).toBe(50); // ceil(45) + 5 = 50
  });

  it("extracts coordinates accurately from GeoJSON or address models", () => {
    const geoJsonEntity = { location: { type: "Point", coordinates: [77.501, 28.471] } };
    expect(extractCoordinates(geoJsonEntity)).toEqual({ lat: 28.471, lng: 77.501 });

    const addressEntity = { address: { latitude: 28.48, longitude: 77.52 } };
    expect(extractCoordinates(addressEntity)).toEqual({ lat: 28.48, lng: 77.52 });

    const flatEntity = { latitude: 28.49, longitude: 77.53 };
    expect(extractCoordinates(flatEntity)).toEqual({ lat: 28.49, lng: 77.53 });

    expect(extractCoordinates(null)).toBeNull();
    expect(extractCoordinates({})).toBeNull();
  });

  it("expands buffer dynamically when road travel requires more than 15 minutes", () => {
    // 0.2 km away -> 6 min ETA -> baseline 15 min wins
    const closeA = { location: { type: "Point", coordinates: [77.50, 28.47] } };
    const closeB = { location: { type: "Point", coordinates: [77.501, 28.471] } };
    expect(calculateEffectiveTravelBuffer(closeA, closeB, 15)).toBe(15);

    // 10 km away -> ~35 min ETA -> dynamic road travel buffer wins
    const distantA = { address: { latitude: 28.47, longitude: 77.50 } };
    const distantB = { address: { latitude: 28.38, longitude: 77.50 } }; // ~10 km south
    const buf = calculateEffectiveTravelBuffer(distantA, distantB, 15);
    expect(buf).toBeGreaterThan(30);

    // Missing coordinates falls back safely to baseline 15 min
    expect(calculateEffectiveTravelBuffer(closeA, {}, 15)).toBe(15);
  });
});

describe("CDE-015 · 2. Concentric Dispatch Integration with Dynamic Travel Buffer", () => {
  beforeAll(async () => {
    await connectMongo();
    expect(mongoose.connection.name).not.toBe("zoassist");
  });

  const clean = async () => {
    await Booking.deleteMany({ bookingId: /^ZA-CDE015-/ });
    await PartnerProfile.deleteMany({ uid: /^ptr-cde015-/ });
    await PartnerProfile.updateMany(
      { uid: { $nin: [WORKER_P, WORKER_Q] } },
      { $set: { isOnline: false } },
    );
    await WorkerSchedule.deleteMany({ partnerUid: /^ptr-cde015-/ });
    await WorkerSlotReservation.deleteMany({ serviceAreaId: AREA });
    await ServiceArea.deleteMany({ cityId: AREA });
  };

  beforeEach(async () => {
    await clean();
    await ServiceArea.create({
      cityId: AREA,
      displayName: "CDE015 Area",
      state: "UP",
      region: "NCR",
      isActive: true,
      boundingBox: { swLat: 28.0, swLng: 77.0, neLat: 29.0, neLng: 78.0 },
      serviceIds: ["cleaning"],
    });

    // Worker P (High rating 5.0)
    await PartnerProfile.create({
      uid: WORKER_P,
      fullName: "Specialist P (Primary 5.0)",
      phone: "+919876543201",
      primaryService: "cleaning",
      verificationStatus: "APPROVED",
      serviceAreaId: AREA,
      zones: [AREA],
      rating: 5.0,
      completedBookings: 50,
      location: { type: "Point", coordinates: [77.50, 28.47] },
    });

    // Worker Q (Secondary rating 4.8)
    await PartnerProfile.create({
      uid: WORKER_Q,
      fullName: "Specialist Q (Backup 4.8)",
      phone: "+919876543202",
      primaryService: "cleaning",
      verificationStatus: "APPROVED",
      serviceAreaId: AREA,
      zones: [AREA],
      rating: 4.8,
      completedBookings: 20,
      location: { type: "Point", coordinates: [77.50, 28.47] },
    });
  });

  afterAll(clean);

  it("excludes specialist P when distant booking travel buffer conflicts, assigning backup Q", async () => {
    // Worker P has a booking ending at 11:00 at Site 1 (28.47, 77.50)
    await Booking.create({
      bookingId: "ZA-CDE015-JOB1",
      quoteId: "q-1",
      customerUid: "cust-1",
      serviceAreaId: AREA,
      items: [{ serviceId: "cleaning", serviceName: "Cleaning", taskOptionId: "o", taskOptionName: "o", qty: 1, unitPaise: 100, totalPaise: 100 }],
      address: { label: "Site 1", flatOrHouse: "1", locality: "Loc 1", city: "C", state: "S", pinCode: "201310", latitude: 28.47, longitude: 77.50 },
      location: { type: "Point", coordinates: [77.50, 28.47] },
      scheduledDate: DATE,
      scheduledWindowStart: "09:00",
      scheduledWindowEnd: "11:00",
      availabilitySlotId: "slot-1",
      subtotalPaise: 100,
      serviceFeePaise: 0,
      totalPaise: 100,
      status: "CONFIRMED",
      paymentStatus: "PAID",
      assignedPartner: { partnerUid: WORKER_P, name: "Specialist P", phone: "+919876543201" },
    });

    // New booking arrives for 11:25 - 12:25 (25 min gap).
    // If nearby: 25 min gap >= 15 min baseline -> P would be free and win on 5.0 rating.
    // BUT this booking is ~10 km away at Site 2 (28.38, 77.50) -> requires ~35 min travel buffer!
    const distantBooking = await Booking.create({
      bookingId: "ZA-CDE015-JOB2",
      quoteId: "q-2",
      customerUid: "cust-2",
      serviceAreaId: AREA,
      items: [{ serviceId: "cleaning", serviceName: "Cleaning", taskOptionId: "o", taskOptionName: "o", qty: 1, unitPaise: 100, totalPaise: 100 }],
      address: { label: "Site 2", flatOrHouse: "2", locality: "Loc 2", city: "C", state: "S", pinCode: "201310", latitude: 28.38, longitude: 77.50 },
      location: { type: "Point", coordinates: [77.50, 28.38] },
      scheduledDate: DATE,
      scheduledWindowStart: "11:25",
      scheduledWindowEnd: "12:25",
      availabilitySlotId: "slot-2",
      subtotalPaise: 100,
      serviceFeePaise: 0,
      totalPaise: 100,
      status: "CONFIRMED",
      paymentStatus: "PAID",
    });

    const dispatchResult = await autoAssignPartner(distantBooking.bookingId);
    expect(dispatchResult.success).toBe(true);
    // P cannot reach Site 2 in 25 min due to ~35m road travel buffer, so Q is correctly assigned
    expect(dispatchResult.partner?.partnerUid).toBe(WORKER_Q);
  });

  it("allows specialist P when nearby booking fits comfortably within road travel buffer", async () => {
    // Worker P has a booking ending at 11:00 at Site 1 (28.47, 77.50)
    await Booking.create({
      bookingId: "ZA-CDE015-JOB3",
      quoteId: "q-3",
      customerUid: "cust-3",
      serviceAreaId: AREA,
      items: [{ serviceId: "cleaning", serviceName: "Cleaning", taskOptionId: "o", taskOptionName: "o", qty: 1, unitPaise: 100, totalPaise: 100 }],
      address: { label: "Site 1", flatOrHouse: "1", locality: "Loc 1", city: "C", state: "S", pinCode: "201310", latitude: 28.47, longitude: 77.50 },
      location: { type: "Point", coordinates: [77.50, 28.47] },
      scheduledDate: DATE,
      scheduledWindowStart: "09:00",
      scheduledWindowEnd: "11:00",
      availabilitySlotId: "slot-3",
      subtotalPaise: 100,
      serviceFeePaise: 0,
      totalPaise: 100,
      status: "CONFIRMED",
      paymentStatus: "PAID",
      assignedPartner: { partnerUid: WORKER_P, name: "Specialist P", phone: "+919876543201" },
    });

    // New booking arrives for 11:20 - 12:20 (20 min gap) in the SAME society (0.1 km away)
    const nearbyBooking = await Booking.create({
      bookingId: "ZA-CDE015-JOB4",
      quoteId: "q-4",
      customerUid: "cust-4",
      serviceAreaId: AREA,
      items: [{ serviceId: "cleaning", serviceName: "Cleaning", taskOptionId: "o", taskOptionName: "o", qty: 1, unitPaise: 100, totalPaise: 100 }],
      address: { label: "Site 1 Tower B", flatOrHouse: "2B", locality: "Loc 1", city: "C", state: "S", pinCode: "201310", latitude: 28.4705, longitude: 77.5005 },
      location: { type: "Point", coordinates: [77.5005, 28.4705] },
      scheduledDate: DATE,
      scheduledWindowStart: "11:20",
      scheduledWindowEnd: "12:20",
      availabilitySlotId: "slot-4",
      subtotalPaise: 100,
      serviceFeePaise: 0,
      totalPaise: 100,
      status: "CONFIRMED",
      paymentStatus: "PAID",
    });

    const dispatchResult = await autoAssignPartner(nearbyBooking.bookingId);
    expect(dispatchResult.success).toBe(true);
    // P is available (20 min gap >= 15 min baseline) and prioritized over Q due to 5.0 rating
    expect(dispatchResult.partner?.partnerUid).toBe(WORKER_P);
  });
});

describe("CDE-015 · 3. Duration Extension Check with Dynamic Travel Buffer", () => {
  beforeAll(async () => {
    await connectMongo();
    expect(mongoose.connection.name).not.toBe("zoassist");
  });

  const clean = async () => {
    await Booking.deleteMany({ bookingId: /^ZA-CDE015-EXT-/ });
    await WorkerSlotReservation.deleteMany({ serviceAreaId: AREA });
  };

  beforeEach(clean);
  afterAll(clean);

  it("rejects extension when extended end overruns travel buffer to the next booking", async () => {
    const activeBooking = await Booking.create({
      bookingId: "ZA-CDE015-EXT-1",
      quoteId: "q-ext1",
      customerUid: "cust-ext1",
      serviceAreaId: AREA,
      items: [{ serviceId: "cleaning", serviceName: "Cleaning", taskOptionId: "o", taskOptionName: "o", qty: 1, unitPaise: 100, totalPaise: 100 }],
      address: { label: "Site 1", flatOrHouse: "1", locality: "Loc 1", city: "C", state: "S", pinCode: "201310", latitude: 28.47, longitude: 77.50 },
      location: { type: "Point", coordinates: [77.50, 28.47] },
      scheduledDate: DATE,
      scheduledWindowStart: "09:00",
      scheduledWindowEnd: "10:30",
      availabilitySlotId: "slot-ext1",
      subtotalPaise: 100,
      serviceFeePaise: 0,
      totalPaise: 100,
      status: "IN_PROGRESS",
      paymentStatus: "PAID",
      assignedPartner: { partnerUid: WORKER_P, name: "Specialist P", phone: "+919876543201" },
    });

    // Next booking is at 11:30, but ~10 km away (Site 2, requires ~35 min travel buffer)
    await Booking.create({
      bookingId: "ZA-CDE015-EXT-2",
      quoteId: "q-ext2",
      customerUid: "cust-ext2",
      serviceAreaId: AREA,
      items: [{ serviceId: "cleaning", serviceName: "Cleaning", taskOptionId: "o", taskOptionName: "o", qty: 1, unitPaise: 100, totalPaise: 100 }],
      address: { label: "Site 2", flatOrHouse: "2", locality: "Loc 2", city: "C", state: "S", pinCode: "201310", latitude: 28.38, longitude: 77.50 },
      location: { type: "Point", coordinates: [77.50, 28.38] },
      scheduledDate: DATE,
      scheduledWindowStart: "11:30",
      scheduledWindowEnd: "13:30",
      availabilitySlotId: "slot-ext2",
      subtotalPaise: 100,
      serviceFeePaise: 0,
      totalPaise: 100,
      status: "CONFIRMED",
      paymentStatus: "PAID",
      assignedPartner: { partnerUid: WORKER_P, name: "Specialist P", phone: "+919876543201" },
    });

    // Extending active job from 10:30 to 11:15 leaves only 15 min before 11:30.
    // 15 min < 35 min road travel buffer required to reach Site 2 -> MUST REJECT
    const check1 = await checkPartnerAvailability(WORKER_P, activeBooking.bookingId, DATE, "11:15");
    expect(check1.available).toBe(false);
    expect(check1.conflictReason).toContain("another booking");

    // Extending to 10:45 leaves 45 min before 11:30.
    // 45 min >= 35 min road travel buffer -> ALLOWED
    const check2 = await checkPartnerAvailability(WORKER_P, activeBooking.bookingId, DATE, "10:45");
    expect(check2.available).toBe(true);
  });
});
