import { launch, evaluate } from "../docs/engineering/evidence/admin-console-2026-11-19/cdp.mjs";
import fs from "node:fs";
import path from "node:path";

const APP = "http://localhost:8081";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run() {
  const outDir = "./docs/engineering/evidence/checkout-hotfix-p0";
  fs.mkdirSync(outDir, { recursive: true });

  console.log("Launching Chromium on port 9349...");
  const s = await launch({ port: 9349, profileDir: path.join(outDir, ".profile") });

  await s.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await s.send("Page.enable");
  await s.send("Runtime.enable");

  let alertCount = 0;
  let confirmCount = 0;
  let alertMessages = [];

  // Listen for JavaScript dialog events (alert, confirm, prompt)
  s.on("Page.javascriptDialogOpening", async (params) => {
    console.log(`[DIALOG OPENED] type=${params.type} message=${params.message}`);
    alertMessages.push({ type: params.type, message: params.message });
    if (params.type === "alert") alertCount++;
    if (params.type === "confirm") confirmCount++;

    // Accept dialog
    await s.send("Page.handleJavaScriptDialog", { accept: true });
  });

  // Navigate to root to set localStorage
  await s.send("Page.navigate", { url: APP + "/" });
  await sleep(2000);

  const today = new Date().toISOString().slice(0, 10);
  const address = {
    id: "qa-addr-1",
    label: "Home",
    flatOrHouse: "B-704",
    societyOrBuilding: "QA Residency",
    locality: "Alpha 1",
    city: "Greater Noida",
    state: "Uttar Pradesh",
    pinCode: "201310",
    latitude: 28.474,
    longitude: 77.503,
  };
  const area = {
    id: "greater-noida",
    cityId: "greater-noida",
    displayName: "Greater Noida",
    isActive: true,
    boundingBox: { swLat: 28.43, swLng: 77.48, neLat: 28.65, neLng: 77.62 },
  };
  const quote = {
    quoteId: "qte_p0_test",
    quoteToken: "token_p0_test",
    serviceAreaId: "greater-noida",
    subtotalPaise: 49900,
    discountPaise: 0,
    serviceFeePaise: 1900,
    totalPaise: 51800,
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
    items: [
      {
        serviceId: "cleaning-regular",
        serviceName: "Regular Home Cleaning",
        taskOptionId: "6afea0e757174ca175eebbc1",
        taskOptionName: "1 BHK",
        qty: 1,
        unitPaise: 49900,
        subtotalPaise: 49900,
        addOns: [],
      },
    ],
  };

  const stores = {
    "zoassist-auth": {
      uid: "user_test_p0",
      phone: "+919999999999",
      email: null,
      displayName: "QA Test User",
      role: "CUSTOMER",
      firebaseToken: "test_token_p0",
      tokenExpiresAt: Date.now() + 86400000,
      sessionId: "sess_p0",
      deviceId: "dev_p0",
      profile: null,
    },
    "zoassist-cart": {
      serviceAreaId: "greater-noida",
      items: [{ serviceId: "cleaning-regular", taskOptionId: "6afea0e757174ca175eebbc1", qty: 1, addOnIds: [] }],
      specialInstructions: "",
    },
    "zoassist-checkout": {
      address,
      slot: { id: "slot_p0", date: today, windowStart: "10:00", windowEnd: "11:00", isInstant: false, bookingType: "SCHEDULED" },
      quote,
      poolId: null,
      poolCommitmentId: null,
      isPrioritySlot: false,
    },
    "zoassist-location": {
      selectedAddress: address,
      savedAddresses: [address],
      serviceability: { serviceable: true, serviceAreaId: "greater-noida" },
      activeServiceArea: area,
    },
  };

  await evaluate(
    s,
    `(() => {
      const st = ${JSON.stringify(stores)};
      localStorage.clear();
      for (const [k, v] of Object.entries(st)) {
        localStorage.setItem(k, JSON.stringify({ state: v, version: 0 }));
      }
      return true;
    })()`
  );

  console.log("Navigating to http://localhost:8081/checkout/review...");
  await s.send("Page.navigate", { url: APP + "/checkout/review" });
  await sleep(3000);

  // Take screenshot 1: initial review page
  const shot1 = await s.send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(outDir, "1-review-page.png"), Buffer.from(shot1.data, "base64"));
  console.log("Captured 1-review-page.png");

  // Read page text and check for buttons
  const pageState = await evaluate(
    s,
    `(() => {
      const text = document.body.innerText;
      const buttons = [...document.querySelectorAll('[role=button],button')].map(b => ({
        text: (b.innerText || '').trim(),
        disabled: b.getAttribute('aria-disabled') === 'true' || b.disabled === true
      }));
      return { text, buttons };
    })()`
  );

  console.log("Page buttons:", JSON.stringify(pageState.buttons));
  console.log("Has 'Review Order':", pageState.text.includes("Review Order"));
  console.log("Has 'Online payment isn't available':", pageState.text.includes("Online payment isn't available"));
  console.log("Has 'Online payment unavailable':", pageState.buttons.some(b => b.text.includes("Online payment unavailable")));

  // Attempt click on primary button
  console.log("Attempting to tap payment button...");
  await evaluate(
    s,
    `(() => {
      const btn = [...document.querySelectorAll('[role=button],button')].find(b =>
        b.innerText.includes('Confirm') || b.innerText.includes('Pay') || b.innerText.includes('Online payment')
      );
      if (btn) btn.click();
      return !!btn;
    })()`
  );

  await sleep(2000);

  // Take screenshot 2: after click attempt
  const shot2 = await s.send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(outDir, "2-after-click.png"), Buffer.from(shot2.data, "base64"));
  console.log("Captured 2-after-click.png");

  console.log("Total dialogs opened:", { alertCount, confirmCount, alertMessages });

  const passed = alertCount === 0 && confirmCount === 0;
  console.log(`\nVERIFICATION RESULT: ${passed ? "PASSED (Zero modal alert loops)" : "FAILED (Alert triggered)"}`);

  s.close();
  s.proc.kill();
  process.exit(passed ? 0 : 1);
}

run().catch((e) => {
  console.error("Verification error:", e);
  process.exit(2);
});
