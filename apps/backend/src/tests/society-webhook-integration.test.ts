import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import { createApp } from "../app.js";
import { connectMongo } from "../lib/mongodb.js";
import { Booking } from "../models/Booking.js";
import { SocietyPass } from "../models/SocietyPass.js";
import { Notification } from "../models/Notification.js";
import { createOrUpdateSocietyPass } from "../services/society-pass.js";

const app = createApp();

const TEST_CUSTOMER_UID = "usr-webhook-test-cust";
const TEST_PARTNER_UID = "ptr-webhook-test-spec";

describe("Society Gate Entry Webhook Integration (TSK-SOCIETY-GATE-WEBHOOK-001)", () => {
  beforeAll(async () => {
    await connectMongo();
  });

  afterAll(async () => {
    await Booking.deleteMany({ customerUid: TEST_CUSTOMER_UID });
    await SocietyPass.deleteMany({ customerUid: TEST_CUSTOMER_UID });
    await Notification.deleteMany({ recipientUid: TEST_CUSTOMER_UID });
    delete process.env.SOCIETY_WEBHOOK_SECRET;
  });

  let testBookingId: string;
  let testPass: any;

  it("1. Successfully clears security gate pass via 6-digit visitor PIN code (POST /v1/webhooks/society-gate)", async () => {
    testBookingId = `ZA-WHK-${Date.now().toString(36).toUpperCase()}`;

    const booking = await Booking.create({
      bookingId: testBookingId,
      customerUid: TEST_CUSTOMER_UID,
      serviceAreaId: "greater-noida",
      availabilitySlotId: "slot-whk-demo",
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
          addOns: [],
        },
      ],
      address: {
        label: "Home",
        flatOrHouse: "Flat 1204, Tower 3",
        societyOrBuilding: "ATS Dolce",
        locality: "Zeta I",
        city: "Greater Noida",
        state: "Uttar Pradesh",
        pinCode: "201306",
        latitude: 28.476,
        longitude: 77.505,
        contactName: "Pooja Verma",
        contactPhone: "+919811122233",
        serviceInstructions: "Call from security gate upon arrival",
      },
      location: {
        type: "Point",
        coordinates: [77.505, 28.476],
      },
      quoteId: `QTE-WHK-${Date.now()}`,
      serviceFeePaise: 1900,
      subtotalPaise: 49900,
      totalPaise: 51800,
      status: "PARTNER_ASSIGNED",
      paymentStatus: "PAID",
      assignedPartner: {
        partnerUid: TEST_PARTNER_UID,
        name: "Vikram Singh",
        phone: "+919876543210",
        verificationStatus: "VERIFIED",
      },
    });

    testPass = await createOrUpdateSocietyPass(booking, {
      partnerUid: TEST_PARTNER_UID,
      name: "Vikram Singh",
      phone: "+919876543210",
    });

    expect(testPass).toBeTruthy();
    expect(testPass.status).toBe("PRE_APPROVED");
    expect(testPass.gatePassCode).toMatch(/^\d{6}$/);

    const res = await request(app)
      .post("/v1/webhooks/society-gate")
      .send({
        provider: "MYGATE",
        event: "VISITOR_ENTRY_CLEARED",
        gatePassCode: testPass.gatePassCode,
        guardId: "GUARD-GATE-01",
        gateNumber: "GATE-02",
        entryTimestamp: new Date().toISOString(),
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.status).toBe("GATE_CLEARED");
    expect(res.body.data.passId).toBe(testPass.passId);
    expect(res.body.data.bookingId).toBe(testBookingId);
    expect(res.body.data.societyName).toBe("ATS Dolce");
    expect(res.body.data.clearedAt).toBeTruthy();

    // Verify DB update
    const updatedPass = await SocietyPass.findOne({ passId: testPass.passId });
    expect(updatedPass?.status).toBe("GATE_CLEARED");
    expect(updatedPass?.gateClearedAt).toBeTruthy();

    // Verify in-app notification
    const notification = await Notification.findOne({
      recipientUid: TEST_CUSTOMER_UID,
      type: "PARTNER_ARRIVED",
    });
    expect(notification).toBeTruthy();
    expect(notification?.body).toContain("Vikram Singh");
    expect(notification?.body).toContain("ATS Dolce");
    expect(notification?.data?.source).toBe("SOCIETY_WEBHOOK");
    expect(notification?.data?.provider).toBe("MYGATE");
  });

  it("2. Returns idempotent success (alreadyCleared: true) on duplicate webhook replay", async () => {
    const res = await request(app)
      .post("/v1/webhooks/society-gate")
      .send({
        provider: "MYGATE",
        event: "VISITOR_ENTRY_CLEARED",
        gatePassCode: testPass.gatePassCode,
        guardId: "GUARD-GATE-01",
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.status).toBe("ALREADY_CLEARED");
    expect(res.body.data.alreadyCleared).toBe(true);
    expect(res.body.data.passId).toBe(testPass.passId);

    // Verify no duplicate notifications generated
    const notifications = await Notification.find({
      recipientUid: TEST_CUSTOMER_UID,
      type: "PARTNER_ARRIVED",
    });
    expect(notifications.length).toBe(1);
  });

  it("3. Successfully clears pass by passId and bookingId via route alias (POST /v1/webhooks/gate-pass)", async () => {
    const bookingId2 = `ZA-WHK2-${Date.now().toString(36).toUpperCase()}`;
    const booking2 = await Booking.create({
      bookingId: bookingId2,
      customerUid: TEST_CUSTOMER_UID,
      serviceAreaId: "greater-noida",
      availabilitySlotId: "slot-whk-demo2",
      scheduledDate: "2026-11-28",
      scheduledWindowStart: "14:00",
      scheduledWindowEnd: "16:00",
      items: [
        {
          serviceId: "cleaning",
          serviceName: "Society Deep Cleaning",
          taskOptionId: "opt-1",
          taskOptionName: "2 BHK",
          qty: 1,
          unitPaise: 49900,
          totalPaise: 49900,
          addOns: [],
        },
      ],
      address: {
        label: "Home",
        flatOrHouse: "Tower B-402",
        societyOrBuilding: "Purvanchal Royal City",
        locality: "Chi V",
        city: "Greater Noida",
        state: "Uttar Pradesh",
        pinCode: "201310",
        latitude: 28.476,
        longitude: 77.505,
        contactName: "Pooja Verma",
        contactPhone: "+919811122233",
      },
      location: {
        type: "Point",
        coordinates: [77.505, 28.476],
      },
      quoteId: `QTE-WHK2-${Date.now()}`,
      serviceFeePaise: 1900,
      subtotalPaise: 49900,
      totalPaise: 51800,
      status: "CONFIRMED",
      paymentStatus: "PAID",
    });

    const pass2 = await createOrUpdateSocietyPass(booking2);
    expect(pass2).toBeTruthy();

    const res = await request(app)
      .post("/v1/webhooks/gate-pass")
      .send({
        provider: "NOBROKERHOOD",
        passId: pass2.passId,
        guardId: "GUARD-GATE-03",
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.status).toBe("GATE_CLEARED");
    expect(res.body.data.passId).toBe(pass2.passId);
    expect(res.body.data.societyName).toBe("Purvanchal Royal City");
  });

  it("4. Rejects expired gate passes with HTTP 422", async () => {
    const expiredPassId = `SPASS-EXP-${Date.now().toString(36)}`;
    await SocietyPass.create({
      passId: expiredPassId,
      bookingId: `ZA-EXP-${Date.now().toString(36)}`,
      customerUid: TEST_CUSTOMER_UID,
      societyId: "SOC-DEMO",
      societyName: "Expired Enclave",
      gateEntrySystem: "MY_GATE",
      gatePassCode: "777888",
      flatNumber: "101",
      residentName: "Resident",
      status: "EXPIRED",
      validFrom: new Date(Date.now() - 7200000),
      validUntil: new Date(Date.now() - 3600000),
    });

    const res = await request(app)
      .post("/v1/webhooks/society-gate")
      .send({
        gatePassCode: "777888",
        provider: "MYGATE",
      });

    expect(res.status).toBe(422);
    expect(res.body.error).toContain("expired");
  });

  it("5. Rejects non-existent gate pass with HTTP 404", async () => {
    const res = await request(app)
      .post("/v1/webhooks/society-gate")
      .send({
        gatePassCode: "000001",
        provider: "MYGATE",
      });

    expect(res.status).toBe(404);
    expect(res.body.error).toContain("not found");
  });

  it("6. Rejects malformed payload missing identifiers with HTTP 400", async () => {
    const res = await request(app)
      .post("/v1/webhooks/society-gate")
      .send({
        provider: "MYGATE",
        guardId: "GUARD-01",
      });

    expect(res.status).toBe(400);
    expect(res.body.error).toContain("Invalid society gate entry payload");
  });

  it("7. Enforces webhook secret when SOCIETY_WEBHOOK_SECRET is configured", async () => {
    const testSecret = "sec_society_gate_test_token_12345";
    process.env.SOCIETY_WEBHOOK_SECRET = testSecret;

    // Create a fresh pass
    const freshBookingId = `ZA-SEC-${Date.now().toString(36)}`;
    const freshBooking = await Booking.create({
      bookingId: freshBookingId,
      customerUid: TEST_CUSTOMER_UID,
      serviceAreaId: "greater-noida",
      availabilitySlotId: "slot-sec",
      scheduledDate: "2026-11-28",
      scheduledWindowStart: "10:00",
      scheduledWindowEnd: "12:00",
      items: [
        {
          serviceId: "cleaning",
          serviceName: "Cleaning",
          taskOptionId: "opt-1",
          taskOptionName: "2 BHK",
          qty: 1,
          unitPaise: 49900,
          totalPaise: 49900,
          addOns: [],
        },
      ],
      address: {
        label: "Home",
        flatOrHouse: "101",
        societyOrBuilding: "ATS Dolce",
        locality: "Zeta I",
        city: "Greater Noida",
        state: "Uttar Pradesh",
        pinCode: "201306",
        latitude: 28.476,
        longitude: 77.505,
        contactName: "Pooja Verma",
      },
      location: {
        type: "Point",
        coordinates: [77.505, 28.476],
      },
      quoteId: `QTE-SEC-${Date.now()}`,
      serviceFeePaise: 1900,
      subtotalPaise: 49900,
      totalPaise: 51800,
      status: "CONFIRMED",
      paymentStatus: "PAID",
    });

    const freshPass = await createOrUpdateSocietyPass(freshBooking);

    // Call without secret -> 401
    const unauthRes = await request(app)
      .post("/v1/webhooks/society-gate")
      .send({
        gatePassCode: freshPass.gatePassCode,
        provider: "MYGATE",
      });

    expect(unauthRes.status).toBe(401);
    expect(unauthRes.body.error).toContain("Unauthorized");

    // Call with wrong secret -> 401
    const badSecretRes = await request(app)
      .post("/v1/webhooks/society-gate")
      .set("x-society-webhook-secret", "wrong_token")
      .send({
        gatePassCode: freshPass.gatePassCode,
        provider: "MYGATE",
      });

    expect(badSecretRes.status).toBe(401);

    // Call with correct secret -> 200
    const authRes = await request(app)
      .post("/v1/webhooks/society-gate")
      .set("x-society-webhook-secret", testSecret)
      .send({
        gatePassCode: freshPass.gatePassCode,
        provider: "MYGATE",
      });

    expect(authRes.status).toBe(200);
    expect(authRes.body.success).toBe(true);
    expect(authRes.body.data.status).toBe("GATE_CLEARED");
  });

  it("8. Health probe GET /v1/webhooks/society-gate/health returns 200 OK", async () => {
    const res = await request(app).get("/v1/webhooks/society-gate/health");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("OK");
    expect(res.body.service).toBe("society-gate-webhooks");
  });
});
