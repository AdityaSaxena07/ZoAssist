// Phase B sweep: every route at three viewports + every drawer/dialog opener (no submissions).
import { launch, instrument, navigate, evaluate, sleep, screenshot, viewport } from "./cdp.mjs";
const base = process.argv[2] || "http://127.0.0.1:4200";
const out = process.argv[3] || "./out-phaseB";
const ROUTES = ["overview", "bookings", "live", "customers", "partners", "support", "catalogue", "pricing", "plans", "areas", "finance", "refunds", "promotions", "banners", "security", "audit", "system"];

const s = await launch({ port: 9335, profileDir: out + "/profile" });
const ev = await instrument(s);
const report = { routes: [], overlays: [], viewports: [] };

async function settle() {
  for (let i = 0; i < 40; i++) {
    const busy = await evaluate(s, `document.querySelectorAll('#view .skeleton').length`);
    if (!busy) return true;
    await sleep(150);
  }
  return false;
}
async function inspect(route) {
  return evaluate(s, `(() => {
    const v = document.getElementById('view');
    return {
      title: document.getElementById('page-title').textContent,
      active: document.querySelector('.nav-item[aria-current="page"]')?.textContent.trim(),
      junk: (v.innerText.match(/\\[object Object\\]|\\bundefined\\b|\\bNaN\\b/g) || []).length,
      errorStates: [...v.querySelectorAll('.state.error')].map(e => e.textContent.replace(/\\s+/g,' ').trim().slice(0,140)),
      skeletons: v.querySelectorAll('.skeleton').length,
      rows: v.querySelectorAll('tbody tr').length,
      actions: v.querySelectorAll('[data-action]').length,
      overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
      sync: document.querySelector('#chip-sync .label')?.textContent,
      api: document.getElementById('chip-api').dataset.state,
      db: document.querySelector('#chip-db .label')?.textContent,
    };
  })()`);
}

await viewport(s, 1440, 900);
await navigate(s, base + "/admin/");
await sleep(1500);
for (const r of ROUTES) {
  await evaluate(s, `location.hash = '#/${r}'`);
  await sleep(300);
  const settled = await settle();
  await sleep(250);
  const st = await inspect(r);
  report.routes.push({ route: r, settled, ...st });
  await screenshot(s, `${out}/desktop-${r}.png`);
}

// Overlays: open, verify visible, close via Cancel/Close/Escape. Nothing is submitted.
async function overlay(route, selector, kind, name) {
  await evaluate(s, `location.hash = '#/${route}'`);
  await sleep(300); await settle(); await sleep(200);
  const exists = await evaluate(s, `!!document.querySelector(${JSON.stringify(selector)})`);
  if (!exists) { report.overlays.push({ name, opened: false, note: "no trigger (empty data or no permission)" }); return; }
  await evaluate(s, `document.querySelector(${JSON.stringify(selector)}).click()`);
  for (let i = 0; i < 30; i++) {
    const ready = await evaluate(s, `(() => { const b = document.querySelector('${kind === "drawer" ? "#drawer-body" : "#dialog-layer .dialog-body"}'); return !!b && !b.querySelector('.skeleton'); })()`);
    if (ready) break;
    await sleep(150);
  }
  await sleep(200);
  const st = await evaluate(s, `(() => {
    const root = document.querySelector('${kind === "drawer" ? ".drawer" : "#dialog-layer .dialog"}');
    if (!root) return { opened: false };
    const r = root.getBoundingClientRect();
    return { opened: r.width > 0 && r.height > 0, junk: (root.innerText.match(/\\[object Object\\]|\\bundefined\\b|\\bNaN\\b/g) || []).length, title: root.querySelector('h2')?.textContent, errors: [...root.querySelectorAll('.state.error')].map(e => e.textContent.trim().slice(0, 120)),
      footActions: [...root.querySelectorAll('.drawer-foot [data-action], .dialog-foot button')].map(b => b.textContent.trim()) };
  })()`);
  await screenshot(s, `${out}/overlay-${name}.png`);
  if (kind === "dialog") await evaluate(s, `document.querySelector('#dialog-layer [data-action="closeDialog"].btn:not(.btn-icon)').click()`);
  else await evaluate(s, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await sleep(150);
  const closed = await evaluate(s, `!document.querySelector('#overlay-root .drawer') && !document.getElementById('dialog-layer')`);
  report.overlays.push({ name, ...st, closed });
}
await overlay("bookings", "#bk-table tr.row-link", "drawer", "booking-drawer");
await overlay("bookings", "#bk-table tr.row-link", "drawer", "booking-drawer-2");
await overlay("partners", "#pt-table tr.row-link", "drawer", "partner-drawer");
await overlay("customers", "#cu-table tr.row-link", "drawer", "customer-drawer");
await overlay("audit", "#au-table tr.row-link", "drawer", "audit-drawer");
await overlay("promotions", '[data-action="couponRedemptions"]', "drawer", "redemptions-drawer");
await overlay("partners", '[data-action="partnerOnboard"]', "dialog", "onboard-dialog");
await overlay("promotions", '[data-action="couponCreate"]', "dialog", "coupon-dialog");
await overlay("plans", '[data-action="planCreate"]', "dialog", "plan-dialog");
await overlay("areas", '[data-action="areaCreate"]', "dialog", "area-dialog");
await overlay("banners", '[data-action="bannerEdit"]', "dialog", "banner-dialog");
await overlay("catalogue", '[data-action="serviceEdit"]', "dialog", "service-dialog");
await overlay("support", '[data-action="ticketTriage"]', "dialog", "ticket-dialog");
await overlay("finance", '[data-action="payoutGenerate"]', "dialog", "payout-generate-dialog");
await overlay("security", '[data-action="revokeSession"]', "dialog", "revoke-dialog");

// Responsive: tablet and phone.
for (const [name, w, hgt] of [["tablet", 834, 1112], ["phone", 390, 844]]) {
  await viewport(s, w, hgt, name === "phone");
  for (const r of ["overview", "bookings", "live", "finance", "partners"]) {
    await evaluate(s, `location.hash = '#/${r}'`);
    await sleep(300); await settle(); await sleep(250);
    const st = await inspect(r);
    report.viewports.push({ viewport: name, route: r, overflowX: st.overflowX, errorStates: st.errorStates.length });
    await screenshot(s, `${out}/${name}-${r}.png`);
  }
  if (name === "phone") {
    await evaluate(s, `document.querySelector('[data-action="openNav"]').click()`);
    await sleep(300);
    const navOpen = await evaluate(s, `document.getElementById('app').dataset.navOpen`);
    await screenshot(s, `${out}/phone-nav-open.png`);
    await evaluate(s, `document.getElementById('nav-scrim').click()`);
    await sleep(200);
    report.viewports.push({ viewport: "phone", nav: navOpen, navClosed: await evaluate(s, `document.getElementById('app').dataset.navOpen`) });
  }
}

const csp = await evaluate(s, `window.__cspViolations`);
console.log(JSON.stringify({ ...report, cspViolationCount: csp.length, csp: csp.slice(0, 5), securityLog: ev.securityLog.slice(0, 5),
  exceptions: ev.exceptions, consoleErrors: ev.console, network: ev.network }, null, 2));
s.close(); s.proc.kill();
