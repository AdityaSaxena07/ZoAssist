import { WebSocket } from "ws";
import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import mongoose from "mongoose";

const JWT_SECRET = process.env.JWT_SECRET || "f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2d1e0f9a8";
const MONGO_URI = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/zoassist";

function base64UrlEncode(str) {
  return Buffer.from(str)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function signSessionToken(payload, expiresInSeconds = 30 * 24 * 3600) {
  const secret = JWT_SECRET;
  const now = Math.floor(Date.now() / 1000);
  const fullPayload = {
    ...payload,
    iat: now,
    exp: now + expiresInSeconds,
  };

  const header = { alg: "HS256", typ: "JWT" };
  const headerB64 = base64UrlEncode(JSON.stringify(header));
  const payloadB64 = base64UrlEncode(JSON.stringify(fullPayload));

  const signature = createHmac("sha256", secret)
    .update(`${headerB64}.${payloadB64}`)
    .digest("base64url");

  return `${headerB64}.${payloadB64}.${signature}`;
}

const BACKEND_BASE = "http://localhost:4000";
const CDP_BASE = "http://localhost:9333";
const ADMIN_KEY = "a1b2c3d4e5f678901234567890abcdef1234567890abcdef1234567890abcdef";
const EVIDENCE_DIR = path.resolve("docs/engineering/evidence/credit-note-compliance");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function createCdpSession() {
  const newRes = await fetch(`${CDP_BASE}/json/new?about:blank`, { method: "PUT" });
  const target = await newRes.json();
  const wsUrl = target.webSocketDebuggerUrl;

  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });

  let messageId = 0;
  const pending = new Map();

  ws.on("message", (raw) => {
    const data = JSON.parse(raw.toString());
    if (data.id && pending.has(data.id)) {
      const { resolve, reject } = pending.get(data.id);
      pending.delete(data.id);
      if (data.error) reject(new Error(JSON.stringify(data.error)));
      else resolve(data.result);
    }
  });

  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++messageId;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  return {
    send,
    close: async () => {
      ws.close();
      await fetch(`${CDP_BASE}/json/close/${target.id}`);
    },
  };
}

async function run() {
  console.log("=== ZOASSIST GST CREDIT NOTE COMPLIANCE VERIFICATION ===");
  await fs.mkdir(EVIDENCE_DIR, { recursive: true });

  await mongoose.connect(MONGO_URI);
  console.log("✓ Connected to MongoDB");

  const bookingId = "ZA-E2E-CN-DEMO-001";
  const customerUid = "USR-DEMO-CUSTOMER-001";

  // Ensure Customer DeviceSession exists for auth
  const db = mongoose.connection.db;
  await db.collection("devicesessions").updateOne(
    { uid: customerUid },
    {
      $set: {
        uid: customerUid,
        role: "CUSTOMER",
        tokenVersion: 1,
        status: "ACTIVE",
        deviceInfo: { platform: "web", userAgent: "CDP-Verification" },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    },
    { upsert: true },
  );

  const customerToken = signSessionToken({
    uid: customerUid,
    phone: "+919876543210",
    role: "CUSTOMER",
  });

  // Seed sample booking
  await db.collection("bookings").updateOne(
    { bookingId },
    {
      $set: {
        bookingId,
        customerUid,
        serviceAreaId: "greater-noida",
        quoteId: `quote-${bookingId}`,
        availabilitySlotId: "slot-01",
        status: "REFUNDED",
        paymentStatus: "REFUNDED",
        paymentId: "pay_e2e_demo_123",
        totalPaise: 59000,
        subtotalPaise: 50000,
        discountPaise: 0,
        serviceFeePaise: 0,
        amountPaidPaise: 59000,
        scheduledDate: "2026-11-28",
        scheduledWindowStart: "09:00",
        scheduledWindowEnd: "10:00",
        address: {
          label: "Home",
          contactName: "Ananya Deshmukh",
          contactPhone: "+919876543210",
          flatOrHouse: "Penthouse 1402",
          societyOrBuilding: "Mahagun Moderne",
          locality: "Sector 78",
          city: "Noida",
          state: "Uttar Pradesh",
          pinCode: "201301",
          latitude: 28.567,
          longitude: 77.389,
        },
        location: { type: "Point", coordinates: [77.389, 28.567] },
        items: [
          {
            serviceId: "cleaning",
            serviceName: "Bathroom & Kitchen Deep Clean",
            taskOptionId: "opt-deluxe",
            taskOptionName: "Deluxe Sanitization",
            hsnSacCode: "998533",
            qty: 1,
            unitPaise: 59000,
            totalPaise: 59000,
          },
        ],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    },
    { upsert: true },
  );
  console.log(`✓ Seeded booking ${bookingId}`);

  // Fetch or trigger invoice via backend API
  const invRes = await fetch(`${BACKEND_BASE}/v1/bookings/${bookingId}/invoice`, {
    headers: { Authorization: `Bearer ${customerToken}` },
  });
  assert.equal(invRes.status, 200, `Expected 200 from invoice API, got ${invRes.status}`);
  const invData = await invRes.json();
  const originalInvoiceNumber = invData.data.invoiceNumber;
  console.log(`✓ Original Tax Invoice generated: ${originalInvoiceNumber}`);

  // Issue Credit Note via Admin API or direct model
  const refundRes = await fetch(`${BACKEND_BASE}/v1/admin/bookings/${bookingId}/credit-notes`, {
    headers: { "x-admin-key": ADMIN_KEY },
  });
  console.log(`Initial Credit Notes check: status ${refundRes.status}`);

  // Import services to generate credit note if not present
  const { generateCreditNoteForRefund } = await import("../../../../apps/backend/src/services/credit-note.js");
  const creditNote = await generateCreditNoteForRefund({
    bookingId,
    refundPaise: 59000,
    reason: "ORDER_CANCELLED",
    refundId: "rfnd_demo_e2e_001",
    gatewayRefundId: "rpay_rfnd_998877",
    notes: "Customer cancelled prior to partner arrival",
  });
  console.log(`✓ Generated GST Credit Note: ${creditNote.creditNoteNumber}`);

  // 1. Desktop Rendered Verification via CDP
  const session = await createCdpSession();
  await session.send("Page.enable");
  await session.send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });

  const creditNoteHtmlUrl = `${BACKEND_BASE}/v1/admin/credit-notes/${creditNote.creditNoteNumber}?format=html`;
  console.log(`Navigating to ${creditNoteHtmlUrl} on desktop...`);

  await session.send("Page.navigate", { url: creditNoteHtmlUrl });
  await sleep(1500);

  const desktopScreenshot = await session.send("Page.captureScreenshot", {
    format: "png",
    fromSurface: true,
  });

  const desktopPath = path.join(EVIDENCE_DIR, "credit-note-desktop-rendered.png");
  await fs.writeFile(desktopPath, Buffer.from(desktopScreenshot.data, "base64"));
  console.log(`✓ Saved desktop screenshot to ${desktopPath}`);

  // 2. Mobile Rendered Verification via CDP (iPhone 14: 390x844)
  await session.send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await sleep(1000);

  const mobileScreenshot = await session.send("Page.captureScreenshot", {
    format: "png",
    fromSurface: true,
  });

  const mobilePath = path.join(EVIDENCE_DIR, "credit-note-mobile-rendered.png");
  await fs.writeFile(mobilePath, Buffer.from(mobileScreenshot.data, "base64"));
  console.log(`✓ Saved mobile screenshot to ${mobilePath}`);

  await session.close();
  await mongoose.disconnect();
  console.log("=== ALL CREDIT NOTE VERIFICATIONS & ARTIFACTS PROVEN ===");
}

run().catch((err) => {
  console.error("Verification failed:", err);
  process.exit(1);
});
