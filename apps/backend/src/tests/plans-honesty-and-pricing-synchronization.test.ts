import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { connectMongo } from "../lib/mongodb.js";
import { PartnerProfile } from "../models/Other.js";
import { ServicePlan, Subscription, ScheduledVisit } from "../models/Subscription.js";

/**
 * TSK-PLANS-HONESTY-AND-HOME-HOOKS-001 (Stage 57 / Finding 3)
 * - Honest specialist metrics (zero 4.9 star fabrication, zero 50 review fabrication)
 * - Honest gender presentation (no guessing from names)
 * - Cook persons pricing synchronization between mobile and backend
 */

const app = createApp();

const CUST_UID = "usr-s57-cust-1";
const CUST_AUTH = `Bearer ${signSessionToken({ uid: CUST_UID, role: "CUSTOMER", phone: "+919811122233" } as any)}`;

const UNRATED_PARTNER_UID = "ptr-s57-unrated-rajesh";
const RATED_PARTNER_UID = "ptr-s57-rated-priya";
const COOK_PARTNER_UID = "ptr-s57-cook-vikram";

let housekeepingPlanId: string;
let cookPlanId: string;

beforeAll(async () => {
  await connectMongo();

  // Create clean plans for testing
  const hkPlan = await ServicePlan.create({
    serviceId: "general-housekeeping",
    name: "Standard Monthly Housekeeping",
    description: "Daily housekeeping visits",
    billingFrequency: "MONTHLY",
    totalVisits: 30,
    visitDurationMinutes: 60,
    pricePaise: 349900,
    isActive: true,
  });
  housekeepingPlanId = String(hkPlan._id);

  const cookPlan = await ServicePlan.create({
    serviceId: "home-cook-service",
    name: "Monthly Cook Plan (2 Meals)",
    description: "Lunch & dinner daily meals",
    billingFrequency: "MONTHLY",
    totalVisits: 30,
    visitDurationMinutes: 90,
    pricePaise: 260000,
    isActive: true,
  });
  cookPlanId = String(cookPlan._id);
});

afterAll(async () => {
  await ServicePlan.deleteMany({ _id: { $in: [housekeepingPlanId, cookPlanId] } });
  await PartnerProfile.deleteMany({ uid: { $in: [UNRATED_PARTNER_UID, RATED_PARTNER_UID, COOK_PARTNER_UID] } });
  await Subscription.deleteMany({ userId: CUST_UID });
  await ScheduledVisit.deleteMany({ userId: CUST_UID });
});

beforeEach(async () => {
  await PartnerProfile.deleteMany({ uid: { $in: [UNRATED_PARTNER_UID, RATED_PARTNER_UID, COOK_PARTNER_UID] } });
  await Subscription.deleteMany({ userId: CUST_UID });
  await ScheduledVisit.deleteMany({ userId: CUST_UID });
});

describe("TSK-PLANS-HONESTY-AND-HOME-HOOKS-001: Specialist Honesty & Cook Pricing", () => {
  it("Scenario 1 & 2: GET /partners returns genuine null ratings and does not guess gender from Indian names", async () => {
    // Partner with "Rajesh" in name, but explicitly registered with gender: "OTHER" and unrated
    await PartnerProfile.create({
      uid: UNRATED_PARTNER_UID,
      fullName: "Rajesh Kumar",
      phone: "+919876543210",
      primaryService: "general-housekeeping",
      verificationStatus: "APPROVED",
      isOnline: true,
      dutyState: "AVAILABLE",
      gender: "OTHER",
      rating: null,
      reviewCount: 0,
      experienceYears: 0,
      completedBookings: 0,
      hourlyRatePaise: 15000,
      monthlyRatePaise: 350000,
      zones: ["greater-noida"],
    });

    const res = await request(app).get("/v1/subscriptions/partners?serviceId=general-housekeeping");
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);

    const partner = res.body.data.find((p: any) => p.partnerUid === UNRATED_PARTNER_UID);
    expect(partner).toBeDefined();

    // Invariant: Unrated specialist MUST NOT have fabricated 4.9 stars or 50 reviews
    expect(partner.rating).toBeNull();
    expect(partner.reviewCount).toBe(0);
    expect(partner.experienceYears).toBe(0);
    expect(partner.completedBookings).toBe(0);

    // Invariant: Gender MUST NOT be guessed as MALE simply because name contains Rajesh
    expect(partner.gender).toBe("OTHER");
  });

  it("Scenario 3: GET /partners preserves genuine non-zero metrics for rated specialists", async () => {
    await PartnerProfile.create({
      uid: RATED_PARTNER_UID,
      fullName: "Priya Sharma",
      phone: "+919876543211",
      primaryService: "general-housekeeping",
      verificationStatus: "APPROVED",
      isOnline: true,
      dutyState: "AVAILABLE",
      gender: "FEMALE",
      rating: 4.8,
      reviewCount: 24,
      experienceYears: 4,
      completedBookings: 150,
      hourlyRatePaise: 16000,
      monthlyRatePaise: 380000,
      zones: ["greater-noida"],
    });

    const res = await request(app).get("/v1/subscriptions/partners?serviceId=general-housekeeping");
    expect(res.status).toBe(200);

    const partner = res.body.data.find((p: any) => p.partnerUid === RATED_PARTNER_UID);
    expect(partner).toBeDefined();
    expect(partner.rating).toBe(4.8);
    expect(partner.reviewCount).toBe(24);
    expect(partner.experienceYears).toBe(4);
    expect(partner.completedBookings).toBe(150);
    expect(partner.gender).toBe("FEMALE");
  });

  it("Scenario 4: POST /subscriptions rejects invalid cookPersons values (<1 or >10)", async () => {
    const invalidPayload = {
      planId: cookPlanId,
      startDate: "2030-01-01",
      preferredSlot: "08:00 AM",
      serviceAreaId: "greater-noida",
      cookPersons: 0, // Invalid: must be >= 1
      address: {
        flatOrHouse: "101",
        locality: "Alpha 1",
        city: "Greater Noida",
        state: "UP",
        pinCode: "201308",
      },
    };

    const res = await request(app)
      .post("/v1/subscriptions")
      .set("Authorization", CUST_AUTH)
      .send(invalidPayload);

    expect(res.status).toBe(400);
    expect(res.body.details?.cookPersons).toBeDefined();
  });

  it("Scenario 5.1: POST /subscriptions dynamically computes price for cooking plans (1 person)", async () => {
    await PartnerProfile.create({
      uid: COOK_PARTNER_UID,
      fullName: "Vikram Singh",
      phone: "+919876543212",
      primaryService: "home-cook-service",
      verificationStatus: "APPROVED",
      isOnline: true,
      dutyState: "AVAILABLE",
      gender: "MALE",
      rating: 4.7,
      reviewCount: 18,
      experienceYears: 5,
      completedBookings: 80,
      hourlyRatePaise: 18000,
      monthlyRatePaise: 300000, // 3,000 INR base for 2 people -> 1,500 INR/person
      zones: ["greater-noida"],
    });

    // 1 person meal plan
    const res = await request(app)
      .post("/v1/subscriptions")
      .set("Authorization", CUST_AUTH)
      .send({
        planId: cookPlanId,
        startDate: "2030-01-01",
        preferredSlot: "08:00 AM",
        serviceAreaId: "greater-noida",
        preferredPartnerUid: COOK_PARTNER_UID,
        cookPersons: 1,
        address: {
          flatOrHouse: "101",
          locality: "Alpha 1",
          city: "Greater Noida",
          state: "UP",
          pinCode: "201308",
        },
      });

    expect(res.status).toBe(201);
    const sub = res.body.data.subscription;

    // Per-person rate = Math.round(300000 / 2) = 150000 paise (₹1,500)
    // For 1 person: 150000 * 1 = 150000 paise (₹1,500)
    expect(sub.cookPersons).toBe(1);
    expect(sub.pricePaise).toBe(150000);

    const savedSub = await Subscription.findById(sub._id);
    expect(savedSub?.cookPersons).toBe(1);
    expect(savedSub?.pricePaise).toBe(150000);
  });

  it("Scenario 5.2: POST /subscriptions dynamically computes price for cooking plans (4 persons)", async () => {
    await PartnerProfile.create({
      uid: COOK_PARTNER_UID,
      fullName: "Vikram Singh",
      phone: "+919876543212",
      primaryService: "home-cook-service",
      verificationStatus: "APPROVED",
      isOnline: true,
      dutyState: "AVAILABLE",
      gender: "MALE",
      rating: 4.7,
      reviewCount: 18,
      experienceYears: 5,
      completedBookings: 80,
      hourlyRatePaise: 18000,
      monthlyRatePaise: 300000, // 3,000 INR base for 2 people -> 1,500 INR/person
      zones: ["greater-noida"],
    });

    // 4 persons meal plan
    const res = await request(app)
      .post("/v1/subscriptions")
      .set("Authorization", CUST_AUTH)
      .send({
        planId: cookPlanId,
        startDate: "2030-01-01",
        preferredSlot: "08:00 AM",
        serviceAreaId: "greater-noida",
        preferredPartnerUid: COOK_PARTNER_UID,
        cookPersons: 4,
        address: {
          flatOrHouse: "101",
          locality: "Alpha 1",
          city: "Greater Noida",
          state: "UP",
          pinCode: "201308",
        },
      });

    expect(res.status).toBe(201);
    const sub = res.body.data.subscription;

    // Per-person rate = 150000 paise
    // For 4 persons: 150000 * 4 = 600000 paise (₹6,000)
    expect(sub.cookPersons).toBe(4);
    expect(sub.pricePaise).toBe(600000);

    const savedSub = await Subscription.findById(sub._id);
    expect(savedSub?.cookPersons).toBe(4);
    expect(savedSub?.pricePaise).toBe(600000);
  });

  it("Scenario 6: POST /subscriptions for standard housekeeping plan uses specialist monthly rate", async () => {
    await PartnerProfile.create({
      uid: RATED_PARTNER_UID,
      fullName: "Priya Sharma",
      phone: "+919876543211",
      primaryService: "general-housekeeping",
      verificationStatus: "APPROVED",
      isOnline: true,
      dutyState: "AVAILABLE",
      gender: "FEMALE",
      rating: 4.9,
      reviewCount: 30,
      hourlyRatePaise: 16000,
      monthlyRatePaise: 380000,
      zones: ["greater-noida"],
    });

    const res = await request(app)
      .post("/v1/subscriptions")
      .set("Authorization", CUST_AUTH)
      .send({
        planId: housekeepingPlanId,
        startDate: "2030-01-01",
        preferredSlot: "08:00 AM",
        serviceAreaId: "greater-noida",
        preferredPartnerUid: RATED_PARTNER_UID,
        address: {
          flatOrHouse: "101",
          locality: "Alpha 1",
          city: "Greater Noida",
          state: "UP",
          pinCode: "201308",
        },
      });

    expect(res.status).toBe(201);
    const sub = res.body.data.subscription;
    expect(sub.pricePaise).toBe(380000);
    expect(sub.cookPersons).toBeNull();
  });

  it("Scenario 7: POST /subscriptions saves unrated partner with null rating on subscription and scheduled visits", async () => {
    await PartnerProfile.create({
      uid: UNRATED_PARTNER_UID,
      fullName: "Rajesh Kumar",
      phone: "+919876543210",
      primaryService: "general-housekeeping",
      verificationStatus: "APPROVED",
      isOnline: true,
      dutyState: "AVAILABLE",
      gender: "MALE",
      rating: null, // Genuine unrated newcomer
      reviewCount: 0,
      experienceYears: 0,
      completedBookings: 0,
      hourlyRatePaise: 14900,
      monthlyRatePaise: 349900,
      zones: ["greater-noida"],
    });

    const res = await request(app)
      .post("/v1/subscriptions")
      .set("Authorization", CUST_AUTH)
      .send({
        planId: housekeepingPlanId,
        startDate: "2030-01-01",
        preferredSlot: "08:00 AM",
        serviceAreaId: "greater-noida",
        preferredPartnerUid: UNRATED_PARTNER_UID,
        address: {
          flatOrHouse: "101",
          locality: "Alpha 1",
          city: "Greater Noida",
          state: "UP",
          pinCode: "201308",
        },
      });

    expect(res.status).toBe(201);
    const sub = res.body.data.subscription;
    expect(sub.assignedPartner.rating).toBeNull();

    // Verify scheduled visits also store null rating (not 4.9)
    const visits = await ScheduledVisit.find({ subscriptionId: sub._id });
    expect(visits.length).toBeGreaterThan(0);
    for (const v of visits) {
      expect(v.assignedPartner?.rating).toBeNull();
    }
  });
});
