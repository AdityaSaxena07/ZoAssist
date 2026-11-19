import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminDir = path.resolve(__dirname, "../admin");
const html = fs.readFileSync(path.join(adminDir, "index.html"), "utf-8");
const runtime = fs.readFileSync(path.join(adminDir, "admin.js"), "utf-8");

const flush = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 10)); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class FakeResponse {
  constructor(public status: number, private body: unknown) {}
  get ok() { return this.status >= 200 && this.status < 300; }
  async json() { return this.body; }
  clone() { return new FakeResponse(this.status, this.body); }
}

const mockServices = [
  {
    slug: "deep-cleaning",
    name: "Deep Home Cleaning",
    categoryId: "cleaning",
    badgeEmoji: "🧹",
    scope: "Full 2-4 BHK apartment deep cleaning",
    description: "Thorough deep scrubbing, machine floor polishing, sanitization.",
    pricingModel: "FIXED_TASK",
    unitLabel: "apartment",
    basePricePaise: 499900,
    durationMinutes: 180,
    operationalStatus: "ACTIVE",
    isActive: true,
    isDraftOnly: false,
    isRetired: false,
    activeBookingsCount: 3,
    totalBookingsCount: 42,
    taskOptions: [
      { _id: "opt-1", name: "2 BHK Full Clean", description: "Up to 1000 sq ft", durationMinutes: 120, unitPaise: 399900 },
      { _id: "opt-2", name: "3 BHK Full Clean", description: "Up to 1500 sq ft", durationMinutes: 180, unitPaise: 499900 },
    ],
    addOns: [
      { _id: "add-1", name: "Balcony Pressure Wash", description: "High pressure jet wash", unitPaise: 49900 },
    ],
  },
  {
    slug: "ac-repair",
    name: "AC Repair & Service",
    categoryId: "appliance",
    badgeEmoji: "❄️",
    scope: "Split & window AC servicing and gas charge",
    description: "Comprehensive AC checkup.",
    pricingModel: "FIXED_TASK",
    unitLabel: "unit",
    basePricePaise: 59900,
    durationMinutes: 60,
    operationalStatus: "PAUSED",
    isActive: true,
    isDraftOnly: true,
    isRetired: false,
    activeBookingsCount: 0,
    totalBookingsCount: 15,
    taskOptions: [],
    addOns: [],
  },
  {
    slug: "carpet-wash",
    name: "Carpet Shampooing",
    categoryId: "cleaning",
    badgeEmoji: "✨",
    scope: "Industrial foam shampooing",
    description: "Deep carpet cleaning.",
    pricingModel: "QUANTITY_UNIT",
    unitLabel: "sq ft",
    basePricePaise: 1200,
    durationMinutes: 45,
    operationalStatus: "RETIRED",
    isActive: false,
    isDraftOnly: true,
    isRetired: true,
    retiredAt: "2026-11-01T00:00:00Z",
    retiredReason: "Vendor discontinued chemical supply",
    activeBookingsCount: 0,
    totalBookingsCount: 10,
    taskOptions: [],
    addOns: [],
  },
];

const mockCategories = [
  { id: "cleaning", name: "Cleaning & Hygiene" },
  { id: "appliance", name: "Appliance Repair" },
  { id: "electrical", name: "Electrical" },
];

function boot(routeHandler?: (url: string, init: any) => FakeResponse | undefined) {
  const dom = new JSDOM(html.replace(/<script\b[^>]*><\/script>/gi, ""), {
    url: "http://localhost/admin/#/catalogue",
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  const w = dom.window as any;
  const calls: { url: string; method: string; body: any }[] = [];
  const consoleErrors: string[] = [];
  w.console.error = (...a: unknown[]) => consoleErrors.push(a.map(String).join(" "));
  w.__ADMIN_KEY__ = "zoassist-operations-admin-key-32chars!!";
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

  w.fetch = async (url: string, init: any = {}) => {
    const method = init.method || "GET";
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, method, body });

    if (routeHandler) {
      const custom = routeHandler(url, init);
      if (custom) return custom;
    }

    const cleanUrl = url.split("?")[0];
    if (cleanUrl === "/v1/admin/me/permissions") {
      return new FakeResponse(200, { data: { uid: "admin-1", role: "SUPER_ADMIN", permissions: ["admin:all"] } });
    }
    if (cleanUrl === "/v1/admin/services") {
      return new FakeResponse(200, { data: mockServices });
    }
    if (cleanUrl === "/v1/admin/categories") {
      return new FakeResponse(200, { data: mockCategories });
    }
    if (cleanUrl === "/v1/admin/bundles") {
      return new FakeResponse(200, { data: [] });
    }
    if (cleanUrl?.endsWith("/impact")) {
      return new FakeResponse(200, {
        data: {
          activeBookingsCount: 3,
          historicalBookingsCount: 42,
          hasActiveBookings: true,
          canRetire: true,
        },
      });
    }
    if (cleanUrl === "/v1/ready") {
      return new FakeResponse(200, { status: "ready", checks: { database: { connected: true, pingMs: 1 } } });
    }

    return new FakeResponse(200, { data: { ok: true } });
  };

  w.eval(runtime);
  return { dom, w, doc: w.document as Document, calls, consoleErrors };
}

describe("Admin Service Catalogue — Full UI/UX Operations Acceptance", () => {
  let ctx: ReturnType<typeof boot>;
  afterEach(async () => {
    await flush();
    ctx?.dom.window.close();
  });

  it("1. Renders complete service catalogue with KPIs, search, filters and accurate status badges", async () => {
    ctx = boot();
    await flush();

    const view = ctx.doc.getElementById("view")!;
    expect(view).not.toBeNull();

    // Check KPIs
    const kpiEl = ctx.doc.getElementById("ct-kpis")!;
    expect(kpiEl.textContent).toContain("Total services");
    expect(kpiEl.textContent).toContain("3");
    expect(kpiEl.textContent).toContain("Active & bookable");
    expect(kpiEl.textContent).toContain("1");
    expect(kpiEl.textContent).toContain("Draft / paused");
    expect(kpiEl.textContent).toContain("1");
    expect(kpiEl.textContent).toContain("Retired");
    expect(kpiEl.textContent).toContain("1");

    // Check Table Rows
    const tableEl = ctx.doc.getElementById("ct-services")!;
    expect(tableEl.textContent).toContain("Deep Home Cleaning");
    expect(tableEl.textContent).toContain("AC Repair & Service");
    expect(tableEl.textContent).toContain("Carpet Shampooing");

    // Verify badges
    expect(tableEl.textContent).toContain("Active");
    expect(tableEl.textContent).toContain("Paused");
    expect(tableEl.textContent).toContain("Retired");
    expect(tableEl.textContent).toContain("Bookable");
    expect(tableEl.textContent).toContain("Coming Soon");
    expect(tableEl.textContent).toContain("Withdrawn");
    expect(tableEl.textContent).toContain("3 active");

    expect(ctx.consoleErrors).toEqual([]);
  });

  it("2. Client-side search filters the catalogue table immediately without network spam", async () => {
    ctx = boot();
    await flush();

    const searchInput = ctx.doc.querySelector<HTMLInputElement>('input[data-input-action="catalogueSearch"]')!;
    expect(searchInput).not.toBeNull();

    // Type "Shampooing"
    searchInput.value = "Shampooing";
    searchInput.dispatchEvent(new ctx.w.Event("input", { bubbles: true }));
    await sleep(350);
    await flush();

    const tableEl = ctx.doc.getElementById("ct-services")!;
    expect(tableEl.textContent).toContain("Carpet Shampooing");
    expect(tableEl.textContent).not.toContain("Deep Home Cleaning");
    expect(tableEl.textContent).not.toContain("AC Repair & Service");
  });

  it("3. Filter by category narrows rows correctly", async () => {
    ctx = boot();
    await flush();

    const categorySelect = ctx.doc.querySelector<HTMLSelectElement>('select[data-change-action="catalogueCategory"]')!;
    expect(categorySelect).not.toBeNull();

    // Change to appliance
    categorySelect.value = "appliance";
    categorySelect.dispatchEvent(new ctx.w.Event("change", { bubbles: true }));
    await flush();

    const tableEl = ctx.doc.getElementById("ct-services")!;
    expect(tableEl.textContent).toContain("AC Repair & Service");
    expect(tableEl.textContent).not.toContain("Deep Home Cleaning");
  });

  it("4. Filter by status isolates retired services", async () => {
    ctx = boot();
    await flush();

    const statusSelect = ctx.doc.querySelector<HTMLSelectElement>('select[data-change-action="catalogueStatus"]')!;
    expect(statusSelect).not.toBeNull();

    statusSelect.value = "RETIRED";
    statusSelect.dispatchEvent(new ctx.w.Event("change", { bubbles: true }));
    await flush();

    const tableEl = ctx.doc.getElementById("ct-services")!;
    expect(tableEl.textContent).toContain("Carpet Shampooing");
    expect(tableEl.textContent).not.toContain("Deep Home Cleaning");
    expect(tableEl.textContent).not.toContain("AC Repair & Service");
  });

  it("5. Add Service opens multi-tab modal, validates input and posts to /v1/admin/services", async () => {
    ctx = boot();
    await flush();

    const addBtn = ctx.doc.querySelector<HTMLElement>('button[data-action="serviceCreate"]')!;
    expect(addBtn).not.toBeNull();
    addBtn.click();
    await flush();

    const dialog = ctx.doc.getElementById("dialog-layer")!;
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain("Add New Service");

    // Check tabs
    const tabs = dialog.querySelectorAll(".dialog-tab");
    expect(tabs.length).toBe(3);

    // Fill form
    const nameInput = dialog.querySelector<HTMLInputElement>('input[name="name"]')!;
    const slugInput = dialog.querySelector<HTMLInputElement>('input[name="slug"]')!;
    nameInput.value = "Pest Fumigation";
    slugInput.value = "pest-fumigation";

    // Submit
    dialog.querySelector<HTMLButtonElement>("#dialog-submit")!.click();
    await flush();

    const postCall = ctx.calls.find((c) => c.method === "POST" && c.url === "/v1/admin/services");
    expect(postCall).toBeDefined();
    expect(postCall?.body.name).toBe("Pest Fumigation");
    expect(postCall?.body.slug).toBe("pest-fumigation");
    expect(postCall?.body.operationalStatus).toBe("DRAFT");
  });

  it("6. Duplicate Service opens duplicate modal and posts to /duplicate endpoint", async () => {
    ctx = boot();
    await flush();

    const row = Array.from(ctx.doc.querySelectorAll<HTMLTableRowElement>("#ct-services tr")).find((r) => r.textContent?.includes("Deep Home Cleaning"))!;
    expect(row).toBeDefined();

    const dupBtn = row.querySelector<HTMLElement>('button[data-action="serviceDuplicateDialog"]')!;
    expect(dupBtn).not.toBeNull();
    dupBtn.click();
    await flush();

    const dialog = ctx.doc.getElementById("dialog-layer")!;
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain("Duplicate Deep Home Cleaning");

    const newNameInput = dialog.querySelector<HTMLInputElement>('input[name="newName"]')!;
    const newSlugInput = dialog.querySelector<HTMLInputElement>('input[name="newSlug"]')!;
    expect(newNameInput.value).toBe("Deep Home Cleaning (Copy)");
    expect(newSlugInput.value).toBe("deep-cleaning-copy");

    dialog.querySelector<HTMLButtonElement>("#dialog-submit")!.click();
    await flush();

    const dupCall = ctx.calls.find((c) => c.method === "POST" && c.url === "/v1/admin/services/deep-cleaning/duplicate");
    expect(dupCall).toBeDefined();
    expect(dupCall?.body.newName).toBe("Deep Home Cleaning (Copy)");
    expect(dupCall?.body.newSlug).toBe("deep-cleaning-copy");
  });

  it("7. Safe Service Retirement checks booking impact and requires a reason", async () => {
    ctx = boot();
    await flush();

    const row = Array.from(ctx.doc.querySelectorAll<HTMLTableRowElement>("#ct-services tr")).find((r) => r.textContent?.includes("Deep Home Cleaning"))!;
    expect(row).toBeDefined();

    const retireBtn = row.querySelector<HTMLElement>('button[data-action="serviceRetireDialog"]')!;
    expect(retireBtn).not.toBeNull();
    retireBtn.click();
    await flush();

    const dialog = ctx.doc.getElementById("dialog-layer")!;
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain("Retire Service · Deep Home Cleaning");
    // Verify impact was queried and rendered
    expect(dialog.textContent).toContain("3 Active Bookings In Progress");
    expect(dialog.textContent).toContain("42 historical booking records will be permanently preserved");

    // Attempt submit without reason -> should fail with error message
    dialog.querySelector<HTMLButtonElement>("#dialog-submit")!.click();
    await flush();
    const errNotice = dialog.querySelector<HTMLElement>("#dialog-error")!;
    expect(errNotice.hidden).toBe(false);
    expect(errNotice.textContent).toContain("Retirement reason is required");

    // Provide reason and submit
    const reasonTextarea = dialog.querySelector<HTMLTextAreaElement>('textarea[name="reason"]')!;
    reasonTextarea.value = "Vendor contract ended";
    dialog.querySelector<HTMLButtonElement>("#dialog-submit")!.click();
    await flush();

    const retireCall = ctx.calls.find((c) => c.method === "POST" && c.url === "/v1/admin/services/deep-cleaning/retire");
    expect(retireCall).toBeDefined();
    expect(retireCall?.body.reason).toBe("Vendor contract ended");
  });

  it("8. Options & Add-ons drawer displays task options, allows adding and removing options", async () => {
    ctx = boot();
    await flush();

    const row = Array.from(ctx.doc.querySelectorAll<HTMLTableRowElement>("#ct-services tr")).find((r) => r.textContent?.includes("Deep Home Cleaning"))!;
    expect(row).toBeDefined();

    const optBtn = row.querySelector<HTMLElement>('button[data-action="serviceOptionsDrawer"]')!;
    expect(optBtn).not.toBeNull();
    optBtn.click();
    await flush();

    const drawer = ctx.doc.getElementById("drawer-body")!;
    expect(drawer).not.toBeNull();
    expect(drawer.textContent).toContain("2 BHK Full Clean");
    expect(drawer.textContent).toContain("3 BHK Full Clean");
    expect(drawer.textContent).toContain("Balcony Pressure Wash");

    // Check "Add Option" button
    const addOptBtn = drawer.querySelector<HTMLElement>('button[data-action="serviceAddOptionDialog"]')!;
    expect(addOptBtn).not.toBeNull();
    addOptBtn.click();
    await flush();

    const dialog = ctx.doc.getElementById("dialog-layer")!;
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain("Add Task Option");

    const nameInput = dialog.querySelector<HTMLInputElement>('input[name="name"]')!;
    const priceInput = dialog.querySelector<HTMLInputElement>('input[name="price"]')!;
    nameInput.value = "4 BHK Full Clean";
    priceInput.value = "6999.00";

    dialog.querySelector<HTMLButtonElement>("#dialog-submit")!.click();
    await flush();

    const postOptCall = ctx.calls.find((c) => c.method === "POST" && c.url === "/v1/admin/services/deep-cleaning/options");
    expect(postOptCall).toBeDefined();
    expect(postOptCall?.body.name).toBe("4 BHK Full Clean");
    expect(postOptCall?.body.unitPaise).toBe(699900);
  });

  it("9. Collapsible sidebar navigation expands and collapses non-active groups smoothly", async () => {
    ctx = boot();
    await flush();

    const nav = ctx.doc.getElementById("nav")!;
    expect(nav).not.toBeNull();

    const groupBtns = nav.querySelectorAll<HTMLButtonElement>(".nav-group-btn");
    expect(groupBtns.length).toBeGreaterThan(0);

    // Active group ("Catalogue") is expanded
    const catGroupBtn = Array.from(groupBtns).find((b) => b.textContent?.includes("Catalogue"))!;
    expect(catGroupBtn).toBeDefined();
    expect(catGroupBtn.getAttribute("aria-expanded")).toBe("true");

    // "Operate" group is also initially expanded (collapsedNavGroups is empty)
    const operateBtn = Array.from(groupBtns).find((b) => b.textContent?.includes("Operate"))!;
    expect(operateBtn).toBeDefined();
    expect(operateBtn.getAttribute("aria-expanded")).toBe("true");

    // Click "Operate" button to collapse it
    operateBtn.click();
    await flush();

    const reOperateBtn = Array.from(ctx.doc.querySelectorAll<HTMLButtonElement>(".nav-group-btn")).find((b) => b.textContent?.includes("Operate"))!;
    expect(reOperateBtn.getAttribute("aria-expanded")).toBe("false");
    const parent = reOperateBtn.closest(".nav-group")!;
    const items = parent.querySelector(".nav-group-items")!;
    expect(items.hasAttribute("hidden")).toBe(true);

    // Click again to re-expand
    reOperateBtn.click();
    await flush();
    const expandedOperateBtn = Array.from(ctx.doc.querySelectorAll<HTMLButtonElement>(".nav-group-btn")).find((b) => b.textContent?.includes("Operate"))!;
    expect(expandedOperateBtn.getAttribute("aria-expanded")).toBe("true");
  });
});
