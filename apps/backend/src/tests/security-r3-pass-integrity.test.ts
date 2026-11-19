import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { Booking } from "../models/Booking.js";
import { VisitPack, UserPass } from "../models/VisitPack.js";
import { ServicePlan, Subscription } from "../models/Subscription.js";
import { AvailabilitySlot } from "../models/Catalogue.js";
import { ServiceArea } from "../models/ServiceArea.js";
import { signQuote } from "../lib/quote-token.js";
import { signSessionToken } from "../lib/jwt-session.js";

describe("Remediation Wave 1 (R3): Pass-Covered Bookings & Paid Visit Pack Enforcement (QTE-01, PAY-10)", () => {
  const originalEnv = { ...process.env };
  const app = createApp();

  const customerUid = "usr_cust_r3_pass_user";
  const customerToken = signSessionToken({
    uid: customerUid,
    phone: "+919999900003",
    role: "CUSTOMER",
  });

  const otherCustomerUid = "usr_cust_r3_other_user";
  const otherCustomerToken = signSessionToken({
    uid: otherCustomerUid,
    phone: "+919999900004",
    role: "CUSTOMER",
  });

  let testSlotId: string;
  const testServiceAreaId = "bengaluru-r3-pass-zone";

  beforeAll(async () => {
    const mongoUri = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test";
    const dbName = process.env["MONGODB_DB_NAME"] || "zoassist_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri, { dbName });
    }

    // Ensure dedicated isolated test service area exists with correct schema keys (TSK-QTE-GEO)
    await ServiceArea.updateOne(
      { cityId: testServiceAreaId },
      {
        $set: {
          cityId: testServiceAreaId,
          name: "Bengaluru R3 Pass Zone",
          displayName: "Bengaluru R3",
          state: "Karnataka",
          isActive: true,
          isPaused: false,
          serviceIds: ["cleaning-regular"],
          boundingBox: {
            swLat: 12.8,
            swLng: 77.4,
            neLat: 13.1,
            neLng: 77.8,
          },
        },
      },
      { upsert: true }
    );

    // Create an availability slot for tests
    const slot = await AvailabilitySlot.findOneAndUpdate(
      { date: "2026-11-25", windowStart: "10:00", serviceAreaId: testServiceAreaId },
      {
        $set: {
          date: "2026-11-25",
          windowStart: "10:00",
          windowEnd: "11:00",
          serviceAreaId: testServiceAreaId,
          capacity: 100,
          bookedCount: 0,
          isActive: true,
        },
      },
      { upsert: true, returnDocument: "after" }
    );
    testSlotId = slot._id.toString();

    // Ensure a VisitPack exists
    await VisitPack.updateOne(
      { packId: "cleaning-5-pack" },
      {
        $set: {
          packId: "cleaning-5-pack",
          name: "Home Cleaning 5-Visit Pack",
          serviceId: "cleaning-regular",
          serviceAreaId: "all",
          totalVisits: 5,
          pricePaise: 49900,
          validityDays: 60,
          isActive: true,
        },
      },
      { upsert: true }
    );
  });

  afterAll(async () => {
    await Booking.deleteMany({ customerUid: { $in: [customerUid, otherCustomerUid] } });
    await Booking.deleteMany({ bookingId: /^ZA-R3TEST-/ });
    await UserPass.deleteMany({ userPassId: /^PASS-R3TEST-/ });
    await Subscription.deleteMany({ userId: /^usr_cust_r3_/ });
    await ServiceArea.deleteOne({ cityId: testServiceAreaId });
    await AvailabilitySlot.deleteMany({ serviceAreaId: testServiceAreaId });
  });

  beforeEach(async () => {
    process.env = { ...originalEnv };
    process.env["NODE_ENV"] = "development";
    process.env["ZOASSIST_TEST_MODE"] = "false";
    await Booking.deleteMany({ customerUid: { $in: [customerUid, otherCustomerUid] } });
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  // Helper to create a test pass
  async function createTestPass(props: {
    userPassId: string;
    customerUid: string;
    serviceId?: string;
    remainingVisits?: number;
    status?: "ACTIVE" | "EXHAUSTED" | "EXPIRED";
    validUntil?: Date;
  }) {
    await UserPass.deleteOne({ userPassId: props.userPassId });
    return UserPass.create({
      userPassId: props.userPassId,
      customerUid: props.customerUid,
      packId: "cleaning-5-pack",
      packName: "Home Cleaning 5-Visit Pack",
      serviceId: props.serviceId ?? "cleaning-regular",
      totalVisits: 5,
      remainingVisits: props.remainingVisits ?? 5,
      pricePaidPaise: 49900,
      purchasedAt: new Date(),
      validUntil: props.validUntil ?? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      status: props.status ?? "ACTIVE",
      paymentId: "PAY-R3-TEST-SETUP",
      history: [],
    });
  }

  // Helper to sign quote
  function createSignedQuote(props: {
    quoteId: string;
    totalPaise: number;
    serviceAreaId?: string;
  }) {
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
    const token = signQuote({
      quoteId: props.quoteId,
      serviceAreaId: props.serviceAreaId ?? testServiceAreaId,
      totalPaise: props.totalPaise,
      expiresAt,
    });
    return { quoteId: props.quoteId, quoteToken: token, quoteExpiresAt: expiresAt };
  }

  // ─── 1. Paid Visit Pack Activation Enforcements (PAY-10) ────────────────────
  describe("1. Visit Pack Activation Gating (PAY-10 Closed)", () => {
    it("refuses to activate a visit pack for free without payment outside test mode", async () => {
      process.env["NODE_ENV"] = "production";
      process.env["ZOASSIST_TEST_MODE"] = "false";

      const res = await request(app)
        .post("/v1/subscriptions/packs/purchase")
        .set("Authorization", `Bearer ${customerToken}`)
        .send({ packId: "cleaning-5-pack" });

      // In production without payment credentials, must fail closed with 402 or 400
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.status).not.toBe(201);
    });

    it("refuses to activate customer subscription with status PAID without payment", async () => {
      process.env["NODE_ENV"] = "production";
      process.env["ZOASSIST_TEST_MODE"] = "false";

      // Create a test plan
      const plan = await ServicePlan.create({
        serviceId: "cleaning-regular",
        name: "Monthly Daily Cleaning",
        description: "Daily cleaning service",
        billingFrequency: "DAILY",
        totalVisits: 30,
        visitDurationMinutes: 60,
        pricePaise: 299900,
        isActive: true,
      });

      const res = await request(app)
        .post("/v1/subscriptions")
        .set("Authorization", `Bearer ${customerToken}`)
        .send({
          planId: plan._id.toString(),
          startDate: "2026-12-01",
          preferredSlot: "09:00 AM",
          serviceAreaId: testServiceAreaId,
          address: {
            flatOrHouse: "402",
            locality: "Indiranagar",
            city: "Bengaluru",
            state: "Karnataka",
            pinCode: "560038",
          },
        });

      // Must not create subscription as ACTIVE and PAID
      if (res.status === 201) {
        expect(res.body.data.status).not.toBe("ACTIVE");
        expect(res.body.data.paymentStatus).not.toBe("PAID");
      } else {
        expect(res.status).toBeGreaterThanOrEqual(400);
      }
    });
  });

  // ─── 2. Pass Redemption Integrity on Bookings (QTE-01) ──────────────────────
  describe("2. Pass Redemption Integrity & Anti-Free Booking Defense (QTE-01 Closed)", () => {
    it("refuses to confirm a full-price booking (totalPaise > 0) with a pass without payment", async () => {
      // Attack vector: customer creates pass, but submits full-price quote (16800 paise)
      // with appliedUserPassId, attempting to auto-confirm an unpaid booking
      const passId = "PASS-R3TEST-01";
      await createTestPass({ userPassId: passId, customerUid, remainingVisits: 5 });

      const quote = createSignedQuote({ quoteId: "quote-r3-full-price", totalPaise: 16800 });

      const res = await request(app)
        .post("/v1/bookings")
        .set("Authorization", `Bearer ${customerToken}`)
        .send({
          quoteId: quote.quoteId,
          quoteToken: quote.quoteToken,
          quoteExpiresAt: quote.quoteExpiresAt,
          serviceAreaId: testServiceAreaId,
          availabilitySlotId: testSlotId,
          scheduledDate: "2026-11-25",
          address: {
            label: "Home",
            flatOrHouse: "101",
            locality: "Indiranagar",
            city: "Bengaluru",
            state: "Karnataka",
            pinCode: "560038",
            latitude: 12.9716,
            longitude: 77.5946,
          },
          items: [
            {
              serviceId: "cleaning-regular",
              serviceName: "House Cleaning",
              taskOptionId: "opt-1",
              taskOptionName: "Standard",
              qty: 1,
              unitPaise: 14900,
              totalPaise: 14900,
            },
          ],
          subtotalPaise: 14900,
          discountPaise: 0,
          serviceFeePaise: 1900,
          totalPaise: 16800, // Non-zero total!
          appliedUserPassId: passId,
        });

      expect(res.status).toBe(201);
      // Critical invariant: If totalPaise > 0, booking MUST NOT be confirmed!
      expect(res.body.data.status).toBe("PENDING_PAYMENT");
      expect(res.body.data.paymentStatus).toBe("PENDING");
      expect(res.body.data.status).not.toBe("CONFIRMED");
      expect(res.body.data.paymentStatus).not.toBe("PASS_COVERED");
    });

    it("confirms booking with status CONFIRMED and PASS_COVERED strictly when totalPaise is 0", async () => {
      const passId = "PASS-R3TEST-02";
      await createTestPass({ userPassId: passId, customerUid, remainingVisits: 5 });

      // Valid pass quote: total is 0 because pass waived 100% of the service fee and price
      const quote = createSignedQuote({ quoteId: "quote-r3-zero-total", totalPaise: 0 });

      const res = await request(app)
        .post("/v1/bookings")
        .set("Authorization", `Bearer ${customerToken}`)
        .send({
          quoteId: quote.quoteId,
          quoteToken: quote.quoteToken,
          quoteExpiresAt: quote.quoteExpiresAt,
          serviceAreaId: testServiceAreaId,
          availabilitySlotId: testSlotId,
          scheduledDate: "2026-11-25",
          address: {
            label: "Home",
            flatOrHouse: "101",
            locality: "Indiranagar",
            city: "Bengaluru",
            state: "Karnataka",
            pinCode: "560038",
            latitude: 12.9716,
            longitude: 77.5946,
          },
          items: [
            {
              serviceId: "cleaning-regular",
              serviceName: "House Cleaning",
              taskOptionId: "opt-1",
              taskOptionName: "Standard",
              qty: 1,
              unitPaise: 14900,
              totalPaise: 14900,
            },
          ],
          subtotalPaise: 14900,
          discountPaise: 14900,
          serviceFeePaise: 0,
          totalPaise: 0, // Fully pass-covered!
          appliedUserPassId: passId,
        });

      expect(res.status).toBe(201);
      expect(res.body.data.status).toBe("CONFIRMED");
      expect(res.body.data.paymentStatus).toBe("PASS_COVERED");

      // Verify pass was atomically decremented
      const updatedPass = await UserPass.findOne({ userPassId: passId }).lean();
      expect(updatedPass?.remainingVisits).toBe(4);
    });

    it("rejects pass redemption if pass does not cover the booked service category", async () => {
      // Pass is for 'cooking', but booked item is 'cleaning-regular'
      const passId = "PASS-R3TEST-COOK";
      await createTestPass({
        userPassId: passId,
        customerUid,
        serviceId: "cooking",
        remainingVisits: 5,
      });

      const quote = createSignedQuote({ quoteId: "quote-r3-service-mismatch", totalPaise: 0 });

      const res = await request(app)
        .post("/v1/bookings")
        .set("Authorization", `Bearer ${customerToken}`)
        .send({
          quoteId: quote.quoteId,
          quoteToken: quote.quoteToken,
          quoteExpiresAt: quote.quoteExpiresAt,
          serviceAreaId: testServiceAreaId,
          availabilitySlotId: testSlotId,
          scheduledDate: "2026-11-25",
          address: {
            label: "Home",
            flatOrHouse: "101",
            locality: "Indiranagar",
            city: "Bengaluru",
            state: "Karnataka",
            pinCode: "560038",
            latitude: 12.9716,
            longitude: 77.5946,
          },
          items: [
            {
              serviceId: "cleaning-regular", // Ineligible for cooking pass!
              serviceName: "House Cleaning",
              taskOptionId: "opt-1",
              taskOptionName: "Standard",
              qty: 1,
              unitPaise: 14900,
              totalPaise: 14900,
            },
          ],
          subtotalPaise: 14900,
          discountPaise: 14900,
          serviceFeePaise: 0,
          totalPaise: 0,
          appliedUserPassId: passId,
        });

      // Must reject ineligible category
      expect(res.status).toBe(422);
      expect(res.body.error).toMatch(/category|ineligible|coverage/i);

      // Verify pass remainingVisits was NOT decremented
      const passAfter = await UserPass.findOne({ userPassId: passId }).lean();
      expect(passAfter?.remainingVisits).toBe(5);
    });

    it("rejects redemption of a pass owned by a different customer (BOLA Defense)", async () => {
      // Pass belongs to otherCustomerUid
      const passId = "PASS-R3TEST-OTHER";
      await createTestPass({
        userPassId: passId,
        customerUid: otherCustomerUid,
        serviceId: "cleaning-regular",
        remainingVisits: 5,
      });

      const quote = createSignedQuote({ quoteId: "quote-r3-cross-cust", totalPaise: 0 });

      const res = await request(app)
        .post("/v1/bookings")
        .set("Authorization", `Bearer ${customerToken}`) // customerUid attempting to use otherCustomer's pass
        .send({
          quoteId: quote.quoteId,
          quoteToken: quote.quoteToken,
          quoteExpiresAt: quote.quoteExpiresAt,
          serviceAreaId: testServiceAreaId,
          availabilitySlotId: testSlotId,
          scheduledDate: "2026-11-25",
          address: {
            label: "Home",
            flatOrHouse: "101",
            locality: "Indiranagar",
            city: "Bengaluru",
            state: "Karnataka",
            pinCode: "560038",
            latitude: 12.9716,
            longitude: 77.5946,
          },
          items: [
            {
              serviceId: "cleaning-regular",
              serviceName: "House Cleaning",
              taskOptionId: "opt-1",
              taskOptionName: "Standard",
              qty: 1,
              unitPaise: 14900,
              totalPaise: 14900,
            },
          ],
          subtotalPaise: 14900,
          discountPaise: 14900,
          serviceFeePaise: 0,
          totalPaise: 0,
          appliedUserPassId: passId,
        });

      expect(res.status).toBe(409);
      expect(res.body.error).toMatch(/valid|remaining/i);
    });

    it("rejects redemption of an exhausted or expired pass", async () => {
      const exhaustedPassId = "PASS-R3TEST-EXHAUSTED";
      await createTestPass({
        userPassId: exhaustedPassId,
        customerUid,
        remainingVisits: 0,
        status: "EXHAUSTED",
      });

      const quote = createSignedQuote({ quoteId: "quote-r3-exhausted", totalPaise: 0 });

      const res = await request(app)
        .post("/v1/bookings")
        .set("Authorization", `Bearer ${customerToken}`)
        .send({
          quoteId: quote.quoteId,
          quoteToken: quote.quoteToken,
          quoteExpiresAt: quote.quoteExpiresAt,
          serviceAreaId: testServiceAreaId,
          availabilitySlotId: testSlotId,
          scheduledDate: "2026-11-25",
          address: {
            label: "Home",
            flatOrHouse: "101",
            locality: "Indiranagar",
            city: "Bengaluru",
            state: "Karnataka",
            pinCode: "560038",
            latitude: 12.9716,
            longitude: 77.5946,
          },
          items: [
            {
              serviceId: "cleaning-regular",
              serviceName: "House Cleaning",
              taskOptionId: "opt-1",
              taskOptionName: "Standard",
              qty: 1,
              unitPaise: 14900,
              totalPaise: 14900,
            },
          ],
          subtotalPaise: 14900,
          discountPaise: 14900,
          serviceFeePaise: 0,
          totalPaise: 0,
          appliedUserPassId: exhaustedPassId,
        });

      expect(res.status).toBe(409);
    });
  });

  // ─── 3. Cancellation & Atomic Rollback Safeguards (QTE-05) ──────────────────
  describe("3. Cancellation Rollback & Pass Restoration Guard", () => {
    it("atomically restores deducted pass visit upon booking cancellation strictly once", async () => {
      const passId = "PASS-R3TEST-ROLLBACK";
      await createTestPass({ userPassId: passId, customerUid, remainingVisits: 3 });

      // Create a pass-covered confirmed booking
      const quote = createSignedQuote({ quoteId: "quote-r3-cancel-test", totalPaise: 0 });
      const bookRes = await request(app)
        .post("/v1/bookings")
        .set("Authorization", `Bearer ${customerToken}`)
        .send({
          quoteId: quote.quoteId,
          quoteToken: quote.quoteToken,
          quoteExpiresAt: quote.quoteExpiresAt,
          serviceAreaId: testServiceAreaId,
          availabilitySlotId: testSlotId,
          scheduledDate: "2026-11-25",
          address: {
            label: "Home",
            flatOrHouse: "101",
            locality: "Indiranagar",
            city: "Bengaluru",
            state: "Karnataka",
            pinCode: "560038",
            latitude: 12.9716,
            longitude: 77.5946,
          },
          items: [
            {
              serviceId: "cleaning-regular",
              serviceName: "House Cleaning",
              taskOptionId: "opt-1",
              taskOptionName: "Standard",
              qty: 1,
              unitPaise: 14900,
              totalPaise: 14900,
            },
          ],
          subtotalPaise: 14900,
          discountPaise: 14900,
          serviceFeePaise: 0,
          totalPaise: 0,
          appliedUserPassId: passId,
        });

      const bookingId = bookRes.body.data.id;

      // Pass should now have 2 visits
      const passAfterBooking = await UserPass.findOne({ userPassId: passId }).lean();
      expect(passAfterBooking?.remainingVisits).toBe(2);

      // Cancel the booking
      const cancelRes = await request(app)
        .post(`/v1/bookings/${bookingId}/cancel`)
        .set("Authorization", `Bearer ${customerToken}`)
        .send({ reason: "Customer requested cancellation" });

      expect(cancelRes.status).toBe(200);

      // Pass visit should be restored back to 3
      const passAfterCancel = await UserPass.findOne({ userPassId: passId }).lean();
      expect(passAfterCancel?.remainingVisits).toBe(3);

      // Calling cancel again must NOT increment pass visit again
      await request(app)
        .post(`/v1/bookings/${bookingId}/cancel`)
        .set("Authorization", `Bearer ${customerToken}`)
        .send({ reason: "Duplicate cancel attempt" });

      const passAfterSecondCancel = await UserPass.findOne({ userPassId: passId }).lean();
      expect(passAfterSecondCancel?.remainingVisits).toBe(3); // Unchanged!
    });
  });
});
