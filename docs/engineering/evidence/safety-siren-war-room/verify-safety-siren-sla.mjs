// ZoAssist Operations Command Center P0 Emergency Siren & Live 300s SLA Countdown Verification (Stage 78)
import { WebSocket } from "ws";
import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import mongoose from "mongoose";

const BACKEND_BASE = process.env.BACKEND_BASE || "http://localhost:4000";
const CDP_BASE = process.env.CDP_BASE || "http://localhost:9222";
const ADMIN_KEY = process.env.ADMIN_API_KEY || "a1b2c3d4e5f678901234567890abcdef1234567890abcdef1234567890abcdef";
const MONGO_URI = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/zoassist";
const EVIDENCE_DIR = path.resolve("docs/engineering/evidence/safety-siren-war-room");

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
  console.log(" ZOASSIST P0 EMERGENCY SIREN & LIVE 300s SLA COUNTDOWN ENGINE VERIFICATION");
  console.log("================================================================================");

  await mongoose.connect(MONGO_URI);
  const db = mongoose.connection.db;

  // Clean test artifacts
  await db.collection("safetyincidents").deleteMany({
    bookingId: { $in: ["ZA-WAR-ROOM-SOS-01", "ZA-WAR-ROOM-SOS-02"] },
  });

  const session = await createCdpSession();

  try {
    await session.send("Page.enable");
    await session.send("DOM.enable");
    await session.send("Network.enable");

    // ─────────────────────────────────────────────────────────────────────────────
    // 1. Initial State: Clean Ops Dashboard (Zero Siren, Clean Topbar)
    // ─────────────────────────────────────────────────────────────────────────────
    console.log("\n--- Step 1: Baseline Clean Admin Portal Verification ---");
    await session.send("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 900,
      deviceScaleFactor: 2,
      mobile: false,
    });

    await session.send("Page.navigate", { url: `${BACKEND_BASE}/admin` });
    await sleep(1500);

    // Authenticate admin session
    await evalInPage(session, `(() => {
      sessionStorage.setItem("zoassist_admin_api_key", "${ADMIN_KEY}");
      sessionStorage.removeItem("zoassist_admin_siren_muted");
      location.reload();
    })()`);
    await sleep(2000);

    const initialCheck = await evalInPage(session, `(() => {
      const beaconContainer = document.getElementById("p0-siren-container");
      return {
        appVisible: !document.getElementById("app").hidden,
        sirenHidden: beaconContainer ? beaconContainer.hidden : true,
        title: document.title,
      };
    })()`);

    console.log("Initial state:", initialCheck);
    assert.equal(initialCheck.appVisible, true, "Admin console app must be visible");
    assert.equal(initialCheck.sirenHidden, true, "Siren beacon must be hidden when 0 unacknowledged incidents");
    console.log("✔ Step 1 Passed: Initial state clean with zero active sirens.");

    // ─────────────────────────────────────────────────────────────────────────────
    // 2. Trigger P0 Emergency SOS & Verify Visual Beacon & Title Siren
    // ─────────────────────────────────────────────────────────────────────────────
    console.log("\n--- Step 2: Trigger Emergency SOS & Verify P0 Visual Siren Beacon ---");
    const sosRes = await fetch(`${BACKEND_BASE}/v1/safety/sos`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bookingId: "ZA-WAR-ROOM-SOS-01",
        source: "CUSTOMER_APP",
        initiatorRole: "CUSTOMER",
        dialerTarget: "112",
        currentCoordinates: { latitude: 28.4744, longitude: 77.504 },
        batteryLevel: 94,
      }),
    });
    const sosJson = await sosRes.json();
    console.log("Emergency SOS Ingested:", sosJson.data);
    const incidentId = sosJson.data.incidentId;
    assert.ok(incidentId, "Must return valid incidentId");

    // Allow safetyMonitor probe to run or trigger it directly
    await evalInPage(session, `safetyMonitor.probe()`);
    await sleep(1000);

    const activeBeaconCheck = await evalInPage(session, `(() => {
      const beaconContainer = document.getElementById("p0-siren-container");
      const beaconEl = beaconContainer?.querySelector(".p0-siren-beacon");
      const title = document.title;
      return {
        sirenVisible: Boolean(beaconContainer && !beaconContainer.hidden),
        beaconText: beaconEl?.innerText || "",
        hasSirenIcon: Boolean(beaconEl?.querySelector(".siren-icon")),
        hasMuteBtn: Boolean(beaconEl?.querySelector(".siren-mute-btn")),
        isEscalated: beaconEl?.classList.contains("is-escalated"),
        title,
      };
    })()`);

    console.log("Active P0 Siren Beacon:", activeBeaconCheck);
    assert.equal(activeBeaconCheck.sirenVisible, true, "P0 Siren beacon must become visible in topbar");
    assert.ok(activeBeaconCheck.beaconText.includes("P0 SOS"), "Beacon must declare P0 SOS status");
    assert.ok(activeBeaconCheck.title.includes("P0 EMERGENCY"), "Document title must flash emergency alert");

    await captureScreenshot(session, "p0-siren-beacon-active-desktop.png");
    console.log("✔ Step 2 Passed: P0 Emergency Siren Beacon active with visual siren alert.");

    // ─────────────────────────────────────────────────────────────────────────────
    // 3. Live 300s SLA Countdown Timer Verification
    // ─────────────────────────────────────────────────────────────────────────────
    console.log("\n--- Step 3: Live 300s SLA Countdown Timer in Safety Incidents Table ---");
    await evalInPage(session, `navigate("safety")`);
    await sleep(1500);

    const timerRead1 = await evalInPage(session, `(() => {
      const timerEl = document.querySelector("[data-sla-timer]");
      return {
        text: timerEl?.textContent?.trim() || "",
        targetSeconds: timerEl?.dataset.targetSeconds,
        tone: timerEl?.dataset.tone,
      };
    })()`);
    console.log("SLA Timer Tick 1:", timerRead1);
    assert.ok(timerRead1.text.includes("left"), "Must display live remaining time");
    assert.equal(timerRead1.targetSeconds, "300", "Target SLA must be 300 seconds");

    // Wait 2.5 seconds to observe client-side second-by-second countdown
    await sleep(2500);

    const timerRead2 = await evalInPage(session, `(() => {
      const timerEl = document.querySelector("[data-sla-timer]");
      return {
        text: timerEl?.textContent?.trim() || "",
        tone: timerEl?.dataset.tone,
      };
    })()`);
    console.log("SLA Timer Tick 2:", timerRead2);
    assert.notEqual(timerRead1.text, timerRead2.text, "SLA timer must tick down dynamically every second");

    await captureScreenshot(session, "p0-sla-countdown-table.png");
    console.log("✔ Step 3 Passed: Live SLA countdown ticks down dynamically in real time.");

    // ─────────────────────────────────────────────────────────────────────────────
    // 4. Operator Auditory Siren Mute / Unmute Control Verification
    // ─────────────────────────────────────────────────────────────────────────────
    console.log("\n--- Step 4: Operator Siren Mute / Unmute Toggle ---");
    const muteOutcome = await evalInPage(session, `(() => {
      const muteBtn = document.querySelector(".siren-mute-btn");
      if (muteBtn) muteBtn.click();
      return {
        isMutedInStorage: sessionStorage.getItem("zoassist_admin_siren_muted"),
        btnTextAfter: document.querySelector(".siren-mute-btn")?.textContent?.trim(),
      };
    })()`);

    console.log("Mute toggle outcome:", muteOutcome);
    assert.equal(muteOutcome.isMutedInStorage, "true", "Mute preference must persist in sessionStorage");
    assert.ok(muteOutcome.btnTextAfter.includes("Unmute"), "Button label must update to Unmute");
    console.log("✔ Step 4 Passed: Operator audio mute toggle verified.");

    // ─────────────────────────────────────────────────────────────────────────────
    // 5. Acknowledge Incident & Verify Auto-Silencing of Siren
    // ─────────────────────────────────────────────────────────────────────────────
    console.log("\n--- Step 5: Incident Acknowledgment & Auto-Silencing of Siren ---");
    // Click row to open incident drawer
    await evalInPage(session, `openIncident("${incidentId}")`);
    await sleep(1000);

    // Click Acknowledge button
    await evalInPage(session, `incidentAcknowledge("${incidentId}")`);
    await sleep(600);

    // Confirm acknowledgment dialog
    await evalInPage(session, `(() => {
      const confirmBtn = document.querySelector(".dialog-foot .btn-primary");
      if (confirmBtn) confirmBtn.click();
    })()`);
    await sleep(1500);

    // Probe safety monitor
    await evalInPage(session, `safetyMonitor.probe()`);
    await sleep(1000);

    const postAckCheck = await evalInPage(session, `(() => {
      const beaconContainer = document.getElementById("p0-siren-container");
      return {
        sirenHidden: beaconContainer ? beaconContainer.hidden : true,
        title: document.title,
      };
    })()`);

    console.log("Post-acknowledgment state:", postAckCheck);
    assert.equal(postAckCheck.sirenHidden, true, "Siren beacon must automatically hide upon acknowledgment");
    assert.equal(postAckCheck.title, "ZoAssist Operations", "Document title must restore to normal");

    await captureScreenshot(session, "p0-siren-silenced-acknowledged.png");
    console.log("✔ Step 5 Passed: Acknowledging incident silences siren and hides beacon.");

    // ─────────────────────────────────────────────────────────────────────────────
    // 6. Escalated Incident (Overdue SLA) & Mobile Viewport Verification
    // ─────────────────────────────────────────────────────────────────────────────
    console.log("\n--- Step 6: Escalated Incident (Overdue SLA) & Mobile Viewport ---");
    // Seed an escalated P0 incident triggered 400s ago (past 300s SLA)
    await db.collection("safetyincidents").insertOne({
      incidentId: "INC-WAR-ROOM-ESCALATED",
      bookingId: "ZA-WAR-ROOM-SOS-02",
      reporterRole: "PARTNER",
      severity: "P0",
      status: "REPORTED",
      source: "PARTNER_APP",
      dialerTarget: "112",
      triggeredAt: new Date(Date.now() - 400 * 1000),
      targetResponseSeconds: 300,
      timeline: [
        {
          action: "REPORTED",
          performedBy: "PARTNER:USR-01",
          timestamp: new Date(Date.now() - 400 * 1000),
          notes: "Partner emergency dialer pressed.",
        },
      ],
    });

    // Set mobile viewport 390x844
    await session.send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await sleep(500);

    await evalInPage(session, `safetyMonitor.probe()`);
    await sleep(1000);

    const escalatedCheck = await evalInPage(session, `(() => {
      const beaconContainer = document.getElementById("p0-siren-container");
      const beaconEl = beaconContainer?.querySelector(".p0-siren-beacon");
      const hasHorizontalOverflow = document.documentElement.scrollWidth > document.documentElement.clientWidth;
      return {
        sirenVisible: Boolean(beaconContainer && !beaconContainer.hidden),
        isEscalatedClass: beaconEl?.classList.contains("is-escalated"),
        beaconText: beaconEl?.innerText || "",
        hasHorizontalOverflow,
      };
    })()`);

    console.log("Escalated Mobile Beacon Check:", escalatedCheck);
    assert.equal(escalatedCheck.sirenVisible, true, "Escalated siren beacon must be visible on mobile");
    assert.equal(escalatedCheck.isEscalatedClass, true, "Beacon must carry .is-escalated class when SLA breached");
    assert.ok(escalatedCheck.beaconText.includes("SLA BREACHED"), "Beacon must declare SLA BREACHED");
    assert.equal(escalatedCheck.hasHorizontalOverflow, false, "Must not have horizontal scrollbar overflow on mobile");

    await captureScreenshot(session, "p0-siren-mobile-escalated.png");
    console.log("✔ Step 6 Passed: Escalated SLA alarm verified on responsive mobile viewport.");

    console.log("\n================================================================================");
    console.log(" ALL P0 EMERGENCY SIREN & 300s SLA COUNTDOWN VERIFICATIONS PASSED!");
    console.log("================================================================================");
  } finally {
    // Cleanup
    await db.collection("safetyincidents").deleteMany({
      bookingId: { $in: ["ZA-WAR-ROOM-SOS-01", "ZA-WAR-ROOM-SOS-02"] },
      incidentId: "INC-WAR-ROOM-ESCALATED",
    });
    await mongoose.disconnect();
    await session.close();
  }
}

main().catch((err) => {
  console.error("FATAL ERROR in verify-safety-siren-sla:", err);
  process.exit(1);
});
