// Admin Settings + global search + customer consumption, browser E2E (TSK-PAYMENT-WORKER-UX-001 P3/P4).
// Admin console served by the QA backend (:4100, zoassist_e2e). Customer web app (:8081) with its
// :4000 API calls rewritten to :4100. Real pointer/keyboard input only.
import fs from "node:fs";
import path from "node:path";
import { launch, instrument, evaluate } from "../admin-console-2026-11-19/cdp.mjs";

const outDir = process.argv[2] || ".";
const ADMIN = "http://localhost:4100/admin/";
const QA = "http://127.0.0.1:4100";
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  // Dev-only admin key, exactly as the console itself obtains it (never printed).
  const cfg = await fetch(`${QA}/admin/config.js`).then((r) => r.text());
  const adminKey = JSON.parse(cfg.replace(/^window\.__ADMIN_KEY__ = /, "").replace(/;\s*$/, ""));
  const settings = async () => new Map(((await fetch(`${QA}/v1/admin/settings`, { headers: { "x-admin-key": adminKey } }).then((r) => r.json())).data || []).map((s) => [s.key, s]));
  // Every change states the version it edits (required by the API).
  const adminPut = async (body) => {
    const m = await settings();
    const expectedVersions = Object.fromEntries(Object.keys(body.changes).map((k) => [k, m.get(k)?.version ?? 0]));
    return fetch(`${QA}/v1/admin/settings`, { method: "PUT", headers: { "content-type": "application/json", "x-admin-key": adminKey }, body: JSON.stringify({ ...body, expectedVersions }) }).then((r) => r.json());
  };
  // Start from defaults for the keys this run touches.
  const s0 = await settings();
  if (s0.get("ops.announcement.enabled").value || s0.get("ops.announcement.message").value) {
    await adminPut({ changes: { "ops.announcement.enabled": false, "ops.announcement.message": "" } });
  }

  const s = await launch({ port: 9343, profileDir: path.join(outDir, ".chrome-profile-admin") });
  const events = await instrument(s);
  const shot = async (name) => {
    const { data } = await s.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(outDir, `${name}.png`), Buffer.from(data, "base64"));
  };
  const text = () => evaluate(s, "document.body.innerText").catch(() => "");
  const waitText = async (re, ms = 15000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (re.test(await text())) return true;
      await sleep(200);
    }
    return false;
  };
  const pointAt = async (expr) => {
    const box = await evaluate(s, `(() => { const el = ${expr}; if (!el) return null; el.scrollIntoView({block:'center'}); const r = el.getBoundingClientRect(); const x=r.left+r.width/2, y=r.top+r.height/2; const hit=document.elementFromPoint(x,y); return {x,y,hitOk: !!hit && (el===hit || el.contains(hit) || hit.contains(el))}; })()`);
    if (!box) throw new Error(`no element: ${expr}`);
    for (const type of ["mousePressed", "mouseReleased"]) await s.send("Input.dispatchMouseEvent", { type, x: box.x, y: box.y, button: "left", clickCount: 1 });
    return box;
  };
  const byText = (sel, t) => `[...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.innerText.trim().includes(${JSON.stringify(t)}) && e.getBoundingClientRect().width > 0)`;
  const typeIn = async (expr, value) => {
    await pointAt(expr);
    await evaluate(s, `(() => { const el = ${expr}; el.select && el.select(); return true; })()`);
    await s.send("Input.insertText", { text: value });
  };

  // ── 1. Settings page (desktop) ──
  await s.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await s.send("Page.navigate", { url: `${ADMIN}#/settings` });
  check("settings page renders the registry", await waitText(/Show customer announcement/));
  check("each setting says where it is used", /Used by: Customer app home screen/.test(await text()));
  await shot("S1-admin-settings");

  const c1 = await pointAt(`document.querySelector('input[name="ops.announcement.enabled"]')`);
  check("announcement toggle hit-test", c1.hitOk);
  await typeIn(`document.querySelector('input[name="ops.announcement.message"]')`, "Heavy rain in Greater Noida today: arrivals may take a little longer.");
  await pointAt(byText("button", "Review changes"));
  check("review dialog lists the diff", await waitText(/Apply 2 changes\?/));
  check("diff shows before → after", /Off\s*→\s*On/.test(await text()));
  await sleep(600); // let the dialog finish its open animation before capturing
  await shot("S2-admin-settings-review");
  await typeIn(`document.querySelector('#dlg-reason')`, "Weather advisory (QA)");
  await pointAt(byText("button", "Apply changes"));
  check("apply → success toast", await waitText(/Applied 2 setting changes/));
  await sleep(1200);
  check("change history shows the reason", /Reason: Weather advisory \(QA\)/.test(await text()));
  await shot("S3-admin-settings-applied");
  const s1 = await settings();
  check("server stored the change (version 1, audited)", s1.get("ops.announcement.enabled").value === true && s1.get("ops.announcement.message").version >= 1);

  // ── 2. Client-side validation blocks a bad value before any request ──
  await typeIn(`document.querySelector('input[name="checkout.paymentHoldMinutes"]')`, "99");
  const holdValue = await evaluate(s, `document.querySelector('input[name="checkout.paymentHoldMinutes"]').value`);
  const reviewHit = await pointAt(byText("button", "Review changes"));
  check("Review button is not covered (e.g. by a toast) right after a save", reviewHit.hitOk);
  const refused = await waitText(/Payment hold \(minutes\) must be a whole number between 5 and 30/);
  const toasts = await evaluate(s, "(document.getElementById('toasts')||{}).innerText || ''");
  check("out-of-range hold is refused with a clear message", refused, `typed value=${holdValue}; toasts=${JSON.stringify(toasts).slice(0, 160)}`);
  await shot("S4-admin-settings-invalid");
  check("nothing invalid was stored", (await settings()).get("checkout.paymentHoldMinutes").value === 10);

  // ── 3. Global search ──
  await s.send("Page.navigate", { url: `${ADMIN}#/overview` });
  await waitText(/Overview/);
  await sleep(800);
  await s.send("Input.dispatchKeyEvent", { type: "keyDown", key: "/", text: "/" });
  await s.send("Input.dispatchKeyEvent", { type: "keyUp", key: "/" });
  const focused = await evaluate(s, "document.activeElement && document.activeElement.id");
  check("'/' focuses global search", focused === "gsearch-input", String(focused));
  await s.send("Input.insertText", { text: "Meera" });
  check("search finds the demo specialist, labelled DEMO", await waitText(/Specialists[\s\S]*Meera \(Demo\)[\s\S]*DEMO/i));
  await shot("S5-admin-global-search");
  await pointAt(byText(".gs-item", "Meera"));
  check("selecting a result opens the specialist drawer", await waitText(/partner-demo-worker|Verified synthetic|DEMO account seeded/i));
  await sleep(800);
  await shot("S6-admin-search-partner-drawer");

  // ── 4. Responsive settings (phone width) ──
  await s.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await s.send("Page.navigate", { url: `${ADMIN}#/settings` });
  await waitText(/Show customer announcement/);
  await sleep(600);
  const overflow = await evaluate(s, "document.documentElement.scrollWidth - window.innerWidth");
  check("settings has no horizontal overflow at 390px", overflow <= 1, `${overflow}px`);
  await shot("S7-admin-settings-phone");

  // ── 5. Customer app picks up the announcement (no deploy) ──
  await s.send("Fetch.enable", { patterns: [{ urlPattern: "*localhost:4000/*" }] });
  s.on("Fetch.requestPaused", (p) => s.send("Fetch.continueRequest", { requestId: p.requestId, url: p.request.url.replace("localhost:4000", "127.0.0.1:4100") }).catch(() => {}));
  const post = (p, b) => fetch(QA + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).then((r) => r.json());
  await post("/v1/auth/otp/request", { phone: "+919999999999" });
  const sess = (await post("/v1/auth/otp/verify", { phone: "+919999999999", otp: "123456", deviceId: "qa-cdp-settings" })).data;
  await s.send("Page.navigate", { url: "http://localhost:8081/" });
  await sleep(2000);
  const address = { id: "qa-addr-1", label: "Home", flatOrHouse: "B-704", locality: "Alpha 1", city: "Greater Noida", state: "Uttar Pradesh", pinCode: "201310", latitude: 28.474, longitude: 77.503 };
  const st = {
    "zoassist-auth": { uid: sess.user.uid, phone: sess.user.phone, email: null, displayName: sess.user.displayName, role: "CUSTOMER", firebaseToken: sess.token, tokenExpiresAt: sess.expiresAt, sessionId: sess.sessionId, deviceId: sess.deviceId, profile: null },
    "zoassist-location": { selectedAddress: address, savedAddresses: [address], serviceability: { serviceable: true, serviceAreaId: "greater-noida" }, activeServiceArea: { id: "greater-noida", cityId: "greater-noida", displayName: "Greater Noida", isActive: true, boundingBox: { swLat: 28.43, swLng: 77.48, neLat: 28.65, neLng: 77.62 } } },
  };
  await evaluate(s, `(() => { localStorage.clear(); for (const [k, v] of Object.entries(${JSON.stringify(st)})) localStorage.setItem(k, JSON.stringify({ state: v, version: 0 })); return true; })()`);
  await s.send("Page.navigate", { url: "http://localhost:8081/home" });
  check("customer home shows the operator announcement", await waitText(/Heavy rain in Greater Noida today/, 20000));
  await sleep(1000);
  await shot("S8-customer-home-announcement");

  // Leave the QA database at defaults.
  await adminPut({ changes: { "ops.announcement.enabled": false, "ops.announcement.message": "" }, reason: "QA cleanup" });

  check("no uncaught page exceptions", events.exceptions.length === 0, events.exceptions.slice(0, 2).join(" | "));
  check("no CSP violations", events.securityLog.length === 0, events.securityLog.slice(0, 2).join(" | "));
  fs.writeFileSync(path.join(outDir, "admin-settings-results.json"), JSON.stringify({ at: new Date().toISOString(), results, events }, null, 2));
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
