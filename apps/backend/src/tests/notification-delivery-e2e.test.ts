import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { UserProfile } from "../models/UserProfile.js";
import { Notification } from "../models/Notification.js";
import { DeviceSession } from "../models/DeviceSession.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { dispatchLifecycleNotification } from "../lib/notification-service.js";
import { sendPushNotification } from "../lib/push-delivery.js";

const TEST_DB_URI = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test";

describe("TSK-NOTIF-DELIVERY-001: End-to-End Notification Delivery & Token Lifecycle", () => {
  const USER_A_UID = `USR-DELIVERY-A-${Date.now()}`;
  const USER_B_UID = `USR-DELIVERY-B-${Date.now()}`;
  const USER_A_PHONE = "+919876540001";
  const USER_B_PHONE = "+919876540002";
  const SESSION_A_ID = `SES-DELIVERY-A-${Date.now()}`;
  const SESSION_B_ID = `SES-DELIVERY-B-${Date.now()}`;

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
    delete (globalThis as any).__mockFirebaseMessaging;
    await UserProfile.deleteMany({ uid: { $in: [USER_A_UID, USER_B_UID] } });
    await Notification.deleteMany({ recipientUid: { $in: [USER_A_UID, USER_B_UID] } });
    await DeviceSession.deleteMany({ userId: { $in: [USER_A_UID, USER_B_UID] } });
  });

  beforeEach(async () => {
    delete (globalThis as any).__mockFirebaseMessaging;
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
      displayName: "Delivery User A",
      phone: USER_A_PHONE,
      fcmTokens: ["fcm_token_device_a1", "fcm_token_device_a2"],
      notificationPreferences: {
        bookingUpdates: true,
        promotions: true,
        reminders: true,
        push: true,
        sms: true,
        whatsapp: true,
        email: false,
      },
    });

    await UserProfile.create({
      uid: USER_B_UID,
      displayName: "Delivery User B",
      phone: USER_B_PHONE,
      fcmTokens: ["fcm_token_device_b1"],
      notificationPreferences: {
        bookingUpdates: true,
        promotions: true,
        reminders: true,
        push: true,
        sms: true,
        whatsapp: true,
        email: false,
      },
    });
  });

  describe("Phase 1: Deterministic Idempotency & Lifecycle Event Producers", () => {
    it("creates an idempotent notification for booking confirmation and prevents duplicates on replay", async () => {
      const bookingId = `ZA-TEST-${Date.now().toString(36).toUpperCase()}`;

      // First dispatch
      const notif1 = await dispatchLifecycleNotification({
        type: "BOOKING_CONFIRMED",
        recipientUid: USER_A_UID,
        bookingId,
        serviceName: "Bathroom Cleaning",
      });

      expect(notif1).toBeDefined();
      expect(notif1?.id).toBe(`NOTIF-BOOKING_CONFIRMED-${bookingId}`);
      expect(notif1?.title).toBe("Booking Confirmed");
      expect(notif1?.body).toContain(bookingId);

      // Replay identical dispatch
      const notif2 = await dispatchLifecycleNotification({
        type: "BOOKING_CONFIRMED",
        recipientUid: USER_A_UID,
        bookingId,
        serviceName: "Bathroom Cleaning",
      });

      expect(notif2?.id).toBe(notif1?.id);

      // Confirm only 1 document exists in DB
      const count = await Notification.countDocuments({
        recipientUid: USER_A_UID,
        id: `NOTIF-BOOKING_CONFIRMED-${bookingId}`,
      });
      expect(count).toBe(1);
    });

    it("creates notifications for all key lifecycle transition events", async () => {
      const bookingId = `ZA-FLOW-${Date.now().toString(36).toUpperCase()}`;

      const events: Array<{ type: any; extra: Record<string, any> }> = [
        { type: "PARTNER_ASSIGNED", extra: { partnerName: "Ramesh Sharma" } },
        { type: "PARTNER_EN_ROUTE", extra: { partnerName: "Ramesh Sharma" } },
        { type: "PARTNER_ARRIVED", extra: { startOtp: "4589" } },
        { type: "JOB_STARTED", extra: {} },
        { type: "JOB_COMPLETED", extra: {} },
        { type: "BOOKING_CANCELLED", extra: {} },
        { type: "REFUND_PROCESSED", extra: { amount: 89900 } },
      ];

      for (const ev of events) {
        const notif = await dispatchLifecycleNotification({
          type: ev.type,
          recipientUid: USER_A_UID,
          bookingId,
          ...ev.extra,
        });
        expect(notif).toBeDefined();
        expect(notif?.type).toBe(ev.type);
        expect(notif?.id).toBe(`NOTIF-${ev.type}-${bookingId}`);
      }

      const allNotifs = await Notification.find({ recipientUid: USER_A_UID }).lean();
      expect(allNotifs.length).toBe(events.length);
    });
  });

  describe("Phase 2: Preference Gates & Channel Suppression", () => {
    it("suppresses push delivery when push toggle is disabled, while still persisting in-app notification", async () => {
      await UserProfile.updateOne(
        { uid: USER_A_UID },
        { $set: { "notificationPreferences.push": false } },
      );

      const bookingId = `ZA-PREF-PUSH-${Date.now().toString(36).toUpperCase()}`;

      // In-app notification creation
      const notif = await dispatchLifecycleNotification({
        type: "BOOKING_CONFIRMED",
        recipientUid: USER_A_UID,
        bookingId,
        serviceName: "Kitchen Cleaning",
      });
      expect(notif).toBeDefined();

      // Push delivery direct check
      const pushResult = await sendPushNotification(USER_A_UID, {
        title: "Booking Confirmed",
        body: "Your booking is confirmed",
        type: "BOOKING_CONFIRMED",
      });

      expect(pushResult.status).toBe("SUPPRESSED_PREFERENCE");
      expect(pushResult.reason).toBe("PUSH_CHANNEL_DISABLED");
      expect(pushResult.deliveredCount).toBe(0);

      // Verify in-app document is intact
      const savedNotif: any = await Notification.findOne({ id: notif!.id }).lean();
      expect(savedNotif).toBeDefined();
      expect(savedNotif?.recipientUid).toBe(USER_A_UID);
    });

    it("suppresses push delivery when bookingUpdates toggle is disabled, while still persisting in-app notification", async () => {
      await UserProfile.updateOne(
        { uid: USER_A_UID },
        { $set: { "notificationPreferences.bookingUpdates": false } },
      );

      const pushResult = await sendPushNotification(USER_A_UID, {
        title: "Partner En Route",
        body: "Partner is on the way",
        type: "PARTNER_EN_ROUTE",
      });

      expect(pushResult.status).toBe("SUPPRESSED_PREFERENCE");
      expect(pushResult.reason).toBe("BOOKING_UPDATES_DISABLED");
      expect(pushResult.deliveredCount).toBe(0);
    });

    it("SAFETY_ALERT bypasses push=false and delivers regardless of user preferences", async () => {
      // Disable both push and bookingUpdates
      await UserProfile.updateOne(
        { uid: USER_A_UID },
        {
          $set: {
            "notificationPreferences.push": false,
            "notificationPreferences.bookingUpdates": false,
            "notificationPreferences.promotions": false,
          },
        },
      );

      const pushResult = await sendPushNotification(USER_A_UID, {
        title: "Emergency Alert",
        body: "Safety incident reported",
        type: "SAFETY_ALERT",
      });

      expect(pushResult.status).not.toBe("SUPPRESSED_PREFERENCE");
      expect(pushResult.deliveredCount).toBe(2); // 2 tokens for USER_A
    });
  });

  describe("Phase 3: Push Provider Adapter & Invalid Token Purging", () => {
    it("automatically purges invalid/unregistered tokens from UserProfile.fcmTokens", async () => {
      const badToken = "fcm_token_device_a1";
      const goodToken = "fcm_token_device_a2";

      // Mock Firebase Messaging with one bad token and one good token
      (globalThis as any).__mockFirebaseMessaging = () => ({
        sendEachForMulticast: async (payload: { tokens: string[] }) => {
          return {
            successCount: 1,
            failureCount: 1,
            responses: payload.tokens.map((token) => {
              if (token === badToken) {
                return {
                  success: false,
                  error: { code: "messaging/registration-token-not-registered", message: "Token expired" },
                };
              }
              return { success: true, messageId: "msg_12345" };
            }),
          };
        },
      });

      const pushResult = await sendPushNotification(USER_A_UID, {
        title: "Arrival Notice",
        body: "Partner has arrived at doorstep",
        type: "PARTNER_ARRIVED",
      });

      expect(pushResult.deliveredCount).toBe(1);
      expect(pushResult.invalidTokensRemoved).toBe(1);

      // Verify bad token was removed from UserProfile
      const updatedProfile = await UserProfile.findOne({ uid: USER_A_UID }).lean();
      expect(updatedProfile?.fcmTokens).not.toContain(badToken);
      expect(updatedProfile?.fcmTokens).toContain(goodToken);
    });

    it("handles non-blocking push errors gracefully without throwing", async () => {
      (globalThis as any).__mockFirebaseMessaging = () => ({
        sendEachForMulticast: async () => {
          throw new Error("Simulated transient network timeout");
        },
      });

      const result = await sendPushNotification(USER_A_UID, {
        title: "Test Error",
        body: "Test Body",
        type: "SYSTEM",
      });

      expect(result.success).toBe(false);
      expect(result.status).toBe("FAILED");
      expect(result.deliveredCount).toBe(0);
    });
  });

  describe("Phase 4: Device Token Re-association & Multi-User Isolation", () => {
    it("disassociates device token from previous user account when registered by a new user", async () => {
      const sharedPhysicalToken = "fcm_token_device_a1";

      // Verify User A has it initially
      let profileA = await UserProfile.findOne({ uid: USER_A_UID }).lean();
      expect(profileA?.fcmTokens).toContain(sharedPhysicalToken);

      // User B registers the same physical device token
      const res = await request(app)
        .post("/v1/user/device-token")
        .set("Authorization", `Bearer ${userBToken}`)
        .send({ token: sharedPhysicalToken, platform: "android" });

      expect(res.status).toBe(201);
      expect(res.body.data.success).toBe(true);

      // Check User A no longer has this token
      profileA = await UserProfile.findOne({ uid: USER_A_UID }).lean();
      expect(profileA?.fcmTokens).not.toContain(sharedPhysicalToken);

      // Check User B now has this token
      const profileB = await UserProfile.findOne({ uid: USER_B_UID }).lean();
      expect(profileB?.fcmTokens).toContain(sharedPhysicalToken);
    });

    it("enforces strict tenant isolation on in-app notifications feed", async () => {
      // Create notification for User A
      await Notification.create({
        id: `NOTIF-A-${Date.now()}`,
        recipientUid: USER_A_UID,
        type: "BOOKING_CONFIRMED",
        title: "User A Booking",
        body: "User A only",
        read: false,
      });

      // User B queries notifications
      const resB = await request(app)
        .get("/v1/user/notifications")
        .set("Authorization", `Bearer ${userBToken}`);

      expect(resB.status).toBe(200);
      expect(resB.body.data).toHaveLength(0);
      expect(resB.body.meta.total).toBe(0);

      // User A queries notifications
      const resA = await request(app)
        .get("/v1/user/notifications")
        .set("Authorization", `Bearer ${userAToken}`);

      expect(resA.status).toBe(200);
      expect(resA.body.data).toHaveLength(1);
      expect(resA.body.data[0].recipientUid).toBe(USER_A_UID);
      expect(resA.body.meta.unreadCount).toBe(1);
    });

    it("prevents User B from marking User A's notification as read", async () => {
      const notifA = await Notification.create({
        id: `NOTIF-ISOLATION-${Date.now()}`,
        recipientUid: USER_A_UID,
        type: "JOB_STARTED",
        title: "Private notification",
        body: "Private body",
        read: false,
      });

      const res = await request(app)
        .patch(`/v1/user/notifications/${notifA.id}/read`)
        .set("Authorization", `Bearer ${userBToken}`);

      expect(res.status).toBe(404);

      // Ensure it remained unread
      const refreshed = await Notification.findOne({ id: notifA.id }).lean();
      expect(refreshed?.read).toBe(false);
    });
  });
});
