// Worker app origin + DEMO worker browser E2E (TSK-PAYMENT-WORKER-UX-001, P1 + P2).
//
// Worker origin under test: http://localhost:<workerPort> served by scripts/worker-web-proxy.mjs.
// API calls (page host :4000) are rewritten to the QA backend on :4100 (zoassist_e2e).
// Usage: node worker-e2e.mjs <workerPort=8092> <outDir=.>
import fs from "node:fs";
import path from "node:path";
import { launch, instrument, evaluate } from "../admin-console-2026-11-19/cdp.mjs";

const [workerPort = "8092", outDir = "."] = process.argv.slice(2);
const WORKER = `http://localhost:${workerPort}`;
const CUSTOMER = "http://localhost:8081";
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const s = await launch({ port: 9342, profileDir: path.join(outDir, ".chrome-profile-worker") });
  const events = await instrument(s);
  await s.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await s.send("Fetch.enable", { patterns: [{ urlPattern: "*localhost:4000/*" }] });
  s.on("Fetch.requestPaused", (p) =>
    s.send("Fetch.continueRequest", { requestId: p.requestId, url: p.request.url.replace("localhost:4000", "127.0.0.1:4100") }).catch(() => {}),
  );
  // The web Alert polyfill uses window.confirm: accept like a user pressing OK.
  s.on("Page.javascriptDialogOpening", () => s.send("Page.handleJavaScriptDialog", { accept: true }).catch(() => {}));
  const navs = [];
  s.on("Page.frameNavigated", (p) => p.frame.parentId || navs.push(p.frame.url));

  const shot = async (name) => {
    const { data } = await s.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(outDir, `${name}.png`), Buffer.from(data, "base64"));
  };
  const href = () => evaluate(s, "location.href");
  const text = () => evaluate(s, "document.body.innerText").catch(() => "");
  const waitFor = async (fn, ms = 20000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (await fn().catch(() => false)) return true;
      await sleep(250);
    }
    return false;
  };
  const waitHref = (re, ms) => waitFor(async () => re.test(await href()), ms);
  const waitText = (re, ms) => waitFor(async () => re.test(await text()), ms);
  const go = async (url) => {
    await s.send("Page.navigate", { url });
    await sleep(500);
  };
  const click = async (want) => {
    const box = await evaluate(
      s,
      `(() => {
        const want = ${JSON.stringify(want)};
        const cands = [...document.querySelectorAll('[role=button],button,a,[tabindex],input')]
          .filter(e => ((e.innerText || e.getAttribute('aria-label') || e.placeholder || '')).includes(want))
          .filter(e => e.getBoundingClientRect().width > 0);
        cands.sort((a,b) => (a.innerText||'').length - (b.innerText||'').length);
        const el = cands[0];
        if (!el) return null;
        el.scrollIntoView({ block: 'center' });
        const r = el.getBoundingClientRect();
        const x = r.left + r.width/2, y = r.top + r.height/2;
        const hit = document.elementFromPoint(x, y);
        return { x, y, hitOk: !!hit && (el === hit || el.contains(hit)) };
      })()`,
    );
    if (!box) throw new Error(`nothing to click: ${want}`);
    for (const type of ["mousePressed", "mouseReleased"]) await s.send("Input.dispatchMouseEvent", { type, x: box.x, y: box.y, button: "left", clickCount: 1 });
    return box;
  };
  const typeInto = async (placeholder, value) => {
    await click(placeholder);
    await s.send("Input.insertText", { text: value });
  };
  const login = async () => {
    await waitText(/Send Verification Code/);
    await typeInto("Enter 10-digit number", "9000000001");
    await click("Send Verification Code");
    const banner = await waitText(/DEMO worker account/);
    await shot("W2-login-otp-demo-hint");
    await typeInto("• • • • • •", "123456");
    await click("Verify & Enter Portal");
    return banner;
  };

  // 1. Entry on the worker origin.
  // Fresh browser profile: no prior session on either origin (storage is per-origin).
  await go(`${WORKER}/`);
  check("worker origin / lands on /partner/login on the SAME origin", await waitHref(new RegExp(`^${WORKER}/partner/login`)), await href());
  await shot("W1-worker-login");
  check("no navigation ever left the worker origin (so far)", !navs.some((u) => /:8081\//.test(u)), navs.join(" → "));

  // 2. Demo login → dashboard.
  check("demo account hint shown after requesting the code", await login());
  check("login redirects to /partner/dashboard on the worker origin (not :8081)", await waitHref(new RegExp(`^${WORKER}/partner/dashboard`)), await href());
  check("dashboard is labelled DEMO", await waitText(/DEMO/));
  await sleep(1500);
  await shot("W3-dashboard");

  // 3. Refresh keeps the session and the origin.
  await s.send("Page.reload");
  await sleep(1500);
  check("refresh stays on worker dashboard", await waitHref(new RegExp(`^${WORKER}/partner/dashboard`)), await href());
  check("refresh keeps the worker session", await waitText(/Meera/));

  // 4. Navigate between worker screens.
  for (const [label, re, name] of [
    ["Earnings", /\/partner\/earnings/, "W4-earnings"],
    ["Job history", /\/partner\/history/, "W5-history"],
  ]) {
    await go(`${WORKER}/partner/dashboard`);
    await waitText(/Meera/);
    await click(label).catch(() => {});
    check(`dashboard → ${label} stays on worker origin`, await waitHref(new RegExp(`^${WORKER}${re.source}`)), await href());
    await sleep(1500);
    await shot(name);
  }

  // 5. Deep links.
  await go(`${WORKER}/partner/schedule`);
  check("deep link /partner/schedule opens in place", await waitHref(new RegExp(`^${WORKER}/partner/schedule`)), await href());
  await sleep(1500);
  await shot("W6-schedule");
  await go(`${WORKER}/partner/active-job?bookingId=BK-DEMOW-TODAY`);
  check("deep link to the active job opens in place", await waitHref(new RegExp(`^${WORKER}/partner/active-job`)), await href());
  await sleep(2000);
  await shot("W7-active-job");

  // 6. A customer-only route on the worker origin returns to the worker app.
  await go(`${WORKER}/home`);
  check("customer route on worker origin → worker dashboard", await waitHref(new RegExp(`^${WORKER}/partner/dashboard`)), await href());

  // 7. Logout → login screen on the worker origin; protected screens then require login.
  await go(`${WORKER}/partner/profile`);
  await waitText(/Log Out of Specialist Account/);
  await click("Log Out of Specialist Account");
  check("logout → /partner/login on worker origin", await waitHref(new RegExp(`^${WORKER}/partner/login`)), await href());
  await go(`${WORKER}/partner/dashboard`);
  check("signed out: dashboard deep link → login", await waitHref(new RegExp(`^${WORKER}/partner/login`), 10000), await href());

  // 8. Log in again.
  await login();
  check("second login → dashboard on worker origin", await waitHref(new RegExp(`^${WORKER}/partner/dashboard`)), await href());

  // 9. Customer origin unaffected (no worker marker, customer routes work).
  await go(`${CUSTOMER}/`);
  await sleep(2500);
  const role = await evaluate(s, "window.__ZOASSIST_APP_ROLE__ || null");
  const custHref = await href();
  check("customer origin is not marked as the worker app", role === null, String(role));
  check("customer origin stays on customer routes", !/\/partner\//.test(custHref) && custHref.startsWith(CUSTOMER), custHref);

  const workerPhase = navs.slice(0, navs.findIndex((u) => u.startsWith(CUSTOMER)));
  check("the whole worker journey never navigated to :8081", workerPhase.length > 0 && !workerPhase.some((u) => u.includes("localhost:8081")), `${workerPhase.length} navigations`);
  check("no uncaught page exceptions", events.exceptions.length === 0, events.exceptions.slice(0, 2).join(" | "));
  fs.writeFileSync(path.join(outDir, "worker-results.json"), JSON.stringify({ at: new Date().toISOString(), WORKER, results, navigations: navs, events }, null, 2));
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
