import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { UserProfile } from "../models/UserProfile.js";
import { DeviceSession } from "../models/DeviceSession.js";
import { Notification } from "../models/Notification.js";
import { createInAppNotification } from "../routes/user.js";
import { signSessionToken } from "../lib/jwt-session.js";

const TEST_DB_URI = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test";

describe("TSK-NOTIF-001: Notification Preferences & In-App Activity Notifications Feed (Domain 5.6)", () => {
  const USER_A_UID = `USR-NOTIF-A-${Date.now()}`;
  const USER_B_UID = `USR-NOTIF-B-${Date.now()}`;
  const USER_A_PHONE = "+919876500001";
  const USER_B_PHONE = "+919876500002";
  const SESSION_A_ID = `SES-NOTIF-A-${Date.now()}`;
  const SESSION_B_ID = `SES-NOTIF-B-${Date.now()}`;

  let app: any;
  let userAToken: string;
  let userBToken: string;

  beforeAll(async () => {
    process.env["NODE_ENV"] = "test";
    process.env["ZOASSIST_TEST_MODE"] = "true";
    process.env["ADMIN_API_KEY"] = "zoassist-operations-admin-key-32chars!!";
    app = createApp();

    if (mongoose.connection.readyState !== 1) {
      await mongoose.connect(TEST_DB_URI);
    }

    userAToken = signSessionToken({
      uid: USER_A_UID,
      role: "CUSTOMER",
      phone: USER_A_PHONE,
      sessionId: SESSION_A_ID,
    });

    userBToken = signSessionToken({
      uid: USER_B_UID,
      role: "CUSTOMER",
      phone: USER_B_PHONE,
      sessionId: SESSION_B_ID,
    });
  });

  afterAll(async () => {
    await UserProfile.deleteMany({ uid: { $in: [USER_A_UID, USER_B_UID] } });
    await Notification.deleteMany({ recipientUid: { $in: [USER_A_UID, USER_B_UID] } });
    await DeviceSession.deleteMany({ userId: { $in: [USER_A_UID, USER_B_UID] } });
  });

  beforeEach(async () => {
    await UserProfile.deleteMany({ uid: { $in: [USER_A_UID, USER_B_UID] } });
    await Notification.deleteMany({ recipientUid: { $in: [USER_A_UID, USER_B_UID] } });
    await DeviceSession.deleteMany({ userId: { $in: [USER_A_UID, USER_B_UID] } });

    await DeviceSession.create({
      sessionId: SESSION_A_ID,
      userId: USER_A_UID,
      phone: USER_A_PHONE,
      deviceId: "DEV-IOS-A",
      platform: "ios",
      isActive: true,
      lastActiveAt: new Date(),
      expiresAt: new Date(Date.now() + 30 * 86400 * 1000),
    });

    await DeviceSession.create({
      sessionId: SESSION_B_ID,
      userId: USER_B_UID,
      phone: USER_B_PHONE,
      deviceId: "DEV-AND-B",
      platform: "android",
      isActive: true,
      lastActiveAt: new Date(),
      expiresAt: new Date(Date.now() + 30 * 86400 * 1000),
    });

    await UserProfile.create({
      uid: USER_A_UID,
      displayName: "Customer Alpha",
      phone: USER_A_PHONE,
      fcmTokens: [],
      notificationPreferences: {
        push: true,
        sms: true,
        whatsapp: true,
        email: false,
      },
    });

    await UserProfile.create({
      uid: USER_B_UID,
      displayName: "Customer Beta",
      phone: USER_B_PHONE,
      fcmTokens: [],
      notificationPreferences: {
        push: false,
        sms: false,
        whatsapp: false,
        email: true,
      },
    });
  });

  describe("1. Notification Preferences Synchronization", () => {
    it("updates notification preferences via PUT /v1/user/notifications/preferences", async () => {
      const res = await request(app)
        .put("/v1/user/notifications/preferences")
        .set("Authorization", `Bearer ${userAToken}`)
        .send({
          push: false,
          whatsapp: true,
          sms: false,
          email: true,
        });

      expect(res.status).toBe(200);
      expect(res.body.data.push).toBe(false);
      expect(res.body.data.whatsapp).toBe(true);
      expect(res.body.data.sms).toBe(false);
      expect(res.body.data.email).toBe(true);

      const updated = await UserProfile.findOne({ uid: USER_A_UID }).lean();
      expect(updated?.notificationPreferences.push).toBe(false);
      expect(updated?.notificationPreferences.whatsapp).toBe(true);
      expect(updated?.notificationPreferences.email).toBe(true);
    });

    it("rejects non-boolean preference attributes with 400 Bad Request", async () => {
      const res = await request(app)
        .put("/v1/user/notifications/preferences")
        .set("Authorization", `Bearer ${userAToken}`)
        .send({
          push: "invalid-string",
        });

      expect(res.status).toBe(400);
      expect(res.body.error).toContain("Invalid notification preferences");
    });

    it("accepts notificationPreferences nested inside PUT /v1/user/profile", async () => {
      const res = await request(app)
        .put("/v1/user/profile")
        .set("Authorization", `Bearer ${userAToken}`)
        .send({
          displayName: "Alpha Updated",
          notificationPreferences: {
            push: true,
            whatsapp: false,
          },
        });

      expect(res.status).toBe(200);
      expect(res.body.data.displayName).toBe("Alpha Updated");
      expect(res.body.data.notificationPreferences.push).toBe(true);
      expect(res.body.data.notificationPreferences.whatsapp).toBe(false);
    });
  });

  describe("2. Device Push Token Management", () => {
    it("registers a device push token and prevents duplicate registrations with $addToSet", async () => {
      const tokenString = "fcm-token-alpha-device-xyz-123456789";

      // Register first time
      const res1 = await request(app)
        .post("/v1/user/device-token")
        .set("Authorization", `Bearer ${userAToken}`)
        .send({ token: tokenString, platform: "ios" });

      expect(res1.status).toBe(201);
      expect(res1.body.data.success).toBe(true);
      expect(res1.body.data.token).toBe(tokenString);

      // Register duplicate
      const res2 = await request(app)
        .post("/v1/user/device-token")
        .set("Authorization", `Bearer ${userAToken}`)
        .send({ token: tokenString, platform: "ios" });

      expect(res2.status).toBe(201);

      const profile = await UserProfile.findOne({ uid: USER_A_UID }).lean();
      expect(profile?.fcmTokens).toEqual([tokenString]);
    });

    it("deregisters a device push token via DELETE /v1/user/device-token", async () => {
      const token1 = "fcm-token-1-abc-12345";
      const token2 = "fcm-token-2-def-67890";

      await UserProfile.updateOne(
        { uid: USER_A_UID },
        { $set: { fcmTokens: [token1, token2] } },
      );

      const res = await request(app)
        .delete(`/v1/user/device-token?token=${encodeURIComponent(token1)}`)
        .set("Authorization", `Bearer ${userAToken}`);

      expect(res.status).toBe(200);
      expect(res.body.data.success).toBe(true);

      const profile = await UserProfile.findOne({ uid: USER_A_UID }).lean();
      expect(profile?.fcmTokens).toEqual([token2]);
    });

    it("disassociates a device token from previous user profile when registered on a new account", async () => {
      const sharedToken = "fcm-shared-device-token-1234567";

      // Seed token on User B
      await UserProfile.updateOne({ uid: USER_B_UID }, { $set: { fcmTokens: [sharedToken] } });

      // User A registers the same device token
      const res = await request(app)
        .post("/v1/user/device-token")
        .set("Authorization", `Bearer ${userAToken}`)
        .send({ token: sharedToken, platform: "android" });

      expect(res.status).toBe(201);

      // Verify token was removed from User B and added to User A
      const userB = await UserProfile.findOne({ uid: USER_B_UID }).lean();
      const userA = await UserProfile.findOne({ uid: USER_A_UID }).lean();

      expect(userB?.fcmTokens).not.toContain(sharedToken);
      expect(userA?.fcmTokens).toContain(sharedToken);
    });
  });

  describe("3. In-App Activity Notifications Feed", () => {
    beforeEach(async () => {
      // Seed notifications for User A
      await createInAppNotification({
        recipientUid: USER_A_UID,
        type: "BOOKING_CONFIRMED",
        title: "Booking Confirmed",
        body: "Your utensil washing service is confirmed for 10:00 AM.",
        data: { bookingId: "ZA-TEST-001" },
      });
      await new Promise((r) => setTimeout(r, 10));

      await createInAppNotification({
        recipientUid: USER_A_UID,
        type: "PARTNER_EN_ROUTE",
        title: "Specialist En Route",
        body: "Ramesh is on the way to your doorstep.",
        data: { bookingId: "ZA-TEST-001", partnerName: "Ramesh" },
      });
      await new Promise((r) => setTimeout(r, 10));

      await createInAppNotification({
        recipientUid: USER_A_UID,
        type: "REFUND_PROCESSED",
        title: "Refund Processed",
        body: "A refund of ₹350 has been returned to your original payment method.",
        data: { amount: 350 },
      });

      // Seed notification for User B (isolation check)
      await createInAppNotification({
        recipientUid: USER_B_UID,
        type: "SYSTEM_ANNOUNCEMENT",
        title: "Welcome to ZoAssist",
        body: "Get ₹100 off your first service with code FIRST100.",
      });
    });

    it("returns paginated notifications and accurate unreadCount for the authenticated user", async () => {
      const res = await request(app)
        .get("/v1/user/notifications?limit=10")
        .set("Authorization", `Bearer ${userAToken}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(3);
      expect(res.body.meta.unreadCount).toBe(3);
      expect(res.body.meta.total).toBe(3);

      // Verify reverse chronological ordering (most recent first)
      const titles = res.body.data.map((n: any) => n.title);
      expect(titles[0]).toBe("Refund Processed");
      expect(titles[1]).toBe("Specialist En Route");
      expect(titles[2]).toBe("Booking Confirmed");
    });

    it("marks an individual notification as read via PATCH /v1/user/notifications/:id/read", async () => {
      const listRes = await request(app)
        .get("/v1/user/notifications")
        .set("Authorization", `Bearer ${userAToken}`);

      const targetNotif = listRes.body.data[0];
      expect(targetNotif.read).toBe(false);

      const patchRes = await request(app)
        .patch(`/v1/user/notifications/${targetNotif.id}/read`)
        .set("Authorization", `Bearer ${userAToken}`);

      expect(patchRes.status).toBe(200);
      expect(patchRes.body.data.read).toBe(true);

      // Verify unread count decremented
      const checkRes = await request(app)
        .get("/v1/user/notifications")
        .set("Authorization", `Bearer ${userAToken}`);

      expect(checkRes.body.meta.unreadCount).toBe(2);
    });

    it("marks all notifications as read via POST /v1/user/notifications/read-all", async () => {
      const res = await request(app)
        .post("/v1/user/notifications/read-all")
        .set("Authorization", `Bearer ${userAToken}`);

      expect(res.status).toBe(200);
      expect(res.body.data.updatedCount).toBe(3);

      const checkRes = await request(app)
        .get("/v1/user/notifications")
        .set("Authorization", `Bearer ${userAToken}`);

      expect(checkRes.body.meta.unreadCount).toBe(0);
      expect(checkRes.body.data.every((n: any) => n.read === true)).toBe(true);
    });

    it("enforces cross-user isolation: user B cannot view or mark user A's notifications", async () => {
      const listResA = await request(app)
        .get("/v1/user/notifications")
        .set("Authorization", `Bearer ${userAToken}`);

      const userANotifId = listResA.body.data[0].id;

      // User B tries to read User A's notification
      const attackRes = await request(app)
        .patch(`/v1/user/notifications/${userANotifId}/read`)
        .set("Authorization", `Bearer ${userBToken}`);

      expect(attackRes.status).toBe(404);
      expect(attackRes.body.error).toBe("Notification not found.");

      // Verify User A's notification remains unread
      const verifyResA = await request(app)
        .get("/v1/user/notifications")
        .set("Authorization", `Bearer ${userAToken}`);

      const notifA = verifyResA.body.data.find((n: any) => n.id === userANotifId);
      expect(notifA.read).toBe(false);
    });

    it("rejects invalid pagination bounds with 400 Bad Request", async () => {
      const res1 = await request(app)
        .get("/v1/user/notifications?limit=-10")
        .set("Authorization", `Bearer ${userAToken}`);
      expect(res1.status).toBe(400);

      const res2 = await request(app)
        .get("/v1/user/notifications?limit=100")
        .set("Authorization", `Bearer ${userAToken}`);
      expect(res2.status).toBe(400);

      const res3 = await request(app)
        .get("/v1/user/notifications?skip=-1")
        .set("Authorization", `Bearer ${userAToken}`);
      expect(res3.status).toBe(400);
    });
  });
});
