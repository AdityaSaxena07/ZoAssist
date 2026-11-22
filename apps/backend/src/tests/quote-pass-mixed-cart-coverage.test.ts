import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { Booking } from "../models/Booking.js";
import { VisitPack, UserPass } from "../models/VisitPack.js";
import { ServiceDefinition, TaskOption, AvailabilitySlot } from "../models/Catalogue.js";
import { ServiceArea } from "../models/ServiceArea.js";
import { Coupon } from "../models/Promotion.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { restorePassVisitOnce } from "../services/pass-restoration.js";

describe("TSK-QUOTE-PASS-MIXED-CART-001 (CDE-005): Quote Pass Coverage for Mixed Carts & Anti-Exploit Enforcement", () => {
  const app = createApp();

  const customerUid = "usr_cust_mixed_cart_user";
  const customerToken = signSessionToken({
    uid: customerUid,
    phone: "+919999900010",
    role: "CUSTOMER",
  });

  const testServiceAreaId = "pune-mixed-cart-zone";
  let testSlotId: string;
  let utensilOptionId: string;
  let bathroomOptionId: string;
  let utensilPassId: string;
  let allPassId: string;

  const FAR_FUTURE_DATE = "2030-11-25";

  const testAddress = {
    label: "Home",
    flatOrHouse: "101",
    locality: "Kothrud",
    city: "Pune",
    state: "Maharashtra",
    pinCode: "411038",
    latitude: 18.5074,
    longitude: 73.8077,
  };

  beforeAll(async () => {
    process.env["QUOTE_SECRET"] = process.env["QUOTE_SECRET"] || "test-secret-0123456789abcdef0123456789abcdef";
    const mongoUri = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test";
    const dbName = process.env["MONGODB_DB_NAME"] || "zoassist_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri, { dbName });
    }

    // Clean test data
    await ServiceArea.deleteOne({ cityId: testServiceAreaId });
    await AvailabilitySlot.deleteMany({ serviceAreaId: testServiceAreaId });
    await ServiceDefinition.deleteMany({ slug: { $in: ["utensil-washing", "bathroom-cleaning"] } });
    await TaskOption.deleteMany({ serviceId: { $in: ["utensil-washing", "bathroom-cleaning"] } });
    await UserPass.deleteMany({ customerUid });
    await Booking.deleteMany({ customerUid });

    // 1. Create isolated ServiceArea with disjoint GPS bounding box (Pune)
    await ServiceArea.create({
      cityId: testServiceAreaId,
      name: "Pune Mixed Cart Test Zone",
      displayName: "Pune Mixed Cart",
      state: "Maharashtra",
      isActive: true,
      isPaused: false,
      serviceIds: ["utensil-washing", "bathroom-cleaning"],
      boundingBox: {
        swLat: 18.4,
        swLng: 73.7,
        neLat: 18.7,
        neLng: 74.0,
      },
    } as any);

    // 2. Create AvailabilitySlot in far-future date
    const slot = await AvailabilitySlot.create({
      date: FAR_FUTURE_DATE,
      windowStart: "10:00",
      windowEnd: "11:00",
      serviceAreaId: testServiceAreaId,
      capacity: 100,
      bookedCount: 0,
      isActive: true,
    });
    testSlotId = slot._id.toString();

    // 3. Create ServiceDefinitions
    await ServiceDefinition.insertMany([
      {
        slug: "utensil-washing",
        categoryId: "CLEANING",
        name: "Utensil Washing",
        category: "CLEANING",
        isActive: true,
        isDraftOnly: false,
      },
      {
        slug: "bathroom-cleaning",
        categoryId: "CLEANING",
        name: "Bathroom Deep Cleaning",
        category: "CLEANING",
        isActive: true,
        isDraftOnly: false,
      },
    ] as any);

    // 4. Create TaskOptions
    const optUtensil: any = await TaskOption.create({
      serviceId: "utensil-washing",
      name: "Standard Sink Wash",
      unitPaise: 14900, // ₹149
      optionType: "quantity",
      minQty: 1,
      maxQty: 10,
      durationMinutes: 30,
      isActive: true,
    });
    utensilOptionId = optUtensil._id.toString();

    const optBathroom: any = await TaskOption.create({
      serviceId: "bathroom-cleaning",
      name: "1 Bathroom Deep Clean",
      unitPaise: 150000, // ₹1,500
      optionType: "quantity",
      minQty: 1,
      maxQty: 1,
      durationMinutes: 90,
      isActive: true,
    });
    bathroomOptionId = optBathroom._id.toString();

    // 5. Create VisitPacks and UserPasses
    utensilPassId = "pass_utensil_mixed_test_1";
    await UserPass.create({
      userPassId: utensilPassId,
      customerUid,
      packId: "utensil-5-pack",
      packName: "Utensil Washing 5-Pack",
      serviceId: "utensil-washing",
      totalVisits: 5,
      remainingVisits: 5,
      pricePaidPaise: 50000,
      validUntil: new Date("2031-01-01"),
      status: "ACTIVE",
    });

    allPassId = "pass_all_mixed_test_2";
    await UserPass.create({
      userPassId: allPassId,
      customerUid,
      packId: "all-access-3-pack",
      packName: "All-Access 3-Pack",
      serviceId: "all",
      totalVisits: 3,
      remainingVisits: 3,
      pricePaidPaise: 300000,
      validUntil: new Date("2031-01-01"),
      status: "ACTIVE",
    });
  });

  afterAll(async () => {
    await ServiceArea.deleteOne({ cityId: testServiceAreaId });
    await AvailabilitySlot.deleteMany({ serviceAreaId: testServiceAreaId });
    await ServiceDefinition.deleteMany({ slug: { $in: ["utensil-washing", "bathroom-cleaning"] } });
    await TaskOption.deleteMany({ serviceId: { $in: ["utensil-washing", "bathroom-cleaning"] } });
    await UserPass.deleteMany({ customerUid });
    await Booking.deleteMany({ customerUid });
  });

  it("Scenario 1: Pure single-service cart matching pass is 100% covered and confirmed as PASS_COVERED", async () => {
    const quoteRes = await request(app)
      .post("/v1/quotes")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        serviceAreaId: testServiceAreaId,
        latitude: 18.5074,
        longitude: 73.8077,
        items: [
          {
            serviceId: "utensil-washing",
            taskOptionId: utensilOptionId,
            qty: 1,
            addOnIds: [],
          },
        ],
        appliedUserPassId: utensilPassId,
      });

    expect(quoteRes.status).toBe(200);
    const qData = quoteRes.body.data;
    expect(qData.subtotalPaise).toBe(14900);
    expect(qData.passDiscountPaise).toBe(14900);
    expect(qData.discountPaise).toBe(14900);
    expect(qData.serviceFeePaise).toBe(0); // 100% pass covered -> platform fee waived
    expect(qData.totalPaise).toBe(0);
    expect(qData.appliedUserPass).not.toBeNull();
    expect(qData.appliedUserPass.savingsPaise).toBe(14900);

    // Book
    const bookRes = await request(app)
      .post("/v1/bookings")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        serviceAreaId: testServiceAreaId,
        items: qData.items.map((i: any) => ({
          serviceId: i.serviceId,
          serviceName: i.serviceName,
          taskOptionId: i.taskOptionId,
          taskOptionName: i.taskOptionName,
          qty: i.qty,
          unitPaise: i.unitPaise,
          totalPaise: i.subtotalPaise,
          addOns: i.addOns || [],
        })),
        address: testAddress,
        scheduledDate: FAR_FUTURE_DATE,
        availabilitySlotId: testSlotId,
        subtotalPaise: qData.subtotalPaise,
        discountPaise: qData.discountPaise,
        passDiscountPaise: qData.passDiscountPaise,
        serviceFeePaise: qData.serviceFeePaise,
        totalPaise: qData.totalPaise,
        quoteId: qData.quoteId,
        quoteToken: qData.quoteToken,
        quoteExpiresAt: qData.expiresAt,
        appliedUserPassId: utensilPassId,
      });

    expect(bookRes.status).toBe(201);
    const booking = bookRes.body.data;
    expect(booking.status).toBe("CONFIRMED");
    expect(booking.paymentStatus).toBe("PASS_COVERED");
    expect(booking.totalPaise).toBe(0);

    const createdBooking = await Booking.findOne({ bookingId: booking.bookingId }).lean();
    expect(createdBooking?.passAmountRedeemedPaise).toBe(14900);
    expect(createdBooking?.passDiscountPaise).toBe(14900);

    // Verify pass remainingVisits was decremented
    const pass = await UserPass.findOne({ userPassId: utensilPassId }).lean();
    expect(pass?.remainingVisits).toBe(4);
  });

  it("Scenario 2 (CDE-005 Core Fix): Mixed cart discounts ONLY matching items; unrelated services & platform fee remain payable", async () => {
    // Cart: 1x Utensil Washing (₹149) + 1x Bathroom Cleaning (₹1,500)
    // Pass: Utensil Washing only
    const quoteRes = await request(app)
      .post("/v1/quotes")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        serviceAreaId: testServiceAreaId,
        latitude: 18.5074,
        longitude: 73.8077,
        items: [
          {
            serviceId: "utensil-washing",
            taskOptionId: utensilOptionId,
            qty: 1,
            addOnIds: [],
          },
          {
            serviceId: "bathroom-cleaning",
            taskOptionId: bathroomOptionId,
            qty: 1,
            addOnIds: [],
          },
        ],
        appliedUserPassId: utensilPassId,
      });


    expect(quoteRes.status).toBe(200);
    const qData = quoteRes.body.data;
    expect(qData.subtotalPaise).toBe(164900); // 14900 + 150000 = ₹1,649
    // CRITICAL CDE-005 INVARIANT: Pass discount MUST be ₹149 (14900), NOT ₹1,649 (164900)!
    expect(qData.passDiscountPaise).toBe(14900);
    expect(qData.discountPaise).toBe(14900);
    // Platform fee (₹19) is NOT waived because the cart is not 100% covered
    expect(qData.serviceFeePaise).toBe(1900);
    // Total payable: 150000 (Bathroom Cleaning) + 1900 (Platform Fee) = 151900 (₹1,519)
    expect(qData.totalPaise).toBe(151900);
    expect(qData.appliedUserPass).not.toBeNull();
    expect(qData.appliedUserPass.savingsPaise).toBe(14900);

    // Book the mixed cart
    const bookRes = await request(app)
      .post("/v1/bookings")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        serviceAreaId: testServiceAreaId,
        items: qData.items.map((i: any) => ({
          serviceId: i.serviceId,
          serviceName: i.serviceName,
          taskOptionId: i.taskOptionId,
          taskOptionName: i.taskOptionName,
          qty: i.qty,
          unitPaise: i.unitPaise,
          totalPaise: i.subtotalPaise,
          addOns: i.addOns || [],
        })),
        address: testAddress,
        scheduledDate: FAR_FUTURE_DATE,
        availabilitySlotId: testSlotId,
        subtotalPaise: qData.subtotalPaise,
        discountPaise: qData.discountPaise,
        passDiscountPaise: qData.passDiscountPaise,
        serviceFeePaise: qData.serviceFeePaise,
        totalPaise: qData.totalPaise,
        quoteId: qData.quoteId,
        quoteToken: qData.quoteToken,
        quoteExpiresAt: qData.expiresAt,
        appliedUserPassId: utensilPassId,
      });

    expect(bookRes.status).toBe(201);
    const booking = bookRes.body.data;
    // INVARIANT: Because totalPaise > 0, the booking CANNOT confirm without payment!
    expect(booking.status).toBe("PENDING_PAYMENT");
    expect(booking.paymentStatus).toBe("PENDING");
    expect(booking.totalPaise).toBe(151900);

    const createdBooking = await Booking.findOne({ bookingId: booking.bookingId }).lean();
    expect(createdBooking?.passDiscountPaise).toBe(14900);
    expect(createdBooking?.passAmountRedeemedPaise).toBe(14900);

    // Pass was redeemed for the eligible item (remainingVisits: 4 -> 3)
    const pass = await UserPass.findOne({ userPassId: utensilPassId }).lean();
    expect(pass?.remainingVisits).toBe(3);
  });

  it("Scenario 3: Universal pass (serviceId: 'all') covers all items in mixed cart and waives platform fee", async () => {
    // Cart: Utensil Washing + Bathroom Cleaning
    // Pass: "all"
    const quoteRes = await request(app)
      .post("/v1/quotes")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        serviceAreaId: testServiceAreaId,
        latitude: 18.5074,
        longitude: 73.8077,
        items: [
          {
            serviceId: "utensil-washing",
            taskOptionId: utensilOptionId,
            qty: 1,
            addOnIds: [],
          },
          {
            serviceId: "bathroom-cleaning",
            taskOptionId: bathroomOptionId,
            qty: 1,
            addOnIds: [],
          },
        ],
        appliedUserPassId: allPassId,
      });

    expect(quoteRes.status).toBe(200);
    const qData = quoteRes.body.data;
    expect(qData.subtotalPaise).toBe(164900);
    expect(qData.passDiscountPaise).toBe(164900);
    expect(qData.discountPaise).toBe(164900);
    expect(qData.serviceFeePaise).toBe(0); // 100% covered
    expect(qData.totalPaise).toBe(0);
    expect(qData.appliedUserPass.savingsPaise).toBe(164900);

    const bookRes = await request(app)
      .post("/v1/bookings")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        serviceAreaId: testServiceAreaId,
        items: qData.items.map((i: any) => ({
          serviceId: i.serviceId,
          serviceName: i.serviceName,
          taskOptionId: i.taskOptionId,
          taskOptionName: i.taskOptionName,
          qty: i.qty,
          unitPaise: i.unitPaise,
          totalPaise: i.subtotalPaise,
          addOns: i.addOns || [],
        })),
        address: testAddress,
        scheduledDate: FAR_FUTURE_DATE,
        availabilitySlotId: testSlotId,
        subtotalPaise: qData.subtotalPaise,
        discountPaise: qData.discountPaise,
        passDiscountPaise: qData.passDiscountPaise,
        serviceFeePaise: qData.serviceFeePaise,
        totalPaise: qData.totalPaise,
        quoteId: qData.quoteId,
        quoteToken: qData.quoteToken,
        quoteExpiresAt: qData.expiresAt,
        appliedUserPassId: allPassId,
      });

    expect(bookRes.status).toBe(201);
    const booking = bookRes.body.data;
    expect(booking.status).toBe("CONFIRMED");
    expect(booking.paymentStatus).toBe("PASS_COVERED");
    expect(booking.totalPaise).toBe(0);

    const createdBooking = await Booking.findOne({ bookingId: booking.bookingId }).lean();
    expect(createdBooking?.passAmountRedeemedPaise).toBe(164900);
    expect(createdBooking?.passDiscountPaise).toBe(164900);

    const pass = await UserPass.findOne({ userPassId: allPassId }).lean();
    expect(pass?.remainingVisits).toBe(2);
  });

  it("Scenario 4: Cart with zero matching items for single-service pass yields 0 pass discount and rejects booking with 422 if forced", async () => {
    // Cart: Bathroom Cleaning only
    // Pass: Utensil Washing only
    const quoteRes = await request(app)
      .post("/v1/quotes")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        serviceAreaId: testServiceAreaId,
        latitude: 18.5074,
        longitude: 73.8077,
        items: [
          {
            serviceId: "bathroom-cleaning",
            taskOptionId: bathroomOptionId,
            qty: 1,
            addOnIds: [],
          },
        ],
        appliedUserPassId: utensilPassId,
      });

    expect(quoteRes.status).toBe(200);
    const qData = quoteRes.body.data;
    expect(qData.subtotalPaise).toBe(150000);
    expect(qData.passDiscountPaise).toBe(0);
    expect(qData.appliedUserPass).toBeNull();
    expect(qData.serviceFeePaise).toBe(1900);
    expect(qData.totalPaise).toBe(151900);

    // If client attempts to force appliedUserPassId during booking creation on non-matching service
    const bookRes = await request(app)
      .post("/v1/bookings")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        serviceAreaId: testServiceAreaId,
        items: [
          {
            serviceId: "bathroom-cleaning",
            serviceName: "Bathroom Deep Cleaning",
            taskOptionId: bathroomOptionId,
            taskOptionName: "1 Bathroom Deep Clean",
            qty: 1,
            unitPaise: 150000,
            totalPaise: 150000,
          },
        ],
        address: testAddress,
        scheduledDate: FAR_FUTURE_DATE,
        availabilitySlotId: testSlotId,
        subtotalPaise: qData.subtotalPaise,
        discountPaise: qData.discountPaise,
        serviceFeePaise: qData.serviceFeePaise,
        totalPaise: qData.totalPaise,
        quoteId: qData.quoteId,
        quoteToken: qData.quoteToken,
        quoteExpiresAt: qData.expiresAt,
        appliedUserPassId: utensilPassId, // Forced mismatched pass
      });

    expect(bookRes.status).toBe(422);
    expect(bookRes.body.error).toContain("This visit pass does not cover the selected service category");
  });

  it("Scenario 5: Multiple items of the same matching service are covered by the pass", async () => {
    // Cart: 2x Utensil Washing (2 * 14900 = 29800 paise)
    const quoteRes = await request(app)
      .post("/v1/quotes")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        serviceAreaId: testServiceAreaId,
        latitude: 18.5074,
        longitude: 73.8077,
        items: [
          {
            serviceId: "utensil-washing",
            taskOptionId: utensilOptionId,
            qty: 2,
            addOnIds: [],
          },
        ],
        appliedUserPassId: utensilPassId,
      });

    expect(quoteRes.status).toBe(200);
    const qData = quoteRes.body.data;
    expect(qData.subtotalPaise).toBe(29800);
    expect(qData.passDiscountPaise).toBe(29800);
    expect(qData.discountPaise).toBe(29800);
    expect(qData.serviceFeePaise).toBe(0);
    expect(qData.totalPaise).toBe(0);
  });

  it("Scenario 6: Mixed cart with coupon + pass stacks discounts within bounds without negative total", async () => {
    // Create test coupon
    await Coupon.updateOne(
      { code: "SAVE50MIXED" },
      {
        $set: {
          code: "SAVE50MIXED",
          discountType: "FLAT",
          discountValue: 5000, // ₹50 flat
          minOrderValuePaise: 10000,
          isActive: true,
          validUntil: new Date("2031-01-01"),
        },
      },
      { upsert: true }
    );

    // Cart: Utensil (14900) + Bathroom (150000) = 164900
    // Coupon: -5000 -> remaining 159900
    // Pass: Utensil eligible (14900) -> discount 14900
    // Total discount = 5000 + 14900 = 19900
    // Remaining subtotal = 145000 + 1900 service fee = 146900
    const quoteRes = await request(app)
      .post("/v1/quotes")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        serviceAreaId: testServiceAreaId,
        latitude: 18.5074,
        longitude: 73.8077,
        items: [
          {
            serviceId: "utensil-washing",
            taskOptionId: utensilOptionId,
            qty: 1,
            addOnIds: [],
          },
          {
            serviceId: "bathroom-cleaning",
            taskOptionId: bathroomOptionId,
            qty: 1,
            addOnIds: [],
          },
        ],
        couponCode: "SAVE50MIXED",
        appliedUserPassId: utensilPassId,
      });

    expect(quoteRes.status).toBe(200);
    const qData = quoteRes.body.data;
    expect(qData.subtotalPaise).toBe(164900);
    expect(qData.appliedCoupon).not.toBeNull();
    expect(qData.appliedCoupon.discountPaise).toBe(5000);
    expect(qData.passDiscountPaise).toBe(14900);
    expect(qData.discountPaise).toBe(19900);
    expect(qData.serviceFeePaise).toBe(1900);
    expect(qData.totalPaise).toBe(146900);
  });

  it("Scenario 7 (Adversarial): Forging totalPaise = 0 on mixed cart booking is rejected by quote verification", async () => {
    const quoteRes = await request(app)
      .post("/v1/quotes")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        serviceAreaId: testServiceAreaId,
        latitude: 18.5074,
        longitude: 73.8077,
        items: [
          {
            serviceId: "utensil-washing",
            taskOptionId: utensilOptionId,
            qty: 1,
            addOnIds: [],
          },
          {
            serviceId: "bathroom-cleaning",
            taskOptionId: bathroomOptionId,
            qty: 1,
            addOnIds: [],
          },
        ],
        appliedUserPassId: utensilPassId,
      });


    const qData = quoteRes.body.data;
    expect(qData.totalPaise).toBe(151900);

    // Adversary attempts to submit totalPaise: 0 using the valid quote token
    const bookRes = await request(app)
      .post("/v1/bookings")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        serviceAreaId: testServiceAreaId,
        items: qData.items.map((i: any) => ({
          serviceId: i.serviceId,
          serviceName: i.serviceName,
          taskOptionId: i.taskOptionId,
          taskOptionName: i.taskOptionName,
          qty: i.qty,
          unitPaise: i.unitPaise,
          totalPaise: i.subtotalPaise,
          addOns: i.addOns || [],
        })),
        address: testAddress,
        scheduledDate: FAR_FUTURE_DATE,
        availabilitySlotId: testSlotId,
        subtotalPaise: qData.subtotalPaise,
        discountPaise: qData.subtotalPaise, // Adversary claims full discount
        serviceFeePaise: 0,
        totalPaise: 0, // Adversary tries to get free booking
        quoteId: qData.quoteId,
        quoteToken: qData.quoteToken,
        quoteExpiresAt: qData.expiresAt,
        appliedUserPassId: utensilPassId,
      });

    // Rejection: HMAC cryptographic verification fails because token signed totalPaise: 151900
    expect(bookRes.status).toBe(409);
    expect(bookRes.body.error).toContain("Quote token is invalid");
  });

  it("Scenario 8: Cancellation of mixed cart booking restores the redeemed pass visit atomically", async () => {
    // 1. Create a mixed cart booking
    const quoteRes = await request(app)
      .post("/v1/quotes")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        serviceAreaId: testServiceAreaId,
        latitude: 18.5074,
        longitude: 73.8077,
        items: [
          {
            serviceId: "utensil-washing",
            taskOptionId: utensilOptionId,
            qty: 1,
            addOnIds: [],
          },
          {
            serviceId: "bathroom-cleaning",
            taskOptionId: bathroomOptionId,
            qty: 1,
            addOnIds: [],
          },
        ],
        appliedUserPassId: utensilPassId,
      });


    const qData = quoteRes.body.data;
    const passBefore = await UserPass.findOne({ userPassId: utensilPassId }).lean();
    const visitsBefore = passBefore?.remainingVisits ?? 0;

    const bookRes = await request(app)
      .post("/v1/bookings")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        serviceAreaId: testServiceAreaId,
        items: qData.items.map((i: any) => ({
          serviceId: i.serviceId,
          serviceName: i.serviceName,
          taskOptionId: i.taskOptionId,
          taskOptionName: i.taskOptionName,
          qty: i.qty,
          unitPaise: i.unitPaise,
          totalPaise: i.subtotalPaise,
          addOns: i.addOns || [],
        })),
        address: testAddress,
        scheduledDate: FAR_FUTURE_DATE,
        availabilitySlotId: testSlotId,
        subtotalPaise: qData.subtotalPaise,
        discountPaise: qData.discountPaise,
        passDiscountPaise: qData.passDiscountPaise,
        serviceFeePaise: qData.serviceFeePaise,
        totalPaise: qData.totalPaise,
        quoteId: qData.quoteId,
        quoteToken: qData.quoteToken,
        quoteExpiresAt: qData.expiresAt,
        appliedUserPassId: utensilPassId,
      });

    expect(bookRes.status).toBe(201);
    const bookingId = bookRes.body.data.bookingId;

    const passAfterBook = await UserPass.findOne({ userPassId: utensilPassId }).lean();
    expect(passAfterBook?.remainingVisits).toBe(visitsBefore - 1);

    // Cancel booking via customer endpoint
    const cancelRes = await request(app)
      .post(`/v1/bookings/${bookingId}/cancel`)
      .set("Authorization", `Bearer ${customerToken}`)
      .send({ reason: "Customer changed mind" });

    expect(cancelRes.status).toBe(200);

    // Verify pass remainingVisits was restored back
    const passAfterCancel = await UserPass.findOne({ userPassId: utensilPassId }).lean();
    expect(passAfterCancel?.remainingVisits).toBe(visitsBefore);

    // Verify booking isPassRestored is true
    const bookingDoc = await Booking.findOne({ bookingId }).lean();
    expect(bookingDoc?.isPassRestored).toBe(true);

    // Second restoration attempt returns ALREADY_RESTORED without double counting
    const secondRestore = await restorePassVisitOnce(bookingId);
    expect(secondRestore).toBe("ALREADY_RESTORED");

    const passAfterSecond = await UserPass.findOne({ userPassId: utensilPassId }).lean();
    expect(passAfterSecond?.remainingVisits).toBe(visitsBefore);
  });
});
