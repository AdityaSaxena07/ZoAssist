// Visit-pack purchase browser E2E (TSK-PAYMENT-WORKER-UX-001, P0 follow-up 8e4ec90).
// Real customer app (:8081, API → QA backend :4100 on zoassist_e2e) + LOCAL STUB gateway (:4199).
import fs from "node:fs";
import path from "node:path";
import { launch, instrument, evaluate } from "../admin-console-2026-11-19/cdp.mjs";

const outDir = process.argv[2] || ".";
const QA_API = "http://127.0.0.1:4100";
const STUB = "http://127.0.0.1:4199";
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
  const post = (p, b) => fetch(QA_API + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).then((r) => r.json());
  await post("/v1/auth/otp/request", { phone: "+919999999999" });
  const sess = (await post("/v1/auth/otp/verify", { phone: "+919999999999", otp: "123456", deviceId: "qa-cdp-pack" })).data;
  const passes = async () => ((await fetch(QA_API + "/v1/subscriptions/passes/my", { headers: { authorization: `Bearer ${sess.token}` } }).then((r) => r.json())).data || []);
  const before = (await passes()).length;

  const s = await launch({ port: 9345, profileDir: path.join(outDir, ".chrome-profile-pack") });
  const events = await instrument(s);
  const dialogs = [];
  s.on("Page.javascriptDialogOpening", (p) => {
    dialogs.push(p.message);
    s.send("Page.handleJavaScriptDialog", { accept: true }).catch(() => {});
  });
  await s.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await s.send("Fetch.enable", { patterns: [{ urlPattern: "*localhost:4000/*" }, { urlPattern: "https://checkout.razorpay.com/*" }] });
  s.on("Fetch.requestPaused", async (p) => {
    if (p.request.url.startsWith("https://checkout.razorpay.com/")) {
      await s.send("Fetch.fulfillRequest", { requestId: p.requestId, responseCode: 200, responseHeaders: [{ name: "content-type", value: "application/javascript" }], body: Buffer.from(STUB_CHECKOUT_JS).toString("base64") }).catch(() => {});
      return;
    }
    await s.send("Fetch.continueRequest", { requestId: p.requestId, url: p.request.url.replace("localhost:4000", "127.0.0.1:4100") }).catch(() => {});
  });
  const shot = async (name) => {
    const { data } = await s.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(outDir, `${name}.png`), Buffer.from(data, "base64"));
  };
  const text = () => evaluate(s, "document.body.innerText").catch(() => "");
  const waitText = async (re, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (re.test(await text())) return true; await sleep(250); } return false; };
  const click = async (sel, want) => {
    const box = await evaluate(s, `(() => { const want=${JSON.stringify(want)}; const sel=${JSON.stringify(sel)}; const el = sel ? document.querySelector(sel) : [...document.querySelectorAll('[role=button],button,[tabindex]')].filter(e => (e.innerText||'').includes(want) && e.getBoundingClientRect().width>0).sort((a,b)=>(a.innerText||'').length-(b.innerText||'').length)[0]; if(!el) return null; if (!sel) el.scrollIntoView({block:'center', inline:'center'}); const r=el.getBoundingClientRect(); const x=r.left+r.width/2, y=r.top+r.height/2; const hit=document.elementFromPoint(x,y); return {x,y,hit: hit ? (hit.id || hit.tagName) : null, hitOk: !!hit && (el===hit || el.contains(hit))}; })()`);
    if (!box.hitOk) console.log("HIT-MISS", sel || want, JSON.stringify(box));
    if (!box) throw new Error(`nothing to click: ${sel || want}`);
    for (const type of ["mousePressed", "mouseReleased"]) await s.send("Input.dispatchMouseEvent", { type, x: box.x, y: box.y, button: "left", clickCount: 1 });
  };

  await s.send("Page.navigate", { url: "http://localhost:8081/" });
  await sleep(2000);
  const auth = { uid: sess.user.uid, phone: sess.user.phone, email: null, displayName: sess.user.displayName, role: "CUSTOMER", firebaseToken: sess.token, tokenExpiresAt: sess.expiresAt, sessionId: sess.sessionId, deviceId: sess.deviceId, profile: null };
  await evaluate(s, `(() => { localStorage.clear(); localStorage.setItem("zoassist-auth", JSON.stringify({ state: ${JSON.stringify(auth)}, version: 0 })); return true; })()`);
  await s.send("Page.navigate", { url: "http://localhost:8081/plans" });
  check("plans screen renders (no crash)", await waitText(/Plans & Subscriptions/), events.exceptions.slice(0, 1).join(" | ").slice(0, 300));
  await sleep(2500); // let the screen finish loading before tapping the tab
  await click(null, "Visit Pac");
  check("plans screen shows a pack to buy", await waitText(/Activate Pass · ₹/), events.exceptions.slice(0, 1).join(" | ").slice(0, 400));
  await shot("P1-plans");

  await click(null, "Activate Pass · ₹");            // confirm dialog auto-accepted
  check("gateway window opens for the pack at the server price", await waitText(/LOCAL STUB GATEWAY/));
  await shot("P2-pack-gateway");
  await click("#stub-close");
  await sleep(1500);
  check("closing the window activates nothing", (await passes()).length === before, dialogs.slice(-1)[0] || "");
  check("customer is told nothing was charged", dialogs.some((d) => /haven.t been charged/i.test(d)));

  await click(null, "Activate Pass · ₹");
  await waitText(/LOCAL STUB GATEWAY/);
  await click("#stub-pay");
  await sleep(3000);
  const after = await passes();
  check("verified payment activates exactly one pass", after.length === before + 1, `${before} → ${after.length}`);
  check("success shown only after the server activated it", dialogs.some((d) => /Pass activated/.test(d)), dialogs.slice(-1)[0] || "");
  await shot("P3-pack-activated");
  check("no uncaught page exceptions", events.exceptions.length === 0, events.exceptions.slice(0, 2).join(" | "));
  fs.writeFileSync(path.join(outDir, "pack-results.json"), JSON.stringify({ at: new Date().toISOString(), results, dialogs, stubLog: await fetch(STUB + "/stub/log").then((r) => r.json()) }, null, 2));
  s.close();
  s.proc.kill();
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(2); });
