// Phase B mutation flows through the real UI against the isolated zoassist_e2e backend.
// Every UI action is verified independently through the admin API.
import { launch, instrument, navigate, evaluate, sleep, screenshot, viewport } from "./cdp.mjs";
const base = process.argv[2] || "http://127.0.0.1:4200";
const out = process.argv[3] || "./out-flows";
const KEY = process.env.ADMIN_API_KEY;
const api = async (p, o = {}) => {
  const r = await fetch(base + p, { ...o, headers: { "content-type": "application/json", "x-admin-key": KEY, ...(o.headers || {}) } });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const results = [];
const check = (name, ok, detail) => { results.push({ name, ok: Boolean(ok), detail }); };

const s = await launch({ port: 9336, profileDir: out + "/profile" });
const ev = await instrument(s);
await viewport(s, 1440, 900);
await navigate(s, base + "/admin/");
await sleep(1500);

const go = async (route) => { await evaluate(s, `location.hash = '#/${route}'`); await waitNoSkeleton(); };
async function waitNoSkeleton() { for (let i = 0; i < 50; i++) { await sleep(120); if (!(await evaluate(s, `document.querySelectorAll('#view .skeleton, #drawer-body .skeleton').length`))) return; } }
async function waitFor(expr, ms = 8000) { const t = Date.now(); while (Date.now() - t < ms) { if (await evaluate(s, `!!(${expr})`)) return true; await sleep(120); } return false; }
const click = (sel) => evaluate(s, `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('missing ' + ${JSON.stringify(sel)}); e.click(); return true; })()`);
const fill = (name, value) => evaluate(s, `(() => { const e = document.querySelector('#dialog-layer [name="${name}"]'); if (!e) throw new Error('no field ${name}'); if (e.type === 'checkbox') e.checked = ${JSON.stringify(Boolean(value))}; else e.value = ${JSON.stringify(String(value))}; e.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
const lastToast = () => evaluate(s, `[...document.querySelectorAll('#toasts .toast')].map(t => t.textContent.trim()).pop() || ''`);
async function submitDialog() {
  await click("#dialog-submit");
  const closed = await waitFor(`!document.getElementById('dialog-layer')`);
  const err = closed ? "" : await evaluate(s, `document.getElementById('dialog-error')?.textContent || ''`);
  return { closed, err };
}

// A. Cancel a confirmed booking through "Change status"
{
  const list = await api("/v1/admin/bookings?status=CONFIRMED&limit=5");
  const b = (list.body.data || [])[0];
  if (!b) check("A cancel booking", false, "no CONFIRMED booking in e2e data");
  else {
    await go("bookings");
    await evaluate(s, `document.querySelector('[data-change-action="bookingStatus"]').value='CONFIRMED'; document.querySelector('[data-change-action="bookingStatus"]').dispatchEvent(new Event('change',{bubbles:true}))`);
    await waitNoSkeleton();
    await click(`#bk-table tr[data-args*="${b.bookingId}"]`);
    await waitFor(`document.querySelector('#drawer-foot [data-action="bookingStatusDialog"]')`);
    const offered = await evaluate(s, `JSON.parse(document.querySelector('#drawer-foot [data-action="bookingStatusDialog"]').dataset.args)[2]`);
    await click('#drawer-foot [data-action="bookingStatusDialog"]');
    await waitFor(`document.getElementById('dialog-layer')`);
    const options = await evaluate(s, `[...document.querySelectorAll('#dialog-layer select[name=status] option')].map(o => o.value)`);
    await fill("status", "CANCELLED"); await fill("note", "QA: customer called to cancel");
    const r = await submitDialog();
    const after = await api(`/v1/admin/bookings/${b.bookingId}`);
    await waitNoSkeleton();
    await screenshot(s, `${out}/A-cancelled-drawer.png`);
    check("A cancel booking via UI", r.closed && after.body.data.booking.status === "CANCELLED" && JSON.stringify(options) === JSON.stringify(offered),
      { bookingId: b.bookingId, offered: options, server: after.body.data.booking.status, toast: await lastToast(), err: r.err });
  }
}

// B. Refund with a double-click attempt — exactly one refund must be recorded
{
  const pays = await api("/v1/admin/payments?status=CAPTURED&limit=5");
  const p = (pays.body.data || []).find((x) => !["PROCESSING", "COMPLETED"].includes(x.refundStatus));
  if (!p) check("B refund", false, "no CAPTURED payment in e2e data");
  else {
    await go("finance");
    await click(`#fn-payments [data-action="bookingRefund"][data-args*="${p.bookingId}"]`);
    await waitFor(`document.getElementById('dialog-layer')`);
    await fill("reason", "QA: service not delivered");
    await evaluate(s, `(() => { const b = document.getElementById('dialog-submit'); b.click(); b.click(); b.click(); })()`);
    await waitFor(`!document.getElementById('dialog-layer')`);
    await sleep(800);
    const audit = await api(`/v1/admin/audit-logs?action=PAYMENT_REFUNDED&limit=100`);
    const n = (audit.body.data || []).filter((l) => l.details && l.details.bookingId === p.bookingId).length;
    const pay = await api(`/v1/admin/payments?bookingId=${encodeURIComponent(p.bookingId)}`);
    check("B refund once despite triple click", n === 1 && pay.body.data[0].status === "REFUNDED", { bookingId: p.bookingId, auditEntries: n, paymentStatus: pay.body.data[0].status, refundId: pay.body.data[0].refundId, toast: await lastToast() });
    await go("refunds");
    await screenshot(s, `${out}/B-refunds-view.png`);
    check("B refund visible in Refunds view", await evaluate(s, `document.getElementById('rf-table').textContent.includes(${JSON.stringify(p.bookingId)})`), {});
  }
}

// C. Onboard a partner (even if APPROVED were requested, server puts it under review), then approve via drawer
{
  await go("partners");
  await click('[data-action="partnerOnboard"]');
  await waitFor(`document.getElementById('dialog-layer')`);
  const name = "QA Partner " + Date.now().toString(36);
  await fill("fullName", name); await fill("phone", "+919800011122"); await fill("zones", "greater-noida");
  const r = await submitDialog();
  await sleep(400);
  const found = await api(`/v1/admin/partners?search=${encodeURIComponent(name)}`);
  const p = (found.body.data || [])[0];
  check("C onboard partner enters review", r.closed && p && p.verificationStatus === "UNDER_REVIEW", { uid: p && p.uid, status: p && p.verificationStatus, err: r.err });
  if (p) {
    await go("partners");
    await evaluate(s, `(() => { const i = document.querySelector('[data-input-action="partnerSearch"]'); i.value = ${JSON.stringify(name)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await sleep(700); await waitNoSkeleton();
    await click(`#pt-table tr[data-args*="${p.uid}"]`);
    await waitFor(`document.querySelector('#drawer-foot [data-action="partnerTransition"]')`);
    await click('#drawer-foot [data-action="partnerTransition"]');
    await waitFor(`document.getElementById('dialog-layer')`);
    const opts = await evaluate(s, `[...document.querySelectorAll('#dialog-layer select[name=status] option')].map(o => o.value)`);
    await fill("status", "APPROVED"); await fill("notes", "QA: documents checked");
    const r2 = await submitDialog();
    await sleep(500);
    const after = await api(`/v1/admin/partners/${p.uid}/kyc`);
    await screenshot(s, `${out}/C-partner-drawer.png`);
    check("C approve via state machine", r2.closed && after.body.data.partner.verificationStatus === "APPROVED", { offered: opts, server: after.body.data.partner.verificationStatus, err: r2.err });
  }
}

// D. Coupon with anti-abuse rules — fields must persist (previously dropped by a shadowing route)
{
  await go("promotions");
  await click('[data-action="couponCreate"]');
  await waitFor(`document.getElementById('dialog-layer')`);
  const code = "QA" + Date.now().toString(36).toUpperCase().slice(-6);
  await fill("code", code); await fill("description", "QA first-order 20%"); await fill("value", "20"); await fill("cap", "150.50");
  await fill("min", "299"); await fill("perUser", "2"); await fill("firstTime", true); await fill("designated", true);
  const r = await submitDialog();
  await sleep(400);
  const list = await api("/v1/admin/coupons");
  const c = (list.body.data || []).find((x) => x.code === code);
  check("D coupon persists anti-abuse rules", r.closed && c && c.firstTimeUserOnly === true && c.requiresDesignatedDevice === true && c.perUserLimit === 2 && c.maxDiscountPaise === 15050 && c.minOrderPaise === 29900,
    { code, firstTimeUserOnly: c && c.firstTimeUserOnly, requiresDesignatedDevice: c && c.requiresDesignatedDevice, perUserLimit: c && c.perUserLimit, maxDiscountPaise: c && c.maxDiscountPaise, minOrderPaise: c && c.minOrderPaise, err: r.err });
  // Validation: a bad code must be rejected client-side without a request.
  await click('[data-action="couponCreate"]');
  await waitFor(`document.getElementById('dialog-layer')`);
  await fill("code", "x"); await fill("description", "bad"); await fill("value", "10");
  const bad = await submitDialog();
  await screenshot(s, `${out}/D-coupon-validation.png`);
  check("D invalid coupon blocked with message", !bad.closed && /Code must be/.test(bad.err), { err: bad.err });
  await click('#dialog-layer .dialog-foot [data-action="closeDialog"]');
}

// E. Pricing — exact paise
{
  const svc = (await api("/v1/admin/services")).body.data.find((x) => (x.taskOptions || []).length);
  const opt = svc.taskOptions[0];
  const newPaise = opt.unitPaise + 101; // +₹1.01
  await go("pricing");
  await evaluate(s, `(() => { const sel = document.querySelector('[data-change-action="pricingService"]'); sel.value = ${JSON.stringify(svc.slug)}; sel.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await sleep(200);
  await evaluate(s, `document.querySelector('input[name="opt:${opt._id}"]').value = ${JSON.stringify((newPaise / 100).toFixed(2))}`);
  await click('#pr-card button[type=submit]');
  await sleep(1200);
  const after = (await api("/v1/admin/services")).body.data.find((x) => x.slug === svc.slug).taskOptions.find((o) => o._id === opt._id);
  check("E price saved as exact integer paise", after.unitPaise === newPaise, { slug: svc.slug, before: opt.unitPaise, after: after.unitPaise, toast: await lastToast() });
  // restore
  await api(`/v1/admin/services/${svc.slug}/pricing`, { method: "PUT", body: JSON.stringify({ options: [{ id: opt._id, unitPaise: opt.unitPaise }] }) });
}

// F. Payouts — generate, then settle with a UTR
{
  await go("finance");
  await click('[data-action="payoutGenerate"]');
  await waitFor(`document.getElementById('dialog-layer')`);
  await submitDialog();
  await sleep(1000);
  const gen = await api("/v1/admin/payouts?status=PENDING&limit=5");
  const po = (gen.body.data || [])[0];
  check("F payouts generated from completed jobs", Boolean(po), { pending: (gen.body.data || []).length, toast: await lastToast() });
  if (po) {
    await go("finance");
    await click(`[data-action="payoutSettle"][data-args*="${po.payoutId}"]`);
    await waitFor(`document.getElementById('dialog-layer')`);
    await fill("utr", "UTRQA20261119001");
    const r = await submitDialog();
    await sleep(500);
    const after = await api(`/v1/admin/payouts?partnerUid=${po.partnerUid}`);
    const settled = after.body.data.find((x) => x.payoutId === po.payoutId);
    await go("finance");
    await screenshot(s, `${out}/F-finance.png`);
    check("F payout settled with UTR (console field accepted)", r.closed && settled.status === "PAID" && settled.utr === "UTRQA20261119001", { payoutId: po.payoutId, status: settled.status, utr: settled.utr, err: r.err });
  }
}

// G. Service area pause then resume
{
  const area = (await api("/v1/admin/service-areas")).body.data.find((a) => !a.isPaused);
  await go("areas");
  await click(`[data-action="areaUpdate"][data-args*='"isPaused",true'][data-args*="${area.cityId}"]`);
  await sleep(1000);
  const paused = (await api("/v1/admin/service-areas")).body.data.find((a) => a.cityId === area.cityId).isPaused;
  await waitNoSkeleton();
  await click(`[data-action="areaUpdate"][data-args*='"isPaused",false'][data-args*="${area.cityId}"]`);
  await sleep(1000);
  const resumed = (await api("/v1/admin/service-areas")).body.data.find((a) => a.cityId === area.cityId).isPaused;
  check("G area pause/resume round trip", paused === true && resumed === false, { cityId: area.cityId, paused, resumed });
}

// H. Audit trail shows the actions above, and the audit drawer opens
{
  await go("audit");
  const rows = await evaluate(s, `document.querySelectorAll('#au-table tbody tr').length`);
  await click('#au-table tr.row-link');
  await waitFor(`document.querySelector('.drawer')`);
  await screenshot(s, `${out}/H-audit-drawer.png`);
  const txt = await evaluate(s, `document.querySelector('.drawer').textContent`);
  check("H audit trail records UI actions", rows >= 5 && /Before|After|Details/.test(txt), { rows });
  await evaluate(s, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
}

// I. Sign out returns to the gate; signing in with a wrong key is rejected
{
  await click('[data-action="signOut"]');
  await sleep(300);
  const gate = await evaluate(s, `!document.getElementById('gate').hidden && document.getElementById('app').hidden`);
  await evaluate(s, `document.getElementById('gate-key').value = 'not-a-valid-admin-key-0000'`);
  await click('#gate-form button[type=submit]');
  await sleep(800);
  const rejected = await evaluate(s, `!document.getElementById('gate').hidden && document.getElementById('gate-error').textContent`);
  await screenshot(s, `${out}/I-gate-rejected.png`);
  check("I sign-out and bad key rejected", gate && /rejected|expired/i.test(String(rejected)), { gate, rejected });
}

const csp = await evaluate(s, `window.__cspViolations`);
console.log(JSON.stringify({ results, cspViolationCount: csp.length, exceptions: ev.exceptions, consoleErrors: ev.console, network: ev.network }, null, 2));
s.close(); s.proc.kill();
