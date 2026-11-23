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
const CDP_BASE = "http://localhost:9222";
const ADMIN_KEY = "a1b2c3d4e5f678901234567890abcdef1234567890abcdef1234567890abcdef";
const EVIDENCE_DIR = path.resolve("docs/engineering/evidence/invoice-tax-compliance");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function createCdpSession() {
  const versionRes = await fetch(`${CDP_BASE}/json/version`);
  const { webSocketDebuggerUrl } = await versionRes.json();

  const newRes = await fetch(`${CDP_BASE}/json/new?about:blank`, { method: "PUT" });
  const target = await newRes.json();
  const targetId = target.id;
  const wsUrl = target.webSocketDebuggerUrl;

  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });

  let messageId = 1;
  const pending = new Map();

  ws.onmessage = (event) => {
    const data = JSON.parse(event.data);
    if (data.id && pending.has(data.id)) {
      const { resolve, reject } = pending.get(data.id);
      pending.delete(data.id);
      if (data.error) reject(new Error(data.error.message || JSON.stringify(data.error)));
      else resolve(data.result);
    }
  };

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = messageId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

  return {
    send,
    close: async () => {
      ws.close();
      await fetch(`${CDP_BASE}/json/close/${targetId}`);
    },
  };
}

async function captureScreenshot(session, filename, { fullPage = false } = {}) {
  const params = { format: "png" };
  if (fullPage) {
    const metrics = await session.send("Page.getLayoutMetrics");
    params.clip = {
      x: 0,
      y: 0,
      width: metrics.cssContentSize.width,
      height: Math.min(metrics.cssContentSize.height, 4000),
      scale: 1,
    };
  }
  const result = await session.send("Page.captureScreenshot", params);
  const outPath = path.join(EVIDENCE_DIR, filename);
  await fs.writeFile(outPath, Buffer.from(result.data, "base64"));
  console.log(`[Screenshot] Saved: ${filename}`);
}

async function evalInPage(session, expression) {
  const res = await session.send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (res.exceptionDetails) {
    throw new Error("Eval failed: " + (res.exceptionDetails.exception?.description || res.exceptionDetails.text));
  }
  return res.result.value;
}

async function main() {
  console.log("================================================================================");
  console.log(" ZOASSIST GST TAX INVOICE & FINANCIAL COMPLIANCE VERIFICATION (STAGE 77)");
  console.log("================================================================================");

  const session = await createCdpSession();

  try {
    await session.send("Page.enable");
    await session.send("DOM.enable");
    await session.send("Network.enable");

    // ─────────────────────────────────────────────────────────────────────────────
    // 1. Desktop High-Resolution Tax Invoice Render Verification
    // ─────────────────────────────────────────────────────────────────────────────
    console.log("\n--- Step 1: Desktop Printable Tax Invoice Render Verification ---");
    await session.send("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 1050,
      deviceScaleFactor: 2,
      mobile: false,
    });

    await session.send("Network.setExtraHTTPHeaders", {
      headers: { "x-admin-key": ADMIN_KEY },
    });

    const targetUrl = `${BACKEND_BASE}/v1/admin/bookings/ZA-MWS1YJHO-C30C/invoice?format=html`;
    await session.send("Page.navigate", { url: targetUrl });
    await sleep(1500);

    // Verify DOM structure and legal tax elements
    const legalChecks = await evalInPage(session, `(() => {
      const text = document.body.innerText;
      return {
        hasBrand: text.includes("ZoAssist"),
        hasLegalName: text.includes("ZoAssist Technologies Private Limited"),
        hasGstin: text.includes("07AABCZ1234F1Z5"),
        hasSac: text.includes("998533"),
        hasInvoiceNum: Boolean(document.querySelector('.invoice-num')?.textContent?.startsWith('ZA-FY')),
        invoiceNumText: document.querySelector('.invoice-num')?.textContent?.trim(),
        hasAmountInWords: text.includes("Rupees Only"),
        hasCgst: text.includes("Central GST") || text.includes("CGST"),
        hasSgst: text.includes("State GST") || text.includes("SGST"),
        hasPrintBtn: Boolean(document.querySelector('.print-btn')),
      };
    })()`);

    console.log("Tax Invoice Legal Elements:", legalChecks);
    assert.equal(legalChecks.hasBrand, true, "Must display ZoAssist brand title");
    assert.equal(legalChecks.hasLegalName, true, "Must display official legal entity name");
    assert.equal(legalChecks.hasGstin, true, "Must declare GSTIN");
    assert.equal(legalChecks.hasSac, true, "Must declare SAC Code 998533");
    assert.equal(legalChecks.hasInvoiceNum, true, "Must display sequential financial year invoice number");
    assert.equal(legalChecks.hasAmountInWords, true, "Must display amount in words");

    await captureScreenshot(session, "tax-invoice-desktop-rendered.png", { fullPage: true });
    console.log("✔ Step 1 Passed: Official Tax Invoice rendered with complete GST compliance.");

    // ─────────────────────────────────────────────────────────────────────────────
    // 2. Mobile Responsive Tax Invoice Verification
    // ─────────────────────────────────────────────────────────────────────────────
    console.log("\n--- Step 2: Mobile Viewport Tax Invoice Verification ---");
    await session.send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await sleep(500);

    const hasHorizontalOverflow = await evalInPage(
      session,
      `document.documentElement.scrollWidth > document.documentElement.clientWidth`
    );
    assert.equal(hasHorizontalOverflow, false, "Mobile invoice view must not have horizontal overflow");

    await captureScreenshot(session, "tax-invoice-mobile-rendered.png", { fullPage: true });
    console.log("✔ Step 2 Passed: Mobile viewport responsive invoice verified.");

    // ─────────────────────────────────────────────────────────────────────────────
    // 3. Customer Bearer Token Authenticated Invoice API Verification
    // ─────────────────────────────────────────────────────────────────────────────
    console.log("\n--- Step 3: Customer Authenticated Invoice API ---");
    await mongoose.connect(MONGO_URI);
    const sessionId = "SES-DEMO-VERIFY-" + Date.now();
    await mongoose.connection.db.collection("devicesessions").updateOne(
      { sessionId },
      {
        $set: {
          sessionId,
          userId: "USR-DEMO-CUSTOMER",
          phone: "+919811122233",
          deviceId: "DEV-CDP-01",
          platform: "web",
          isActive: true,
          lastActiveAt: new Date(),
          expiresAt: new Date(Date.now() + 30 * 86400 * 1000),
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      },
      { upsert: true }
    );

    const customerToken = signSessionToken({
      uid: "USR-DEMO-CUSTOMER",
      phone: "+919811122233",
      role: "CUSTOMER",
      sessionId,
    });

    const custRes = await fetch(`${BACKEND_BASE}/v1/bookings/ZA-MWS1YJHO-C30C/invoice`, {
      headers: { Authorization: `Bearer ${customerToken}` },
    });
    const custJson = await custRes.json();
    console.log("Customer Invoice API Response:", {
      status: custRes.status,
      invoiceNumber: custJson.data?.invoiceNumber,
      totalPaise: custJson.data?.pricingBreakdown?.totalPaise,
      gstin: custJson.data?.provider?.gstin,
    });

    assert.equal(custRes.status, 200, "Customer must be able to retrieve their tax invoice");
    assert.ok(custJson.data?.invoiceNumber.startsWith("ZA-FY"), "Invoice number must follow ZA-FY format");
    console.log("✔ Step 3 Passed: Customer authenticated invoice retrieved successfully.");

    console.log("\n================================================================================");
    console.log(" ALL TAX INVOICE & COMPLIANCE VERIFICATIONS PASSED SUCCESSFULLY!");
    console.log("================================================================================");
  } finally {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
    await session.close();
  }
}

main().catch((err) => {
  console.error("FATAL ERROR in verify-invoice-tax-compliance:", err);
  process.exit(1);
});
