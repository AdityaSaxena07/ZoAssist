/**
 * TSK-PAYMENT-WORKER-UX-001 · P4: operator configuration without code changes.
 *
 * A closed registry of validated, audited, version-checked settings, each with a real consumer:
 * instant-booking switch (server-enforced), payment hold (sweeper), notification copy overrides,
 * customer announcement and support contact (public config). RBAC-gated; no secrets exposed.
 */
import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { connectMongo } from "../lib/mongodb.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { signQuote } from "../lib/quote-token.js";
import { PlatformSetting } from "../models/PlatformSetting.js";
import { AuditLog } from "../models/AuditLog.js";
import { Booking } from "../models/Booking.js";
import { Notification } from "../models/Notification.js";
import { ServiceArea } from "../models/ServiceArea.js";
import { invalidateSettingsCache, renderTemplate } from "../services/platform-settings.js";
import { dispatchLifecycleNotification } from "../lib/notification-service.js";
import { sweepExpiredPendingBookings } from "../services/partner-assignment.js";

const app = createApp();
const KEY = process.env["ADMIN_API_KEY"]!;
const as = (role: string) => ({ "x-admin-key": KEY, "x-admin-role": role });
const SUPER = as("SUPER_ADMIN");
const AREA = "set-test-area";
const CUSTOMER = "cust-settings-001";

/** Current versions for the given keys, as the admin UI sends them. */
async function versionsFor(changes: Record<string, unknown>) {
  const m = await settingsMap();
  return Object.fromEntries(Object.keys(changes).map((k) => [k, m.get(k)?.version ?? 0]));
}
async function put(headers: Record<string, string>, body: { changes: Record<string, unknown>; reason?: string; expectedVersions?: Record<string, number> }) {
  const expectedVersions = body.expectedVersions ?? (await versionsFor(body.changes));
  return request(app).put("/v1/admin/settings").set(headers).send({ ...body, expectedVersions });
}

async function settingsMap() {
  const r = await request(app).get("/v1/admin/settings").set(SUPER);
  expect(r.status).toBe(200);
  return new Map<string, any>(r.body.data.map((s: any) => [s.key, s]));
}

describe("TSK-PAYMENT-WORKER-UX-001 · P4 admin settings", () => {
  beforeAll(async () => {
    await connectMongo();
    expect(mongoose.connection.name).not.toBe("zoassist");
    await PlatformSetting.deleteMany({});
    // This suite owns SETTINGS_UPDATED rows in the isolated test database (browser QA may leave some).
    await AuditLog.deleteMany({ action: "SETTINGS_UPDATED" });
    await ServiceArea.deleteMany({ cityId: AREA });
    await ServiceArea.create({
      cityId: AREA,
      displayName: "Settings Test Area",
      state: "Kerala",
      region: "South",
      isActive: true,
      isPaused: false,
      boundingBox: { swLat: 9.0, swLng: 75.0, neLat: 9.9, neLng: 75.9 },
      serviceIds: ["housekeeping-basic"],
    });
  });

  afterAll(async () => {
    await PlatformSetting.deleteMany({});
    invalidateSettingsCache();
    await AuditLog.deleteMany({ action: "SETTINGS_UPDATED" });
    await Booking.deleteMany({ customerUid: CUSTOMER });
    await Notification.deleteMany({ recipientUid: CUSTOMER });
    await ServiceArea.deleteMany({ cityId: AREA });
  });

  beforeEach(async () => {
    await PlatformSetting.deleteMany({});
    invalidateSettingsCache();
  });

  it("lists the closed registry with defaults and never exposes secrets", async () => {
    const r = await request(app).get("/v1/admin/settings").set(SUPER);
    expect(r.status).toBe(200);
    const keys = r.body.data.map((s: any) => s.key);
    expect(keys).toContain("bookings.instantBookingEnabled");
    expect(keys).toContain("checkout.paymentHoldMinutes");
    expect(keys.some((k: string) => /secret|razorpay|key_id|password|token/i.test(k))).toBe(false);
    expect(JSON.stringify(r.body)).not.toMatch(/rzp_|SECRET/);
    const hold = r.body.data.find((s: any) => s.key === "checkout.paymentHoldMinutes");
    expect(hold).toMatchObject({ value: 10, isDefault: true, min: 5, max: 30, version: 0 });
  });

  it("applies a valid change, audits before/after, and reflects it in public config", async () => {
    const r = await put(SUPER, { changes: { "ops.announcement.enabled": true, "ops.announcement.message": "  Heavy rain today:   arrivals may be late. " }, reason: "Weather" });
    expect(r.status).toBe(200);
    expect(r.body.data.applied).toHaveLength(2);

    const m = await settingsMap();
    expect(m.get("ops.announcement.message")).toMatchObject({ value: "Heavy rain today: arrivals may be late.", isDefault: false, version: 1 });

    const audit = await AuditLog.findOne({ action: "SETTINGS_UPDATED", entityId: "ops.announcement.enabled" }).sort({ createdAt: -1 }).lean();
    expect(audit).toMatchObject({ entityType: "PLATFORM_SETTING", before: { value: false }, after: { value: true } });
    expect((audit as any).details.reason).toBe("Weather");

    const pub = await request(app).get("/v1/config/public");
    expect(pub.status).toBe(200);
    expect(pub.body.data["ops.announcement.enabled"]).toBe(true);
    expect(pub.body.data["ops.announcement.message"]).toBe("Heavy rain today: arrivals may be late.");
    expect(pub.body.data["checkout.paymentHoldMinutes"]).toBeUndefined(); // not public

    const hist = await request(app).get("/v1/admin/settings/history").set(SUPER);
    expect(hist.body.data[0]).toMatchObject({ key: expect.stringMatching(/^ops\.announcement\./) });
  });

  it("is all-or-nothing: one invalid value rejects the whole change", async () => {
    const r = await put(SUPER, {
        changes: {
          "ops.announcement.enabled": true,
          "checkout.paymentHoldMinutes": 90,
          "notifications.BOOKING_CONFIRMED.body": "Hi {customerPhone}",
          "ops.announcement.message": "<script>alert(1)</script>",
          "payments.verificationBypass": true,
        },
      });
    expect(r.status).toBe(422);
    expect(Object.keys(r.body.fields).sort()).toEqual([
      "checkout.paymentHoldMinutes",
      "notifications.BOOKING_CONFIRMED.body",
      "ops.announcement.message",
      "payments.verificationBypass",
    ]);
    expect(r.body.fields["payments.verificationBypass"]).toMatch(/Unknown setting/);
    expect(await PlatformSetting.countDocuments({})).toBe(0);
  });

  it("refuses a stale edit (optimistic concurrency)", async () => {
    await put(SUPER, { changes: { "support.hours": "Mon–Sat, 9 AM – 6 PM" } });
    const stale = await put(SUPER, { changes: { "support.hours": "Every day" }, expectedVersions: { "support.hours": 0 } });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe("SETTINGS_VERSION_CONFLICT");
    expect((await settingsMap()).get("support.hours").value).toBe("Mon–Sat, 9 AM – 6 PM");
  });

  it("refuses a change that does not state the version it edited", async () => {
    const r = await request(app).put("/v1/admin/settings").set(SUPER).send({ changes: { "support.hours": "Every day" } });
    expect(r.status).toBe(422);
    expect(r.body.fields["support.hours"]).toMatch(/expected version/i);
    expect(await PlatformSetting.countDocuments({})).toBe(0);
  });

  it("is permission-gated: analysts read, only settings:write roles change", async () => {
    expect((await request(app).get("/v1/admin/settings").set(as("READONLY_ANALYST"))).status).toBe(200);
    expect((await put(as("READONLY_ANALYST"), { changes: { "support.hours": "x" } })).status).toBe(403);
    expect((await request(app).get("/v1/admin/settings").set(as("DISPATCH_OPERATOR"))).status).toBe(403);
    expect((await put(as("OPERATIONS_MANAGER"), { changes: { "support.hours": "Every day" } })).status).toBe(200);
    expect((await request(app).get("/v1/admin/settings")).status).toBe(401);
  });

  describe("consumers", () => {
    it("instant bookings can be paused without a deploy (server-enforced)", async () => {
      await put(SUPER, { changes: { "bookings.instantBookingEnabled": false } });
      const quoteId = `QT-SET-${Date.now()}`;
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
      const quoteToken = signQuote({
        quoteId, serviceAreaId: AREA, customerUid: CUSTOMER, subtotalPaise: 49900, discountPaise: 0, serviceFeePaise: 2900, totalPaise: 52800, expiresAt,
        items: [{ serviceId: "housekeeping-basic", taskOptionId: "opt-1", qty: 1, unitPaise: 49900, subtotalPaise: 49900 }],
      } as any);
      const res = await request(app)
        .post("/v1/bookings")
        .set("Authorization", `Bearer ${signSessionToken({ uid: CUSTOMER, role: "CUSTOMER", phone: "+919800000099" } as any)}`)
        .send({
          serviceAreaId: AREA, isInstant: true, bookingType: "INSTANT", availabilitySlotId: "instant",
          items: [{ serviceId: "housekeeping-basic", serviceName: "Housekeeping", taskOptionId: "opt-1", taskOptionName: "Standard", qty: 1, unitPaise: 49900, totalPaise: 49900 }],
          address: { label: "Home", flatOrHouse: "1", locality: "T", city: "T", state: "Kerala", pinCode: "680001", latitude: 9.5, longitude: 75.5 },
          scheduledDate: new Date().toISOString().slice(0, 10),
          quoteId, quoteToken, quoteExpiresAt: expiresAt, subtotalPaise: 49900, discountPaise: 0, serviceFeePaise: 2900, totalPaise: 52800,
        });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("INSTANT_BOOKING_DISABLED");
      expect(await Booking.countDocuments({ customerUid: CUSTOMER })).toBe(0);
    });

    it("notification copy overrides render placeholders and fall back to built-in text when empty", async () => {
      await put(SUPER, {
        changes: { "notifications.BOOKING_CONFIRMED.title": "You're all set!", "notifications.BOOKING_CONFIRMED.body": "{serviceName} · {bookingId} is confirmed." },
      });
      const n = await dispatchLifecycleNotification({ type: "BOOKING_CONFIRMED", recipientUid: CUSTOMER, bookingId: "ZA-SET-1", serviceName: "Deep Clean" });
      expect(n?.title).toBe("You're all set!");
      expect(n?.body).toBe("Deep Clean · ZA-SET-1 is confirmed.");

      const builtIn = await dispatchLifecycleNotification({ type: "BOOKING_CANCELLED", recipientUid: CUSTOMER, bookingId: "ZA-SET-2" });
      expect(builtIn?.title).toBe("Booking Cancelled");
      expect(renderTemplate("{partnerName} is on the way", {})).toBe("Your specialist is on the way");
    });

    it("the abandoned-checkout sweeper uses the configured payment hold", async () => {
      const mk = (id: string) =>
        Booking.create({
          bookingId: id, customerUid: CUSTOMER, serviceAreaId: AREA,
          items: [{ serviceId: "housekeeping-basic", serviceName: "H", taskOptionId: "o", taskOptionName: "o", qty: 1, unitPaise: 100, totalPaise: 100 }],
          address: { label: "Home", flatOrHouse: "1", locality: "T", city: "T", state: "Kerala", pinCode: "680001", latitude: 9.5, longitude: 75.5 },
          location: { type: "Point", coordinates: [75.5, 9.5] },
          scheduledDate: "2026-12-01", scheduledWindowStart: "10:00", scheduledWindowEnd: "11:00", availabilitySlotId: "instant",
          subtotalPaise: 100, serviceFeePaise: 0, totalPaise: 100, status: "PENDING_PAYMENT", paymentStatus: "PENDING", quoteId: `q-${id}`,
        });
      const b = await mk(`ZA-SET-HOLD-${Date.now()}`);
      await Booking.collection.updateOne({ _id: b._id }, { $set: { createdAt: new Date(Date.now() - 7 * 60 * 1000) } });

      await sweepExpiredPendingBookings(); // default hold 10 min → a 7-minute-old checkout stays
      expect((await Booking.findById(b._id).lean())?.status).toBe("PENDING_PAYMENT");

      await put(SUPER, { changes: { "checkout.paymentHoldMinutes": 5 } });
      await sweepExpiredPendingBookings(); // 5 min → released
      expect((await Booking.findById(b._id).lean())?.status).toBe("CANCELLED");
    });
  });
});
