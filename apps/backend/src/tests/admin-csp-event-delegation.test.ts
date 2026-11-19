/**
 * Admin console CSP compatibility & event-delegation regression suite.
 *
 * Root cause guarded here: the admin page relied on 125 inline `onclick=` attributes while Helmet
 * sends `script-src-attr 'none'`, so every control was silently blocked (111 CSP violations, no
 * navigation). The fix keeps the restrictive policy and moves all behaviour into the external
 * /admin/admin.js runtime, dispatched through an explicit action allowlist.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { createApp } from "../app.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminDir = path.resolve(__dirname, "../admin");
const html = fs.readFileSync(path.join(adminDir, "index.html"), "utf-8");
const runtime = fs.readFileSync(path.join(adminDir, "admin.js"), "utf-8");

function parseCsp(header: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const part of header.split(";")) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name) out[name] = values;
  }
  return out;
}

describe("Admin console — Content-Security-Policy", () => {
  const app = createApp();

  it("serves /admin/ with a script policy that forbids inline script, inline handlers and eval", async () => {
    const res = await request(app).get("/admin/");
    expect(res.status).toBe(200);
    const csp = parseCsp(String(res.headers["content-security-policy"]));
    expect(csp["script-src"]).toContain("'self'");
    expect(csp["script-src"]).not.toContain("'unsafe-inline'");
    expect(csp["script-src"]).not.toContain("'unsafe-eval'");
    expect(csp["script-src"]).not.toContain("https://cdn.jsdelivr.net");
    expect(csp["script-src-attr"]).toEqual(["'none'"]);
    expect(csp["object-src"]).toEqual(["'none'"]);
    expect(csp["frame-ancestors"]).toEqual(["'none'"]);
    expect(csp["base-uri"]).toEqual(["'self'"]);
  });

  it("serves the admin runtime as a same-origin JavaScript file", async () => {
    const res = await request(app).get("/admin/admin.js");
    expect(res.status).toBe(200);
    expect(String(res.headers["content-type"])).toMatch(/javascript/);
    expect(res.text).toContain("const ACTIONS = Object.freeze(");
  });
});

describe("Admin console — static CSP compatibility", () => {
  it("contains no inline event-handler attributes in markup or generated templates", () => {
    const handlerAttr = /\son[a-z]+\s*=\s*["'`]/gi;
    expect(html.match(handlerAttr) ?? []).toEqual([]);
    expect(runtime.match(handlerAttr) ?? []).toEqual([]);
  });

  it("contains no inline <script> blocks — only external same-origin scripts", () => {
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    expect(scripts.length).toBeGreaterThan(0);
    for (const [, attrs, body] of scripts) {
      expect(attrs).toMatch(/\ssrc="\/admin\/[\w.-]+\.js"/);
      expect((body ?? "").trim()).toBe("");
    }
  });

  it("never evaluates strings as code and has no javascript: URLs", () => {
    expect(runtime).not.toMatch(/\beval\s*\(/);
    expect(runtime).not.toMatch(/new\s+Function\s*\(/);
    expect(runtime).not.toMatch(/set(Timeout|Interval)\s*\(\s*["'`]/);
    expect(html + runtime).not.toMatch(/javascript:/i);
  });

  it("has no hard-coded fallback admin key and does not persist the key in localStorage", () => {
    expect(runtime).not.toContain("zoassist-admin-secret");
    expect(runtime).not.toMatch(/localStorage\.setItem/);
  });

  it("binds every declared action to an allowlisted handler (no dead or decorative controls)", () => {
    const declared = new Set([
      ...[...html.matchAll(/data-action="(\w+)"/g)].map((m) => m[1]),
      ...[...runtime.matchAll(/act\('(\w+)'/g)].map((m) => m[1]),
    ]);
    const registry = runtime.slice(runtime.indexOf("const ACTIONS"), runtime.indexOf("const INPUT_ACTIONS"));
    const registered = new Set([...registry.matchAll(/^\s+(\w+):/gm)].map((m) => m[1]));
    expect(declared.size).toBeGreaterThan(40);
    expect([...declared].filter((a) => !registered.has(a))).toEqual([]);
  });
});

// ─── Behaviour in a DOM: delegation, argument safety, honest failure states ──
type Route = (url: string, init: any) => { status: number; body: unknown } | "network-error" | undefined;

class FakeResponse {
  constructor(public status: number, private body: unknown) {}
  get ok() { return this.status >= 200 && this.status < 300; }
  async json() { return this.body; }
  clone() { return new FakeResponse(this.status, this.body); }
}

const HOSTILE_ID = `BK-1'"><img src=x id=pwned>`;

function bootConsole(route: Route) {
  const markup = html.replace(/<script\b[^>]*><\/script>/gi, "");
  const dom = new JSDOM(markup, { url: "http://localhost/admin/", runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window as any;
  const calls: { url: string; method: string }[] = [];
  const alerts: string[] = [];
  const consoleErrors: string[] = [];
  w.alert = (m: string) => alerts.push(String(m));
  w.confirm = () => true;
  w.prompt = () => "test reason";
  w.console.error = (...a: unknown[]) => consoleErrors.push(a.map(String).join(" "));
  w.__ADMIN_KEY__ = "test-key-for-dom-suite";
  w.fetch = async (url: string, init: any = {}) => {
    calls.push({ url, method: init.method || "GET" });
    const hit = route(url, init);
    if (hit === "network-error") throw new TypeError("Failed to fetch");
    if (hit) return new FakeResponse(hit.status, hit.body);
    return new FakeResponse(200, { data: [] });
  };
  w.eval(runtime);
  return { dom, w, doc: w.document as Document, calls, alerts, consoleErrors };
}

const flush = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 5)); };

const bookingsRoute: Route = (url) => {
  if (url.startsWith("/v1/ready")) return { status: 200, body: { status: "ready", checks: { database: { connected: true, pingMs: 2 } } } };
  if (url.startsWith("/v1/admin/bookings?")) {
    return { status: 200, body: { data: [{ bookingId: HOSTILE_ID, status: "CONFIRMED", totalPaise: 34900, items: [], createdAt: new Date().toISOString() }] } };
  }
  return undefined;
};

describe("Admin console — event delegation in a DOM", () => {
  let ctx: ReturnType<typeof bootConsole>;
  afterEach(async () => { await flush(); ctx?.dom.window.close(); });

  it("switches tabs and loads that tab's data when a nav button is clicked", async () => {
    ctx = bootConsole(bookingsRoute);
    await flush();
    const btn = ctx.doc.querySelector<HTMLButtonElement>('.tab-btn[data-arg="bookings"]')!;
    btn.click();
    await flush();
    expect((ctx.doc.getElementById("tab-bookings") as HTMLElement).style.display).toBe("block");
    expect((ctx.doc.getElementById("tab-catalogue") as HTMLElement).style.display).toBe("none");
    expect(btn.classList.contains("active")).toBe(true);
    expect(btn.getAttribute("aria-current")).toBe("page");
    expect(ctx.calls.some((c) => c.url.startsWith("/v1/admin/bookings?"))).toBe(true);
    expect(ctx.calls.some((c) => c.url === "/v1/admin/dispatch/overview")).toBe(true);
  });

  it("passes row identifiers as data, never as code, even when they contain markup and quotes", async () => {
    ctx = bootConsole(bookingsRoute);
    ctx.doc.querySelector<HTMLButtonElement>('.tab-btn[data-arg="bookings"]')!.click();
    await flush();
    expect(ctx.doc.getElementById("pwned")).toBeNull();
    const statusBtn = ctx.doc.querySelector<HTMLButtonElement>('#bookings-tbody [data-action="openStatusModal"]')!;
    expect(statusBtn).not.toBeNull();
    statusBtn.click();
    expect(ctx.doc.getElementById("status-modal")!.classList.contains("open")).toBe(true);
    expect((ctx.doc.getElementById("status-booking-id") as HTMLInputElement).value).toBe(HOSTILE_ID);
    expect(ctx.doc.getElementById("pwned")).toBeNull();
  });

  it("refuses actions that are not in the allowlist", async () => {
    ctx = bootConsole(bookingsRoute);
    const rogue = ctx.doc.createElement("button");
    rogue.setAttribute("data-action", "constructor");
    ctx.doc.body.appendChild(rogue);
    rogue.click();
    expect(ctx.consoleErrors.some((e) => e.includes('Refusing unknown action "constructor"'))).toBe(true);
  });

  it("opens and closes modals declared in markup (overlays are top-level, not nested)", async () => {
    ctx = bootConsole(bookingsRoute);
    for (const id of ["add-partner-modal", "resolve-ticket-modal", "booking-dossier-modal", "add-coupon-modal", "add-area-modal", "settle-payout-modal"]) {
      expect(ctx.doc.getElementById(id)!.parentElement!.tagName).toBe("BODY");
    }
    ctx.doc.querySelector<HTMLButtonElement>('[data-action="openAddAreaModal"]')!.click();
    const modal = ctx.doc.getElementById("add-area-modal")!;
    expect(modal.classList.contains("open")).toBe(true);
    modal.querySelector<HTMLButtonElement>('[data-action="closeModal"]')!.click();
    expect(modal.classList.contains("open")).toBe(false);
  });

  it("toggles the designated-device settings through a change action (no inline style handler)", () => {
    ctx = bootConsole(bookingsRoute);
    const box = ctx.doc.getElementById("designated-device-settings") as HTMLElement;
    const toggle = ctx.doc.getElementById("coupon-req-device") as HTMLInputElement;
    expect(box.hidden).toBe(true);
    toggle.checked = true;
    toggle.dispatchEvent(new ctx.w.Event("change", { bubbles: true }));
    expect(box.hidden).toBe(false);
  });

  it("reports a failed mutation as an error and never shows a success toast", async () => {
    ctx = bootConsole((url, init) => {
      if (url.includes("/toggle-active") && init.method === "PUT") return { status: 403, body: { error: "Forbidden. Insufficient admin permissions for promotions:write." } };
      return bookingsRoute(url, init);
    });
    await flush();
    const btn = ctx.doc.createElement("button");
    btn.setAttribute("data-action", "toggleCouponActive");
    btn.setAttribute("data-args", JSON.stringify(["coupon-1"]));
    ctx.doc.body.appendChild(btn);
    btn.click();
    await flush();
    expect(ctx.alerts.join(" ")).toContain("Insufficient admin permissions");
    expect((ctx.doc.getElementById("toast") as HTMLElement).style.display).not.toBe("block");
  });
});

describe("Admin console — verified connection indicator", () => {
  let ctx: ReturnType<typeof bootConsole>;
  afterEach(async () => { await flush(); ctx?.dom.window.close(); });

  it("shows connected only after a successful readiness probe with a database ping", async () => {
    ctx = bootConsole(bookingsRoute);
    const el = ctx.doc.getElementById("conn-status")!;
    await flush();
    expect(el.dataset.state).toBe("ok");
    expect(ctx.doc.getElementById("conn-text")!.textContent).toMatch(/Database ping 2 ms/);
    expect(html).not.toContain("MongoDB Atlas Live Cluster");
  });

  it("shows degraded when the API answers but the database is not ready", async () => {
    ctx = bootConsole((url, init) => {
      if (url.startsWith("/v1/ready")) return { status: 503, body: { status: "not_ready", checks: { database: { connected: false, pingMs: null } } } };
      return bookingsRoute(url, init);
    });
    await flush();
    expect(ctx.doc.getElementById("conn-status")!.dataset.state).toBe("degraded");
  });

  it("shows offline when the backend cannot be reached", async () => {
    ctx = bootConsole(() => "network-error");
    await flush();
    expect(ctx.doc.getElementById("conn-status")!.dataset.state).toBe("offline");
  });
});

beforeEach(() => {
  process.env["ADMIN_API_KEY"] = process.env["ADMIN_API_KEY"] || "test-admin-api-key-minimum-32-characters-configured-for-vitest";
});
