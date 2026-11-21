/** TSK-PAYMENT-WORKER-UX-001 · P3 admin: global search is role-filtered, escaped and bounded. */
import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { connectMongo } from "../lib/mongodb.js";
import { Booking } from "../models/Booking.js";
import { PartnerProfile } from "../models/Other.js";
import { UserProfile } from "../models/UserProfile.js";

const app = createApp();
const KEY = process.env["ADMIN_API_KEY"]!;
const as = (role: string) => ({ "x-admin-key": KEY, "x-admin-role": role });
const TAG = `GSRCH${Date.now().toString(36).toUpperCase()}`;

describe("admin global search", () => {
  beforeAll(async () => {
    await connectMongo();
    expect(mongoose.connection.name).not.toBe("zoassist");
    await Booking.create({
      bookingId: `ZA-${TAG}`, customerUid: `cust-${TAG}`, serviceAreaId: "x",
      items: [{ serviceId: "s", serviceName: "Deep Clean", taskOptionId: "o", taskOptionName: "o", qty: 1, unitPaise: 100, totalPaise: 100 }],
      address: { label: "Home", flatOrHouse: "1", locality: "Alpha 1", city: "C", state: "S", pinCode: "201310", latitude: 1, longitude: 1 },
      location: { type: "Point", coordinates: [1, 1] }, scheduledDate: "2026-12-01", scheduledWindowStart: "10:00", scheduledWindowEnd: "11:00",
      availabilitySlotId: "instant", subtotalPaise: 100, serviceFeePaise: 0, totalPaise: 100, status: "CONFIRMED", paymentStatus: "PAID", quoteId: `q-${TAG}`,
    });
    await PartnerProfile.create({ uid: `partner-${TAG}`, fullName: `Asha ${TAG}`, phone: "+919811112222", primaryService: "cleaning-regular" });
    await UserProfile.create({ uid: `cust-${TAG}`, displayName: `Ravi ${TAG}`, phone: "+919833334444" } as any);
  });

  afterAll(async () => {
    await Booking.deleteMany({ bookingId: `ZA-${TAG}` });
    await PartnerProfile.deleteMany({ uid: `partner-${TAG}` });
    await UserProfile.deleteMany({ uid: `cust-${TAG}` });
  });

  it("finds bookings, customers and specialists in one query", async () => {
    const r = await request(app).get(`/v1/admin/search?q=${TAG}`).set(as("SUPER_ADMIN"));
    expect(r.status).toBe(200);
    expect(r.body.data.bookings.map((b: any) => b.bookingId)).toContain(`ZA-${TAG}`);
    expect(r.body.data.customers.map((c: any) => c.uid)).toContain(`cust-${TAG}`);
    expect(r.body.data.partners.map((p: any) => p.uid)).toContain(`partner-${TAG}`);
    expect(r.body.data.hidden).toEqual([]);
  });

  it("matches phone numbers by digits", async () => {
    const r = await request(app).get(`/v1/admin/search?q=98111 12222`).set(as("SUPER_ADMIN"));
    expect(r.body.data.partners.map((p: any) => p.uid)).toContain(`partner-${TAG}`);
  });

  it("returns only the groups the role may read", async () => {
    const r = await request(app).get(`/v1/admin/search?q=${TAG}`).set(as("DISPATCH_OPERATOR"));
    expect(r.status).toBe(200);
    expect(r.body.data.bookings.length).toBeGreaterThan(0);
    expect(r.body.data.customers).toEqual([]);
    expect(r.body.data.hidden).toContain("customers");
  });

  it("treats the query as text, not a regex", async () => {
    const r = await request(app).get(`/v1/admin/search?q=${encodeURIComponent(".*")}`).set(as("SUPER_ADMIN"));
    expect(r.status).toBe(200);
    expect(r.body.data.bookings.every((b: any) => b.bookingId.includes(".*"))).toBe(true);
  });

  it("ignores one-character queries and requires authentication", async () => {
    const r = await request(app).get(`/v1/admin/search?q=Z`).set(as("SUPER_ADMIN"));
    expect(r.body.data).toMatchObject({ bookings: [], customers: [], partners: [] });
    expect((await request(app).get(`/v1/admin/search?q=${TAG}`)).status).toBe(401);
  });
});
