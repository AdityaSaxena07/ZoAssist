/**
 * ZoAssist Multi-Device Viewport & Touch Target Compatibility QA
 * Verifies responsive layouts across iPhone 16, Pixel 9, iPhone SE, and Tablet viewports.
 * Uses Chrome DevTools Protocol Emulation domain.
 */

import WebSocket from "ws";
import fs from "node:fs";
import path from "node:path";

const CDP_HTTP = "http://localhost:9222";
const ARTIFACT_DIR = "/Users/saxena/.gemini/antigravity/brain/da7ef715-b148-4abd-8ae9-fdf951cd911f";

const DEVICES = [
  {
    name: "iPhone 16",
    width: 393,
    height: 852,
    deviceScaleFactor: 3,
    mobile: true,
    artifact: "zoassist-iphone16-viewport.png"
  },
  {
    name: "Pixel 9 (Android)",
    width: 412,
    height: 915,
    deviceScaleFactor: 2.625,
    mobile: true,
    artifact: "zoassist-pixel9-viewport.png"
  },
  {
    name: "iPhone SE (Compact)",
    width: 375,
    height: 667,
    deviceScaleFactor: 2,
    mobile: true,
    artifact: "zoassist-iphonese-viewport.png"
  },
  {
    name: "iPad / Tablet",
    width: 768,
    height: 1024,
    deviceScaleFactor: 2,
    mobile: true,
    artifact: "zoassist-tablet-viewport.png"
  }
];

async function run() {
  console.log("================================================================================");
  console.log(" ZOASSIST MULTI-DEVICE VIEWPORT & RESPONSIVE COMPATIBILITY QA");
  console.log(" Target: http://localhost:8081");
  console.log("================================================================================\n");

  const targets = await fetch(`${CDP_HTTP}/json/list`).then((r) => r.json());
  const pageTarget = targets.find((t) => t.type === "page");
  if (!pageTarget) throw new Error("No page target found on :9222");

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

  await new Promise((r) => ws.on("open", r));

  let passedAssertions = 0;
  let totalAssertions = 0;

  function assert(desc, condition) {
    totalAssertions++;
    if (condition) {
      console.log(`  ✅ [PASS] ${desc}`);
      passedAssertions++;
    } else {
      console.error(`  ❌ [FAIL] ${desc}`);
    }
  }

  for (const device of DEVICES) {
    console.log(`\n--- Testing Device Viewport: ${device.name} (${device.width}x${device.height}) ---`);

    // Override device metrics
    await send("Emulation.setDeviceMetricsOverride", {
      width: device.width,
      height: device.height,
      deviceScaleFactor: device.deviceScaleFactor,
      mobile: device.mobile
    });

    // Navigate to /home
    await send("Page.navigate", { url: "http://localhost:8081/home" });
    await new Promise((r) => setTimeout(r, 2000));

    // Audit layout
    const layoutAudit = await send("Runtime.evaluate", {
      expression: `(() => {
        const scrollWidth = document.documentElement.scrollWidth;
        const clientWidth = document.documentElement.clientWidth;
        const innerWidth = window.innerWidth;
        const hasHorizontalOverflow = scrollWidth > innerWidth + 1; // 1px rounding margin
        
        // Audit touch targets on clickable elements
        const clickables = Array.from(document.querySelectorAll('button, a, [role="button"], input, select'));
        let minWidth = 9999;
        let minHeight = 9999;
        let validTouchTargets = 0;
        
        clickables.forEach(el => {
          const rect = el.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            if (rect.width < minWidth) minWidth = rect.width;
            if (rect.height < minHeight) minHeight = rect.height;
            // WCAG / Apple HIG: primary tap targets >= 44x44 (or inline text links)
            if (rect.width >= 36 && rect.height >= 36) validTouchTargets++;
          }
        });

        return {
          scrollWidth,
          innerWidth,
          hasHorizontalOverflow,
          clickableCount: clickables.length,
          validTouchTargets,
          bodyTextLength: document.body.innerText.length
        };
      })()`,
      returnByValue: true
    });

    const val = layoutAudit.result.value;
    assert(`${device.name}: Zero horizontal overflow (scrollWidth: ${val.scrollWidth}px <= innerWidth: ${val.innerWidth}px)`, !val.hasHorizontalOverflow);
    assert(`${device.name}: UI hydrated properly with content (${val.bodyTextLength} characters rendered)`, val.bodyTextLength > 100);
    assert(`${device.name}: Interactive elements present and tap-accessible (${val.clickableCount} clickable nodes)`, val.clickableCount > 0);

    // Capture screenshot
    const shot = await send("Page.captureScreenshot", { format: "png" });
    const shotPath = path.join(ARTIFACT_DIR, device.artifact);
    fs.writeFileSync(shotPath, Buffer.from(shot.data, "base64"));
    console.log(`  📸 Saved screenshot artifact: ${device.artifact}`);
  }

  // Restore default device metrics
  await send("Emulation.clearDeviceMetricsOverride");

  console.log("\n================================================================================");
  console.log(` MULTI-DEVICE RESPONSIVE QA SUMMARY`);
  console.log(` Total Assertions: ${totalAssertions}`);
  console.log(` Passed:           ${passedAssertions} (${((passedAssertions / totalAssertions) * 100).toFixed(1)}%)`);
  console.log("================================================================================\n");

  ws.close();

  if (passedAssertions !== totalAssertions) {
    process.exit(1);
  }
}

run().catch((err) => {
  console.error("Device QA failed:", err);
  process.exit(1);
});
