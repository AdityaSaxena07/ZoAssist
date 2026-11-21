/**
 * Admin console — CSP compatibility, event delegation, rendering safety and honest states.
 *
 * Root cause guarded here: the original console bound 125 controls with inline `onclick=`
 * attributes while Helmet sends `script-src-attr 'none'`, so nothing responded (111 CSP
 * violations). The console now runs from external /admin/admin.js + /admin/admin.css under a
 * policy with no 'unsafe-inline' for scripts or styles; all controls dispatch through allowlists.
 */
import { describe, it, expect, afterEach } from "vitest";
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
const css = fs.readFileSync(path.join(adminDir, "admin.css"), "utf-8");

function parseCsp(header: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const part of header.split(";")) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name) out[name] = values;
  }
  return out;
}
function registryKeys(name: string, next: string): Set<string> {
  const block = runtime.slice(runtime.indexOf(`const ${name} = Object.freeze(`), runtime.indexOf(next));
  return new Set([...block.matchAll(/^\s+(\w+):/gm)].map((m) => m[1]!));
}
const ACTIONS = registryKeys("ACTIONS", "const INPUT_ACTIONS");
const INPUT_ACTIONS = registryKeys("INPUT_ACTIONS", "const CHANGE_ACTIONS");
const CHANGE_ACTIONS = registryKeys("CHANGE_ACTIONS", "const SUBMIT_ACTIONS");
const SUBMIT_ACTIONS = registryKeys("SUBMIT_ACTIONS", "function readActionArgs");

describe("Admin console — Content-Security-Policy", () => {
  const app = createApp();

  it("serves /admin/ with no inline script, no inline handlers, no inline styles and no eval", async () => {
    const res = await request(app).get("/admin/");
    expect(res.status).toBe(200);
    const csp = parseCsp(String(res.headers["content-security-policy"]));
    expect(csp["script-src"]).toContain("'self'");
    for (const bad of ["'unsafe-inline'", "'unsafe-eval'", "https://cdn.jsdelivr.net"]) expect(csp["script-src"]).not.toContain(bad);
    expect(csp["style-src"]).not.toContain("'unsafe-inline'");
    expect(csp["script-src-attr"]).toEqual(["'none'"]);
    expect(csp["object-src"]).toEqual(["'none'"]);
    expect(csp["frame-ancestors"]).toEqual(["'none'"]);
    expect(csp["base-uri"]).toEqual(["'self'"]);
  });

  it("serves the runtime and stylesheet as same-origin files", async () => {
    const js = await request(app).get("/admin/admin.js");
    expect(js.status).toBe(200);
    expect(String(js.headers["content-type"])).toMatch(/javascript/);
    const style = await request(app).get("/admin/admin.css");
    expect(style.status).toBe(200);
    expect(String(style.headers["content-type"])).toMatch(/css/);
  });
});

describe("Admin console — static CSP compatibility", () => {
  it("has no inline event handlers or inline style attributes in markup or templates", () => {
    expect(html.match(/\son[a-z]+\s*=\s*["'`]/gi) ?? []).toEqual([]);
    expect(runtime.match(/\son[a-z]+\s*=\s*["'`\\]/gi) ?? []).toEqual([]);
    expect(html.match(/\sstyle\s*=/gi) ?? []).toEqual([]);
    expect(runtime.match(/\sstyle\s*=\s*["'\\]/gi) ?? []).toEqual([]);
    expect(runtime).not.toMatch(/setAttribute\(\s*["']style["']/);
  });

  it("loads only external same-origin scripts and stylesheets", () => {
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    expect(scripts.length).toBeGreaterThan(0);
    for (const [, attrs, body] of scripts) {
      expect(attrs).toMatch(/\ssrc="\/admin\/[\w.-]+\.js"/);
      expect((body ?? "").trim()).toBe("");
    }
    expect(html).not.toMatch(/<style\b/i);
    expect(html).toContain('href="/admin/admin.css"');
  });

  it("never evaluates strings as code and has no javascript: URLs", () => {
    expect(runtime).not.toMatch(/\beval\s*\(/);
    expect(runtime).not.toMatch(/new\s+Function\s*\(/);
    expect(runtime).not.toMatch(/set(Timeout|Interval)\s*\(\s*["'`]/);
    expect(html + runtime).not.toMatch(/javascript:/i);
  });

  it("routes all markup through one innerHTML sink fed by the escaping template", () => {
    expect(runtime.match(/\.innerHTML\s*=/g) ?? []).toHaveLength(1);
    expect(runtime).toContain("el.innerHTML = toHtml(fragment);");
    expect(runtime).not.toMatch(/insertAdjacentHTML|outerHTML\s*=|document\.write/);
  });

  it("has no hard-coded admin key and never persists the key beyond the tab", () => {
    expect(runtime).not.toContain("zoassist-admin-secret");
    const setItems = [...runtime.matchAll(/localStorage\.setItem\(\s*["'](\w+)["']/g)].map((m) => m[1]);
    expect(setItems).toEqual(["zoassist_admin_theme"]);
    expect(runtime).not.toMatch(/localStorage\.setItem\(\s*KEY_STORAGE/);
  });

  it("defines light and dark theme tokens", () => {
    expect(css).toMatch(/prefers-color-scheme:\s*dark/);
    expect(css).toMatch(/:root\[data-theme="dark"\]/);
  });

  it("ensures dialogs sit above the backdrop scrim so backdrop-filter does not blur the modal", () => {
    expect(css).toMatch(/\.dialog-layer\s+\.scrim\s*\{[^}]*z-index:\s*0/);
    expect(css).toMatch(/\.dialog\s*\{[^}]*z-index:\s*1/);
  });
});

// ─── DOM behaviour ─────────────────────────────────────────────────────────
const HOSTILE = `X'"><img src=x id=pwned onerror=alert(1)>`;
type Hit = { status: number; body: unknown } | "network-error";
type Route = (url: string, init: any) => Hit | undefined;

class FakeResponse {
  constructor(public status: number, private body: unknown) {}
  get ok() { return this.status >= 200 && this.status < 300; }
  async json() { return this.body; }
  clone() { return new FakeResponse(this.status, this.body); }
}

const ALL_PERMS = { uid: "admin-system", role: "SUPER_ADMIN", permissions: ["admin:all"] };
const bookingFixture = {
  bookingId: "BK-1", status: "PARTNER_ASSIGNED", paymentStatus: "PAID", totalPaise: 34900, subtotalPaise: 30000, serviceFeePaise: 4900, amountPaidPaise: 34900,
  createdAt: "2026-11-18T10:00:00Z", updatedAt: "2026-11-18T10:05:00Z", customerUid: "USR-1",
  items: [{ serviceName: HOSTILE, taskOptionName: "Std", qty: 1, totalPaise: 30000 }],
  address: { contactName: HOSTILE, contactPhone: "+911", flatOrHouse: "B-1", locality: "Alpha", city: "Noida" },
  assignedPartner: { partnerUid: "ptr-1", name: HOSTILE, phone: "+912", rating: 4.9 },
};
function fixtures(url: string): unknown {
  const u = url.split("?")[0]!;
  const map: Record<string, unknown> = {
    "/v1/admin/me/permissions": { ...ALL_PERMS, data: ALL_PERMS },
    "/v1/admin/overview": { data: { bookingsCount: 3, operationalAlerts: [HOSTILE], serviceAreaBreakdown: [{ serviceAreaId: HOSTILE, bookingsCount: 1, totalRevenuePaise: 34900 }] } },
    "/v1/admin/finance/summary": { data: { categories: { pendingPayment: { paise: 0, count: 0 }, waived: { paise: 30000, count: 1 } }, definitions: {} } },
    "/v1/admin/dispatch/overview": { data: { unassignedBookings: [], pendingOffers: [{ bookingId: "BK-2", partnerName: HOSTILE, secondsRemaining: 30, partnerRating: null }], activeJobs: [bookingFixture], recentRejections: [] } },
    "/v1/admin/bookings": { data: [bookingFixture], pagination: { page: 1, limit: 25, total: 1, totalPages: 1 } },
    "/v1/admin/bookings/BK-1": { data: { booking: bookingFixture, assignment: { statusHistory: [{ status: "ASSIGNED", changedAt: "2026-11-18T10:01:00Z", note: HOSTILE }] }, payment: null, supportTickets: [], auditLogs: [], partnerRating: null, partnerReviewCount: 0, allowedActions: { statusTransitions: ["PARTNER_EN_ROUTE", "CANCELLED"], canRelease: true } } },
    "/v1/admin/customers": { data: [{ uid: "USR-1", displayName: HOSTILE, bookings: 1 }], pagination: { page: 1, limit: 25, total: 1 } },
    "/v1/admin/partners": { data: [{ uid: "ptr-1", fullName: HOSTILE, verificationStatus: "APPROVED", dutyState: "BUSY", rating: null, reviewCount: 0, eligibility: { isEligible: false, reason: "ACTIVE_JOB_IN_PROGRESS" } }], pagination: { page: 1, limit: 25, total: 1 } },
    "/v1/admin/support/tickets": { data: [{ ticketId: "T-1", subject: HOSTILE, description: HOSTILE, status: "OPEN", priority: "HIGH" }] },
    "/v1/admin/reviews": { data: [{ bookingId: "BK-1", rating: 4, text: HOSTILE, issueCategories: [HOSTILE] }] },
    "/v1/admin/services": { data: [{ slug: "svc", name: HOSTILE, badgeEmoji: HOSTILE, pricingModel: "FIXED_TASK", taskOptions: [{ _id: "o1", name: HOSTILE, unitPaise: 14950 }], addOns: [] }] },
    "/v1/admin/bundles": { data: [{ _id: "b1", name: HOSTILE, isActive: true }] },
    "/v1/admin/plans": { data: [{ name: HOSTILE, pricePaise: 299900, isActive: true }] },
    "/v1/admin/subscriptions": { data: [] },
    "/v1/admin/service-areas/states": { data: [{ state: HOSTILE, stateActive: true, regions: [{ region: HOSTILE, regionActive: true, areaCount: 1 }] }] },
    "/v1/admin/service-areas": { data: [{ cityId: "c1", displayName: HOSTILE, isActive: true }] },
    "/v1/admin/payments": { data: [{ bookingId: "BK-1", status: "CAPTURED", amountPaise: 34900, refundStatus: "NONE", isOrphanReconciled: true, reconciliationNotes: `${HOSTILE} requires admin triage` }], total: 1 },
    "/v1/admin/safety/incidents": { data: [{ incidentId: "INC-1", bookingId: "BK-1", reporterRole: "CUSTOMER", severity: "P0", status: "REPORTED", source: "CUSTOMER_APP", triggeredAt: "2026-11-21T10:00:00Z", isEscalated: true, targetResponseSeconds: 300, targetRemainingSeconds: 0, assignedOperator: HOSTILE }], telemetry: { totalCount: 1, unacknowledgedP0Count: 1, escalatedCount: 1, targetResponseSeconds: 300 }, pagination: { page: 1, limit: 25, total: 1, totalPages: 1 } },
    "/v1/admin/safety/incidents/INC-1": { data: { incidentId: "INC-1", bookingId: "BK-1", reporterRole: "CUSTOMER", severity: "P0", status: "REPORTED", source: "CUSTOMER_APP", dialerTarget: "112", triggeredAt: "2026-11-21T10:00:00Z", isEscalated: true, timeline: [{ action: "REPORTED", performedBy: HOSTILE, timestamp: "2026-11-21T10:00:00Z", notes: HOSTILE }], booking: bookingFixture, customer: { displayName: HOSTILE, phone: "+911" }, partner: null } },
    "/v1/admin/payouts": { data: [{ payoutId: "PO-1", partnerName: HOSTILE, netPayoutPaise: 44600, status: "PENDING", bankAccountMasked: "••••1234" }], total: 1 },
    "/v1/admin/coupons": { data: [{ _id: "c1", code: HOSTILE, description: HOSTILE, discountType: "PERCENTAGE", discountValue: 20, isActive: true }] },
    "/v1/admin/promotional-eligibility": { data: [{ scope: "ACCOUNT", scopeId: HOSTILE, designatedDeviceId: HOSTILE, status: "ACTIVE" }] },
    "/v1/admin/banners": { data: [{ title: HOSTILE, imageUrl: "javascript:alert(1)", isActive: true }] },
    "/v1/admin/sessions": { data: { sessions: [{ sessionId: "s1", phone: HOSTILE, deviceModel: HOSTILE, userAgent: HOSTILE, isActive: true }], totalActive: 1 } },
    "/v1/admin/audit-logs": { data: [{ _id: "a1", action: "BOOKING_STATUS_CHANGED", entityType: "BOOKING", entityId: HOSTILE, details: { reason: HOSTILE } }], pagination: { page: 1, limit: 50, total: 1 } },
    "/v1/admin/settings": { data: [
      { key: "ops.announcement.message", group: "Operations", label: HOSTILE, description: HOSTILE, type: "string", value: HOSTILE, defaultValue: "", isDefault: false, version: 2, maxLength: 140, public: true, consumer: HOSTILE },
      { key: "bookings.instantBookingEnabled", group: "Bookings", label: "Allow instant bookings", description: "d", type: "boolean", value: true, defaultValue: true, isDefault: true, version: 0, public: true, consumer: "c" },
      { key: "checkout.paymentHoldMinutes", group: "Bookings", label: "Payment hold", description: "d", type: "integer", value: 10, defaultValue: 10, isDefault: true, version: 0, min: 5, max: 30, public: false, consumer: "c" },
      { key: "ops.announcement.tone", group: "Operations", label: "Tone", description: "d", type: "enum", value: "info", defaultValue: "info", isDefault: true, version: 0, options: ["info", "warning"], public: true, consumer: "c" },
      { key: "notifications.BOOKING_CONFIRMED.body", group: "Notifications", label: "Body", description: "d", type: "template", value: "", defaultValue: "", isDefault: true, version: 0, maxLength: 200, placeholders: ["bookingId", HOSTILE], public: false, consumer: "c" },
    ] },
    "/v1/admin/settings/history": { data: [{ id: "h1", key: "ops.announcement.message", before: HOSTILE, after: HOSTILE, reason: HOSTILE, adminUid: HOSTILE, adminEmail: null, at: "2026-11-21T10:00:00.000Z" }] },
    "/v1/admin/system/status": { data: { environment: "development", testMode: true, database: { name: "zoassist_test", hostClass: "local", connected: true, pingMs: 2 }, payments: { mode: "not_configured" }, admin: { uid: "admin-system", role: "SUPER_ADMIN" } } },
    "/v1/ready": { status: "ready", checks: { database: { connected: true, pingMs: 2 } } },
  };
  return map[u] ?? { data: [] };
}

function boot(route: Route = () => undefined, opts: { key?: string | null; hash?: string } = {}) {
  const dom = new JSDOM(html.replace(/<script\b[^>]*><\/script>/gi, ""), {
    url: `http://localhost/admin/${opts.hash ?? "#/overview"}`, runScripts: "outside-only", pretendToBeVisual: true,
  });
  const w = dom.window as any;
  const calls: { url: string; method: string; body: any }[] = [];
  const consoleErrors: string[] = [];
  w.console.error = (...a: unknown[]) => consoleErrors.push(a.map(String).join(" "));
  w.__ADMIN_KEY__ = opts.key === undefined ? "dom-suite-admin-key-0123456789" : opts.key;
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  const ctx = { dom, w, doc: w.document as Document, calls, consoleErrors, route };
  w.fetch = async (url: string, init: any = {}) => {
    calls.push({ url, method: init.method || "GET", body: init.body ? JSON.parse(init.body) : null });
    const hit = ctx.route(url, init);
    if (hit === "network-error") throw new TypeError("Failed to fetch");
    if (hit && typeof (hit as any).then === "function") return hit;
    if (hit) return new FakeResponse(hit.status, hit.body);
    return new FakeResponse(200, fixtures(url));
  };
  w.eval(runtime);
  return ctx;
}
const flush = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 4)); };
const ROUTE_IDS = ["overview", "bookings", "live", "safety", "customers", "partners", "support", "catalogue", "pricing", "plans", "areas", "finance", "refunds", "promotions", "banners", "security", "audit", "system", "settings"];

describe("Admin console — every view renders server data safely", () => {
  let ctx: ReturnType<typeof boot>;
  afterEach(async () => { await flush(); ctx?.dom.window.close(); });

  it("renders all 17 views from hostile data without injecting markup or leaking raw values", async () => {
    ctx = boot();
    await flush();
    const declared = { action: new Set<string>(), input: new Set<string>(), change: new Set<string>(), submit: new Set<string>() };
    const collect = () => {
      ctx.doc.querySelectorAll("[data-action]").forEach((e) => declared.action.add(e.getAttribute("data-action")!));
      ctx.doc.querySelectorAll("[data-input-action]").forEach((e) => declared.input.add(e.getAttribute("data-input-action")!));
      ctx.doc.querySelectorAll("[data-change-action]").forEach((e) => declared.change.add(e.getAttribute("data-change-action")!));
      ctx.doc.querySelectorAll("[data-submit-action]").forEach((e) => declared.submit.add(e.getAttribute("data-submit-action")!));
    };
    for (const id of ROUTE_IDS) {
      ctx.w.location.hash = `#/${id}`;
      await flush();
      const view = ctx.doc.getElementById("view")!;
      expect(ctx.doc.querySelector(`.nav-item[aria-current="page"]`)?.getAttribute("data-args"), id).toBe(JSON.stringify([id]));
      expect(view.querySelector(".state.error"), `${id} shows an error state`).toBeNull();
      expect(view.textContent, id).not.toMatch(/\[object Object\]|\bundefined\b|\bNaN\b/);
      expect(ctx.doc.getElementById("pwned"), `${id} injected markup`).toBeNull();
      expect(ctx.doc.querySelector("#view img"), `${id} rendered an <img>`).toBeNull();
      collect();
    }
    // Drawers rendered from hostile data are safe too.
    ctx.w.location.hash = "#/bookings";
    await flush();
    ctx.doc.querySelector<HTMLElement>("#bk-table tr.row-link")!.click();
    await flush();
    expect(ctx.doc.getElementById("pwned")).toBeNull();
    expect(ctx.doc.getElementById("drawer-body")!.textContent).toContain(HOSTILE);
    collect();
    // No decorative controls: every rendered binding resolves to an allowlisted handler.
    expect([...declared.action].filter((a) => !ACTIONS.has(a))).toEqual([]);
    expect([...declared.input].filter((a) => !INPUT_ACTIONS.has(a))).toEqual([]);
    expect([...declared.change].filter((a) => !CHANGE_ACTIONS.has(a))).toEqual([]);
    expect([...declared.submit].filter((a) => !SUBMIT_ACTIONS.has(a))).toEqual([]);
    expect(declared.action.size).toBeGreaterThan(30);
    expect(ctx.consoleErrors).toEqual([]);
  });

  it("neutralises javascript: URLs from server data", async () => {
    ctx = boot(undefined, { hash: "#/banners" });
    await flush();
    const links = [...ctx.doc.querySelectorAll("#view a")].map((a) => a.getAttribute("href"));
    expect(links.length).toBeGreaterThan(0);
    for (const href of links) expect(href).toBe("#");
  });

  it("shows missing ratings as missing, never as the 4.9 schema default", async () => {
    ctx = boot(undefined, { hash: "#/bookings" });
    await flush();
    ctx.doc.querySelector<HTMLElement>("#bk-table tr.row-link")!.click();
    await flush();
    const drawer = ctx.doc.getElementById("drawer-body")!.textContent!;
    expect(drawer).toContain("No ratings yet");
    expect(drawer).not.toContain("4.9");
  });

  it("shows integer paise exactly in editable prices", async () => {
    ctx = boot(undefined, { hash: "#/pricing" });
    await flush();
    expect(ctx.doc.querySelector<HTMLInputElement>('input[name="opt:o1"]')!.value).toBe("149.50");
  });

  it("lists an unaccepted offer only under Offers out on the live board", async () => {
    const offered = { ...bookingFixture, bookingId: "BK-OFFERED" };
    ctx = boot((url) => url.startsWith("/v1/admin/dispatch/overview")
      ? { status: 200, body: { data: { unassignedBookings: [], pendingOffers: [{ bookingId: "BK-OFFERED", partnerName: "P", secondsRemaining: 20 }], activeJobs: [offered, bookingFixture], recentRejections: [] } } }
      : undefined, { hash: "#/live" });
    await flush();
    const lanes = [...ctx.doc.querySelectorAll(".lane")].map((l) => ({ title: l.querySelector("h3")!.textContent!, text: l.textContent! }));
    const lane = (t: string) => lanes.find((l) => l.title.startsWith(t))!.text;
    expect(lane("Offers out")).toContain("BK-OFFERED");
    expect(lane("Assigned")).not.toContain("BK-OFFERED");
    expect(lane("Assigned")).toContain("BK-1");
  });

  it("refuses actions that are not allowlisted", async () => {
    ctx = boot();
    await flush();
    const rogue = ctx.doc.createElement("button");
    rogue.setAttribute("data-action", "constructor");
    ctx.doc.body.appendChild(rogue);
    rogue.click();
    expect(ctx.consoleErrors.some((e) => e.includes('Refusing unknown action "constructor"'))).toBe(true);
  });
});

describe("Admin console — booking actions follow the server", () => {
  let ctx: ReturnType<typeof boot>;
  afterEach(async () => { await flush(); ctx?.dom.window.close(); });

  async function openStatusDialog(route?: Route) {
    ctx = boot(route, { hash: "#/bookings" });
    await flush();
    ctx.doc.querySelector<HTMLElement>("#bk-table tr.row-link")!.click();
    await flush();
    const foot = ctx.doc.getElementById("drawer-foot")!;
    expect(foot.querySelector('[data-action="bookingRelease"]')).not.toBeNull();
    expect(foot.querySelector('[data-action="bookingAssign"]')).toBeNull();
    expect(foot.querySelector('[data-action="bookingRefund"]')).toBeNull();
    foot.querySelector<HTMLElement>('[data-action="bookingStatusDialog"]')!.click();
    await flush();
    return ctx.doc.getElementById("dialog-layer")!;
  }

  it("offers only the server's allowed transitions and posts the chosen one", async () => {
    const layer = await openStatusDialog();
    const options = [...layer.querySelectorAll<HTMLOptionElement>('select[name="status"] option')].map((o) => o.value);
    expect(options).toEqual(["PARTNER_EN_ROUTE", "CANCELLED"]);
    layer.querySelector<HTMLSelectElement>('select[name="status"]')!.value = "CANCELLED";
    layer.querySelector<HTMLTextAreaElement>('textarea[name="note"]')!.value = "customer cancelled";
    layer.querySelector<HTMLButtonElement>("#dialog-submit")!.click();
    await flush();
    const post = ctx.calls.find((c) => c.method === "POST" && c.url === "/v1/admin/bookings/BK-1/status");
    expect(post?.body).toEqual({ status: "CANCELLED", note: "customer cancelled" });
  });

  it("keeps the dialog open and shows the server's conflict instead of a success toast", async () => {
    const layer = await openStatusDialog((_url, init) =>
      init.method === "POST" ? { status: 409, body: { error: "The booking changed while you were editing it. Reload and try again.", code: "BOOKING_STATE_CONFLICT" } } : undefined);
    layer.querySelector<HTMLButtonElement>("#dialog-submit")!.click();
    await flush();
    expect(ctx.doc.getElementById("dialog-layer")).not.toBeNull();
    expect(ctx.doc.getElementById("dialog-error")!.textContent).toContain("booking changed");
    expect(ctx.doc.querySelector('#toasts .toast[data-tone="ok"]')).toBeNull();
  });

  it("submits a dialog once even when clicked repeatedly while the request is in flight", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    const layer = await openStatusDialog((_url, init) =>
      init.method === "POST" ? (gate.then(() => new FakeResponse(200, { data: {} })) as any) : undefined);
    const submit = layer.querySelector<HTMLButtonElement>("#dialog-submit")!;
    submit.click(); submit.click(); submit.click();
    await flush();
    release();
    await flush();
    expect(ctx.calls.filter((c) => c.method === "POST").length).toBe(1);
  });
});

describe("Admin console — session, permissions and connection honesty", () => {
  let ctx: ReturnType<typeof boot>;
  afterEach(async () => { await flush(); ctx?.dom.window.close(); });

  it("shows the sign-in gate and calls no admin API when there is no key", async () => {
    ctx = boot(undefined, { key: null });
    await flush();
    expect((ctx.doc.getElementById("gate") as HTMLElement).hidden).toBe(false);
    expect((ctx.doc.getElementById("app") as HTMLElement).hidden).toBe(true);
    expect(ctx.calls.filter((c) => c.url.startsWith("/v1/admin/"))).toEqual([]);
  });

  it("returns to the gate when the server rejects the key", async () => {
    ctx = boot((url) => (url.startsWith("/v1/admin/me") ? { status: 401, body: { error: "Unauthorized" } } : undefined));
    await flush();
    expect((ctx.doc.getElementById("gate") as HTMLElement).hidden).toBe(false);
    expect(ctx.doc.getElementById("gate-error")!.textContent).toMatch(/rejected|expired/);
  });

  it("hides sections and disables mutations the role cannot use (the server still enforces)", async () => {
    const support = { uid: "u", role: "CUSTOMER_SUPPORT", permissions: ["overview:read", "support:read", "support:write", "partners:read", "dispatch:read"] };
    ctx = boot((url) => (url.startsWith("/v1/admin/me") ? { status: 200, body: { ...support, data: support } } : undefined), { hash: "#/partners" });
    await flush();
    const nav = ctx.doc.getElementById("nav")!.textContent!;
    expect(nav).not.toContain("Payments & Finance");
    expect(nav).not.toContain("Service Catalogue");
    expect(nav).toContain("Workers & Partners");
    const onboard = ctx.doc.querySelector<HTMLButtonElement>('[data-action="partnerOnboard"]')!;
    expect(onboard.getAttribute("aria-disabled")).toBe("true");
    expect(onboard.title).toContain("partners:write");
    onboard.click();
    await flush();
    expect(ctx.doc.getElementById("dialog-layer")).toBeNull();
  });

  it("reports API, database and sync health only from successful server responses", async () => {
    ctx = boot();
    await flush();
    expect(ctx.doc.getElementById("chip-db")!.dataset.state).toBe("ok");
    expect(ctx.doc.getElementById("chip-api")!.dataset.state).toBe("ok");
    expect(ctx.doc.getElementById("chip-sync")!.dataset.state).toBe("ok");
    expect(html).not.toContain("MongoDB Atlas Live Cluster");
  });

  it("shows the database as unavailable when readiness fails", async () => {
    ctx = boot((url) => (url.startsWith("/v1/ready") ? { status: 503, body: { status: "not_ready", checks: { database: { connected: false, pingMs: null } } } } : undefined));
    await flush();
    expect(ctx.doc.getElementById("chip-db")!.dataset.state).toBe("bad");
  });

  it("shows the API offline, a sync failure and a retryable error when the backend is unreachable", async () => {
    ctx = boot((url) => (url.startsWith("/v1/admin/me") ? undefined : "network-error"));
    await flush();
    expect(ctx.doc.getElementById("chip-api")!.dataset.state).toBe("bad");
    expect(ctx.doc.getElementById("chip-sync")!.dataset.state).toBe("bad");
    const err = ctx.doc.querySelector("#view .state.error")!;
    expect(err.textContent).toContain("unreachable");
    expect(err.querySelector('[data-action="refreshView"]')).not.toBeNull();
  });
});

describe("Admin console — Service Catalogue configure modal", () => {
  let ctx: ReturnType<typeof boot>;
  afterEach(async () => { await flush(); ctx?.dom.window.close(); });

  async function openCatalogueModal(route?: Route) {
    ctx = boot(route, { hash: "#/catalogue" });
    await flush();
    const configBtn = ctx.doc.querySelector<HTMLElement>('button[data-action="serviceEdit"]')!;
    expect(configBtn).not.toBeNull();
    configBtn.click();
    await flush();
    return ctx.doc.getElementById("dialog-layer")!;
  }

  it("opens the configure modal with sharp form controls and submits updates to the authorized endpoint", async () => {
    const layer = await openCatalogueModal();
    expect(layer).not.toBeNull();

    const nameInput = layer.querySelector<HTMLInputElement>('input[name="name"]')!;
    const pricingSelect = layer.querySelector<HTMLSelectElement>('select[name="pricingModel"]')!;
    const unitInput = layer.querySelector<HTMLInputElement>('input[name="unitLabel"]')!;
    const scopeInput = layer.querySelector<HTMLInputElement>('input[name="scope"]')!;
    const descTextarea = layer.querySelector<HTMLTextAreaElement>('textarea[name="description"]')!;
    const liveCheck = layer.querySelector<HTMLInputElement>('input[name="live"]')!;

    expect(nameInput.value).toBe(HOSTILE);
    expect(pricingSelect.value).toBe("FIXED_TASK");

    nameInput.value = "Updated Service Name";
    pricingSelect.value = "HOURLY";
    unitInput.value = "hour";
    scopeInput.value = "Updated Scope";
    descTextarea.value = "Updated Description";
    liveCheck.checked = false;

    layer.querySelector<HTMLButtonElement>("#dialog-submit")!.click();
    await flush();

    const putCall = ctx.calls.find((c) => c.method === "PUT" && c.url === "/v1/admin/services/svc");
    expect(putCall).toBeDefined();
    expect(putCall?.body).toEqual({
      name: "Updated Service Name",
      pricingModel: "HOURLY",
      unitLabel: "hour",
      scope: "Updated Scope",
      description: "Updated Description",
      isActive: false,
      isDraftOnly: true,
    });
    expect(ctx.doc.getElementById("dialog-layer")).toBeNull();
  });

  it("dismisses the modal without submitting on Cancel, Close button, Escape, and Backdrop click", async () => {
    // 1. Cancel button
    let layer = await openCatalogueModal();
    layer.querySelector<HTMLInputElement>('input[name="name"]')!.value = "Unsaved Changes";
    layer.querySelector<HTMLButtonElement>('button[data-action="closeDialog"]:not(.btn-icon)')!.click();
    await flush();
    expect(ctx.doc.getElementById("dialog-layer")).toBeNull();
    expect(ctx.calls.filter((c) => c.method === "PUT")).toHaveLength(0);

    // 2. Close (X) button
    layer = await openCatalogueModal();
    layer.querySelector<HTMLButtonElement>('.dialog-head button[data-action="closeDialog"]')!.click();
    await flush();
    expect(ctx.doc.getElementById("dialog-layer")).toBeNull();

    // 3. Escape key
    layer = await openCatalogueModal();
    ctx.doc.dispatchEvent(new ctx.w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flush();
    expect(ctx.doc.getElementById("dialog-layer")).toBeNull();

    // 4. Backdrop (scrim) click
    layer = await openCatalogueModal();
    layer.querySelector<HTMLElement>(".scrim")!.click();
    await flush();
    expect(ctx.doc.getElementById("dialog-layer")).toBeNull();
  });
});
