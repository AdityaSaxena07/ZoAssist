// Browser E2E for Confirm & Pay (TSK-PAYMENT-WORKER-UX-001, P0).
//
// Real ZoAssist customer web app (Expo, :8081) + real backend code (QA instance on :4100 against
// zoassist_e2e) + a LOCAL STUB gateway (:4199) standing in for api.razorpay.com and checkout.js.
// Server-side signature verification, order binding and settlement are the real code paths.
//
// Usage: node checkout-e2e.mjs <scenario> <outDir>
//   scenario "stub":        cancel → decline → pay (with racing webhook) → confirmation
//   scenario "unavailable": QA backend started WITHOUT Razorpay keys → payment blocked up front
import fs from "node:fs";
import path from "node:path";
import { launch, instrument, evaluate } from "../admin-console-2026-11-19/cdp.mjs";

const [scenario = "stub", outDir = "."] = process.argv.slice(2);
const APP = "http://localhost:8081";
const QA_API = "http://127.0.0.1:4100";
const STUB = "http://127.0.0.1:4199";
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Stub hosted checkout: a visible modal with three real buttons. "Pay" asks the stub bank for a
// signed payment (optionally firing a racing webhook), then calls the merchant handler.
const STUB_CHECKOUT_JS = `
window.Razorpay = function (options) {
  var failed = [];
  this.on = function (evt, cb) { if (evt === 'payment.failed') failed.push(cb); };
  this.open = function () {
    var o = document.createElement('div');
    o.id = 'stub-rzp';
    o.setAttribute('role', 'dialog');
    o.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center;font-family:Inter,system-ui';
    o.innerHTML = '<div style="background:#fff;border-radius:14px;padding:22px;width:320px;box-shadow:0 20px 50px rgba(0,0,0,.3)">'
      + '<div style="font-size:11px;font-weight:700;color:#b45309;letter-spacing:.06em">LOCAL STUB GATEWAY · NOT RAZORPAY</div>'
      + '<div style="font-size:18px;font-weight:700;margin:6px 0 2px">' + options.name + '</div>'
      + '<div style="color:#475569;font-size:13px">' + options.description + '</div>'
      + '<div style="font-size:26px;font-weight:800;margin:14px 0">₹' + (options.amount / 100).toFixed(2) + '</div>'
      + '<div style="color:#64748b;font-size:12px;margin-bottom:14px">Order ' + options.order_id + '</div>'
      + '<button id="stub-pay" style="width:100%;padding:12px;border:0;border-radius:8px;background:#0d5c58;color:#fff;font-weight:700;margin-bottom:8px">Pay successfully</button>'
      + '<button id="stub-decline" style="width:100%;padding:12px;border:1px solid #fecaca;border-radius:8px;background:#fef2f2;color:#991b1b;font-weight:700;margin-bottom:8px">Decline (bank failure)</button>'
      + '<button id="stub-close" style="width:100%;padding:10px;border:0;background:none;color:#334155;text-decoration:underline">Close</button></div>';
    document.body.appendChild(o);
    function pay(outcome) {
      return fetch('${STUB}/stub/pay', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ order_id: options.order_id, outcome: outcome, webhook: window.__stubWebhook === true, webhookDelayMs: 0 }) }).then(function (r) { return r.json(); });
    }
    document.getElementById('stub-pay').onclick = function () {
      pay('success').then(function (resp) { o.remove(); options.handler(resp); });
    };
    document.getElementById('stub-decline').onclick = function () {
      pay('decline').then(function (resp) { failed.forEach(function (cb) { cb({ error: resp.error }); }); });
    };
    document.getElementById('stub-close').onclick = function () { o.remove(); options.modal && options.modal.ondismiss && options.modal.ondismiss(); };
  };
};`;

async function main() {
  fs.mkdirSync(outDir, { recursive: true });

  // Real customer session from the QA backend (demo OTP only works with ZOASSIST_TEST_MODE locally).
  const post = (p, b, tok) =>
    fetch(QA_API + p, { method: "POST", headers: { "content-type": "application/json", ...(tok ? { authorization: `Bearer ${tok}` } : {}) }, body: JSON.stringify(b) }).then((r) => r.json());
  await post("/v1/auth/otp/request", { phone: "+919999999999" });
  const session = (await post("/v1/auth/otp/verify", { phone: "+919999999999", otp: "123456", deviceId: `qa-cdp-${scenario}` })).data;
  const token = session.token;
  const api = (p) => fetch(QA_API + p, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.json());
  const before = (await api("/v1/bookings")).data?.length ?? 0;

  const s = await launch({ port: 9341, profileDir: path.join(outDir, ".chrome-profile-" + scenario) });
  const events = await instrument(s);
  await s.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });

  // Route the app's :4000 API calls to the QA backend, and serve the stub checkout.js.
  await s.send("Fetch.enable", { patterns: [{ urlPattern: "*localhost:4000/*" }, { urlPattern: "https://checkout.razorpay.com/*" }] });
  s.on("Fetch.requestPaused", async (p) => {
    try {
      if (p.request.url.startsWith("https://checkout.razorpay.com/")) {
        await s.send("Fetch.fulfillRequest", {
          requestId: p.requestId,
          responseCode: 200,
          responseHeaders: [{ name: "content-type", value: "application/javascript" }],
          body: Buffer.from(STUB_CHECKOUT_JS).toString("base64"),
        });
        return;
      }
      await s.send("Fetch.continueRequest", { requestId: p.requestId, url: p.request.url.replace("localhost:4000", "127.0.0.1:4100") });
    } catch (e) {
      console.error("fetch-intercept", e.message);
    }
  });

  const shot = async (name) => {
    const { data } = await s.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    fs.writeFileSync(path.join(outDir, `${name}.png`), Buffer.from(data, "base64"));
  };
  const textOnPage = () => evaluate(s, "document.body.innerText");
  const waitForText = async (re, ms = 20000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const t = await textOnPage().catch(() => "");
      if (re.test(t)) return true;
      await sleep(250);
    }
    return false;
  };
  // Real pointer input at the element's centre, after an elementFromPoint hit-test.
  const click = async (selectorOrText, { exact = false } = {}) => {
    const box = await evaluate(
      s,
      `(() => {
        const want = ${JSON.stringify(selectorOrText)};
        let el = want.startsWith('#') ? document.querySelector(want) : null;
        if (!el) {
          const cands = [...document.querySelectorAll('[role=button],button,a,[tabindex]')].filter(e => {
            const t = (e.innerText || '').trim();
            return ${exact} ? t === want : t.includes(want);
          }).filter(e => e.getBoundingClientRect().width > 0);
          cands.sort((a,b) => (a.innerText||'').length - (b.innerText||'').length);
          el = cands[0];
        }
        if (!el) return null;
        el.scrollIntoView({ block: 'center' });
        const r = el.getBoundingClientRect();
        const x = r.left + r.width / 2, y = r.top + r.height / 2;
        const hit = document.elementFromPoint(x, y);
        return { x, y, hitOk: !!hit && (el === hit || el.contains(hit)), disabled: el.getAttribute('aria-disabled') === 'true' || el.disabled === true };
      })()`,
    );
    if (!box) throw new Error(`no clickable element for "${selectorOrText}"`);
    for (const type of ["mousePressed", "mouseReleased"]) {
      await s.send("Input.dispatchMouseEvent", { type, x: box.x, y: box.y, button: "left", clickCount: 1 });
    }
    return box;
  };

  // Seed the app's persisted client state (cart, address, slot, auth), then open the review screen.
  await s.send("Page.navigate", { url: APP + "/" });
  await sleep(2500);
  const today = new Date().toISOString().slice(0, 10);
  const address = { id: "qa-addr-1", label: "Home", flatOrHouse: "B-704", societyOrBuilding: "QA Residency", locality: "Alpha 1", city: "Greater Noida", state: "Uttar Pradesh", pinCode: "201310", latitude: 28.474, longitude: 77.503 };
  const area = { id: "greater-noida", cityId: "greater-noida", displayName: "Greater Noida", isActive: true, boundingBox: { swLat: 28.43, swLng: 77.48, neLat: 28.65, neLng: 77.62 } };
  const stores = {
    "zoassist-auth": { uid: session.user.uid, phone: session.user.phone, email: null, displayName: session.user.displayName, role: "CUSTOMER", firebaseToken: token, tokenExpiresAt: session.expiresAt, sessionId: session.sessionId, deviceId: session.deviceId, profile: null },
    "zoassist-cart": { serviceAreaId: "greater-noida", items: [{ serviceId: "cleaning-regular", taskOptionId: "6afea0e757174ca175eebbc1", qty: 1, addOnIds: [] }], specialInstructions: "" },
    "zoassist-checkout": { address, slot: { id: "instant", date: today, windowStart: "", windowEnd: "", isInstant: true, bookingType: "INSTANT" }, poolId: null, poolCommitmentId: null, isPrioritySlot: false },
    "zoassist-location": { selectedAddress: address, savedAddresses: [address], serviceability: { serviceable: true, serviceAreaId: "greater-noida" }, activeServiceArea: area },
  };
  await evaluate(s, `(() => { const st = ${JSON.stringify(stores)}; localStorage.clear(); for (const [k, v] of Object.entries(st)) localStorage.setItem(k, JSON.stringify({ state: v, version: 0 })); return true; })()`);
  await s.send("Page.navigate", { url: APP + "/checkout/review" });

  if (scenario === "unavailable") {
    check("review shows payment unavailable up front", await waitForText(/Online payment isn.t available/));
    await shot("A1-review-payment-unavailable");
    const btn = await evaluate(s, `(() => { const b=[...document.querySelectorAll('[role=button]')].find(e=>/Online payment unavailable/.test(e.innerText)); return b ? { disabled: b.getAttribute('aria-disabled') } : null })()`);
    check("Confirm button is disabled and says why", btn && btn.disabled === "true", JSON.stringify(btn));
    await click("Online payment unavailable").catch(() => {});
    await sleep(1500);
    const after = (await api("/v1/bookings")).data?.length ?? 0;
    check("no booking was created", after === before, `${before} → ${after}`);
  } else {
    check("review shows real quote total", await waitForText(/Confirm & Pay · ₹168/));
    check("sandbox disclosure is shown next to the pay button", /Test payment \(Razorpay sandbox\)/.test(await textOnPage()));
    await shot("B1-review-ready");

    // 1) Double-tap Confirm & Pay (two real clicks ~40 ms apart), then close the gateway.
    const c1 = await click("Confirm & Pay");
    check("Confirm & Pay hit-test", c1.hitOk);
    await sleep(40);
    for (const type of ["mousePressed", "mouseReleased"]) {
      await s.send("Input.dispatchMouseEvent", { type, x: c1.x, y: c1.y, button: "left", clickCount: 1 });
    }
    check("payment window opened", await waitForText(/LOCAL STUB GATEWAY/));
    await sleep(800);
    const modals = await evaluate(s, "document.querySelectorAll('#stub-rzp').length");
    check("double tap opened exactly one payment window", modals === 1, `${modals} window(s)`);
    await shot("B2-gateway-open");
    await click("#stub-close");
    check("cancel → 'Payment not completed', not success", await waitForText(/Payment not completed/));
    check("cancel → stays on review (no confirmation screen)", !/\/checkout\/confirmation/.test(await evaluate(s, "location.pathname")));
    await shot("B3-cancelled-card");
    let bookings = (await api("/v1/bookings")).data || [];
    const created = bookings.find((b) => !b.__seen && (b.status === "PENDING_PAYMENT"));
    check("booking exists and is PENDING_PAYMENT after cancel", created && created.status === "PENDING_PAYMENT", created?.bookingId || created?.id);
    const bookingId = created?.bookingId || created?.id;

    // 2) Retry the SAME booking; the bank declines; close.
    await click("Try payment again ·");
    check("retry reopens gateway", await waitForText(/LOCAL STUB GATEWAY/));
    await click("#stub-decline");
    await sleep(600);
    await click("#stub-close");
    check("decline → reason shown, not success", await waitForText(/Stub bank declined this payment/));
    await shot("B4-declined-card");

    // 3) Retry again and pay; a webhook for the same capture races the client verification.
    await evaluate(s, "window.__stubWebhook = true");
    await click("Try payment again ·");
    await waitForText(/LOCAL STUB GATEWAY/);
    await click("#stub-pay");
    let path1 = "";
    for (let i = 0; i < 60 && !/\/checkout\/confirmation/.test(path1); i++) {
      await sleep(250);
      path1 = await evaluate(s, "location.pathname");
    }
    check("paid → confirmation screen (only after server verification)", /\/checkout\/confirmation/.test(path1), path1);
    await sleep(1500);
    await shot("B5-confirmation");

    const pay = (await api(`/v1/payments/${bookingId}`)).data;
    check("server: payment CAPTURED", pay?.status === "CAPTURED", JSON.stringify({ status: pay?.status, amountPaise: pay?.amountPaise }));
    const all = (await api("/v1/bookings")).data || [];
    const mine = all.find((b) => (b.bookingId || b.id) === bookingId);
    check("server: booking confirmed", ["CONFIRMED", "PARTNER_ASSIGNED"].includes(mine?.status), mine?.status);
    const stubLog = await fetch(STUB + "/stub/log").then((r) => r.json());
    const ordersForBooking = stubLog.orders.filter((o) => o.receipt === bookingId);
    check("exactly one gateway order for the booking across 3 attempts", ordersForBooking.length === 1, JSON.stringify(ordersForBooking));
    check("only one new booking across all retries", all.length === before + 1, `${before} → ${all.length}`);
    fs.writeFileSync(path.join(outDir, "B-stub-gateway-log.json"), JSON.stringify(stubLog, null, 2));
  }

  check("no uncaught page exceptions", events.exceptions.length === 0, events.exceptions.slice(0, 2).join(" | "));
  fs.writeFileSync(path.join(outDir, `${scenario}-results.json`), JSON.stringify({ scenario, at: new Date().toISOString(), results, events }, null, 2));
  s.close();
  s.proc.kill();
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
