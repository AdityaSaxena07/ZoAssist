import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { connectMongo } from "../lib/mongodb.js";
import { Booking } from "../models/Booking.js";
import { PartnerProfile } from "../models/Other.js";
import { Assignment } from "../models/Assignment.js";
import { autoAssignPartner } from "../services/partner-assignment.js";

describe("TSK-DISPATCH-BUSY-OVERLAP-001: Arrival Window & Buffer Overlap Detection (Finding 13)", () => {
  const TEST_DATE = "2030-11-28";
  const SERVICE_SLUG = "general-housekeeping";
  const WORKER_P = "ptr-busy-overlap-p";
  const WORKER_Q = "ptr-busy-overlap-q";

  async function createTestBooking(
    bookingId: string,
    windowStart: string,
    windowEnd: string,
    overrides: Record<string, any> = {},
  ) {
    return Booking.create({
      bookingId,
      quoteId: `q-${bookingId}`,
      customerUid: "usr-cust-overlap",
      serviceAreaId: "greater-noida",
      items: [
        {
          serviceId: SERVICE_SLUG,
          serviceName: "Housekeeping",
          taskOptionId: "opt-overlap-1",
          taskOptionName: "Standard",
          qty: 1,
          unitPaise: 29900,
          totalPaise: 29900,
        },
      ],
      address: {
        label: "Home",
        flatOrHouse: "Flat 101",
        societyOrBuilding: "Galaxy Heights",
        locality: "Knowledge Park",
        city: "Greater Noida",
        state: "UP",
        pinCode: "201308",
        latitude: 28.474,
        longitude: 77.503,
        contactName: "Overlap Test Customer",
        contactPhone: "+919999900001",
      },
      location: { type: "Point", coordinates: [77.503, 28.474] },
      scheduledDate: TEST_DATE,
      scheduledWindowStart: windowStart,
      scheduledWindowEnd: windowEnd,
      availabilitySlotId: "slot-overlap-test",
      subtotalPaise: 29900,
      serviceFeePaise: 0,
      discountPaise: 0,
      totalPaise: 29900,
      status: "CONFIRMED",
      paymentStatus: "PAID",
      amountPaidPaise: 29900,
      startOtp: "112233",
      endOtp: "445566",
      ...overrides,
    });
  }

  beforeAll(async () => {
    await connectMongo();
  });

  afterAll(async () => {
    await Booking.deleteMany({ bookingId: { $regex: /^BK-OVERLAP-/ } });
    await Assignment.deleteMany({ partnerUid: { $in: [WORKER_P, WORKER_Q] } });
    await PartnerProfile.deleteMany({ uid: { $in: [WORKER_P, WORKER_Q] } });
  });

  beforeEach(async () => {
    await Booking.deleteMany({ bookingId: { $regex: /^BK-OVERLAP-/ } });
    await Assignment.deleteMany({ partnerUid: { $in: [WORKER_P, WORKER_Q] } });
    await PartnerProfile.deleteMany({ uid: { $in: [WORKER_P, WORKER_Q] } });

    // Set all other partners offline
    await PartnerProfile.updateMany(
      { uid: { $nin: [WORKER_P, WORKER_Q] } },
      { $set: { isOnline: false } },
    );

    const now = new Date();

    // Specialist P (Top rating 5.0, closer)
    await PartnerProfile.create({
      uid: WORKER_P,
      fullName: "Specialist P (Primary)",
      phone: "+919876543101",
      primaryService: SERVICE_SLUG,
      skills: [SERVICE_SLUG],
      verificationStatus: "APPROVED",
      isOnline: true,
      dutyState: "AVAILABLE",
      rating: 5.0,
      location: {
        type: "Point",
        coordinates: [77.504, 28.474],
      },
      locationUpdatedAt: now,
      lastOnlineAt: now,
    });

    // Specialist Q (Second candidate, rating 4.8)
    await PartnerProfile.create({
      uid: WORKER_Q,
      fullName: "Specialist Q (Backup)",
      phone: "+919876543102",
      primaryService: SERVICE_SLUG,
      skills: [SERVICE_SLUG],
      verificationStatus: "APPROVED",
      isOnline: true,
      dutyState: "AVAILABLE",
      rating: 4.8,
      location: {
        type: "Point",
        coordinates: [77.505, 28.475],
      },
      locationUpdatedAt: now,
      lastOnlineAt: now,
    });
  });

  it("1. Excludes specialist who has an overlapping booking with a different start time (Finding 13)", async () => {
    // Specialist P is assigned to Booking A (10:00 - 12:00)
    await createTestBooking("BK-OVERLAP-001A", "10:00", "12:00", {
      status: "CONFIRMED",
      assignedPartner: {
        partnerUid: WORKER_P,
        name: "Specialist P (Primary)",
        phone: "+919876543101",
      },
    });

    // Booking B arrives with overlapping arrival window (10:30 - 12:30)
    // Under old exact-start-match code, 10:30 != 10:00 so P was mistakenly marked free!
    await createTestBooking("BK-OVERLAP-001B", "10:30", "12:30");

    const result = await autoAssignPartner("BK-OVERLAP-001B");

    expect(result.success).toBe(true);
    // Specialist P must be detected as busy due to interval overlap; Specialist Q must be assigned
    expect(result.partner?.partnerUid).toBe(WORKER_Q);
  });

  it("2. Excludes specialist within 15-minute between-job travel buffer", async () => {
    // Specialist P has Booking A (10:00 - 11:00)
    await createTestBooking("BK-OVERLAP-002A", "10:00", "11:00", {
      status: "PARTNER_ASSIGNED",
      assignedPartner: {
        partnerUid: WORKER_P,
        name: "Specialist P (Primary)",
        phone: "+919876543101",
      },
    });

    // Booking B arrives with window 11:10 - 12:10 (only 10 min buffer, less than required 15 min)
    await createTestBooking("BK-OVERLAP-002B", "11:10", "12:10");

    const result = await autoAssignPartner("BK-OVERLAP-002B");

    expect(result.success).toBe(true);
    // P cannot make the 11:10 arrival with only 10m buffer; Q is assigned
    expect(result.partner?.partnerUid).toBe(WORKER_Q);
  });

  it("3. Allows specialist when gap provides full buffer without overlap", async () => {
    // Specialist P has Booking A (10:00 - 11:00)
    await createTestBooking("BK-OVERLAP-003A", "10:00", "11:00", {
      status: "CONFIRMED",
      assignedPartner: {
        partnerUid: WORKER_P,
        name: "Specialist P (Primary)",
        phone: "+919876543101",
      },
    });

    // Booking B arrives with window 11:30 - 12:30 (30 min gap, >= 30 min buffer sum)
    await createTestBooking("BK-OVERLAP-003B", "11:30", "12:30");

    const result = await autoAssignPartner("BK-OVERLAP-003B");

    expect(result.success).toBe(true);
    // P is available (gap >= 30 min) and is prioritized over Q due to higher rating 5.0 vs 4.8
    expect(result.partner?.partnerUid).toBe(WORKER_P);
  });

  it("4. Detects busy state when booking extension pushes into the buffer", async () => {
    // Specialist P has Booking A (10:00 - 11:00) with a 30-min extension (effective end 11:30)
    await createTestBooking("BK-OVERLAP-004A", "10:00", "11:00", {
      status: "IN_PROGRESS",
      totalExtensionMinutes: 30,
      assignedPartner: {
        partnerUid: WORKER_P,
        name: "Specialist P (Primary)",
        phone: "+919876543101",
      },
    });

    // Booking B arrives with window 11:35 - 12:35 (only 5 min after extended job end)
    await createTestBooking("BK-OVERLAP-004B", "11:35", "12:35");

    const result = await autoAssignPartner("BK-OVERLAP-004B");

    expect(result.success).toBe(true);
    // P is extended until 11:30, so 11:35 is inside the 15 min buffer -> Q is selected
    expect(result.partner?.partnerUid).toBe(WORKER_Q);
  });

  it("5. Rejects assignment when all specialists on duty overlap with the requested window", async () => {
    // P has booking 10:00 - 12:00
    await createTestBooking("BK-OVERLAP-005A", "10:00", "12:00", {
      status: "CONFIRMED",
      assignedPartner: { partnerUid: WORKER_P, name: "P" },
    });
    // Q has booking 10:30 - 12:30
    await createTestBooking("BK-OVERLAP-005B", "10:30", "12:30", {
      status: "CONFIRMED",
      assignedPartner: { partnerUid: WORKER_Q, name: "Q" },
    });

    // Booking C arrives for 11:00 - 13:00 (overlaps with both P and Q)
    await createTestBooking("BK-OVERLAP-005C", "11:00", "13:00");

    const result = await autoAssignPartner("BK-OVERLAP-005C");

    // Both specialists are busy, no other specialists online
    expect(result.success).toBe(false);
    expect(result.reason).toContain("No eligible approved partners");
  });
});
