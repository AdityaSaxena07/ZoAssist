import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import { createApp } from "../app.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { connectMongo } from "../lib/mongodb.js";
import { Booking } from "../models/Booking.js";
import { SocietyPass } from "../models/SocietyPass.js";
import { Assignment } from "../models/Assignment.js";
import { PartnerProfile } from "../models/Other.js";
import { Notification } from "../models/Notification.js";
import { createOrUpdateSocietyPass } from "../services/society-pass.js";

const app = createApp();

const CUSTOMER_UID = "usr-gatepass-cust";
const PARTNER_UID = "ptr-gatepass-specialist";
const OTHER_PARTNER_UID = "ptr-gatepass-other";

const customerAuth = `Bearer ${signSessionToken({ uid: CUSTOMER_UID, role: "CUSTOMER", phone: "+919811122233" } as any)}`;
const partnerAuth = `Bearer ${signSessionToken({ uid: PARTNER_UID, role: "PARTNER", phone: "+919876543210" } as any)}`;
const otherPartnerAuth = `Bearer ${signSessionToken({ uid: OTHER_PARTNER_UID, role: "PARTNER", phone: "+919998887776" } as any)}`;

describe("Gated Community & Society Gate Pass Lifecycle (TSK-SOCIETY-GATEPASS-001)", () => {
  beforeAll(async () => {
    await connectMongo();
    await PartnerProfile.findOneAndUpdate(
      { uid: PARTNER_UID },
      {
        $set: {
          uid: PARTNER_UID,
          fullName: "Ramesh Sharma",
          phone: "+919876543210",
          verificationStatus: "VERIFIED",
          dutyState: "AVAILABLE",
        },
      },
      { upsert: true },
    );
  });

  afterAll(async () => {
    await Booking.deleteMany({ customerUid: CUSTOMER_UID });
    await SocietyPass.deleteMany({ customerUid: CUSTOMER_UID });
    await Assignment.deleteMany({ partnerUid: { $in: [PARTNER_UID, OTHER_PARTNER_UID] } });
    await Notification.deleteMany({ recipientUid: CUSTOMER_UID });
  });

  let bookingId: string;

  it("1. Automatically creates a 6-digit CSPRNG SocietyPass when booking in a registered society", async () => {
    bookingId = `ZA-SOC-${Date.now().toString(36).toUpperCase()}`;

    const newBooking = await Booking.create({
      bookingId,
      customerUid: CUSTOMER_UID,
      serviceAreaId: "greater-noida",
      availabilitySlotId: "slot-society-demo",
      scheduledDate: "2026-11-28",
      scheduledWindowStart: "10:00",
      scheduledWindowEnd: "12:00",
      items: [
        {
          serviceId: "cleaning",
          serviceName: "Society Deep Cleaning",
          taskOptionId: "opt-1",
          taskOptionName: "2 BHK",
          qty: 1,
          unitPaise: 49900,
          totalPaise: 49900,
        },
      ],
      address: {
        label: "Home",
        flatOrHouse: "Flat 1204, Tower 3",
        societyOrBuilding: "ATS Dolce",
        locality: "Zeta 1",
        city: "Greater Noida",
        state: "Uttar Pradesh",
        pinCode: "201306",
        latitude: 28.514,
        longitude: 77.412,
        serviceInstructions: "Ring bell and show MyGate pass code at Gate 2",
        contactName: "Pooja Verma",
        contactPhone: "+919811122233",
      },
      location: { type: "Point", coordinates: [77.412, 28.514] },
      subtotalPaise: 49900,
      discountPaise: 0,
      serviceFeePaise: 0,
      totalPaise: 49900,
      quoteId: `quote-${bookingId}`,
      status: "CONFIRMED",
      paymentStatus: "PAID",
      amountPaidPaise: 49900,
    });

    const pass = await createOrUpdateSocietyPass(newBooking);

    expect(pass).toBeTruthy();
    expect(pass!.societyName).toBe("ATS Dolce");
    expect(pass!.gateEntrySystem).toBe("MY_GATE");
    expect(pass!.status).toBe("PRE_APPROVED");
    expect(pass!.gatePassCode).toMatch(/^\d{6}$/); // Exactly 6 digits
    const codeNum = parseInt(pass!.gatePassCode, 10);
    expect(codeNum).toBeGreaterThanOrEqual(100000);
    expect(codeNum).toBeLessThan(1000000);

    // Verify booking is linked
    const updatedBooking = await Booking.findOne({ bookingId }).lean();
    expect(updatedBooking!.societyPassId).toBe(pass!.passId);
    expect(updatedBooking!.isGatedSociety).toBe(true);
  });

  it("2. Customer can retrieve their booking's Society Gate Pass via GET /v1/bookings/:bookingId/gate-pass", async () => {
    const res = await request(app)
      .get(`/v1/bookings/${bookingId}/gate-pass`)
      .set("Authorization", customerAuth);

    expect(res.status).toBe(200);
    expect(res.body.data).toBeTruthy();
    expect(res.body.data.bookingId).toBe(bookingId);
    expect(res.body.data.societyName).toBe("ATS Dolce");
    expect(res.body.data.gatePassCode).toMatch(/^\d{6}$/);
    expect(res.body.data.status).toBe("PRE_APPROVED");
  });

  it("3. Customer can update tower details and regenerate gate pass code via POST /v1/bookings/:bookingId/gate-pass", async () => {
    const initialPass = await SocietyPass.findOne({ bookingId }).lean();
    const initialCode = initialPass!.gatePassCode;

    const res = await request(app)
      .post(`/v1/bookings/${bookingId}/gate-pass`)
      .set("Authorization", customerAuth)
      .send({
        towerOrBlock: "Tower 4 - Wing B",
        gateInstructions: "Please use Visitor Gate 1, guard will check MyGate PIN.",
        regenerateCode: true,
      });

    expect(res.status).toBe(200);
    expect(res.body.data.towerOrBlock).toBe("Tower 4 - Wing B");
    expect(res.body.data.gateInstructions).toBe("Please use Visitor Gate 1, guard will check MyGate PIN.");
    expect(res.body.data.gatePassCode).toMatch(/^\d{6}$/);
    expect(res.body.data.gatePassCode).not.toBe(initialCode);
  });

  it("4. Unauthorized partner cannot access gate pass for this booking (403)", async () => {
    const res = await request(app)
      .get(`/v1/partner/jobs/${bookingId}/gate-pass`)
      .set("Authorization", otherPartnerAuth);

    expect(res.status).toBe(403);
    expect(res.body.error).toContain("Forbidden");
  });

  it("5. Assigned partner can retrieve gate pass and entry instructions via GET /v1/partner/jobs/:bookingId/gate-pass", async () => {
    // Create assignment for PARTNER_UID
    const assignmentId = `ASG-${Date.now().toString(36)}`;
    await Assignment.create({
      assignmentId,
      bookingId,
      partnerUid: PARTNER_UID,
      status: "ACCEPTED",
      assignmentExpiresAt: new Date(Date.now() + 3600000),
    });

    // Update booking assigned partner
    await Booking.updateOne(
      { bookingId },
      {
        $set: {
          status: "PARTNER_ASSIGNED",
          assignedPartner: {
            partnerUid: PARTNER_UID,
            name: "Ramesh Sharma",
            phone: "+919876543210",
            verificationStatus: "VERIFIED",
          },
        },
      },
    );

    const res = await request(app)
      .get(`/v1/partner/jobs/${bookingId}/gate-pass`)
      .set("Authorization", partnerAuth);

    expect(res.status).toBe(200);
    expect(res.body.data).toBeTruthy();
    expect(res.body.data.gatePassCode).toMatch(/^\d{6}$/);
    expect(res.body.data.societyName).toBe("ATS Dolce");
    expect(res.body.data.gateEntrySystem).toBe("MY_GATE");
    // Before doorstep arrival, flat and instructions are masked for customer privacy
    expect(res.body.data.gateInstructions).toBeNull();
    expect(res.body.data.flatNumber).toBeNull();
    expect(res.body.data.status).toBe("PRE_APPROVED");

    // Once arrived, doorstep details unmask
    await Booking.updateOne({ bookingId }, { $set: { status: "PARTNER_ARRIVED" } });
    await Assignment.updateOne({ bookingId, partnerUid: PARTNER_UID }, { $set: { status: "ARRIVED" } });

    const arrivedRes = await request(app)
      .get(`/v1/partner/jobs/${bookingId}/gate-pass`)
      .set("Authorization", partnerAuth);
    expect(arrivedRes.status).toBe(200);
    expect(arrivedRes.body.data.gateInstructions).toContain("Gate 1");
    expect(arrivedRes.body.data.flatNumber).toBe("Flat 1204, Tower 3");
    // Reset booking status back to PARTNER_ASSIGNED for downstream cancellation test
    await Booking.updateOne({ bookingId }, { $set: { status: "PARTNER_ASSIGNED" } });
  });

  it("6. Assigned partner clears security gate, notifying customer and updating pass status to GATE_CLEARED", async () => {
    const res = await request(app)
      .post(`/v1/partner/jobs/${bookingId}/gate-pass/clear`)
      .set("Authorization", partnerAuth);

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("GATE_CLEARED");
    expect(res.body.data.gateClearedAt).toBeTruthy();

    // Verify in DB
    const pass = await SocietyPass.findOne({ bookingId }).lean();
    expect(pass!.status).toBe("GATE_CLEARED");
    expect(pass!.gateClearedAt).toBeTruthy();

    // Verify Customer Notification was created
    const notif = await Notification.findOne({ recipientUid: CUSTOMER_UID, "data.gateCleared": true }).lean();
    expect(notif).toBeTruthy();
    expect(notif!.title).toBe("Specialist Entered Society");
    expect(notif!.body).toContain("ATS Dolce");
  });

  it("7. Booking cancellation marks SocietyPass as EXPIRED", async () => {
    const res = await request(app)
      .post(`/v1/bookings/${bookingId}/cancel`)
      .set("Authorization", customerAuth);

    expect(res.status).toBe(200);

    const pass = await SocietyPass.findOne({ bookingId }).lean();
    expect(pass!.status).toBe("EXPIRED");
  });

  it("8. Non-society booking returns null for gate-pass endpoint", async () => {
    const nonSocBookingId = `ZA-NON-SOC-${Date.now().toString(36).toUpperCase()}`;

    await Booking.create({
      bookingId: nonSocBookingId,
      customerUid: CUSTOMER_UID,
      serviceAreaId: "greater-noida",
      availabilitySlotId: "slot-standalone",
      scheduledDate: "2026-11-28",
      scheduledWindowStart: "14:00",
      scheduledWindowEnd: "16:00",
      items: [
        {
          serviceId: "cleaning",
          serviceName: "Regular Cleaning",
          taskOptionId: "opt-1",
          taskOptionName: "1 BHK",
          qty: 1,
          unitPaise: 29900,
          totalPaise: 29900,
        },
      ],
      address: {
        label: "Home",
        flatOrHouse: "House 42",
        societyOrBuilding: "", // Standalone house
        locality: "Independent Row House, Sector 15",
        city: "Greater Noida",
        state: "Uttar Pradesh",
        pinCode: "201301",
        latitude: 28.400, // Outside society polygons
        longitude: 77.300,
      },
      location: { type: "Point", coordinates: [77.300, 28.400] },
      subtotalPaise: 29900,
      discountPaise: 0,
      serviceFeePaise: 0,
      totalPaise: 29900,
      quoteId: `quote-${nonSocBookingId}`,
      status: "CONFIRMED",
      paymentStatus: "PAID",
    });

    const res = await request(app)
      .get(`/v1/bookings/${nonSocBookingId}/gate-pass`)
      .set("Authorization", customerAuth);

    expect(res.status).toBe(200);
    expect(res.body.data).toBeNull();
  });
});
