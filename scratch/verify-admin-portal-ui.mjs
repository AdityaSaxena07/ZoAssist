/**
 * ZoAssist Admin Operations Portal Live UI Verification
 * Connects to headless Chrome via CDP (:9222), navigates to http://localhost:4000/admin/,
 * verifies data population across tabs, and captures a screenshot artifact.
 */

import WebSocket from "ws";
import fs from "node:fs";
import path from "node:path";

const CDP_HTTP = "http://localhost:9222";
const ADMIN_URL = "http://localhost:4000/admin/";
const ARTIFACT_DIR = "/Users/saxena/.gemini/antigravity/brain/da7ef715-b148-4abd-8ae9-fdf951cd911f";
const SCREENSHOT_PATH = path.join(ARTIFACT_DIR, "zoassist-admin-portal-verified.png");

async function cdpRequest(endpoint) {
  const res = await fetch(`${CDP_HTTP}${endpoint}`);
  return res.json();
}

async function run() {
  console.log("================================================================================");
  console.log(" ZOASSIST ADMIN OPERATIONS PORTAL — LIVE UI VERIFICATION");
  console.log(" Target:", ADMIN_URL);
  console.log("================================================================================\n");

  // 1. Get or create page target
  const targets = await cdpRequest("/json/list");
  let pageTarget = targets.find((t) => t.type === "page");
  if (!pageTarget) {
    const newTarget = await cdpRequest("/json/new?" + encodeURIComponent(ADMIN_URL));
    pageTarget = newTarget;
  }

  console.log(`Connected to target page: ${pageTarget.id} (${pageTarget.title})`);

  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  let id = 1;
  const pending = new Map();

  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const msgId = id++;
      pending.set(msgId, { resolve, reject });
      ws.send(JSON.stringify({ id: msgId, method, params }));
    });
  }

  ws.on("message", (raw) => {
    const msg = JSON.parse(raw);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(msg.error);
      else resolve(msg.result);
    }
  });

  await new Promise((resolve) => ws.on("open", resolve));

  // Enable domains
  await send("Page.enable");
  await send("Runtime.enable");
  await send("DOM.enable");

  // Set viewport for desktop admin view
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });

  // Navigate to Admin Portal
  console.log("Navigating to Admin Portal URL:", ADMIN_URL);
  await send("Page.navigate", { url: ADMIN_URL });

  // Wait for network idle / render
  await new Promise((r) => setTimeout(r, 2000));

  // Evaluate overview metrics
  const overviewMetrics = await send("Runtime.evaluate", {
    expression: `(() => {
      const statServices = document.getElementById("stat-total-services")?.innerText || "";
      const statLiveServices = document.getElementById("stat-live-services")?.innerText || "";
      const statBookings = document.getElementById("stat-bookings-count")?.innerText || "";
      const statPartners = document.getElementById("stat-partners-count")?.innerText || "";
      const statRevenue = document.getElementById("stat-revenue-inr")?.innerText || "";
      const brandTitle = document.querySelector(".brand-title")?.innerText || "";
      return { statServices, statLiveServices, statBookings, statPartners, statRevenue, brandTitle };
    })()`,
    returnByValue: true,
  });

  const m = overviewMetrics.result.value;
  console.log("Overview Metrics Rendered:", m);

  if (!m.brandTitle.includes("ZoAssist")) {
    throw new Error(`Admin portal brand title mismatch: ${m.brandTitle}`);
  }
  console.log("  ✅ [PASS] Admin Portal Branding & Header verified");

  if (!m.statServices || m.statServices === "-" || m.statServices === "0") {
    throw new Error(`Services stat not populated: ${m.statServices}`);
  }
  console.log(`  ✅ [PASS] Total Services Stat populated: ${m.statServices} (${m.statLiveServices})`);

  if (!m.statBookings || m.statBookings === "-") {
    throw new Error(`Bookings stat not populated: ${m.statBookings}`);
  }
  console.log(`  ✅ [PASS] Bookings Count Stat populated: ${m.statBookings}`);

  if (!m.statPartners || m.statPartners === "-") {
    throw new Error(`Partners stat not populated: ${m.statPartners}`);
  }
  console.log(`  ✅ [PASS] Approved Partners Stat populated: ${m.statPartners}`);

  // Test switching to Bookings Tab
  console.log("\nTesting Bookings Tab Navigation...");
  await send("Runtime.evaluate", {
    expression: `document.querySelectorAll('.tab-btn')[1].click()`,
  });
  await new Promise((r) => setTimeout(r, 1000));

  const bookingsTableRows = await send("Runtime.evaluate", {
    expression: `document.querySelectorAll('#bookings-tbody tr').length`,
    returnByValue: true,
  });
  const bookingCount = bookingsTableRows.result.value;
  console.log(`Bookings data table rows rendered: ${bookingCount}`);
  if (bookingCount <= 0) {
    throw new Error("Bookings table failed to populate with live orders");
  }
  console.log("  ✅ [PASS] Bookings Data Table populated with real orders");

  // Test switching to Partners Tab
  console.log("\nTesting Partners Tab Navigation...");
  await send("Runtime.evaluate", {
    expression: `document.querySelectorAll('.tab-btn')[2].click()`,
  });
  await new Promise((r) => setTimeout(r, 1000));

  const partnersTableRows = await send("Runtime.evaluate", {
    expression: `document.querySelectorAll('#partners-tbody tr').length`,
    returnByValue: true,
  });
  const partnerCount = partnersTableRows.result.value;
  console.log(`Partners roster rows rendered: ${partnerCount}`);
  if (partnerCount <= 0) {
    throw new Error("Partners table failed to populate with verified specialists");
  }
  console.log("  ✅ [PASS] Partners Specialist Roster populated with verified specialists");

  // Test switching to Catalogue Tab
  console.log("\nTesting Catalogue Tab Navigation...");
  await send("Runtime.evaluate", {
    expression: `document.querySelectorAll('.tab-btn')[3].click()`,
  });
  await new Promise((r) => setTimeout(r, 1000));

  const catalogueTableRows = await send("Runtime.evaluate", {
    expression: `document.querySelectorAll('#services-tbody tr').length`,
    returnByValue: true,
  });
  const catalogueCount = catalogueTableRows.result.value;
  console.log(`Catalogue services rows rendered: ${catalogueCount}`);
  if (catalogueCount <= 0) {
    throw new Error("Catalogue table failed to populate with services");
  }
  console.log("  ✅ [PASS] Catalogue Services table populated with live services");

  // Switch back to Overview Tab for complete dashboard screenshot
  await send("Runtime.evaluate", {
    expression: `document.querySelectorAll('.tab-btn')[0].click()`,
  });
  await new Promise((r) => setTimeout(r, 500));

  // Capture Screenshot
  console.log("\nCapturing verified UI screenshot...");
  const screenshotRes = await send("Page.captureScreenshot", {
    format: "png",
    fromSurface: true,
  });

  const buffer = Buffer.from(screenshotRes.data, "base64");
  fs.writeFileSync(SCREENSHOT_PATH, buffer);
  console.log(`  ✅ [PASS] Screenshot captured and saved to: ${SCREENSHOT_PATH}`);

  ws.close();

  console.log("\n================================================================================");
  console.log("🎉 ALL ADMIN OPERATIONS PORTAL UI VERIFICATIONS PASSED!");
  console.log("================================================================================\n");
}

run().catch((err) => {
  console.error("Fatal error during Admin Portal UI verification:", err);
  process.exit(1);
});
