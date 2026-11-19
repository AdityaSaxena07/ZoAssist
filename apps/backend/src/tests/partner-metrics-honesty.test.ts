import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { Booking } from "../models/Booking.js";
import { Assignment } from "../models/Assignment.js";
import { PartnerProfile, Review } from "../models/Other.js";
import { DeviceSession } from "../models/DeviceSession.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { partnerReviewStats, syncPartnerReviewMetrics } from "../services/partner-metrics.js";

const TEST_ADMIN_KEY = "zoassist-operations-admin-key-32chars!!";

describe("TSK-BE-PTR-METRICS: Partner Metrics Honesty & Provenance Contract", () => {
  let app: any;
  const partnerUid = "ptr-honesty-001";
  const partnerPhone = "+919876500999";
  let partnerToken: string;
  const customerUid = "usr-honesty-001";
  let customerToken: string;

  beforeAll(async () => {
    process.env["ADMIN_API_KEY"] = TEST_ADMIN_KEY;
    process.env["NODE_ENV"] = "test";
    process.env["ZOASSIST_TEST_MODE"] = "true";
    app = createApp();

    const mongoUri = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test";
    const dbName = process.env["MONGODB_DB_NAME"] || "zoassist_e2e";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri, { dbName });
    }

    partnerToken = signSessionToken({
      uid: partnerUid,
      role: "PARTNER",
      phone: partnerPhone,
    } as any);

    customerToken = signSessionToken({
      uid: customerUid,
      role: "CUSTOMER",
      phone: "+919811100111",
    } as any);
  });

  afterAll(async () => {
    await PartnerProfile.deleteMany({ uid: { $regex: /^ptr-honesty-/ } });
    await Booking.deleteMany({ customerUid });
    await Assignment.deleteMany({ partnerUid: { $regex: /^ptr-honesty-/ } });
    await Review.deleteMany({ customerUid });
    await DeviceSession.deleteMany({ userId: { $regex: /^ptr-honesty-/ } });
  });

  beforeEach(async () => {
    await PartnerProfile.deleteMany({ uid: { $regex: /^ptr-honesty-/ } });
    await Booking.deleteMany({ customerUid });
    await Assignment.deleteMany({ partnerUid: { $regex: /^ptr-honesty-/ } });
    await Review.deleteMany({ customerUid });
    await DeviceSession.deleteMany({ userId: { $regex: /^ptr-honesty-/ } });
  });

  function bookingFixture(overrides: Record<string, unknown> = {}): any {
    const id = `BK-HONESTY-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    return {
      bookingId: id,
      quoteId: `q-${id}`,
      serviceAreaId: "greater-noida",
      customerUid,
      status: "COMPLETED",
      paymentStatus: "PAID",
      amountPaidPaise: 49900,
      subtotalPaise: 49900,
      serviceFeePaise: 0,
      totalPaise: 49900,
      scheduledDate: "2026-11-25",
      scheduledWindowStart: "10:00",
      scheduledWindowEnd: "11:00",
      availabilitySlotId: "slot-honesty",
      items: [{ serviceId: "srv-01", serviceName: "Cleaning", taskOptionId: "opt-01", taskOptionName: "Standard", qty: 1, unitPaise: 49900, totalPaise: 49900 }],
      address: { label: "Home", flatOrHouse: "Flat 101", locality: "Sector 62", city: "Noida", state: "UP", pinCode: "201301", latitude: 28.62, longitude: 77.36 },
      location: { type: "Point", coordinates: [77.36, 28.62] },
      ...overrides,
    };
  }

  it("1. Newly created PartnerProfile defaults to null rating, 0 reviewCount, and 0 completedBookings", async () => {
    const profile = await PartnerProfile.create({
      uid: partnerUid,
      fullName: "Kavita Verma",
      phone: partnerPhone,
      primaryService: "cleaning",
      verificationStatus: "APPROVED",
      isOnline: true,
    });

    expect(profile.rating).toBeNull();
    expect(profile.reviewCount).toBe(0);
    expect(profile.completedBookings).toBe(0);

    const doc = await PartnerProfile.findOne({ uid: partnerUid }).lean();
    expect(doc?.rating).toBeNull();
    expect(doc?.reviewCount).toBe(0);
    expect(doc?.completedBookings).toBe(0);
  });

  it("2. GET /v1/partner/dashboard returns honest null metrics for unrated partner (no fake 4.9/48/98/99)", async () => {
    await PartnerProfile.create({
      uid: partnerUid,
      fullName: "Kavita Verma",
      phone: partnerPhone,
      primaryService: "cleaning",
      verificationStatus: "APPROVED",
      isOnline: true,
    });

    const res = await request(app)
      .get("/v1/partner/dashboard")
      .set("Authorization", `Bearer ${partnerToken}`);

    expect(res.status).toBe(200);
    const data = res.body.data;

    // Partner section
    expect(data.partner.rating).toBeNull();
    expect(data.partner.reviewCount).toBe(0);
    expect(data.partner.completedBookings).toBe(0);

    // Performance section
    expect(data.performance.hasEstablishedRating).toBe(false);
    expect(data.performance.rating).toBeNull();
    expect(data.performance.reviewCount).toBe(0);
    expect(data.performance.completedBookings).toBe(0);
    expect(data.performance.completionRate).toBeNull();
    expect(data.performance.onTimeRate).toBeNull();
  });

  it("3. Partner review stats service derives real ratings from published reviews", async () => {
    const bId = `BK-HONESTY-${Date.now().toString(36)}`;

    // Create completed booking with assigned partner
    await Booking.create(bookingFixture({
      bookingId: bId,
      assignedPartner: {
        partnerUid,
        name: "Kavita Verma",
        phone: partnerPhone,
        rating: null,
      },
    }));

    // Before review: stats map is empty
    let stats = await partnerReviewStats([partnerUid]);
    expect(stats.get(partnerUid)).toBeUndefined();

    // Customer publishes 5-star review
    await Review.create({
      bookingId: bId,
      customerUid,
      rating: 5,
      text: "Flawless service, very polite!",
      isPublished: true,
    });

    // After review: stats computes average 5.0 and count 1
    stats = await partnerReviewStats([partnerUid]);
    expect(stats.get(partnerUid)).toBeDefined();
    expect(stats.get(partnerUid)?.average).toBe(5);
    expect(stats.get(partnerUid)?.count).toBe(1);
  });

  it("4. Review submission triggers real-time partner metrics sync", async () => {
    await PartnerProfile.create({
      uid: partnerUid,
      fullName: "Kavita Verma",
      phone: partnerPhone,
      primaryService: "cleaning",
      verificationStatus: "APPROVED",
      isOnline: true,
    });

    const bId = `BK-HONESTY-SYNC-${Date.now().toString(36)}`;
    await Booking.create(bookingFixture({
      bookingId: bId,
      assignedPartner: {
        partnerUid,
        name: "Kavita Verma",
        phone: partnerPhone,
        rating: null,
      },
    }));

    // Customer submits review via customer endpoint
    const reviewRes = await request(app)
      .post(`/v1/bookings/${bId}/review`)
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        rating: 5,
        text: "Punctual, energetic and very thorough cleaning.",
      });

    expect(reviewRes.status).toBe(201);

    // Profile document was synchronized
    const updatedProfile = await PartnerProfile.findOne({ uid: partnerUid }).lean();
    expect(updatedProfile?.rating).toBe(5);
    expect(updatedProfile?.reviewCount).toBe(1);

    // Dashboard returns synchronized real rating
    const dashRes = await request(app)
      .get("/v1/partner/dashboard")
      .set("Authorization", `Bearer ${partnerToken}`);

    expect(dashRes.status).toBe(200);
    expect(dashRes.body.data.performance.hasEstablishedRating).toBe(true);
    expect(dashRes.body.data.performance.rating).toBe(5);
    expect(dashRes.body.data.performance.reviewCount).toBe(1);
  });

  it("5. Multiple reviews accurately compute weighted average rating", async () => {
    await PartnerProfile.create({
      uid: partnerUid,
      fullName: "Kavita Verma",
      phone: partnerPhone,
      primaryService: "cleaning",
      verificationStatus: "APPROVED",
      isOnline: true,
    });

    const bId1 = `BK-HONESTY-AVG-1-${Date.now().toString(36)}`;
    const bId2 = `BK-HONESTY-AVG-2-${Date.now().toString(36)}`;

    await Booking.create([
      bookingFixture({
        bookingId: bId1,
        assignedPartner: { partnerUid, name: "Kavita Verma", phone: partnerPhone, rating: null },
      }),
      bookingFixture({
        bookingId: bId2,
        assignedPartner: { partnerUid, name: "Kavita Verma", phone: partnerPhone, rating: null },
      }),
    ]);

    await Review.create([
      { bookingId: bId1, customerUid, rating: 5, isPublished: true },
      { bookingId: bId2, customerUid, rating: 4, isPublished: true },
    ]);

    await syncPartnerReviewMetrics(partnerUid);

    const doc = await PartnerProfile.findOne({ uid: partnerUid }).lean();
    expect(doc?.rating).toBe(4.5);
    expect(doc?.reviewCount).toBe(2);

    const dashRes = await request(app)
      .get("/v1/partner/dashboard")
      .set("Authorization", `Bearer ${partnerToken}`);

    expect(dashRes.body.data.performance.rating).toBe(4.5);
    expect(dashRes.body.data.performance.reviewCount).toBe(2);
    expect(dashRes.body.data.performance.hasEstablishedRating).toBe(true);
  });
});
