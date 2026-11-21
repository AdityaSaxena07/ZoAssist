import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import request from "supertest";
import { createApp } from "../app.js";
import { connectMongo } from "../lib/mongodb.js";
import { signSessionToken } from "../lib/jwt-session.js";
import { hashPayload, resolveRequestScope } from "../middleware/idempotency.js";
import { DeviceSession } from "../models/DeviceSession.js";
import { UserProfile } from "../models/UserProfile.js";
import { IdempotencyRecord } from "../models/IdempotencyRecord.js";

describe("TSK-IDEMP-001: Backend Idempotency Engine & Offline Replay Safety (QTE-07)", () => {
  const app = createApp();

  const USER_A_UID = "usr-idem-alpha-001";
  const USER_B_UID = "usr-idem-beta-002";
  const SESSION_A_ID = "sess-idem-alpha-001";
  const SESSION_B_ID = "sess-idem-beta-002";

  let tokenA: string;
  let tokenB: string;

  beforeAll(async () => {
    await connectMongo();

    tokenA = signSessionToken({
      uid: USER_A_UID,
      phone: "+919876500001",
      role: "CUSTOMER",
      sessionId: SESSION_A_ID,
    });

    tokenB = signSessionToken({
      uid: USER_B_UID,
      phone: "+919876500002",
      role: "CUSTOMER",
      sessionId: SESSION_B_ID,
    });

    await DeviceSession.deleteMany({ userId: { $in: [USER_A_UID, USER_B_UID] } });
    await UserProfile.deleteMany({ uid: { $in: [USER_A_UID, USER_B_UID] } });

    await DeviceSession.create({
      sessionId: SESSION_A_ID,
      userId: USER_A_UID,
      phone: "+919876500001",
      deviceId: "DEV-IDEM-A",
      platform: "android",
      isActive: true,
      lastActiveAt: new Date(),
      expiresAt: new Date(Date.now() + 30 * 86400 * 1000),
    });

    await DeviceSession.create({
      sessionId: SESSION_B_ID,
      userId: USER_B_UID,
      phone: "+919876500002",
      deviceId: "DEV-IDEM-B",
      platform: "android",
      isActive: true,
      lastActiveAt: new Date(),
      expiresAt: new Date(Date.now() + 30 * 86400 * 1000),
    });

    await UserProfile.create({
      uid: USER_A_UID,
      displayName: "Original Alpha",
      phone: "+919876500001",
      notificationPreferences: { push: true, sms: true, whatsapp: true, email: false },
      savedAddresses: [],
    });

    await UserProfile.create({
      uid: USER_B_UID,
      displayName: "Original Beta",
      phone: "+919876500002",
      notificationPreferences: { push: false, sms: false, whatsapp: false, email: true },
      savedAddresses: [],
    });
  });

  beforeEach(async () => {
    await IdempotencyRecord.deleteMany({});
  });

  describe("1. Replay Safety & Response Caching", () => {
    it("returns prior cached response with x-idempotency-replayed header on identical replay", async () => {
      const idempotencyKey = "IDEMP-TEST-REPLAY-001";
      const payload = {
        label: "Home",
        flatOrHouse: "Flat 402",
        locality: "Indiranagar",
        city: "Bengaluru",
        state: "Karnataka",
        pinCode: "560038",
        latitude: 12.9716,
        longitude: 77.5946,
      };

      // 1. Initial request
      const res1 = await request(app)
        .post("/v1/user/addresses")
        .set("Authorization", `Bearer ${tokenA}`)
        .set("x-idempotency-key", idempotencyKey)
        .send(payload);

      expect(res1.status).toBe(201);
      expect(res1.header["x-idempotency-replayed"]).toBeUndefined();
      const initialAddress = res1.body.data;
      expect(initialAddress.locality).toBe("Indiranagar");

      // 2. Replayed request with same key & payload (simulating offline queue drain)
      const res2 = await request(app)
        .post("/v1/user/addresses")
        .set("Authorization", `Bearer ${tokenA}`)
        .set("x-idempotency-key", idempotencyKey)
        .send(payload);

      expect(res2.status).toBe(201);
      expect(res2.header["x-idempotency-replayed"]).toBe("true");
      expect(res2.body.data).toEqual(initialAddress);
      expect(res2.body.data.id).toBe(initialAddress.id);

      // Verify database did NOT insert a duplicate address
      const profile = await UserProfile.findOne({ uid: USER_A_UID }).lean();
      expect(profile?.savedAddresses).toHaveLength(1);
    });

    it("survives payload key re-ordering with deterministic canonical hashing", async () => {
      const idempotencyKey = "IDEMP-TEST-ORDER-002";

      // Request 1: order A
      const res1 = await request(app)
        .put("/v1/user/notifications/preferences")
        .set("Authorization", `Bearer ${tokenA}`)
        .set("idempotency-key", idempotencyKey)
        .send({ push: false, whatsapp: true, email: true });

      expect(res1.status).toBe(200);

      // Request 2: reversed key order
      const res2 = await request(app)
        .put("/v1/user/notifications/preferences")
        .set("Authorization", `Bearer ${tokenA}`)
        .set("idempotency-key", idempotencyKey)
        .send({ email: true, whatsapp: true, push: false });

      expect(res2.status).toBe(200);
      expect(res2.header["x-idempotency-replayed"]).toBe("true");
    });
  });

  describe("2. Payload Mismatch & Replay Attack Prevention", () => {
    it("rejects request with 422 IDEMPOTENCY_KEY_PAYLOAD_MISMATCH when key is reused with different payload", async () => {
      const idempotencyKey = "IDEMP-TEST-MISMATCH-003";

      // 1. Initial request with profile name 'Alpha Prime'
      const res1 = await request(app)
        .put("/v1/user/profile")
        .set("Authorization", `Bearer ${tokenA}`)
        .set("x-idempotency-key", idempotencyKey)
        .send({ displayName: "Alpha Prime" });

      expect(res1.status).toBe(200);

      // 2. Fraudulent or buggy reused key with DIFFERENT name 'Alpha Attacker'
      const res2 = await request(app)
        .put("/v1/user/profile")
        .set("Authorization", `Bearer ${tokenA}`)
        .set("x-idempotency-key", idempotencyKey)
        .send({ displayName: "Alpha Attacker" });

      expect(res2.status).toBe(422);
      expect(res2.body.error.code).toBe("IDEMPOTENCY_KEY_PAYLOAD_MISMATCH");

      // Verify database state preserved initial update and rejected second
      const profile = await UserProfile.findOne({ uid: USER_A_UID }).lean();
      expect(profile?.displayName).toBe("Alpha Prime");
    });
  });

  describe("3. Concurrency Locking & Race Condition Protection", () => {
    it("locks in-flight requests and rejects concurrent duplicates with 409 Conflict", async () => {
      const idempotencyKey = "IDEMP-TEST-CONCURRENT-004";
      const payload = { displayName: "Concurrent User" };
      const legitimateHash = hashPayload("PUT", "/v1/user/profile", payload);

      // Seed an in-flight PENDING record with legitimate matching hash
      await IdempotencyRecord.create({
        key: idempotencyKey,
        scope: USER_A_UID,
        requestPath: "/v1/user/profile",
        requestMethod: "PUT",
        requestHash: legitimateHash,
        status: "PENDING",
        lockedUntil: new Date(Date.now() + 30_000),
      });

      // Attempt concurrent request while first is still pending
      const res = await request(app)
        .put("/v1/user/profile")
        .set("Authorization", `Bearer ${tokenA}`)
        .set("x-idempotency-key", idempotencyKey)
        .send(payload);

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("IDEMPOTENCY_CONCURRENT_REQUEST");
    });

    it("atomically re-acquires lock when previous in-flight request lock expired", async () => {
      const idempotencyKey = "IDEMP-TEST-CONCURRENT-EXPIRED";
      const payload = { displayName: "Reacquired Lock User" };
      const legitimateHash = hashPayload("PUT", "/v1/user/profile", payload);

      // Seed an expired PENDING record (lockedUntil in the past)
      await IdempotencyRecord.create({
        key: idempotencyKey,
        scope: USER_A_UID,
        requestPath: "/v1/user/profile",
        requestMethod: "PUT",
        requestHash: legitimateHash,
        status: "PENDING",
        lockedUntil: new Date(Date.now() - 5_000), // expired 5s ago
      });

      // Request should reacquire lock and proceed to update profile
      const res = await request(app)
        .put("/v1/user/profile")
        .set("Authorization", `Bearer ${tokenA}`)
        .set("x-idempotency-key", idempotencyKey)
        .send(payload);

      expect(res.status).toBe(200);
      expect(res.body.data.displayName).toBe("Reacquired Lock User");

      // Verify the record transitioned to COMPLETED
      const record = await IdempotencyRecord.findOne({ scope: USER_A_UID, key: idempotencyKey });
      expect(record?.status).toBe("COMPLETED");
    });
  });

  describe("4. Multi-Tenant Key Isolation (QTE-07)", () => {
    it("allows different customers to use the exact same idempotency key without collision", async () => {
      const sharedKey = "IDEMP-SHARED-BETWEEN-USERS-999";

      // User A updates profile
      const resA = await request(app)
        .put("/v1/user/profile")
        .set("Authorization", `Bearer ${tokenA}`)
        .set("x-idempotency-key", sharedKey)
        .send({ displayName: "Alice Verified" });

      expect(resA.status).toBe(200);
      expect(resA.body.data.displayName).toBe("Alice Verified");

      // User B updates profile using THE EXACT SAME key
      const resB = await request(app)
        .put("/v1/user/profile")
        .set("Authorization", `Bearer ${tokenB}`)
        .set("x-idempotency-key", sharedKey)
        .send({ displayName: "Bob Verified" });

      // Must succeed independently and NOT return Alice's response
      expect(resB.status).toBe(200);
      expect(resB.body.data.displayName).toBe("Bob Verified");
      expect(resB.header["x-idempotency-replayed"]).toBeUndefined();
    });
  });

  describe("5. Security Exclusions & Invariant Verification", () => {
    it("bypasses idempotency caching for customer OTP verification endpoints to preserve atomic verification", async () => {
      const key = "IDEMP-OTP-TEST-005";

      // Call OTP verification with invalid OTP
      await request(app)
        .post("/v1/auth/otp/verify")
        .set("x-idempotency-key", key)
        .send({ phone: "+919876500001", otp: "000000" });

      // Idempotency engine should NOT record this request
      const record = await IdempotencyRecord.findOne({ key });
      expect(record).toBeNull();
    });

    it("bypasses idempotency caching for partner job start/end OTP verification", async () => {
      const key = "IDEMP-OTP-PARTNER-006";

      // Call partner job OTP check
      await request(app)
        .post("/v1/partner/jobs/BK-TEST-123/verify-start-otp")
        .set("x-idempotency-key", key)
        .send({ otp: "123456" });

      const record = await IdempotencyRecord.findOne({ key });
      expect(record).toBeNull();
    });

    it("deletes record on non-2xx responses (e.g. 401) so caller can retry safely once authenticated", async () => {
      const key = "IDEMP-TEST-401-RETRY";
      const payload = { displayName: "Retry After 401" };

      // 1. Initial attempt fails with 401 due to invalid token
      const res1 = await request(app)
        .put("/v1/user/profile")
        .set("Authorization", "Bearer invalid-token")
        .set("x-idempotency-key", key)
        .send(payload);

      expect(res1.status).toBe(401);

      // Verify the idempotency record was cleaned up / deleted
      const record = await IdempotencyRecord.findOne({ key });
      expect(record).toBeNull();

      // 2. Caller refreshes token and retries with the SAME idempotency key
      const res2 = await request(app)
        .put("/v1/user/profile")
        .set("Authorization", `Bearer ${tokenA}`)
        .set("x-idempotency-key", key)
        .send(payload);

      expect(res2.status).toBe(200);
      expect(res2.body.data.displayName).toBe("Retry After 401");
    });

    it("prevents scope hijacking via unverified forged JWT claims", () => {
      // Forged JWT with unsigned/invalid signature attempting to claim USER_A_UID
      const forgedToken = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1aWQiOiJ1c3ItaWRlbS1hbHBoYS0wMDEifQ.invalidsignature123";
      const mockReq = {
        headers: {
          authorization: `Bearer ${forgedToken}`,
          "x-device-id": "DEV-ATTACKER",
        },
      } as any;

      const scope = resolveRequestScope(mockReq);
      // Must NOT be Alice's UID ("usr-idem-alpha-001"); should fall back to device or anonymous
      expect(scope).toBe("device:DEV-ATTACKER");
    });

    it("verifies 24-hour TTL index is configured on IdempotencyRecord", async () => {
      const indexes = await IdempotencyRecord.collection.indexes();
      const ttlIndex = indexes.find((idx) => idx.name === "createdAt_1" && idx.expireAfterSeconds === 86400);
      expect(ttlIndex).toBeDefined();
    });
  });
});
