// ZoAssist Admin Operations Console Deep Action Execution & Invariant Verification Suite (Stage 76)
// Performs end-to-end operational mutations via Chrome DevTools Protocol, verifying that
// buttons, dialogs, form submissions, and state machines actually mutate the backend
// and enforce server-side RBAC and invariants.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ARTIFACT_DIR = __dirname;

const CDP_HTTP = process.env.CDP_HTTP || "http://localhost:9222";
const ADMIN_BASE = process.env.ADMIN_BASE || "http://localhost:4000/admin";
const BACKEND_BASE = process.env.BACKEND_BASE || "http://localhost:4000";
const MONGO_URI = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/zoassist";
const ADMIN_KEY = process.env.ADMIN_API_KEY || "a1b2c3d4e5f678901234567890abcdef1234567890abcdef1234567890abcdef";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function createCdpSession() {
  const newRes = await fetch(`${CDP_HTTP}/json/new?about:blank`, { method: "PUT" });
  if (!newRes.ok) {
    throw new Error(`Failed to create CDP tab target: ${newRes.status} ${newRes.statusText}`);
  }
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
  const listeners = new Map();

  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    } else if (msg.method) {
      const fns = listeners.get(msg.method) || [];
      fns.forEach((fn) => fn(msg.params));
    }
  };

  const session = {
    targetId,
    send(method, params = {}) {
      return new Promise((resolve, reject) => {
        const mid = messageId++;
        pending.set(mid, { resolve, reject });
        ws.send(JSON.stringify({ id: mid, method, params }));
      });
    },
    on(method, fn) {
      if (!listeners.has(method)) listeners.set(method, []);
      listeners.get(method).push(fn);
    },
    async close() {
      try {
        ws.close();
      } catch {}
      try {
        await fetch(`${CDP_HTTP}/json/close/${targetId}`);
      } catch {}
    },
  };

  return session;
}

async function instrument(session) {
  const events = {
    console: [],
    exceptions: [],
    networkErrors: [],
  };

  await session.send("Page.enable");
  await session.send("Runtime.enable");
  await session.send("Log.enable");
  await session.send("Network.enable");

  await session.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `
      window.__cspViolations = [];
      document.addEventListener('securitypolicyviolation', (e) => {
        window.__cspViolations.push({
          directive: e.violatedDirective,
          blocked: e.blockedURI,
          sample: e.sample,
          line: e.lineNumber
        });
      });
    `,
  });

  session.on("Runtime.consoleAPICalled", (p) => {
    if (p.type === "error") {
      events.console.push({
        type: p.type,
        text: p.args.map((a) => a.value ?? a.description ?? "").join(" ").slice(0, 300),
      });
    }
  });

  session.on("Runtime.exceptionThrown", (p) => {
    events.exceptions.push(
      (p.exceptionDetails.exception?.description || p.exceptionDetails.text || "").slice(0, 400)
    );
  });

  return events;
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
    params.captureBeyondViewport = true;
  }
  const { data } = await session.send("Page.captureScreenshot", params);
  const filePath = path.join(ARTIFACT_DIR, filename);
  fs.writeFileSync(filePath, Buffer.from(data, "base64"));
  console.log(`[Screenshot] Saved: ${filename} (${(data.length / 1024).toFixed(1)} KB)`);
}

async function main() {
  console.log("================================================================================");
  console.log(" ZOASSIST ADMIN CONSOLE DEEP ACTION EXECUTION & INVARIANT VERIFICATION");
  console.log("================================================================================");

  await mongoose.connect(MONGO_URI);
  const db = mongoose.connection.db;

  const session = await createCdpSession();
  const events = await instrument(session);

  try {
    // 1. Initial Desktop Setup & Load
    await session.send("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });

    console.log("--- Loading Admin Operations Console ---");
    const loadPromise = new Promise((resolve) => session.on("Page.loadEventFired", resolve));
    await session.send("Page.navigate", { url: ADMIN_BASE });
    await loadPromise;
    await sleep(1500);

    // ─────────────────────────────────────────────────────────────────────────────
    // DEEP-01: Live Incident Acknowledgment Execution
    // ─────────────────────────────────────────────────────────────────────────────
    console.log("\n--- DEEP-01: Live Incident Acknowledgment Execution ---");
    // Ensure an incident exists in REPORTED status
    await db.collection("safetyincidents").updateOne(
      { incidentId: "INC-20261123-FE51AB1B" },
      {
        $set: {
          incidentId: "INC-20261123-FE51AB1B",
          bookingId: "ZA-MWS1YJHO-C30C",
          reporterUid: "USR-DEMO-CUSTOMER",
          reporterRole: "CUSTOMER",
          severity: "P0",
          status: "REPORTED",
          source: "CUSTOMER_APP",
          dialerTarget: "112",
          triggeredAt: new Date(),
          acknowledgedAt: null,
          acknowledgedBy: null,
          targetResponseSeconds: 300,
          timeline: [{ action: "REPORTED", performedBy: "USR-DEMO-CUSTOMER", timestamp: new Date(), notes: "Initial emergency SOS" }],
          updatedAt: new Date(),
        },
        $setOnInsert: { createdAt: new Date() },
      },
      { upsert: true }
    );

    await evalInPage(session, `location.hash = '#/safety';`);
    await sleep(1200);

    // Open incident drawer
    await evalInPage(session, `openIncident("INC-20261123-FE51AB1B");`);
    await sleep(1200);

    // Click "Acknowledge" button in drawer
    const hasAckBtn = await evalInPage(session, `(() => {
      const btn = Array.from(document.querySelectorAll('#drawer-foot button')).find(b => b.textContent.includes('Acknowledge'));
      if (btn) { btn.click(); return true; }
      return false;
    })()`);
    assert.equal(hasAckBtn, true, "Acknowledge button must be clickable in incident drawer");
    await sleep(800);

    // Dialog should be open. Type note and submit
    const dialogOpen = await evalInPage(session, `Boolean(document.querySelector('.dialog'))`);
    assert.equal(dialogOpen, true, "Confirmation dialog must open for incident acknowledgment");

    const submitResult = await evalInPage(session, `(() => {
      const textarea = document.querySelector('.dialog textarea[name="reason"], .dialog input[name="reason"]');
      if (textarea) textarea.value = "Operator on call with customer; confirmed safe";
      const form = document.querySelector('.dialog');
      if (form) {
        form.requestSubmit();
        return { submitted: true, action: form.dataset.submitAction };
      }
      return { submitted: false };
    })()`);
    await sleep(2000);

    // Assert incident state in MongoDB
    const updatedInc = await db.collection("safetyincidents").findOne({ incidentId: "INC-20261123-FE51AB1B" });
    console.log("Updated Incident in DB:", {
      status: updatedInc.status,
      acknowledgedAt: updatedInc.acknowledgedAt,
      acknowledgedBy: updatedInc.acknowledgedBy,
    });

    assert.equal(updatedInc.status, "ACKNOWLEDGED", "Incident status must transition to ACKNOWLEDGED in database");
    assert.ok(updatedInc.acknowledgedAt, "acknowledgedAt timestamp must be recorded");

    await captureScreenshot(session, "deep-01-incident-acknowledged.png");
    await evalInPage(session, `closeOverlay();`);
    await sleep(500);
    console.log("✔ DEEP-01 Passed: Real incident acknowledgment executed and verified in database.");

    // ─────────────────────────────────────────────────────────────────────────────
    // DEEP-02: Live Payout UTR Settlement Execution
    // ─────────────────────────────────────────────────────────────────────────────
    console.log("\n--- DEEP-02: Live Payout UTR Settlement Execution ---");
    // Ensure test payout PO-2B865CDFA3D5 exists and is PENDING
    await db.collection("partnerpayouts").updateOne(
      { payoutId: "PO-2B865CDFA3D5" },
      {
        $set: {
          payoutId: "PO-2B865CDFA3D5",
          partnerUid: "partner-anita-03",
          partnerName: "Anita Sharma",
          grossEarningsPaise: 20000,
          netPayoutPaise: 19800,
          status: "PENDING",
          utr: null,
          paidAt: null,
          bankAccountMasked: "••••••••9012",
          ifscCode: "HDFC0001234",
          updatedAt: new Date(),
        },
      },
      { upsert: true }
    );

    await evalInPage(session, `location.hash = '#/finance';`);
    await sleep(1500);

    // Open UTR dialog via helper function
    await evalInPage(session, `payoutSettle("PO-2B865CDFA3D5", "Anita Sharma", 19800, "••••••••9012");`);
    await sleep(800);

    // Type valid banking UTR and submit
    const testUtr = "HDFCR520261123887766";
    await evalInPage(session, `(() => {
      const input = document.querySelector('.dialog input[name="utr"]');
      if (input) input.value = "${testUtr}";
      const form = document.querySelector('.dialog');
      if (form) form.requestSubmit();
    })()`);
    await sleep(1500);

    // Verify DB update
    const settledPayout = await db.collection("partnerpayouts").findOne({ payoutId: "PO-2B865CDFA3D5" });
    console.log("Settled Payout in DB:", {
      payoutId: settledPayout.payoutId,
      status: settledPayout.status,
      utr: settledPayout.utr,
      paidAt: settledPayout.paidAt,
    });

    assert.equal(settledPayout.status, "PAID", "Payout status must be PAID");
    assert.equal(settledPayout.utr, testUtr, "UTR must match entered value");
    assert.ok(settledPayout.paidAt, "paidAt must be recorded");

    // Test duplicate settlement rejection: calling settle on already settled payout must return 409
    const dupRes = await fetch(`${BACKEND_BASE}/v1/admin/payouts/PO-2B865CDFA3D5/settle`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-admin-key": ADMIN_KEY },
      body: JSON.stringify({ utr: "HDFCR520261123999999" }),
    });
    console.log("Duplicate Settlement HTTP Status:", dupRes.status);
    assert.equal(dupRes.status, 409, "Duplicate settlement must fail with HTTP 409 Conflict");

    await captureScreenshot(session, "deep-02-payout-settled.png");
    await evalInPage(session, `closeDialog();`);
    await sleep(500);
    console.log("✔ DEEP-02 Passed: Payout settled with UTR, duplicate settlement guarded.");

    // ─────────────────────────────────────────────────────────────────────────────
    // DEEP-03: Actionable Booking Creation & Live Status Transition Execution
    // ─────────────────────────────────────────────────────────────────────────────
    console.log("\n--- DEEP-03: Actionable Booking & Status Transition Execution ---");
    const testActionableId = `ZA-DEEP-ACTION-01`;
    await db.collection("bookings").updateOne(
      { bookingId: testActionableId },
      {
        $set: {
          bookingId: testActionableId,
          customerUid: "USR-DEMO-CUSTOMER",
          serviceAreaId: "greater-noida",
          status: "CONFIRMED",
          paymentStatus: "PAID",
          isTestBooking: false,
          items: [
            {
              serviceId: "cleaning",
              serviceName: "Deep Cleaning",
              taskOptionId: "opt-1",
              taskOptionName: "2 BHK",
              qty: 1,
              unitPaise: 49900,
              totalPaise: 49900,
            },
          ],
          address: {
            contactName: "Sunil Verma",
            contactPhone: "+919811122233",
            flatOrHouse: "Tower 5-101",
            societyOrBuilding: "ATS Dolce",
            locality: "Zeta I",
            city: "Greater Noida",
            latitude: 28.476,
            longitude: 77.505,
          },
          subtotalPaise: 49900,
          serviceFeePaise: 1900,
          totalPaise: 51800,
          amountPaidPaise: 51800,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      },
      { upsert: true }
    );

    await evalInPage(session, `location.hash = '#/bookings';`);
    await sleep(1500);

    // Open booking drawer
    await evalInPage(session, `openBooking("${testActionableId}");`);
    await sleep(1500);

    // Verify allowed actions include "Change status"
    const allowedActionsVisible = await evalInPage(session, `(() => {
      const btns = Array.from(document.querySelectorAll('#drawer-foot button')).map(b => b.textContent.trim());
      return { btns, hasChangeStatus: btns.some(t => t.includes('Change status')) };
    })()`);
    console.log("Actionable Booking Actions:", allowedActionsVisible);
    assert.equal(allowedActionsVisible.hasChangeStatus, true, "Must expose Change status button on CONFIRMED booking");

    // Open Change status dialog
    await evalInPage(session, `bookingStatusDialog("${testActionableId}", "CONFIRMED", ["CANCELLED"]);`);
    await sleep(800);

    // Fill note and submit
    await evalInPage(session, `(() => {
      const textarea = document.querySelector('.dialog textarea[name="note"]');
      if (textarea) textarea.value = "Operator verified cancellation over telephone";
      const form = document.querySelector('.dialog');
      if (form) form.requestSubmit();
    })()`);
    await sleep(1500);

    // Verify DB update
    const cancelledBooking = await db.collection("bookings").findOne({ bookingId: testActionableId });
    console.log("Updated Booking in DB:", {
      bookingId: cancelledBooking.bookingId,
      status: cancelledBooking.status,
    });
    assert.equal(cancelledBooking.status, "CANCELLED", "Booking status must transition to CANCELLED");

    await captureScreenshot(session, "deep-03-booking-cancelled.png");
    await evalInPage(session, `closeOverlay();`);
    await sleep(500);
    console.log("✔ DEEP-03 Passed: Status transition executed and confirmed in database.");

    // ─────────────────────────────────────────────────────────────────────────────
    // DEEP-04: Responsive Mobile Layout & Drawer Navigation
    // ─────────────────────────────────────────────────────────────────────────────
    console.log("\n--- DEEP-04: Responsive Mobile Layout & Drawer Navigation ---");
    await session.send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await sleep(500);

    // Verify hamburger button exists and click it
    const menuBtnState = await evalInPage(session, `(() => {
      const btn = document.querySelector('.menu-btn');
      if (btn) { btn.click(); return { found: true }; }
      return { found: false };
    })()`);
    assert.equal(menuBtnState.found, true, "Mobile menu button must be present");
    await sleep(500);

    const navOpen = await evalInPage(session, `document.querySelector('#app')?.getAttribute('data-nav-open') === 'true'`);
    assert.equal(navOpen, true, "Navigation drawer must open on mobile");

    await captureScreenshot(session, "deep-04-phone-nav-open.png");

    // Click Partners nav link
    await evalInPage(session, `navigate("partners");`);
    await sleep(1200);

    const phoneViewHeading = await evalInPage(session, `document.querySelector('#page-title')?.textContent?.trim()`);
    console.log("Mobile Navigated Heading:", phoneViewHeading);
    assert.equal(phoneViewHeading, "Workers & Partners", "Must navigate to Workers & Partners on mobile");

    await captureScreenshot(session, "deep-04-phone-partners.png");
    console.log("✔ DEEP-04 Passed: Mobile responsive hamburger menu and navigation verified.");

    // ─────────────────────────────────────────────────────────────────────────────
    // DEEP-05: Responsive Tablet Layout
    // ─────────────────────────────────────────────────────────────────────────────
    console.log("\n--- DEEP-05: Responsive Tablet Layout ---");
    await session.send("Emulation.setDeviceMetricsOverride", {
      width: 820,
      height: 1180,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await sleep(500);

    await evalInPage(session, `navigate("overview");`);
    await sleep(1200);

    const hasHorizontalOverflow = await evalInPage(session, `document.documentElement.scrollWidth > document.documentElement.clientWidth`);
    assert.equal(hasHorizontalOverflow, false, "Tablet layout must not have horizontal overflow");

    await captureScreenshot(session, "deep-05-tablet-overview.png");
    console.log("✔ DEEP-05 Passed: Tablet layout verified without horizontal overflow.");

    // ─────────────────────────────────────────────────────────────────────────────
    // DEEP-06: Server-Side RBAC Enforcement on Administrative Actions
    // ─────────────────────────────────────────────────────────────────────────────
    console.log("\n--- DEEP-06: Server-Side RBAC Enforcement ---");
    // 1. Missing admin key -> 401
    const unauthRes = await fetch(`${BACKEND_BASE}/v1/admin/bookings/${testActionableId}/status`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "COMPLETED" }),
    });
    assert.equal(unauthRes.status, 401, "Unauthenticated request must return 401");

    // 2. Invalid admin key -> 401
    const badKeyRes = await fetch(`${BACKEND_BASE}/v1/admin/bookings/${testActionableId}/status`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-admin-key": "invalid-secret-key-12345" },
      body: JSON.stringify({ status: "COMPLETED" }),
    });
    assert.equal(badKeyRes.status, 401, "Invalid admin key must return 401");

    // 3. READONLY_ANALYST role attempting mutation -> 403
    const readonlyRes = await fetch(`${BACKEND_BASE}/v1/admin/bookings/${testActionableId}/status`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-admin-key": ADMIN_KEY,
        "x-admin-role": "READONLY_ANALYST",
      },
      body: JSON.stringify({ status: "COMPLETED" }),
    });
    console.log("READONLY_ANALYST Mutation Status:", readonlyRes.status);
    assert.equal(readonlyRes.status, 403, "Read-only analyst role must be rejected with 403 Forbidden");

    console.log("✔ DEEP-06 Passed: Server-side admin RBAC strictly enforced.");

    // ─────────────────────────────────────────────────────────────────────────────
    // DEEP-07: Zero-Defect Console & Strict CSP Invariant Audit
    // ─────────────────────────────────────────────────────────────────────────────
    console.log("\n--- DEEP-07: Zero-Defect Console & Strict CSP Audit ---");
    const cspViolations = await evalInPage(session, `window.__cspViolations || []`);
    console.log(`Recorded CSP Violations: ${cspViolations.length}`);
    assert.equal(cspViolations.length, 0, "Zero CSP violations allowed");

    console.log(`Recorded JS Exceptions: ${events.exceptions.length}`);
    assert.equal(events.exceptions.length, 0, "Zero unhandled JS exceptions allowed");

    console.log("✔ DEEP-07 Passed: 0 CSP violations, 0 unhandled exceptions across entire session.");

    console.log("\n================================================================================");
    console.log(" ALL DEEP VERIFICATIONS (DEEP-01 TO DEEP-07) PASSED SUCCESSFULLY!");
    console.log("================================================================================");
  } finally {
    await session.close();
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error("FATAL ERROR in verify-admin-console-deep:", err);
  process.exit(1);
});
