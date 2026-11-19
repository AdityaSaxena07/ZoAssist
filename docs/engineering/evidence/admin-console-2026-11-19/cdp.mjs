// Minimal Chrome DevTools Protocol driver (no dependencies; Node >= 22 global WebSocket).
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

export async function launch({ port = 9333, profileDir }) {
  fs.mkdirSync(profileDir, { recursive: true });
  const proc = spawn(CHROME, [
    "--headless=new",
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-gpu",
    "about:blank",
  ], { stdio: "ignore" });
  let wsUrl;
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await r.json();
      const page = list.find((t) => t.type === "page");
      if (page) { wsUrl = page.webSocketDebuggerUrl; break; }
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  if (!wsUrl) throw new Error("Chrome did not expose a page target");
  const session = await connect(wsUrl);
  session.proc = proc;
  return session;
}

async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const pending = new Map();
  const listeners = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
    } else if (msg.method) {
      (listeners.get(msg.method) || []).forEach((fn) => fn(msg.params));
    }
  };
  const s = {
    send(method, params = {}) {
      return new Promise((res, rej) => {
        const mid = ++id;
        pending.set(mid, { res, rej });
        ws.send(JSON.stringify({ id: mid, method, params }));
      });
    },
    on(method, fn) {
      if (!listeners.has(method)) listeners.set(method, []);
      listeners.get(method).push(fn);
    },
    close() { try { ws.close(); } catch {} },
  };
  return s;
}

/** Attach collectors; returns an `events` object that accumulates diagnostics. */
export async function instrument(s) {
  const events = { console: [], exceptions: [], csp: [], network: [], securityLog: [] };
  await s.send("Page.enable");
  await s.send("Runtime.enable");
  await s.send("Log.enable");
  await s.send("Network.enable");
  // Injected via CDP => not subject to page CSP. Records every CSP violation the page triggers.
  await s.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `window.__cspViolations = [];
      document.addEventListener('securitypolicyviolation', (e) => {
        window.__cspViolations.push({ directive: e.violatedDirective, blocked: e.blockedURI, sample: e.sample, line: e.lineNumber });
      });`,
  });
  s.on("Runtime.consoleAPICalled", (p) => {
    if (p.type === "error" || p.type === "warning") {
      events.console.push({ type: p.type, text: p.args.map((a) => a.value ?? a.description ?? "").join(" ").slice(0, 300) });
    }
  });
  s.on("Runtime.exceptionThrown", (p) => {
    events.exceptions.push((p.exceptionDetails.exception?.description || p.exceptionDetails.text || "").slice(0, 400));
  });
  s.on("Log.entryAdded", (p) => {
    const e = p.entry;
    if (e.source === "security" || /Content Security Policy/i.test(e.text)) events.securityLog.push(e.text.slice(0, 300));
    else if (e.level === "error") events.console.push({ type: "log-error", text: e.text.slice(0, 300) });
  });
  const reqs = new Map();
  s.on("Network.requestWillBeSent", (p) => reqs.set(p.requestId, { url: p.request.url, method: p.request.method }));
  s.on("Network.responseReceived", (p) => {
    if (p.response.status >= 400) {
      const r = reqs.get(p.requestId) || {};
      events.network.push({ status: p.response.status, method: r.method, url: p.response.url });
    }
  });
  s.on("Network.loadingFailed", (p) => {
    const r = reqs.get(p.requestId) || {};
    if (!p.canceled) events.network.push({ status: "FAILED", method: r.method, url: r.url, error: p.errorText });
  });
  return events;
}

export async function evaluate(s, expression) {
  const r = await s.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error("eval failed: " + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result.value;
}

export async function navigate(s, url) {
  const loaded = new Promise((res) => s.on("Page.loadEventFired", res));
  await s.send("Page.navigate", { url });
  await loaded;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function viewport(s, width, height, mobile = false) {
  await s.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
}

export async function screenshot(s, file, { fullPage = false } = {}) {
  const params = { format: "png" };
  if (fullPage) {
    const m = await s.send("Page.getLayoutMetrics");
    params.clip = { x: 0, y: 0, width: m.cssContentSize.width, height: Math.min(m.cssContentSize.height, 6000), scale: 1 };
    params.captureBeyondViewport = true;
  }
  const { data } = await s.send("Page.captureScreenshot", params);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from(data, "base64"));
}
